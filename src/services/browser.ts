import path from "node:path";
import { ToolError } from "./tools";
import { DATA_DIR } from "../config/data-dir";
import type { BrowserReadArgs, BrowserActionArgs } from "../lib/validation";
import { registerScreenshotFile, type BrowserScreenshotRef } from "./browser/screenshots";
import { redactBrowserOutput } from "./browser/redaction";

/** Executable that fronts the persistent agent-browser daemon (Chromium). */
export const AGENT_BROWSER_BIN = "agent-browser";

/** Hard ceiling for a single browser command; mirrors the shell-tool timeout. */
export const BROWSER_TIMEOUT_MS = 120_000;

/** Bound on captured stdout/stderr, matching the existing tool output limit. */
export const BROWSER_MAX_OUTPUT_BYTES = 200_000;

/**
 * Bounded wait for pipe drain + process exit after a kill before settling
 * anyway. This is the settlement guarantee: the executor never awaits the
 * child unboundedly once timeout/abort has fired.
 */
export const BROWSER_SETTLE_GRACE_MS = 5_000;

/** Vendor env var that isolates daemon sockets + restore state per namespace. */
export const BROWSER_NAMESPACE_ENV = "AGENT_BROWSER_NAMESPACE";

/** Vendor env var selecting the isolated Agent Browser session. */
export const BROWSER_SESSION_ENV = "AGENT_BROWSER_SESSION";

/** Vendor env var pointing at the per-scope persistent Chrome profile. */
export const BROWSER_PROFILE_ENV = "AGENT_BROWSER_PROFILE";

/** Vendor env var for the daemon's own idle backstop. */
export const BROWSER_IDLE_TIMEOUT_ENV = "AGENT_BROWSER_IDLE_TIMEOUT_MS";

/** Vendor env var capping the width of a streamed frame. */
export const BROWSER_STREAM_MAX_WIDTH_ENV = "AGENT_BROWSER_STREAM_MAX_WIDTH";

/** Vendor env var capping the height of a streamed frame. */
export const BROWSER_STREAM_MAX_HEIGHT_ENV = "AGENT_BROWSER_STREAM_MAX_HEIGHT";

/** Vendor env var selecting the JPEG quality of streamed frames. */
export const BROWSER_STREAM_QUALITY_ENV = "AGENT_BROWSER_STREAM_QUALITY";

/** Vendor env var that skips the Chrome CVE version check. */
export const BROWSER_NO_VERSION_CHECK_ENV = "AGENT_BROWSER_NO_VERSION_CHECK";

/**
 * Vendor env var for the config file. An explicit file replaces default
 * discovery, which is what keeps a project's `./agent-browser.json` out.
 */
export const BROWSER_CONFIG_ENV = "AGENT_BROWSER_CONFIG";

/** Prefix for derived namespaces; the suffix is a hash of the data dir. */
export const BROWSER_NAMESPACE_PREFIX = "tbai";

/**
 * TBAi's daemon idle policy: 20 minutes without user input or agent commands.
 * The daemon's own backstop is pinned to the same value, so a crashed TBAi
 * cannot leak a browser daemon.
 */
export const BROWSER_IDLE_TIMEOUT_MS = 20 * 60 * 1000;

/**
 * Pinned live-stream ceilings (daemon-wide, read at startup). A frame is
 * bounded to 1440x900 at quality 80, which is what keeps the ack-paced relay
 * and the canvas viewport from ever carrying an unbounded image.
 */
export const BROWSER_STREAM_MAX_WIDTH = 1440;
export const BROWSER_STREAM_MAX_HEIGHT = 900;
export const BROWSER_STREAM_QUALITY = 80;

/**
 * Short deterministic hash (djb2, hex) so distinct installs map to distinct
 * namespaces without embedding long paths in socket/namespace names.
 */
