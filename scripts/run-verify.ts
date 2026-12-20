/**
 * Bounded `verify` coordinator.
 *
 * `bun run verify` used to be one long `&&` chain: every gate waited for the
 * previous one even when they were independent. This script runs the SAME
 * mandatory gates with an explicit, bounded schedule:
 *
 * - **Static/build stage** - at most `HEAVY_STAGE_LIMIT` (2) CPU-heavy
 *   top-level groups at once. `typecheck` and `lint` start together, the cheap
 *   `format:check` and `test:locations` run beside them, and `build` starts only
 *   when a heavyweight slot frees.
 * - **Test stage** - after a successful build (and the build-dependent chart
 *   check), the main suite and the DOM suite run together, each with 2 workers
 *   (`TEST_WORKER_LIMIT` = 4 aggregate). The lifecycle suites and the quarantine
 *   guard then run after that pair, one test process at a time.
 *
 * Every child is recorded under its gate name with its exact command, its
 * stdout/stderr log destination, its exit code, its signal and its elapsed
 * time. Nothing is discarded:
 *
 * - a failed prerequisite blocks its dependents instead of letting them run;
 * - children already running are always awaited, and on cancellation their
 *   process trees are terminated and awaited before exit;
 * - a test child that exits 0 but has no Bun summary, or discovered zero files,
 *   is a failure;
 * - the process exits non-zero if ANY mandatory gate failed, was killed, or
 *   was incomplete.
 *
 * The old serial chain is preserved as `bun run verify:serial` for rollback and
 * focused reference. Every individual command stays runnable on its own.
 *
 * Run: `bun run verify` (equivalently `bun scripts/run-verify.ts`).
 */
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Repository root: this file lives at `<root>/scripts/`. */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Maximum CPU-heavy top-level command groups during static/build work. */
export const HEAVY_STAGE_LIMIT = 2;
/** Maximum aggregate Bun test workers during the test stage. */
export const TEST_WORKER_LIMIT = 4;
/** Worker count of each concurrent test stage (2 main + 2 DOM = 4). */
export const TEST_STAGE_WORKERS = 2;

const MS_PER_SECOND = 1000;
/** Bytes read from the tail of a log when looking for a Bun summary. */
const LOG_TAIL_BYTES = 512 * 1024;

/** What a stage costs, which decides what capacity it consumes. */
export type StageKind = "heavy" | "quick" | "test";

/** One named gate in the verify plan. */
export interface StageSpec {
  /** Gate name, matching the CI step / package script it stands for. */
  readonly name: string;
  /** Exact command, as runnable by hand. */
  readonly argv: readonly string[];
  readonly kind: StageKind;
  /** Bun test workers this stage occupies (`kind: "test"` only). */
  readonly workers?: number;
  /** Stages that must have PASSED before this one may start. */
  readonly dependsOn?: readonly string[];
  /** Require a Bun summary with at least one discovered file in the logs. */
  readonly requiresTestSummary?: boolean;
}

/** Everything a spawner needs to start one child. */
export interface ChildContext {
  readonly name: string;
  readonly argv: readonly string[];
  readonly logDir: string;
  readonly kind: StageKind;
  readonly workers: number;
}

/** The observed outcome of one child process. */
export interface SpawnOutcome {
  /** Process exit code, or null when the child never exited normally. */
  readonly exitCode: number | null;
  /** Terminating signal, when one killed it. */
  readonly signal: string | null;
  /** Spawn/IO error, when the child could not be observed at all. */
  readonly error?: string;
}

/** A started child: its outcome and a way to terminate its process tree. */
export interface RunningChild {
  readonly done: Promise<SpawnOutcome>;
  terminate(): void;
}

/** Starts one child. Injected so the coordinator can be tested without spawning. */
export type StartChild = (context: ChildContext) => RunningChild;

/** Bun's per-run summary, parsed from the child's output. */
export interface TestSummary {
  readonly tests: number;
  readonly files: number;
  readonly pass: number;
  readonly fail: number;
  readonly skip: number;
}

export type StageStatus = "passed" | "failed";

/** One started child, recorded with everything needed to attribute its result. */
export interface StageResult {
  readonly name: string;
  readonly command: readonly string[];
  readonly status: StageStatus;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly elapsedMs: number;
  readonly stdoutPath: string;
  readonly stderrPath: string;
  readonly summary?: TestSummary;
  /** Why a stage failed; always present when `status` is "failed". */
  readonly reason?: string;
}

