/**
 * A real managed OpenCode server, for tests that must exercise the genuine
 * process boundary rather than a stub of it.
 *
 * ## Why this exists
 *
 * Every existing test injected a FAKE_MANAGED_BINARY, so nothing ever asserted
 * that TBAi's spawn environment actually authenticates against a real OpenCode.
 * That is how the `OPENCODE_SERVER_PASSWORD` vs `OPENCODE_PASSWORD` mismatch
 * shipped: the whole suite was green, every fixture agreed with the production
 * constant, and the managed server still could not become ready against a real
 * build. Since P4 Option B the harness mirrors production exactly: spawn
 * `--service`, let the server generate its password, and discover the
 * endpoint from the registration file it writes.
 *
 * ## Gating
 *
 * These tests are SKIPPED unless all of the following hold:
 *  - `TBAI_OPENCODE_RUNTIME_TESTS=1` (opt-in, so `bun run test` never depends on
 *    a 194 MB binary being installed)
 *  - a resolvable `opencode` binary
 *  - a version inside the managed range
 *
 * So the default gate stays hermetic, and CI can turn runtime coverage on
 * wherever a real OpenCode exists.
 *
 * @see opencode-runtime-harness.test.ts for the assertions themselves.
 */

import { spawn, type Subprocess } from "bun";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { Service } from "@opencode/client/service";
import { OPENCODE_CONFIG, type OpenCodeConfig } from "../../src/config/opencode";
import {
  detectOpenCodeVersion,
  isSupportedOpenCodeVersion,
  OpenCodeBinaryMissingError,
  resolveManagedBinary,
} from "../../src/services/opencode/runtime";

/** Opt-in switch; absent means the real-server tests are skipped. */
const RUNTIME_ENV_FLAG = "TBAI_OPENCODE_RUNTIME_TESTS";

/** Why the runtime tests are unavailable, or `undefined` when they can run. */
export type RuntimeUnavailableReason = "not_opted_in" | "binary_missing" | "unsupported_version";

export interface RuntimeOpenCodeServer {
  readonly baseUrl: string;
  readonly port: number;
  readonly password: string;
  /** Auth headers for every subsequent request. */
  readonly headers: Record<string, string>;
  /** Fetch a server path, authenticated. Throws on a non-2xx response. */
  json<T = unknown>(pathname: string, init?: RequestInit): Promise<T>;
  /** Stop the child process. Safe to call more than once. */
  stop(): Promise<void>;
}

/** True when this run is allowed to talk to a real OpenCode process. */
export function runtimeTestsRequested(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[RUNTIME_ENV_FLAG] === "1";
}

/**
 * Report whether the real-server tests can run here, and why not when they
 * cannot. Callers use the reason as the skip message so an unavailable
 * environment is never mistaken for a passing test.
 */
export function runtimeUnavailableReason(
  env: Record<string, string | undefined> = process.env,
): RuntimeUnavailableReason | undefined {
  if (!runtimeTestsRequested(env)) return "not_opted_in";
  let binaryPath: string;
  try {
    binaryPath = resolveManagedBinary(OPENCODE_CONFIG).path;
  } catch (error) {
    if (error instanceof OpenCodeBinaryMissingError) return "binary_missing";
    throw error;
  }
  let version: string;
  try {
    version = detectOpenCodeVersion(binaryPath, OPENCODE_CONFIG);
  } catch {
    return "unsupported_version";
  }
  return isSupportedOpenCodeVersion(version, OPENCODE_CONFIG) ? undefined : "unsupported_version";
}

/** The auth header OpenCode accepts for a given (discovered) password. */
export function runtimeAuthHeaders(password: string): Record<string, string> {
  const credentials = Buffer.from(`${OPENCODE_CONFIG.authUsername}:${password}`).toString("base64");
  return { Authorization: `Basic ${credentials}` };
}

