/**
 * Real managed browser session: one daemon per workspace scope, profile kept
 * after close, and no daemon left after shutdown.
 *
 * Skips itself when agent-browser or its Chrome is unavailable. Uses a
 * throwaway namespace and profile root so it never touches a real install's
 * browser state.
 */
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { WorkspaceRef } from "@/shared/workspaceRef.ts";
import { browserChildEnv, runBrowserCommand } from "@/services/browser.ts";
import { inspectBrowserInstall } from "@/services/browser/diagnostics.ts";
import {
  BrowserSessionManager,
  browserProfileDir,
  browserRuntimeConfigPath,
  browserSessionName,
} from "@/services/browser/sessionManager.ts";

const NAMESPACE = `tbai-browser-int-${process.pid}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-browser-int-"));
const SESSION_ENV = { ...process.env, AGENT_BROWSER_NAMESPACE: NAMESPACE };

const agentBrowserOnPath = Bun.which("agent-browser") !== null;
const chromeInstalled =
  agentBrowserOnPath &&
  (await inspectBrowserInstall({ doctorArgs: ["doctor", "--offline", "--quick", "--json"] }))
    .state === "ready";

let manager: BrowserSessionManager | null = null;

function newManager(): BrowserSessionManager {
  manager = new BrowserSessionManager({
    dataDir: DATA_DIR,
    env: SESSION_ENV,
    startReaper: false,
  });
  return manager;
}

afterEach(async () => {
  await manager?.shutdownAll();
  manager = null;
});

afterAll(() => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

describe.skipIf(!chromeInstalled)("real managed browser session", () => {
  it("opens a real daemon, keeps the profile after close, and reports no session", async () => {
    const managed = newManager();
    const ref: WorkspaceRef = { kind: "project", folderId: "integration-project" };

    const open = await managed.runCommand(ref, ["open", "about:blank"]);
    expect(open.exitCode, open.stderr).toBe(0);

    const url = await managed.runCommand(ref, ["get", "url"]);
    expect(url.exitCode, url.stderr).toBe(0);
    expect(url.stdout.trim()).toBe("about:blank");

    const profileDir = browserProfileDir(ref, DATA_DIR);
    expect(fs.statSync(profileDir).isDirectory()).toBe(true);
    expect(fs.statSync(browserRuntimeConfigPath(DATA_DIR)).isFile()).toBe(true);

    expect(await managed.closeSession(ref)).toBe(true);
    expect(managed.listSessions()).toEqual([]);
    // Closing the daemon never deletes logins: the profile stays.
    expect(fs.statSync(profileDir).isDirectory()).toBe(true);

    const listing = await runBrowserCommand(["session", "list"], {
      env: browserChildEnv(SESSION_ENV),
      timeoutMs: 60_000,
    });
    expect(listing.exitCode).toBe(0);
    expect(listing.stdout).not.toContain(browserSessionName(ref));
  }, 120_000);

  it("closes every managed daemon on shutdown", async () => {
    const managed = newManager();
    const ref: WorkspaceRef = { kind: "project", folderId: "integration-project-shutdown" };

    const open = await managed.runCommand(ref, ["open", "about:blank"]);
    expect(open.exitCode, open.stderr).toBe(0);
    expect(managed.listSessions()).toHaveLength(1);

    expect(await managed.shutdownAll()).toBe(1);
    expect(managed.listSessions()).toEqual([]);

    const listing = await runBrowserCommand(["session", "list"], {
      env: browserChildEnv(SESSION_ENV),
      timeoutMs: 60_000,
    });
    expect(listing.exitCode).toBe(0);
    expect(listing.stdout).not.toContain(browserSessionName(ref));
  }, 120_000);
});