/** A stage that was never started, and why. */
export interface BlockedStage {
  readonly name: string;
  readonly reason: string;
}

/** The complete record of one verify run. */
export interface VerifyReport {
  readonly ok: boolean;
  readonly cancelled: boolean;
  readonly wallMs: number;
  readonly logDir: string;
  readonly results: readonly StageResult[];
  readonly blocked: readonly BlockedStage[];
}

/** Static/build gates every build-dependent test waits for. */
const STATIC_GATES = [
  "typecheck",
  "lint",
  "format:check",
  "test:locations",
  "build",
  "chart-chunk",
] as const;

/**
 * The canonical plan.
 *
 * Stage names are the gate names the CI `verify` job uses, so the two
 * definitions of "the checks" can be compared; `chart-chunk` is the one
 * non-`bun run` gate and has no CI step name of its own. The main and DOM
 * stages run the measured 2-worker forms (`:parallel` scripts); every other
 * command is the exact standalone script.
 */
export const DEFAULT_STAGES: readonly StageSpec[] = [
  { name: "typecheck", argv: ["bun", "run", "typecheck"], kind: "heavy" },
  { name: "lint", argv: ["bun", "run", "lint"], kind: "heavy" },
  { name: "format:check", argv: ["bun", "run", "format:check"], kind: "quick" },
  { name: "test:locations", argv: ["bun", "run", "test:locations"], kind: "quick" },
  { name: "build", argv: ["bun", "run", "build"], kind: "heavy" },
  {
    name: "chart-chunk",
    argv: ["bun", "scripts/check-chart-chunk.ts"],
    kind: "quick",
    dependsOn: ["build"],
  },
  {
    name: "test",
    argv: ["bun", "run", "test:parallel"],
    kind: "test",
    workers: TEST_STAGE_WORKERS,
    requiresTestSummary: true,
    dependsOn: STATIC_GATES,
  },
  {
    name: "test:dom",
    argv: ["bun", "run", "test:dom:parallel"],
    kind: "test",
    workers: TEST_STAGE_WORKERS,
    requiresTestSummary: true,
    dependsOn: STATIC_GATES,
  },
  {
    name: "test:shutdown",
    argv: ["bun", "run", "test:shutdown"],
    kind: "test",
    workers: 1,
    requiresTestSummary: true,
    dependsOn: ["test", "test:dom"],
  },
  {
    name: "test:startup-rollback",
    argv: ["bun", "run", "test:startup-rollback"],
    kind: "test",
    workers: 1,
    requiresTestSummary: true,
    dependsOn: ["test:shutdown"],
  },
  {
    name: "test:lifecycle-integration",
    argv: ["bun", "run", "test:lifecycle-integration"],
    kind: "test",
    workers: 1,
    requiresTestSummary: true,
    dependsOn: ["test:startup-rollback"],
  },
  {
    name: "test:quarantine",
    argv: ["bun", "run", "test:quarantine"],
    kind: "test",
    workers: 1,
    dependsOn: ["test:lifecycle-integration"],
  },
];

/** The log file one child's stream is written to. */
export function logFilePath(
  logDir: string,
  stageName: string,
  stream: "stdout" | "stderr",
): string {
  // Stage names contain ":" (a gate name), which Windows filenames cannot.
  const safeName = stageName.replace(/[^A-Za-z0-9._-]+/g, "-");
  return path.join(logDir, `${safeName}.${stream}.log`);
}

/** Reads the last `maxBytes` of a file as UTF-8, or "" when it is absent. */
export function readLogTail(filePath: string, maxBytes: number = LOG_TAIL_BYTES): string {
  if (!existsSync(filePath)) return "";
  const size = statSync(filePath).size;
  const start = Math.max(0, size - maxBytes);
  const length = size - start;
  if (length === 0) return "";
  const fd = openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, start);
    return buffer.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/**
 * Parses Bun's final summary and counts from combined test output.
 *
 * Returns null when no `Ran N tests across M files` line is present - which is
 * exactly the "incomplete child" case: an exit code of 0 with no summary proves
 * nothing ran to completion.
 */