/**
 * Extra child environment for a test that needs a provider OpenCode can call.
 *
 * `OPENCODE_CONFIG_CONTENT` is OpenCode's own config channel, so a stub provider
 * declared this way is genuinely OPENCODE's provider: the turn still crosses real
 * authenticated HTTP through OpenCode's real session path. Nothing about the
 * auth or session boundary is bypassed - only the upstream model is replaced.
 * No credential is ever added here: in `--service` mode the server generates
 * its own password and the harness discovers it from the registration file,
 * exactly like production (P4 Option B).
 */
export function runtimeChildEnvExtras(extras: Record<string, string> = {}): Record<string, string> {
  return { ...extras };
}

/**
 * The directory tree one isolated runtime test owns.
 *
 * OpenCode resolves its global config as `OPENCODE_CONFIG_DIR`, else
 * `$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode` (confirmed against
 * OpenChamber's `shared.js:10-20`, which derives the same three constants from
 * the same precedence). Pinning only `OPENCODE_CONFIG_DIR` is therefore not
 * enough to keep a test off the developer's real config, because the home
 * fallback stays reachable - so both are set, plus an explicit config file.
 *
 * Furthermore, `XDG_DATA_HOME` is pinned so the database `opencode.db` is
 * created inside the disposable root rather than polluting the developer's
 * real database (`~/.local/share/opencode/opencode.db`).
 */
export interface RuntimeIsolation {
  /** Root of the tree; safe to delete when the test ends. */
  readonly root: string;
  /** `$XDG_CONFIG_HOME` - the isolated parent of the config directory. */
  readonly xdgConfigHome: string;
  /** The isolated `opencode` config directory. */
  readonly configDir: string;
  /** The isolated `opencode.json` a test may write. */
  readonly configFile: string;
  /** An isolated working directory, used as the child's `cwd`. */
  readonly homeDir: string;
  /** `$XDG_DATA_HOME` - the isolated parent of the data directory. */
  readonly xdgDataHome: string;
  /** The isolated `opencode` data directory holding `opencode.db`. */
  readonly dataDir: string;
  /** `$XDG_STATE_HOME` - isolated OpenCode/TBAI state root. */
  readonly xdgStateHome: string;
  /** `$XDG_CACHE_HOME` - isolated cache root. */
  readonly xdgCacheHome: string;
  /** TBAI app data dir (`DATA_DIR`). */
  readonly tbaiDataDir: string;
  /** TBAI conversation workspace root (`WORKSPACE_DIR`). */
  readonly workspaceDir: string;
  /** Explicit OpenCode database path (`OPENCODE_DB`). */
  readonly opencodeDbPath: string;
  /** Isolated temp dir (`TEMP`/`TMP`). */
  readonly tempDir: string;
  /** Isolated home/profile roots for Windows/user-scoped resolvers. */
  readonly userHomeDir: string;
  readonly appDataDir: string;
  readonly localAppDataDir: string;
}

/**
 * Creates an isolated directory tree for one runtime test.
 *
 * Every path is derived from a single root so a test can clean up with one
 * `rmSync`. Nothing outside the root is touched.
 *
 * The root comes from `os.tmpdir()`, which is the platform's own answer on every
 * OS this suite runs on and the same mechanism `tests/test-sandbox.ts` already
 * uses. It deliberately does NOT fall back to `process.cwd()`: a previous
 * version read `process.env.TEMP` and fell back to the working directory, so on
 * any runner without `TEMP` (Linux, and any Windows session that cleared it) a
 * test would silently write its config and scratch state into the repository
 * working tree. An isolation helper that can land inside the repo is worse than
 * one that fails loudly, and there is no legitimate reason to want the fallback.
 *
 * @param suffix Distinguishes concurrent tests' trees.
 * @returns The created directories; the caller creates any files it needs.
 */