export function hashNamespaceSeed(seed: string): string {
  let hash = 5381;
  for (let i = 0; i < seed.length; i++) {
    hash = ((hash << 5) + hash + seed.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Daemon namespace for browser children. An operator-set
 * `AGENT_BROWSER_NAMESPACE` always wins; otherwise it derives from the
 * install's data dir (the same single `DATA_DIR` as db/workspace), so two
 * servers (e.g. portable + workspace) never share the `default` daemon and
 * trip the "different daemon configuration" conflict.
 */
export function resolveBrowserNamespace(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env[BROWSER_NAMESPACE_ENV]?.trim();
  if (explicit) return explicit;
  const dir = path.resolve(env.DATA_DIR ?? DATA_DIR);
  return `${BROWSER_NAMESPACE_PREFIX}-${hashNamespaceSeed(dir)}`;
}

/** Child env for browser spawns: parent env plus the owned namespace. */
export function browserChildEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const child: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) child[key] = value;
  }
  child[BROWSER_NAMESPACE_ENV] ??= resolveBrowserNamespace(env);
  return child;
}

/** The per-scope values a managed session pins into the child environment. */
export interface BrowserSessionEnvInput {
  sessionName: string;
  profileDir: string;
  configPath: string;
}

/**
 * Child env for one managed workspace-scope session.
 *
 * Always overrides the parent's session/profile/config so two scopes can never
 * share a daemon or a Chrome profile, and points `AGENT_BROWSER_CONFIG` at the
 * TBAi-owned config file - an explicit config replaces default discovery, so a
 * project's `./agent-browser.json` cannot override `idleTimeout`, `headed` or
 * `maxOutput`.
 */
export function browserSessionEnv(
  input: BrowserSessionEnvInput,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const child = browserChildEnv(env);
  child[BROWSER_SESSION_ENV] = input.sessionName;
  child[BROWSER_PROFILE_ENV] = input.profileDir;
  child[BROWSER_IDLE_TIMEOUT_ENV] = String(BROWSER_IDLE_TIMEOUT_MS);
  child[BROWSER_NO_VERSION_CHECK_ENV] = "1";
  child[BROWSER_CONFIG_ENV] = input.configPath;
  // Stream ceilings are daemon-wide startup reads: pin them here so neither a
  // project config nor the parent environment can raise the frame payload.
  child[BROWSER_STREAM_MAX_WIDTH_ENV] = String(BROWSER_STREAM_MAX_WIDTH);
  child[BROWSER_STREAM_MAX_HEIGHT_ENV] = String(BROWSER_STREAM_MAX_HEIGHT);
  child[BROWSER_STREAM_QUALITY_ENV] = String(BROWSER_STREAM_QUALITY);
  return child;
}

export type BrowserReadAction = BrowserReadArgs["action"];
export type BrowserActionAction = BrowserActionArgs["action"];

export type BrowserResult = {
  action: string;
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /**
   * True when {@link BROWSER_MAX_OUTPUT_BYTES} cut stdout or stderr - either
   * at raw capture time or when redaction lengthened the text past the cap.
   * Reported by the bound itself, never re-derived from a length afterwards:
   * text cut to exactly the cap looks identical to text that was exactly the
   * cap. Absent only on hand-built results whose producer bounded nothing.
   */
  truncated?: boolean;
  /**
   * Registered screenshot identity for a `screenshot` action. The image bytes
   * live in the bounded media store and are served by
   * `GET /api/workbench/screenshots/:id`; a host path is never part of a result.
   */
  screenshot?: BrowserScreenshotRef;
};

/** What a CLI invocation resolved to, narrowed to what managed callers shape. */
export interface BrowserCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /**
   * True when the raw capture cap cut the CLI output. Omitted by runners that
   * never bound anything (test fakes); the shaper then reports only its own cuts.
   */
  truncated?: boolean;
}

/** The options a managed CLI runner is invoked with. */
export interface BrowserCommandInvocation {
  env: Record<string, string>;
  timeoutMs: number;
  /** Cancellation from the tool call, threaded down to the CLI process. */
  signal?: AbortSignal;
}