export function parseTestSummary(output: string): TestSummary | null {
  // Bun writes ANSI colour even when redirected on some platforms.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escape stripping
  const text = output.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, "");
  const ran = [...text.matchAll(/Ran\s+(\d+)\s+tests?\s+across\s+(\d+)\s+files?/g)].at(-1);
  if (!ran) return null;

  let pass = 0;
  let fail = 0;
  let skip = 0;
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(pass|fail|skip(?:ped)?)\s*$/.exec(line);
    if (!match) continue;
    const count = Number(match[1]);
    // Bun prints per-worker and final totals; the last value per kind is the
    // aggregate, the same convention the OpenCode runtime gate uses.
    if (match[2] === "pass") pass = count;
    else if (match[2] === "fail") fail = count;
    else skip = count;
  }
  return { tests: Number(ran[1]), files: Number(ran[2]), pass, fail, skip };
}

/** Runs the coordinator's core with an injected spawner. */
export interface VerifyPlanOptions {
  readonly stages: readonly StageSpec[];
  readonly startChild: StartChild;
  readonly logDir: string;
  /** Aborts scheduling and terminates running children (Ctrl+C/CI cancel). */
  readonly signal?: AbortSignal;
}

/**
 * Executes a verify plan under the bounded schedule.
 *
 * Deterministic scheduling rules: a stage starts only when every dependency
 * has PASSED and its capacity (heavy slot or test workers) is free, in plan
 * order. After the first failure nothing new starts, but running children are
 * awaited so no exit code is lost. Returns the complete report; never throws
 * for a child failure.
 */
