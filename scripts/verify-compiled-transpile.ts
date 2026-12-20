/**
 * P4b durable proof: the COMPILED backend can transpile a TSX artifact.
 *
 * ## Why this exists
 *
 * The transpile service leans on `Bun.build()` and `Bun.Transpiler.scan()`. Those
 * APIs work when the code runs from source, but a `bun build --compile` binary
 * resolves modules from Bun's virtual filesystem - and a bundler that is only
 * reached through dead-looking code can be dropped from the executable. The
 * manual check ("run the exe, POST an artifact") proved it once, by hand; this
 * script makes that proof repeatable: build the real binary, start it with a
 * disposable data directory on a free loopback port, wait for `/api/health`,
 * and POST one TSX artifact to `/api/workbench/artifacts/transpile`.
 *
 * A pass requires ALL of:
 *
 *  - HTTP 200 from the transpile route;
 *  - a non-empty compiled module that imports `react/jsx-runtime` (the
 *    automatic JSX runtime, externalized to the preview import map);
 *  - `App` in the scanner's export metadata;
 *  - a NEGATIVE control: invalid TSX is refused with 400 and a structured
 *    `syntax` error. Without it, a route that answered 200 to everything would
 *    pass the checks above.
 *
 * The server tree is stopped and the temp data directory removed on every
 * path; a failure prints the server log tail.
 *
 * Usage:
 *   bun scripts/verify-compiled-transpile.ts
 *   TBAI_SERVER_BINARY=dist/tbai-server-aot.exe bun scripts/verify-compiled-transpile.ts
 *
 * `TBAI_SERVER_BINARY` tests an already-built executable (resolved against the
 * cwd) instead of rebuilding `dist/tbai-server`; the default is unchanged.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { allocateFreePort, errorMessage, sleep, stopProcessTree } from "./lib/process";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_ENTRY = path.join(REPO_ROOT, "src", "index.ts");
/** Same output `bun run build:backend` produces; Bun appends `.exe` on Windows. */
const SERVER_OUTFILE = path.join(REPO_ROOT, "dist", "tbai-server");
/**
 * The binary under test. `TBAI_SERVER_BINARY` points the smoke at an
 * already-built executable (for example an AOT variant) and skips the build;
 * without it the script builds and tests the standard `dist/tbai-server`.
 */
const SERVER_BINARY = process.env.TBAI_SERVER_BINARY
  ? path.resolve(process.env.TBAI_SERVER_BINARY)
  : process.platform === "win32"
    ? `${SERVER_OUTFILE}.exe`
    : SERVER_OUTFILE;

const BUILD_TIMEOUT_MS = 10 * 60 * 1000;
const READY_TIMEOUT_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
const POLL_MS = 250;
/** Log tail kept for a failure report (characters). */
const LOG_TAIL_CHARS = 4_000;

/** The artifact the smoke request sends: JSX plus an import-map import. */
const ARTIFACT_SOURCE = `import { useState } from "react";

export function App() {
  const [count] = useState(1);
  return <div className="p-2">{count}</div>;
}
`;

/** Deliberately unparseable TSX for the negative control. */
const INVALID_SOURCE = "export const App = () => <div>{</div>;";

function log(message: string): void {
  console.log(`[compiled-transpile] ${message}`);
}

/** Build the backend exactly as `bun run build:backend`. */
function buildBackend(): void {
  fs.mkdirSync(path.dirname(SERVER_OUTFILE), { recursive: true });
  const build = spawnSync(
    process.execPath,
    ["build", SERVER_ENTRY, "--compile", "--outfile", SERVER_OUTFILE],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: BUILD_TIMEOUT_MS },
  );
  if (build.status !== 0) {
    throw new Error(
      `bun build --compile failed (exit ${build.status ?? "null"}${build.signal ? `, signal ${build.signal}` : ""}): ${(build.stderr ?? "").trim()}`,
    );
  }
  if (!fs.existsSync(SERVER_BINARY)) {
    throw new Error(`the build produced no binary at ${SERVER_BINARY}`);
  }
}

/** Start the compiled server on `port` with a disposable data directory. */
function startServer(port: number, dataDir: string): ChildProcess {
  for (const dir of ["workspace", "xdg-config", "xdg-data", "xdg-cache", "xdg-state"]) {
    fs.mkdirSync(path.join(dataDir, dir), { recursive: true });
  }
  return spawn(SERVER_BINARY, [], {
    cwd: REPO_ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      WORKSPACE_DIR: path.join(dataDir, "workspace"),
      NODE_ENV: "production",
      XDG_CONFIG_HOME: path.join(dataDir, "xdg-config"),
      XDG_DATA_HOME: path.join(dataDir, "xdg-data"),
      XDG_CACHE_HOME: path.join(dataDir, "xdg-cache"),
      XDG_STATE_HOME: path.join(dataDir, "xdg-state"),
    },
  });
}