/**
 * Injectable CLI runner. Production uses {@link defaultBrowserCommandRunner};
 * tests substitute a fake so session/diagnostic policy is proven without a
 * browser.
 */
export type BrowserCommandRunner = (
  args: string[],
  invocation: BrowserCommandInvocation,
) => Promise<BrowserCommandResult>;

export const AGENT_BROWSER_INSTALL_HINT =
  "agent-browser is not installed or not on PATH. Install it with: npm i -g agent-browser && agent-browser install";

// Best-effort detection of a screenshot file path in CLI output. The path is
// an input to the bounded media store, never part of the tool result: the
// store hands back an opaque id and the bytes are served by the media route.
const IMAGE_PATH_RE = /(\S+\.(?:png|jpe?g|webp))(?:\s|$)/i;

/** What replaces the CLI's printed host path in a screenshot result. */
const SCREENSHOT_REGISTERED_MARKER = "[screenshot]";
const SCREENSHOT_REJECTED_MARKER = "[screenshot unavailable]";

/**
 * Register a CLI-written screenshot and scrub its host path from stdout.
 *
 * The path is replaced in BOTH outcomes: a file that was refused (unreadable,
 * oversize, not an image) must not leak a filesystem path into the model
 * context or chat history either. Failure here never changes `ok` - the CLI's
 * own exit code already decided that.
 */
function attachScreenshot(result: BrowserResult): void {
  if (result.action !== "screenshot") return;
  const match = result.stdout.match(IMAGE_PATH_RE);
  if (!match?.[1]) return;
  const registration = registerScreenshotFile(match[1]);
  const marker = registration.ok ? SCREENSHOT_REGISTERED_MARKER : SCREENSHOT_REJECTED_MARKER;
  // split/join, not replace(): the path is data, not a replacement pattern.
  result.stdout = result.stdout.split(match[1]).join(marker);
  if (registration.ok) result.screenshot = registration.screenshot;
}

/**
 * Shape a raw CLI outcome into the tool-visible result.
 *
 * This is the single owner of screenshot registration and of output
 * sanitization: every path that can produce a browser result (the Direct tools
 * and the managed session runner) funnels through here exactly once, so a host
 * path is always replaced by the bounded media-store identity - or by the
 * unavailable marker when the file is refused - and stdout/stderr are redacted
 * and re-bounded before they can enter model context or chat history.
 *
 * Redaction runs AFTER screenshot registration on purpose: the registration
 * needs the real host path, while the path is gone from the text by the time
 * redaction sees it, so a redaction rule can never corrupt a path it must read.
 * Callers that only need exit/stdout/stderr keep using the raw
 * {@link BrowserCommandResult}.
 */
export function browserResultFromCommand(
  action: string,
  result: BrowserCommandResult,
): BrowserResult {
  const shaped: BrowserResult = {
    action,
    ok: result.exitCode === 0,
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
  };
  attachScreenshot(shaped);
  const stdout = boundRedactedOutput(shaped.stdout);
  const stderr = boundRedactedOutput(shaped.stderr);
  shaped.stdout = stdout.text;
  shaped.stderr = stderr.text;
  // `truncated` is optional and every consumer reads absence as false, so it
  // is set only on a real cut: a plain result keeps its exact shape. A cut
  // made at capture time cannot be re-derived from the already-short text, so
  // the runner's flag is carried through instead of recomputed.
  if (result.truncated || stdout.truncated || stderr.truncated) shaped.truncated = true;
  return shaped;
}

/**
 * Redact one stream and restore the output bound afterwards: redaction can
 * lengthen text (`token=x` becomes `token=[redacted]`), so the cap is applied
 * again rather than assumed to still hold. Reports whether the cap cut the
 * redacted text, so callers never have to infer truncation from a length that
 * is exactly the cap.
 */