export async function runVerifyPlan(options: VerifyPlanOptions): Promise<VerifyReport> {
  const wallStart = Date.now();
  const pending = [...options.stages];
  const results: StageResult[] = [];
  const completed = new Map<string, StageResult>();
  const running = new Map<
    string,
    {
      readonly spec: StageSpec;
      readonly child: RunningChild;
      readonly startedAt: number;
      readonly tracked: Promise<{ name: string; outcome: SpawnOutcome }>;
    }
  >();

  let heavyRunning = 0;
  let workersRunning = 0;
  let aborted = false;
  let cancelled = false;

  const onAbort = (): void => {
    cancelled = true;
    for (const entry of running.values()) {
      try {
        entry.child.terminate();
      } catch {
        // Termination is best effort; the awaited exit below is the proof.
      }
    }
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  const capacityFree = (spec: StageSpec): boolean => {
    if (spec.kind === "heavy") return heavyRunning < HEAVY_STAGE_LIMIT;
    if (spec.kind === "test") {
      return workersRunning + (spec.workers ?? 1) <= TEST_WORKER_LIMIT;
    }
    return true;
  };

  const dependenciesPassed = (spec: StageSpec): boolean =>
    (spec.dependsOn ?? []).every((dependency) => completed.get(dependency)?.status === "passed");

  const record = (result: StageResult): void => {
    results.push(result);
    completed.set(result.name, result);
    if (result.status === "failed") aborted = true;
  };

  try {
    while (true) {
      if (!aborted && !cancelled) {
        let index = 0;
        while (index < pending.length) {
          const spec = pending[index];
          if (spec === undefined) break;
          if (!dependenciesPassed(spec) || !capacityFree(spec)) {
            index += 1;
            continue;
          }
          pending.splice(index, 1);

          const context: ChildContext = {
            name: spec.name,
            argv: spec.argv,
            logDir: options.logDir,
            kind: spec.kind,
            workers: spec.workers ?? 0,
          };
          let child: RunningChild;
          try {
            child = options.startChild(context);
          } catch (error) {
            record({
              name: spec.name,
              command: spec.argv,
              status: "failed",
              exitCode: null,
              signal: null,
              elapsedMs: 0,
              stdoutPath: logFilePath(options.logDir, spec.name, "stdout"),
              stderrPath: logFilePath(options.logDir, spec.name, "stderr"),
              reason: `could not start: ${error instanceof Error ? error.message : String(error)}`,
            });
            continue;
          }

          const startedAt = Date.now();
          if (spec.kind === "heavy") heavyRunning += 1;
          if (spec.kind === "test") workersRunning += spec.workers ?? 1;

          const tracked = child.done.then(
            (outcome) => ({ name: spec.name, outcome }),
            (error: unknown): { name: string; outcome: SpawnOutcome } => ({
              name: spec.name,
              outcome: {
                exitCode: null,
                signal: null,
                error: error instanceof Error ? error.message : String(error),
              },
            }),
          );
          running.set(spec.name, { spec, child, startedAt, tracked });
          // `splice` shifted the next candidate into this index; re-check it
          // against the capacity this start may have consumed.
        }
      }

      if (running.size === 0) break;

      const finished = await Promise.race([...running.values()].map((entry) => entry.tracked));
      const entry = running.get(finished.name);
      running.delete(finished.name);
      if (!entry) continue; // impossible, but never lose the loop
      if (entry.spec.kind === "heavy") heavyRunning -= 1;
      if (entry.spec.kind === "test") workersRunning -= entry.spec.workers ?? 1;

      const elapsedMs = Date.now() - entry.startedAt;
      const stdoutPath = logFilePath(options.logDir, entry.spec.name, "stdout");
      const stderrPath = logFilePath(options.logDir, entry.spec.name, "stderr");
      const base = {
        name: entry.spec.name,
        command: entry.spec.argv,
        exitCode: finished.outcome.exitCode,
        signal: finished.outcome.signal,
        elapsedMs,
        stdoutPath,
        stderrPath,
      } as const;

      if (finished.outcome.error !== undefined) {
        record({ ...base, status: "failed", reason: finished.outcome.error });
        continue;
      }
      if (finished.outcome.exitCode !== 0 || finished.outcome.exitCode === null) {
        const how =
          finished.outcome.exitCode === null
            ? `no exit code${finished.outcome.signal ? ` (signal ${finished.outcome.signal})` : ""}`
            : `exit ${finished.outcome.exitCode}`;
        record({ ...base, status: "failed", reason: how });
        continue;
      }
      if (!existsSync(stdoutPath) || !existsSync(stderrPath)) {
        record({ ...base, status: "failed", reason: "stdout/stderr log is missing" });
        continue;
      }
      if (entry.spec.requiresTestSummary) {
        const output = `${readLogTail(stdoutPath)}\n${readLogTail(stderrPath)}`;
        const summary = parseTestSummary(output);
        if (summary === null) {
          record({ ...base, status: "failed", reason: "no Bun test summary in the log" });
          continue;
        }
        if (summary.files === 0) {
          record({ ...base, status: "failed", summary, reason: "zero test files discovered" });
          continue;
        }
        if (summary.fail > 0) {
          record({ ...base, status: "failed", summary, reason: `${summary.fail} test(s) failed` });
          continue;
        }
        record({ ...base, status: "passed", summary });
        continue;
      }
      record({ ...base, status: "passed" });
    }
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
  }

  const blocked: BlockedStage[] = pending.map((spec) => ({
    name: spec.name,
    reason: cancelled
      ? "cancelled"
      : aborted
        ? failedDependencyReason(spec, completed)
        : "no capacity or unsatisfied dependency",
  }));

  const ok =
    !cancelled && blocked.length === 0 && results.every((result) => result.status === "passed");

  return {
    ok,
    cancelled,
    wallMs: Date.now() - wallStart,
    logDir: options.logDir,
    results,
    blocked,
  };
}

/** Names the failed prerequisite when there is one, for attribution. */
function failedDependencyReason(
  spec: StageSpec,
  completed: ReadonlyMap<string, StageResult>,
): string {
  for (const dependency of spec.dependsOn ?? []) {
    if (completed.get(dependency)?.status === "failed") {
      return `dependency "${dependency}" failed`;
    }
  }
  return "not started after an earlier failure";
}

/** Terminates a process tree. Windows uses taskkill /T; POSIX is best effort. */
export function terminateProcessTree(pid: number | undefined): void {
  if (pid === undefined) return;
  if (process.platform === "win32") {
    Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], {
      stdout: "ignore",
      stderr: "ignore",
    });
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  }
}

/** Options for the real process spawner. */
export interface ProcessSpawnerOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * The real spawner: `bun <args>` for every stage, with stdout and stderr
 * redirected to separate per-child log files.
 */
