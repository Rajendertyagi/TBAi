/**
 * Install diagnostics for the external Agent Browser CLI (decision 9).
 *
 * A missing binary or a missing Chrome must never be a silent failure: this
 * module turns the install state into one typed result the UI can render, with
 * an actionable hint per state. It is read-only - `doctor --fix` is the user's
 * explicit action, never ours.
 *
 * The doctor report contains host paths in its free-form `message` fields
 * (home dir, Chrome path, state dir). Those messages are deliberately dropped;
 * only stable check ids, categories, statuses and the bounded `fix` text
 * survive, so no diagnostic rendered in the UI can leak a filesystem path.
 */
import { logger, normalizeError } from "../../lib/logger";
import {
  AGENT_BROWSER_BIN,
  AGENT_BROWSER_INSTALL_HINT,
  browserChildEnv,
  defaultBrowserCommandRunner,
  type BrowserCommandRunner,
} from "../browser";

/** Stable install states; the UI switches on these, never on message text. */
export type BrowserInstallState = "ready" | "cli_missing" | "chrome_missing" | "doctor_failed";

/** One doctor check, stripped of free-form host-path messages. */
export interface BrowserDoctorCheck {
  id: string;
  category: string | null;
  status: string;
  /** Bounded actionable text from the CLI, when it offered one. */
  fix: string | null;
}

/** Typed install diagnostic returned to the caller (later: the browser UI). */
export interface BrowserInstallDiagnostic {
  state: BrowserInstallState;
  /** One user-facing line; never a host path. */
  message: string;
  /** Action the UI can offer, or null when nothing is actionable. */
  installHint: string | null;
  /** CLI version when the doctor report exposed one. */
  version: string | null;
  /** Parsed checks; empty when the CLI itself is missing. */
  checks: BrowserDoctorCheck[];
  /** Check ids whose status is `fail`, for targeted UI copy. */
  failedChecks: string[];
  exitCode: number | null;
}

/** Injectable seams so the diagnostic is testable without the real CLI. */
export interface BrowserInstallDeps {
  /** Binary lookup; defaults to `Bun.which`. A path is never returned outward. */
  which?: (binary: string) => string | null;
  /** CLI runner; defaults to the real command runner. */
  runCli?: BrowserCommandRunner;
  /** Parent environment for the doctor child. */
  env?: NodeJS.ProcessEnv;
  /** Full argv of the doctor invocation. */
  doctorArgs?: string[];
  /** Time ceiling for doctor (the live launch probe needs room). */
  timeoutMs?: number;
}

/** A full doctor run includes a live headless launch probe. */
export const BROWSER_DOCTOR_TIMEOUT_MS = 180_000;

/** Default doctor invocation: the live health check decision 9 asks for. */
export const BROWSER_DOCTOR_ARGS: readonly string[] = ["doctor", "--json"];

/** Chrome's check id in the doctor report. */
const CHROME_CHECK_ID = "chrome.installed";

const STATE_MESSAGES: Record<BrowserInstallState, string> = {
  ready: "agent-browser is ready",
  cli_missing: AGENT_BROWSER_INSTALL_HINT,
  chrome_missing:
    "agent-browser is installed but its Chrome browser is missing. Run: agent-browser install",
  doctor_failed:
    "agent-browser doctor reported a problem. Run `agent-browser doctor` for the failing checks",
};

const STATE_HINTS: Record<BrowserInstallState, string | null> = {
  ready: null,
  cli_missing: "npm i -g agent-browser && agent-browser install",
  chrome_missing: "agent-browser install",
  doctor_failed: "agent-browser doctor --fix",
};

/** Parse a doctor JSON payload, tolerating anything. */
function parseReport(stdout: string): unknown {
  try {
    return JSON.parse(stdout) as unknown;
  } catch {
    return null;
  }
}