/** Wait until the compiled server answers `/api/health`, or explain why not. */
async function waitForHealth(origin: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  const exited: { code: number | null } = { code: null };
  child.once("exit", (code) => {
    exited.code = code;
  });
  for (;;) {
    if (exited.code !== null) {
      throw new Error(`the server exited with ${exited.code} before becoming ready`);
    }
    try {
      const response = await fetch(`${origin}/api/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) {
      throw new Error(`the server did not answer /api/health within ${READY_TIMEOUT_MS} ms`);
    }
    await sleep(POLL_MS);
  }
}

/** POST one artifact source; the body is returned even on a failure status. */
async function postArtifact(
  origin: string,
  code: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${origin}/api/workbench/artifacts/transpile`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, language: "tsx" }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const payload: unknown = await response.json().catch(() => null);
  const body =
    payload !== null && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  return { status: response.status, body };
}

/** Assert the real binary compiled TSX and refused invalid TSX. */
async function verifyTranspile(origin: string): Promise<string> {
  const compiled = await postArtifact(origin, ARTIFACT_SOURCE);
  if (compiled.status !== 200) {
    throw new Error(
      `transpile answered ${compiled.status}: ${JSON.stringify(compiled.body).slice(0, 1_000)}`,
    );
  }
  const moduleCode = compiled.body.code;
  if (typeof moduleCode !== "string" || moduleCode.length === 0) {
    throw new Error("the transpile response carried no compiled module");
  }
  if (!moduleCode.includes('from "react/jsx-runtime"')) {
    throw new Error(
      `the compiled module does not import react/jsx-runtime: ${moduleCode.slice(0, 500)}`,
    );
  }
  const exportsList = Array.isArray(compiled.body.exports) ? compiled.body.exports : [];
  if (!exportsList.includes("App")) {
    throw new Error(`the compiled module did not export App: ${JSON.stringify(exportsList)}`);
  }

  const broken = await postArtifact(origin, INVALID_SOURCE);
  if (broken.status !== 400 || broken.body.kind !== "syntax") {
    throw new Error(
      `invalid TSX was not refused with a structured syntax error: ${broken.status} ${JSON.stringify(broken.body).slice(0, 500)}`,
    );
  }
  return `${compiled.status} with ${moduleCode.length} chars of ESM (react/jsx-runtime external, exports ${JSON.stringify(exportsList)}); invalid TSX refused ${broken.status}/${String(broken.body.kind)}`;
}

async function main(): Promise<number> {
  const port = await allocateFreePort();
  const origin = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-compiled-transpile-"));
  let child: ChildProcess | null = null;
  try {
    if (process.env.TBAI_SERVER_BINARY) {
      log(`using prebuilt ${path.relative(REPO_ROOT, SERVER_BINARY)} (TBAI_SERVER_BINARY)`);
    } else {
      log(`building ${path.relative(REPO_ROOT, SERVER_BINARY)}`);
      buildBackend();
    }

    child = startServer(port, dataDir);
    const serverLog: string[] = [];
    child.stdout?.on("data", (chunk: Buffer) => serverLog.push(chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => serverLog.push(chunk.toString()));

    try {
      await waitForHealth(origin, child);
      log(`server ready at ${origin} (temp DATA_DIR ${dataDir})`);
      log(`PASS: ${await verifyTranspile(origin)}`);
      return 0;
    } catch (error) {
      const tail = serverLog.join("").trim().slice(-LOG_TAIL_CHARS);
      if (tail.length > 0) console.error(`[compiled-transpile] server log tail:\n${tail}`);
      throw error;
    }
  } catch (error) {
    console.error(`[compiled-transpile] FAIL ${errorMessage(error)}`);
    return 1;
  } finally {
    if (child?.pid !== undefined) {
      const stopped = stopProcessTree(child.pid);
      if (!stopped.confirmed) {
        console.error(
          `[compiled-transpile] the server tree did not stop: survivors ${stopped.survivors.join(", ") || "none"}; errors ${stopped.errors.join("; ") || "none"}`,
        );
      }
    }
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch (error) {
      // A locked file must not turn a passing proof into a failure, but it is
      // not silent either: the temp directory is named.
      console.error(`[compiled-transpile] could not remove ${dataDir}: ${errorMessage(error)}`);
    }
  }
}

process.exit(await main());
