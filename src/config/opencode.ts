import path from "node:path";

import { DATA_DIR } from "./data-dir";

/**
 * Centralized OpenCode integration configuration. Every value that would
 * otherwise be a magic string/number lives here so it is defined once.
 */
export const OPENCODE_CONFIG = {
  /** Default binary name used only when no explicit path is configured. */
  binaryName: "opencode",
  /** Explicit managed V2 binary override. */
  binaryEnvVar: "OPENCODE_BINARY",
  /** HTTP path prefix the Hono proxy is mounted at; stripped before forwarding. */
  proxyPathPrefix: "/api/opencode",
  /** Max time to wait for readiness before failing startup. */
  startupTimeoutMs: 30_000,
  /** Interval between HTTP readiness probes while the managed server starts. */
  readyPollMs: 250,
  /**
   * Address the managed child must bind to. Measured across every build in the
   * matrix documented on `minimumVersion` below: `--hostname 127.0.0.1` binds
   * only the loopback interface, so the managed HTTP server is never exposed on
   * a LAN or external interface even when the machine has one.
   */
  managedBindHostname: "127.0.0.1",
  /**
   * The `--port` value that asks the kernel for a free ephemeral port.
   *
   * Kernel assignment removes the allocate-then-release race: the child binds
   * the port itself and reports the address it actually got in its service
   * registration file (official `--service` mode, P4 Option B). The manager
   * reads that address back through `Service.discover()` — never a number it
   * picked before the spawn.
   */
  kernelAssignedPort: "0",
  /**
   * Bound for one pending stdout/stderr line retained in the bounded
   * diagnostic tail. A line longer than this is dropped rather than split,
   * so a secret printed inside it is never retained as a truncated fragment.
   */
  childOutputLineMaxBytes: 4_096,
  /** OpenCode V2 authenticated readiness endpoint. */
  readinessProbePath: "/api/info",
  /**
   * Budget for `opencode debug paths db`, the authoritative way to learn which
   * database the managed child will open before it is spawned. A timeout is a
   * refusal (G2), never a guess at a default path.
   */
  databasePathTimeoutMs: 5_000,
  /**
   * Budget for the `--version` preflight that `resolveAndValidateManagedBinary`
   * runs before anything is spawned.
   *
   * MEASURED: a warm `opencode --version` on the pinned binary answered in
   * 96-262 ms over five runs. The budget used to be a literal 2,000 ms, which
   * was enough locally and not enough on a loaded CI runner: a cold start of a
   * large signed executable (first-run AV scan, cold page cache) exceeded it,
   * and the timeout surfaced through the `/api/opencode/config` route as
   * `opencode.config_read_error` - a configuration failure that was really a
   * slow process launch. The bound is named here, documented with the
   * measurement, and confined to the preflight: it is not the readiness budget
   * (`startupTimeoutMs`) and not the database probe budget above.
   */
  versionProbeTimeoutMs: 10_000,
  /**
   * Budget for one `GET /api/config` read against the installed service.
   *
   * The read is loopback HTTP plus small local file reads, so a slower answer
   * means the service is not answering rather than that the document is large.
   * The bound is applied through the captured transport's signal, so a read
   * that outlives it is ABORTED rather than left pending behind a browser
   * request that has already gone away.
   */
  configReadTimeoutMs: 10_000,
  /**
   * Authoritative OpenCode version supported by TBAi.
   *
   * Approved compatibility policy (P5, R1): OpenCode 2.5.1 is the floor of the
   * sole supported runtime range. Releases below 2.5.1, prereleases, and
   * malformed versions are rejected. There is no upper version limit for
   * stable releases.
   */
  minimumVersion: "2.5.1",
  /**
   * Default HTTP Basic username expected by OpenCode V2.
   *
   * The managed password is server-generated (P4 Option B): in official
   * `--service` mode the server ignores `OPENCODE_PASSWORD` /
   * `OPENCODE_SERVER_PASSWORD` (measured against 2.5.1: env password → 401,
   * registration password → 200), generates its own password, and writes it
   * into its registration file. TBAi generates no credential and sends none
   * to the child; the endpoint password from `Service.discover()` is the
   * only managed credential, so client and server cannot disagree.
   */
  authUsername: "opencode",
  /** Obsolete external runtime URL; ignored for TBAi runtime selection. */
  serverUrlEnvVar: "OPENCODE_URL",
  /** Obsolete external runtime host; ignored for TBAi runtime selection. */
  serverHostEnvVar: "OPENCODE_HOST",
  /** Obsolete external runtime port; ignored for TBAi runtime selection. */
  serverPortEnvVar: "OPENCODE_PORT",
  /** Graceful shutdown window before SIGKILL. */
  shutdownTimeoutMs: 5_000,
  /**
   * Maximum registration size, applied by the metadata-only `lstat`
   * pre-check before official discovery (§2.4, P3). A record is hundreds of
   * bytes; 64 KiB refuses a non-record without rejecting legitimate
   * formatting. The official client reads the file itself; this bound
   * covers the file as observed before that read.
   */
  registrationFileMaxBytes: 65_536,
  /**
   * Budget for the registration gate read loop. The deadline starts before
   * `open` and is checked before each read, and each in-flight read is raced
   * against the remaining budget with the handle closed on expiry; `open`
   * and `fstat` themselves are not raced (a hung open/stat is bounded only by
   * the OS). Local file I/O against a record of a few hundred bytes; 2,000 ms
   * matches the official client's own probe timeout, so a slower gate read
   * would not yield an adoptable candidate anyway.
   */
  registrationReadTimeoutMs: 2_000,
  /** Directory under the state root that holds the registration record (§2.2). */
  registrationStateDirName: "opencode",
  /** Environment variable that relocates the state root (the client's own fallback). */
  registrationStateHomeEnvVar: "XDG_STATE_HOME",
  /** State root relative to the home directory when the variable is unset. */
  registrationFallbackStateSegments: [".local", "state"] as const,
  /**
   * Released channels share this filename, in the client's own `filename()`
   * selection (`latest`, `beta`, `next`). TBAi adds no beta-specific search.
   */
  registrationDefaultFilename: "service.json",
  /** Prefix for a channel that maps to its own file (`service-<channel>.json`). */
  registrationChannelFilenamePrefix: "service-",
  /** Timeout for managed capability/read probes against the managed service. */
  discoveryProbeTimeoutMs: 5_000,
  /**
   * Time between SIGTERM and the SIGKILL decision for a managed child stop.
   * Part of the shared stop completion's worst case (§1.9.3.2, §6.5).
   */
  opencodeChildStopGraceMs: 5_000,
  /**
   * Time allowed after SIGKILL before the per-child stop resolves
   * `{ok:false, reason:"termination_unconfirmed"}`. It bounds the wait and
   * explicitly does not claim the process is gone (§6.5).
   */
  opencodeChildStopKillMs: 5_000,
  /** Consecutive unexpected-exit restarts before giving up. */
  maxRestartAttempts: 3,
  /** Time a managed process must run continuously after readiness to reset the restart budget. */
  stabilityPeriodMs: 5_000,
  /** Max bytes of child stdout/stderr retained per stream for exit diagnostics. */
  diagnosticTailBytes: 4_096,
  /** Neutral working directory for the shared server process (never a user workspace). */
  serverHomeDir: path.join(DATA_DIR, "opencode-home"),
  /** User-facing error when the `opencode` binary cannot be found on PATH. */
  binaryMissingError:
    "OpenCode CLI not found. Set OPENCODE_BINARY to an OpenCode 2.5.1 executable or install `opencode` 2.5.1 on PATH, then reload.",
} as const;