function boundRedactedOutput(text: string): { text: string; truncated: boolean } {
  const redacted = redactBrowserOutput(text);
  if (redacted.length <= BROWSER_MAX_OUTPUT_BYTES) return { text: redacted, truncated: false };
  return { text: redacted.slice(0, BROWSER_MAX_OUTPUT_BYTES), truncated: true };
}

/**
 * Apply the capture cap to one raw stream, reporting whether it was cut. This
 * is the only point that still sees the full length, so the answer must be
 * produced here rather than guessed downstream.
 */
function capCapturedOutput(text: string): { text: string; truncated: boolean } {
  if (text.length <= BROWSER_MAX_OUTPUT_BYTES) return { text, truncated: false };
  return { text: text.slice(0, BROWSER_MAX_OUTPUT_BYTES), truncated: true };
}

/**
 * Explicit hierarchical scheme (`http://`, `file://`, `chrome://`, ...).
 * Anything with `://` is treated as a scheme, never as a bare host.
 */
const HIERARCHICAL_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//;

/**
 * Opaque scheme with a non-numeric payload (`javascript:alert(1)`,
 * `data:text/html,...`, `mailto:...`, `file:/C:/...`). A bare `host:port`
 * (`localhost:3000`) is excluded by the digit lookahead, so it still gets the
 * http prepend it always had.
 */
const OPAQUE_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):(?!\d)/;

/** The only protocols a browser navigation may use. */
const ALLOWED_BROWSER_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:"]);

/**
 * Normalize a navigation target, accepting strict `http:`/`https:` only.
 *
 * Bare hosts (`localhost:3000`, `127.0.0.1:3000`, `example.com`) get `http://`
 * prepended, because Chromium would otherwise assume HTTPS and fail against a
 * plain-HTTP dev server. Anything that already names a scheme keeps it, and
 * every scheme except http/https is refused - `file:`, `javascript:`,
 * `chrome:`, `data:` and everything else - so a navigation can never load a
 * local file or execute script.
 *
 * The rejection is a NULL return (not a throw): the only caller builds a CLI
 * command and turns null into a typed `ToolError` before anything spawns.
 *
 * @param raw - The model- or user-supplied target.
 * @returns The validated URL string, or null when it is not http(s).
 */
export function normalizeBrowserUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let candidate: string;
  const hierarchical = HIERARCHICAL_SCHEME_RE.exec(trimmed);
  if (hierarchical) {
    const scheme = hierarchical[1]?.toLowerCase() ?? "";
    if (scheme !== "http" && scheme !== "https") return null;
    candidate = trimmed;
  } else if (OPAQUE_SCHEME_RE.test(trimmed)) {
    // javascript:, data:, file:/..., mailto:, chrome: without `//`, ...
    return null;
  } else {
    candidate = `http://${trimmed}`;
  }

  try {
    const parsed = new URL(candidate);
    if (!ALLOWED_BROWSER_PROTOCOLS.has(parsed.protocol)) return null;
    return candidate;
  } catch {
    return null;
  }
}

/** Global CLI flag wrapping page output in native content-boundary markers. */
export const BROWSER_CONTENT_BOUNDARIES_FLAG = "--content-boundaries";

/**
 * Explicit, typed command construction. Each supported operation maps to a fixed
 * argument list — no arbitrary `action + rest` passthrough to Bun.spawn. Required
 * fields are guaranteed present by the Zod schema before this runs, but each
 * builder re-checks defensively so the spawned CLI never receives an empty arg.
 *
 * Page-reading commands carry the native `--content-boundaries` flag: page
 * output is untrusted, and TBAi's byte cap and redaction layer on top of the
 * CLI's own boundary markers.
 */