export function createRuntimeIsolation(suffix = "runtime"): RuntimeIsolation {
  const root = path.join(os.tmpdir(), "tbai-opencode-runtime", suffix);
  const xdgConfigHome = path.join(root, "xdg-config");
  const configDir = path.join(xdgConfigHome, "opencode");
  const homeDir = path.join(root, "home");
  const xdgDataHome = path.join(root, "xdg-data");
  const dataDir = path.join(xdgDataHome, "opencode");
  const xdgStateHome = path.join(root, "xdg-state");
  const xdgCacheHome = path.join(root, "xdg-cache");
  const tbaiDataDir = path.join(root, "tbai-data");
  const workspaceDir = path.join(root, "workspace");
  const tempDir = path.join(root, "temp");
  const userHomeDir = path.join(root, "user-home");
  const appDataDir = path.join(root, "appdata-roaming");
  const localAppDataDir = path.join(root, "appdata-local");
  const opencodeDbPath = path.join(dataDir, "opencode.db");
  for (const dir of [
    configDir,
    homeDir,
    dataDir,
    xdgStateHome,
    xdgCacheHome,
    tbaiDataDir,
    workspaceDir,
    tempDir,
    userHomeDir,
    appDataDir,
    localAppDataDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return {
    root,
    xdgConfigHome,
    configDir,
    configFile: path.join(configDir, "opencode.json"),
    homeDir,
    xdgDataHome,
    dataDir,
    xdgStateHome,
    xdgCacheHome,
    tbaiDataDir,
    workspaceDir,
    opencodeDbPath,
    tempDir,
    userHomeDir,
    appDataDir,
    localAppDataDir,
  };
}

/** Writes an explicit OpenCode config file inside the isolated root. */
export function writeIsolatedOpenCodeConfig(
  isolation: RuntimeIsolation,
  config: Record<string, unknown> = {},
): string {
  fs.mkdirSync(path.dirname(isolation.configFile), { recursive: true });
  fs.writeFileSync(isolation.configFile, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  return isolation.configFile;
}

/** Environment variables that must not leak ambient OpenCode/TBAI routing into a drill. */
export const AMBIENT_OPENCODE_ENV_VARS = [
  "OPENCODE_CONFIG_CONTENT",
  "OPENCODE_URL",
  "OPENCODE_HOST",
  "OPENCODE_PORT",
  "OPENCODE_SERVER_PASSWORD",
  "OPENCODE_PASSWORD",
  "OPENCODE_DB",
  "OPENCODE_BINARY",
] as const;

/** Windows/process env keys preserved when building a sanitized drill environment. */
export const PRESERVED_PROCESS_ENV_KEYS = [
  "PATH",
  "Path",
  "SystemRoot",
  "WINDIR",
  "ComSpec",
  "PATHEXT",
  "SYSTEMDRIVE",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "OS",
] as const;

function isInsideRoot(root: string, target: string): boolean {
  const r = path.resolve(root);
  const t = path.resolve(target);
  return t === r || t.startsWith(r + path.sep);
}

/** Asserts every effective drill path resolves inside the unique temporary root. */
export function assertRuntimeIsolationPaths(isolation: RuntimeIsolation): void {
  const paths: Array<[string, string]> = [
    ["root", isolation.root],
    ["xdgConfigHome", isolation.xdgConfigHome],
    ["configDir", isolation.configDir],
    ["configFile", isolation.configFile],
    ["homeDir", isolation.homeDir],
    ["xdgDataHome", isolation.xdgDataHome],
    ["dataDir", isolation.dataDir],
    ["xdgStateHome", isolation.xdgStateHome],
    ["xdgCacheHome", isolation.xdgCacheHome],
    ["tbaiDataDir", isolation.tbaiDataDir],
    ["workspaceDir", isolation.workspaceDir],
    ["opencodeDbPath", isolation.opencodeDbPath],
    ["tempDir", isolation.tempDir],
    ["userHomeDir", isolation.userHomeDir],
    ["appDataDir", isolation.appDataDir],
    ["localAppDataDir", isolation.localAppDataDir],
  ];
  for (const [name, value] of paths) {
    if (!isInsideRoot(isolation.root, value)) {
      throw new Error(`Runtime isolation path ${name} escapes root: ${value}`);
    }
  }
}

/**
 * Builds a sanitized environment for starting an isolated TBAI/OpenCode drill.
 * Preserves only required Windows/process launch keys from the current env and
 * applies explicit drill-owned overrides. Ambient OpenCode routing/auth/storage
 * variables are cleared unless explicitly provided in overrides.
 */
export function buildIsolatedDrillEnv(
  isolation: RuntimeIsolation,
  overrides: Record<string, string | undefined> = {},
): Record<string, string> {
  assertRuntimeIsolationPaths(isolation);
  const env: Record<string, string> = {};
  for (const key of PRESERVED_PROCESS_ENV_KEYS) {
    const value = process.env[key];
    if (typeof value === "string" && value.length > 0) env[key] = value;
  }
  const base: Record<string, string> = {
    DATA_DIR: isolation.tbaiDataDir,
    WORKSPACE_DIR: isolation.workspaceDir,
    OPENCODE_DB: isolation.opencodeDbPath,
    XDG_DATA_HOME: isolation.xdgDataHome,
    XDG_CONFIG_HOME: isolation.xdgConfigHome,
    XDG_STATE_HOME: isolation.xdgStateHome,
    XDG_CACHE_HOME: isolation.xdgCacheHome,
    OPENCODE_CONFIG_DIR: isolation.configDir,
    OPENCODE_CONFIG: isolation.configFile,
    OPENCODE_CONFIG_PROJECT_DISABLE: "1",
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    HOME: isolation.userHomeDir,
    USERPROFILE: isolation.userHomeDir,
    APPDATA: isolation.appDataDir,
    LOCALAPPDATA: isolation.localAppDataDir,
    TEMP: isolation.tempDir,
    TMP: isolation.tempDir,
  };
  for (const [k, v] of Object.entries(base)) env[k] = v;
  for (const key of AMBIENT_OPENCODE_ENV_VARS) {
    if (!(key in overrides)) delete env[key];
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

/**
 * Child environment that isolates CONFIG and DATA while keeping cache.
 *
 * Pinned `XDG_DATA_HOME` isolates the SQLite database (`opencode.db`) completely
 * into disposable test storage.
 *
 * Project config is disabled twice on purpose: `OPENCODE_CONFIG_PROJECT_DISABLE`
 * is the documented switch, and `OPENCODE_DISABLE_PROJECT_CONFIG` covers builds
 * that only honour the older name. The child's `cwd` is an empty temp directory,
 * so a stray `opencode.json` in the repository cannot be discovered either way.
 *
 * The parent's `process.env` is never mutated - the result is returned and
 * passed to `spawn`, so concurrent tests cannot leak config into each other.
 *
 * @param isolation The tree from {@link createRuntimeIsolation}.
 * @returns Environment overrides to merge over the inherited environment.
 */
export function isolatedChildEnv(isolation: RuntimeIsolation): Record<string, string> {
  return {
    XDG_CONFIG_HOME: isolation.xdgConfigHome,
    OPENCODE_CONFIG_DIR: isolation.configDir,
    OPENCODE_CONFIG: isolation.configFile,
    OPENCODE_CONFIG_PROJECT_DISABLE: "1",
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    XDG_DATA_HOME: isolation.xdgDataHome,
    // The `--service` server writes its registration file under the state
    // home; pinning it keeps the harness on the isolated profile file,
    // exactly like production's managed profile (P4 Option B).
    XDG_STATE_HOME: isolation.xdgStateHome,
  };
}

/**
 * Resolves the database the binary would use with the developer's normal
 * environment (no test overrides). This is the production database the guard
 * exists to protect, and asking the binary is the only reliable way to find
 * it: a global `XDG_DATA_HOME` relocates it, so platform-specific guesses
 * (`~/.local/share`, `%LOCALAPPDATA%`) miss it. Returns null when the binary
 * cannot answer, in which case the hardcoded candidates below still apply.
 */
function resolveProductionDatabase(binary: string): string | null {
  try {
    const probe = Bun.spawnSync([binary, "debug", "paths", "db"], { env: process.env });
    return probe.stdout.toString().trim() || null;
  } catch {
    return null;
  }
}

/**
 * Automated guard that ensures a test server process NEVER resolves its database
 * to the developer's personal OpenCode database.
 */
export function assertTestDatabaseIsolation(
  binary: string,
  env: Record<string, string | undefined>,
): void {
  const prodDb = path.join(os.homedir(), ".local", "share", "opencode", "opencode.db");
  const localAppDb = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, "opencode", "opencode.db")
    : null;
  const preflight = Bun.spawnSync([binary, "debug", "paths", "db"], {
    env: { ...process.env, ...env },
  });
  const resolvedDb = preflight.stdout.toString().trim();
  if (!resolvedDb) {
    throw new Error("Failed to determine effective OpenCode database location for runtime test");
  }
  const productionDb = resolveProductionDatabase(binary);
  const productionCandidates = [productionDb, prodDb, localAppDb].filter(
    (candidate): candidate is string => Boolean(candidate),
  );
  if (
    productionCandidates.some((candidate) => path.resolve(resolvedDb) === path.resolve(candidate))
  ) {
    throw new Error(
      `FATAL TEST GUARD: OpenCode runtime test attempted to run against production database: "${resolvedDb}". ` +
        "Test isolation violated! XDG_DATA_HOME must be set to a temporary path.",
    );
  }
}

/**
 * Spawn a real `opencode serve`, wait for its readiness probe, and return a
 * handle for authenticated requests.
 *
 * @param config Overridable so a test gets an isolated home directory.
 * @param extras Extra child environment, applied AFTER the auth vars.
 * @param options.requireAuthenticated When false, readiness only requires the
 *   server to be LISTENING, so a test can assert that a credential is rejected.
 *   Defaults to true, which is the production contract.
 * @returns The running server, or throws when it never becomes ready.
 * @throws Error when the server does not answer its readiness probe in time.
 */
export async function startRuntimeOpenCodeServer(
  config: OpenCodeConfig = OPENCODE_CONFIG,
  extras: Record<string, string> = {},
  options: {
    requireAuthenticated?: boolean;
    /** Isolated tree; also becomes the child's `cwd` so no project config is found. */
    isolation?: RuntimeIsolation;
  } = {},
): Promise<RuntimeOpenCodeServer> {
  const binary = resolveManagedBinary(config).path;
  const version = detectOpenCodeVersion(binary, config);
  if (!isSupportedOpenCodeVersion(version, config)) {
    throw new Error(`Unsupported OpenCode version for runtime tests: ${version}`);
  }

  const isolation =
    options.isolation ?? createRuntimeIsolation(`ephemeral-${Date.now()}-${Math.random()}`);
  const workingDirectory = isolation.homeDir;
  fs.mkdirSync(workingDirectory, { recursive: true });

  const childEnv = {
    ...process.env,
    ...isolatedChildEnv(isolation),
    ...runtimeChildEnvExtras(extras),
  };

  // Automated guard: verify database isolation BEFORE spawning the server
  assertTestDatabaseIsolation(binary, childEnv);

  // Mirror production (P4 Option B): official `--service` mode, kernel-
  // assigned loopback port, server-generated password discovered from the
  // registration file it writes into the isolated state home. Loopback is
  // explicit here too: a test server must never be reachable from another
  // interface, and this mirrors `buildOpenCodeServeArgs`.
  const child = spawn([binary, "serve", "--service", "--port", "0", "--hostname", "127.0.0.1"], {
    cwd: workingDirectory,
    stdout: "pipe",
    stderr: "pipe",
    env: childEnv,
    detached: process.platform !== "win32",
  });

  // Drain both pipes so a verbose server can never block on a full buffer and
  // wedge the child mid-test.
  void drain(child.stdout as ReadableStream<Uint8Array>);
  void drain(child.stderr as ReadableStream<Uint8Array>);

  const registrationFile = path.join(
    isolation.xdgStateHome,
    OPENCODE_CONFIG.registrationStateDirName,
    OPENCODE_CONFIG.registrationDefaultFilename,
  );
  const discovered = await waitForRuntimeDiscovery(registrationFile, config, child);
  const password = discovered.password;
  const baseUrl = discovered.baseUrl;
  const port = Number(new URL(baseUrl).port);
  const headers = runtimeAuthHeaders(password);
  await waitForRuntimeReady({
    baseUrl,
    headers,
    config,
    child,
    requireAuthenticated: options.requireAuthenticated ?? true,
  });

  let stopped = false;
  return {
    baseUrl,
    port,
    password,
    headers,
    async json<T>(pathname: string, init: RequestInit = {}): Promise<T> {
      const res = await fetch(`${baseUrl}${pathname}`, {
        ...init,
        headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`OpenCode ${pathname} -> ${res.status}: ${text.slice(0, 200)}`);
      }
      return (text ? JSON.parse(text) : undefined) as T;
    },
    async stop(): Promise<void> {
      if (stopped) return;
      stopped = true;
      try {
        child.kill();
      } catch {
        /* already gone */
      }
      await child.exited.catch(() => undefined);
    },
  };
}

/**
 * Polls official `Service.discover()` until the spawned `--service` server's
 * registration yields an endpoint, mirroring production discovery. Fails
 * loudly on child exit or timeout.
 */
async function waitForRuntimeDiscovery(
  file: string,
  config: OpenCodeConfig,
  child: Subprocess,
): Promise<{ baseUrl: string; password: string }> {
  const deadline = Date.now() + config.startupTimeoutMs;
  for (;;) {
    if (child.exitCode !== null) {
      throw new Error(`OpenCode exited early with code ${child.exitCode}`);
    }
    const endpoint = await Service.discover({
      file,
      version: (candidate) => isSupportedOpenCodeVersion(candidate, config),
    });
    const password = endpoint?.auth?.password;
    if (endpoint !== undefined && password !== undefined && password.trim() !== "") {
      return { baseUrl: endpoint.url, password };
    }
    if (Date.now() >= deadline) {
      throw new Error("OpenCode service endpoint was not discovered in time");
    }
    await Bun.sleep(config.readyPollMs);
  }
}

/** Bounded readiness wait, mirroring `waitForHttpReady`. Fails loudly. */
async function waitForRuntimeReady(input: {
  baseUrl: string;
  headers: Record<string, string>;
  config: OpenCodeConfig;
  child: Subprocess;
  requireAuthenticated: boolean;
}): Promise<void> {
  const deadline = Date.now() + input.config.startupTimeoutMs;
  let lastStatus = "no-probe";
  while (Date.now() < deadline) {
    if (input.child.exitCode !== null) {
      throw new Error(`OpenCode exited early with code ${input.child.exitCode}`);
    }
    try {
      const res = await fetch(`${input.baseUrl}${input.config.readinessProbePath}`, {
        headers: input.headers,
        signal: AbortSignal.timeout(2000),
      });
      lastStatus = String(res.status);
      // A negative test spawns the server with a deliberately wrong credential,
      // so it asks for LISTENING rather than AUTHENTICATED and asserts the 401
      // itself. Production readiness always requires the authenticated path.
      if (!input.requireAuthenticated && res.status === 401) return;
      // 401 here is the exact failure this harness exists to catch, so it is
      // reported with the credential context rather than as a bare timeout.
      if (res.status === 401) {
        throw new Error(
          "OpenCode returned 401 to its own readiness probe: the discovered credential was not accepted.",
        );
      }
      if (res.ok) return;
    } catch (error) {
      if (error instanceof Error && error.message.includes("401")) throw error;
    }
    await Bun.sleep(input.config.readyPollMs);
  }
  throw new Error(`OpenCode never became ready (last status ${lastStatus})`);
}

/** Bind :0 to learn a free loopback port, then release it. Test-only. */
export function allocateTestLoopbackPort(): number {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
  const port = server.port;
  server.stop(true);
  if (!port) throw new Error("Failed to allocate a loopback port for the test");
  return port;
}

/**
 * Consume a stream so the child never blocks writing to it.
 *
 * Uses the reader API rather than `for await`. Async iteration on a
 * `ReadableStream` needs the `DOM.AsyncIterable` lib, which the test tsconfigs do
 * not enable; the reader is the portable spelling and needs no compiler
 * relaxation.
 */
async function drain(stream: ReadableStream<Uint8Array>): Promise<void> {
  const reader = stream.getReader();
  for (;;) {
    const { done } = await reader.read();
    if (done) return;
  }
}