export type OpenCodeConfig = {
  readonly binaryName: string;
  readonly binaryEnvVar: string;
  readonly proxyPathPrefix: string;
  readonly startupTimeoutMs: number;
  readonly readyPollMs: number;
  readonly managedBindHostname: string;
  readonly kernelAssignedPort: string;
  readonly childOutputLineMaxBytes: number;
  readonly readinessProbePath: string;
  readonly databasePathTimeoutMs: number;
  readonly versionProbeTimeoutMs: number;
  readonly configReadTimeoutMs: number;
  readonly minimumVersion: string;
  readonly authUsername: string;
  readonly serverUrlEnvVar: string;
  readonly serverHostEnvVar: string;
  readonly serverPortEnvVar: string;
  readonly shutdownTimeoutMs: number;
  readonly registrationFileMaxBytes: number;
  readonly registrationReadTimeoutMs: number;
  readonly registrationStateDirName: string;
  readonly registrationStateHomeEnvVar: string;
  readonly registrationFallbackStateSegments: readonly string[];
  readonly registrationDefaultFilename: string;
  readonly registrationChannelFilenamePrefix: string;
  readonly discoveryProbeTimeoutMs: number;
  readonly opencodeChildStopGraceMs: number;
  readonly opencodeChildStopKillMs: number;
  readonly maxRestartAttempts: number;
  readonly stabilityPeriodMs: number;
  readonly diagnosticTailBytes: number;
  readonly serverHomeDir: string;
  readonly binaryMissingError: string;
};