/** Extract doctor checks, keeping only non-path fields. */
export function parseDoctorChecks(report: unknown): BrowserDoctorCheck[] {
  if (!report || typeof report !== "object") return [];
  const raw = (report as { checks?: unknown }).checks;
  if (!Array.isArray(raw)) return [];
  const checks: BrowserDoctorCheck[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string") continue;
    checks.push({
      id: record.id,
      category: typeof record.category === "string" ? record.category : null,
      status: typeof record.status === "string" ? record.status : "unknown",
      fix: typeof record.fix === "string" ? record.fix.slice(0, 300) : null,
    });
  }
  return checks;
}

/** Version from the `env.version` check's message, if present. */
export function parseDoctorVersion(report: unknown): string | null {
  if (!report || typeof report !== "object") return null;
  const raw = (report as { checks?: unknown }).checks;
  if (!Array.isArray(raw)) return null;
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (record.id !== "env.version" || typeof record.message !== "string") continue;
    const match = record.message.match(/CLI version (\S+)/);
    if (match?.[1]) return match[1];
  }
  return null;
}

/** Chrome statuses that mean the browser is genuinely unusable. */
const CHROME_FAILING_STATUSES = new Set(["fail", "missing", "error"]);

/**
 * Classify one doctor run. `parsed` is false when stdout was not JSON: an
 * unreadable answer is never reported as ready. Only an explicitly failing
 * Chrome check means `chrome_missing`; a Chrome warning next to another
 * failure stays `doctor_failed`.
 */
function classify(
  exitCode: number | null,
  checks: BrowserDoctorCheck[],
  parsed: boolean,
): BrowserInstallState {
  if (!parsed) return "doctor_failed";
  const chrome = checks.find((check) => check.id === CHROME_CHECK_ID);
  if (chrome && CHROME_FAILING_STATUSES.has(chrome.status)) return "chrome_missing";
  if (exitCode !== 0) return "doctor_failed";
  return "ready";
}

/** Assemble the public result and log its stable facts. */
function buildDiagnostic(
  state: BrowserInstallState,
  checks: BrowserDoctorCheck[],
  version: string | null,
  exitCode: number | null,
): BrowserInstallDiagnostic {
  const failedChecks = checks.filter((check) => check.status === "fail").map((check) => check.id);
  const diagnostic: BrowserInstallDiagnostic = {
    state,
    message: STATE_MESSAGES[state],
    installHint: STATE_HINTS[state],
    version,
    checks,
    failedChecks,
    exitCode,
  };
  logger.info("browser", "browser.install_diagnostic", {
    state,
    checks: checks.length,
    failed: failedChecks.length,
  });
  return diagnostic;
}

/**
 * Inspect the local Agent Browser install.
 *
 * Never throws: a missing binary, an unexecutable CLI, invalid JSON and a
 * failing doctor report each become a typed state. The returned object never
 * contains the binary path or any host path from the doctor messages.
 */
export async function inspectBrowserInstall(
  deps: BrowserInstallDeps = {},
): Promise<BrowserInstallDiagnostic> {
  const which = deps.which ?? ((binary: string) => Bun.which(binary));
  if (!which(AGENT_BROWSER_BIN)) {
    return buildDiagnostic("cli_missing", [], null, null);
  }

  const runCli = deps.runCli ?? defaultBrowserCommandRunner;
  const env = browserChildEnv(deps.env ?? process.env);
  const doctorArgs = deps.doctorArgs ?? [...BROWSER_DOCTOR_ARGS];
  try {
    const result = await runCli(doctorArgs, {
      env,
      timeoutMs: deps.timeoutMs ?? BROWSER_DOCTOR_TIMEOUT_MS,
    });
    const report = parseReport(result.stdout);
    const checks = parseDoctorChecks(report);
    const state = classify(result.exitCode, checks, report !== null);
    return buildDiagnostic(state, checks, parseDoctorVersion(report), result.exitCode);
  } catch (error) {
    logger.warn("browser", "browser.install_diagnostic_failed", { ...normalizeError(error) });
    return buildDiagnostic("doctor_failed", [], null, null);
  }
}