export function buildBrowserReadCommand(args: BrowserReadArgs): string[] {
  switch (args.action) {
    case "open": {
      if (!args.url) throw new ToolError("open requires a url");
      const url = normalizeBrowserUrl(args.url);
      if (!url) throw new ToolError("open requires an http(s) url");
      return ["open", url];
    }
    case "snapshot":
      return ["snapshot", BROWSER_CONTENT_BOUNDARIES_FLAG];
    case "get":
      return ["get", BROWSER_CONTENT_BOUNDARIES_FLAG];
    case "screenshot":
      return ["screenshot"];
    case "extract":
      if (!args.prompt) throw new ToolError("extract requires a prompt");
      // The prompt is the positional operand: the flag goes before it.
      return ["extract", BROWSER_CONTENT_BOUNDARIES_FLAG, args.prompt];
  }
}

export function buildBrowserActionCommand(args: BrowserActionArgs): string[] {
  switch (args.action) {
    case "click":
      if (!args.ref) throw new ToolError("click requires a ref");
      return ["click", args.ref];
    case "fill":
      if (!args.ref) throw new ToolError("fill requires a ref");
      if (args.text === undefined) throw new ToolError("fill requires text");
      return ["fill", args.ref, args.text];
    case "press":
      if (!args.key) throw new ToolError("press requires a key");
      return ["press", args.key];
    case "act":
      if (!args.prompt) throw new ToolError("act requires a prompt");
      return ["act", args.prompt];
  }
}

/**
 * Execution options for the browser CLI. Accepts both `abortSignal` (AI SDK
 * `ToolExecutionOptions`) and `signal` (internal callers) so neither call
 * shape can silently drop cancellation.
 */
export interface BrowserExecuteOptions {
  signal?: AbortSignal;
  abortSignal?: AbortSignal;
}

/**
 * Execution options for a managed CLI command: the tool-call shape above plus
 * the child environment and time ceiling owned by the caller.
 */
export interface BrowserCommandOptions extends BrowserExecuteOptions {
  /** Complete child environment; defaults to {@link browserChildEnv}. */
  env?: Record<string, string>;
  /** Hard ceiling for this command; defaults to {@link BROWSER_TIMEOUT_MS}. */
  timeoutMs?: number;
}

function resolveBrowserSignal(opts?: BrowserExecuteOptions): AbortSignal | undefined {
  return opts?.abortSignal ?? opts?.signal;
}