export function createProcessSpawner(options: ProcessSpawnerOptions = {}): StartChild {
  const cwd = options.cwd ?? REPO_ROOT;
  return (context) => {
    const stdoutPath = logFilePath(context.logDir, context.name, "stdout");
    const stderrPath = logFilePath(context.logDir, context.name, "stderr");
    const stdoutFd = openSync(stdoutPath, "w");
    const stderrFd = openSync(stderrPath, "w");

    let proc: ReturnType<typeof Bun.spawn>;
    try {
      const [executable, ...args] = context.argv;
      proc = Bun.spawn([executable === "bun" ? process.execPath : (executable ?? "bun"), ...args], {
        cwd,
        env: { ...process.env, ...options.env },
        stdin: "ignore",
        stdout: stdoutFd,
        stderr: stderrFd,
      });
    } catch (error) {
      closeSync(stdoutFd);
      closeSync(stderrFd);
      throw error;
    }

    const done: Promise<SpawnOutcome> = proc.exited.then(
      (exitCode) => {
        closeSync(stdoutFd);
        closeSync(stderrFd);
        const signal = proc.signalCode;
        return {
          exitCode,
          signal: signal === null || signal === undefined ? null : String(signal),
        };
      },
      (error: unknown) => {
        closeSync(stdoutFd);
        closeSync(stderrFd);
        return {
          exitCode: null,
          signal: null,
          error: error instanceof Error ? error.message : String(error),
        };
      },
    );

    return {
      done,
      terminate: () => terminateProcessTree(proc.pid),
    };
  };
}

/** Default log directory: an override, else a fresh temp directory. */
export function resolveLogDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.TBAI_VERIFY_LOG_DIR;
  if (override !== undefined && override.trim() !== "") {
    const resolved = path.resolve(override);
    mkdirSync(resolved, { recursive: true });
    return resolved;
  }
  return mkdtempSync(path.join(os.tmpdir(), "tbai-verify-"));
}

/** Renders the per-child table plus the final verdict. */
export function formatReport(report: VerifyReport): string {
  const lines: string[] = [];
  const width = Math.max(4, ...report.results.map((result) => result.name.length));
  for (const result of report.results) {
    const seconds = (result.elapsedMs / MS_PER_SECOND).toFixed(1);
    lines.push(
      `${result.name.padEnd(width)}  ${result.status.toUpperCase().padEnd(6)}  ` +
        `exit=${result.exitCode ?? "-"} signal=${result.signal ?? "-"} ${seconds}s  ` +
        `${result.command.join(" ")}`,
    );
    if (result.summary) {
      const s = result.summary;
      lines.push(
        `${"".padEnd(width)}  tests: ${s.tests} in ${s.files} files ` +
          `(${s.pass} pass, ${s.fail} fail, ${s.skip} skip)`,
      );
    }
    if (result.reason) lines.push(`${"".padEnd(width)}  reason: ${result.reason}`);
  }
  for (const stage of report.blocked) {
    lines.push(`${stage.name.padEnd(width)}  BLOCKED  ${stage.reason}`);
  }
  const failed = report.results.filter((result) => result.status === "failed").length;
  lines.push(
    `\nverify: ${report.ok ? "PASS" : "FAIL"} (${(report.wallMs / MS_PER_SECOND).toFixed(1)}s wall, ` +
      `${report.results.length} children, ${failed} failed, ${report.blocked.length} blocked)` +
      (report.cancelled ? " [cancelled]" : ""),
  );
  lines.push(`logs: ${report.logDir}`);
  return lines.join("\n");
}

/** Writes the machine-readable record next to the logs. */
export async function writeVerifySummary(report: VerifyReport): Promise<string> {
  const file = path.join(report.logDir, "summary.json");
  await Bun.write(file, `${JSON.stringify(report, null, 2)}\n`);
  return file;
}

/** CLI entry: runs the default plan and returns the process exit code. */
export async function runVerifyCli(): Promise<number> {
  const controller = new AbortController();
  const onSignal = (signal: NodeJS.Signals): void => {
    console.error(`\nverify: ${signal} received - terminating children and cleaning up`);
    controller.abort();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    const report = await runVerifyPlan({
      stages: DEFAULT_STAGES,
      startChild: createProcessSpawner(),
      logDir: resolveLogDir(),
      signal: controller.signal,
    });
    console.log(`\n${formatReport(report)}`);
    await writeVerifySummary(report);
    return report.ok ? 0 : 1;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

// Guarded so unit tests can import the plan and the scheduler without running
// the real gates.
if (import.meta.main) {
  process.exitCode = await runVerifyCli();
}
