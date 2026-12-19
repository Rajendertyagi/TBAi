/**
 * Bridge-pointer lifecycle against a real listener: the boot bind writes the
 * pointer with the LIVE port and shutdown deletes it.
 *
 * Runs in a child process because the shutdown spine closes the SQLite
 * singleton - the same reason the shutdown suites are excluded from the default
 * run. The child owns its own DATA_DIR, so nothing here touches a developer's
 * install, and the parent only asserts the child's report.
 */
import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO_ROOT } from "../../helpers/repo-root";

/** Absolute module URLs the child imports (its inline script has no aliases). */
const LISTENER_URL = pathToFileURL(path.join(REPO_ROOT, "src/services/server-listener.ts")).href;
const SERVER_URL = pathToFileURL(path.join(REPO_ROOT, "src/server.ts")).href;
const BRIDGE_URL = pathToFileURL(
  path.join(REPO_ROOT, "src/services/opencode/browserPluginProvisioning.ts"),
).href;

/** What the child observes around its own listener lifecycle. */
interface ChildReport {
  readonly livePort: number;
  readonly baseUrl: string;
  readonly tokenLength: number;
  readonly tokenIsHex: boolean;
  readonly pointerExistsAfterShutdown: boolean;
  readonly exitCode: number;
}

describe("bridge pointer lifecycle", () => {
  it("writes the live loopback port on boot and deletes the pointer on shutdown", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-bridge-pointer-"));
    try {
      const script = `
          const fs = await import("node:fs");
          const { initListenerFetch, bindBootPort } = await import(${JSON.stringify(LISTENER_URL)});
          const { shutdownServer } = await import(${JSON.stringify(SERVER_URL)});
          const { BRIDGE_POINTER_FILE } = await import(${JSON.stringify(BRIDGE_URL)});
          initListenerFetch(() => new Response("ok"));
          const bound = bindBootPort(0);
          const livePort = bound.server.port;
          const pointer = JSON.parse(fs.readFileSync(BRIDGE_POINTER_FILE, "utf8"));
          const result = await shutdownServer(bound.server, "bridge-pointer-test");
          console.log(JSON.stringify({
            livePort,
            baseUrl: pointer.baseUrl,
            tokenLength: typeof pointer.token === "string" ? pointer.token.length : 0,
            tokenIsHex: /^[0-9a-f]+$/.test(pointer.token ?? ""),
            pointerExistsAfterShutdown: fs.existsSync(BRIDGE_POINTER_FILE),
            exitCode: result.exitCode,
          }));
        `;
      const child = Bun.spawn([process.execPath, "-e", script], {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          DATA_DIR: dataDir,
          NODE_ENV: "test",
          TBAI_LOG_FILE: "off",
          TBAI_LOG_LEVEL: "error",
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      if (exitCode !== 0) {
        throw new Error(`bridge pointer child failed (${exitCode}): ${stderr}`);
      }
      const report = JSON.parse(stdout.trim().split("\n").at(-1) ?? "null") as ChildReport;
      expect(report.livePort).toBeGreaterThan(0);
      expect(report.baseUrl).toBe(`http://127.0.0.1:${report.livePort}`);
      expect(report.tokenLength).toBe(64);
      expect(report.tokenIsHex).toBe(true);
      expect(report.pointerExistsAfterShutdown).toBe(false);
      expect(report.exitCode).toBe(0);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }, 60_000);
});