/** Sleep without a signal; used only to bound post-kill settling. */
function settleSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function runAgentBrowser(
  subcommand: string[],
  opts?: BrowserCommandOptions,
): Promise<BrowserResult> {
  const action = subcommand[0] ?? "unknown";
  const signal = resolveBrowserSignal(opts);
  const timeoutMs = opts?.timeoutMs ?? BROWSER_TIMEOUT_MS;
  if (signal?.aborted) {
    throw new ToolError(`browser ${action} aborted`);
  }

  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([AGENT_BROWSER_BIN, ...subcommand], {
      stdout: "pipe",
      stderr: "pipe",
      env: opts?.env ?? browserChildEnv(),
    });
  } catch {
    return {
      action,
      ok: false,
      exitCode: null,
      stdout: "",
      stderr: AGENT_BROWSER_INSTALL_HINT,
      truncated: false,
    };
  }

  // Settlement state: exactly one of completion / timeout / abort wins.
  let timedOut = false;
  let abortFired = false;
  const readers: Array<{ cancel(): unknown }> = [];
  const killProc = (): void => {
    try {
      proc.kill("SIGKILL");
    } catch {
      /* already exited or kill unsupported — settling below still bounds */
    }
  };
  const cancelReaders = (): void => {
    for (const reader of readers) {
      try {
        void reader.cancel();
      } catch {
        /* already closed */
      }
    }
  };

  let abortReject: (err: unknown) => void = () => {};
  const abortPromise = new Promise<never>((_, reject) => {
    abortReject = reject;
  });
  // Attach a no-op catch immediately so the abort race never surfaces as an
  // unhandled rejection when completion or timeout wins instead.
  abortPromise.catch(() => {});
  const onAbort = (): void => {
    if (abortFired) return;
    abortFired = true;
    killProc();
    cancelReaders();
    abortReject(new ToolError(`browser ${action} aborted`));
  };
  if (signal) {
    signal.addEventListener("abort", onAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    killProc();
    cancelReaders();
  }, timeoutMs);

  // Pump one piped stream into `append`, returning on done/cancel/error with
  // whatever arrived so far. Never throws: a hung or cancelled pipe must not
  // become a second hung promise.
  const pump = async (
    stream: ReadableStream<Uint8Array> | null,
    append: (text: string) => void,
  ): Promise<void> => {
    if (!stream) return;
    const reader = stream.getReader();
    readers.push(reader);
    const decoder = new TextDecoder();
    try {
      for (;;) {
        let read: Awaited<ReturnType<typeof reader.read>>;
        try {
          read = await reader.read();
        } catch {
          break;
        }
        if (read.done) break;
        const text = decoder.decode(read.value, { stream: true });
        if (text) append(text);
      }
      try {
        const tail = decoder.decode();
        if (tail) append(tail);
      } catch {
        /* decoder flush is best-effort */
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* already closed */
      }
    }
  };

  const complete = (async (): Promise<BrowserResult> => {
    let stdout = "";
    let stderr = "";
    await Promise.all([
      pump(proc.stdout && typeof proc.stdout !== "number" ? proc.stdout : null, (t) => {
        stdout += t;
      }),
      pump(proc.stderr && typeof proc.stderr !== "number" ? proc.stderr : null, (t) => {
        stderr += t;
      }),
    ]);

    // Grace-bounded exit wait: after a kill the pipes may never close (the
    // CLI fronts a persistent daemon), so never await `exited` unboundedly.
    const exitCode = await Promise.race([
      proc.exited.catch(() => (timedOut || abortFired ? null : 1)),
      settleSleep(BROWSER_SETTLE_GRACE_MS).then(() => null),
    ]);

    if (timedOut) {
      const note = `browser ${action} timed out after ${timeoutMs}ms`;
      const stdoutOut = capCapturedOutput(stdout);
      const stderrOut = capCapturedOutput(
        `${stderr}${stderr && !stderr.endsWith("\n") ? "\n" : ""}${note}`,
      );
      return {
        action,
        ok: false,
        exitCode,
        stdout: stdoutOut.text,
        stderr: stderrOut.text,
        truncated: stdoutOut.truncated || stderrOut.truncated,
      };
    }

    const stdoutOut = capCapturedOutput(stdout);
    const stderrOut = capCapturedOutput(stderr);
    return {
      action,
      ok: exitCode === 0,
      exitCode,
      stdout: stdoutOut.text,
      stderr: stderrOut.text,
      truncated: stdoutOut.truncated || stderrOut.truncated,
    };
  })();

  try {
    // Abort rejects (tool.error/cancelled); timeout resolves via `complete`
    // with ok:false; normal completion resolves via `complete`.
    return await Promise.race([complete, abortPromise]);
  } finally {
    clearTimeout(timer);
    try {
      signal?.removeEventListener("abort", onAbort);
    } catch {
      /* listener removal is best-effort */
    }
    // A settled race leaves the loser running briefly; its pumps already
    // tolerate cancel/close, and the grace-bounded exit wait above caps it.
    complete.catch(() => {});
  }
}

/**
 * Run one typed CLI command with an explicit environment and time ceiling.
 * Returns only the bounded output fields; never throws for a missing binary.
 *
 * This is the low-level CLI adapter. Feature code goes through
 * `BrowserSessionManager.runCommand` so every browser command runs inside its
 * workspace scope's managed session; calling this directly bypasses session
 * isolation and is reserved for the manager, diagnostics and their tests.
 */
export async function runBrowserCommand(
  args: string[],
  options: BrowserCommandOptions = {},
): Promise<BrowserCommandResult> {
  const result = await runAgentBrowser(args, options);
  return {
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    truncated: result.truncated,
  };
}

/** Production CLI runner: the real Agent Browser binary. */
export const defaultBrowserCommandRunner: BrowserCommandRunner = (args, invocation) =>
  runBrowserCommand(args, invocation);
