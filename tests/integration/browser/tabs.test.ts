/**
 * Real native tab operations against one managed Agent Browser session.
 *
 * Skips itself when agent-browser or its Chrome is unavailable. Uses a
 * throwaway namespace and profile root so it never touches a real install's
 * browser state. The point is identity: operations cross the service as
 * `targetId`, while the ephemeral `t<N>` selector is re-derived from the live
 * list on every command.
 */
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { WorkspaceRef } from "@/shared/workspaceRef.ts";
import { inspectBrowserInstall } from "@/services/browser/diagnostics.ts";
import { BrowserSessionManager } from "@/services/browser/sessionManager.ts";
import { BrowserTabService } from "@/services/browser/tabs.ts";

const NAMESPACE = `tbai-browser-tabs-int-${process.pid}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-browser-tabs-int-"));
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

describe.skipIf(!chromeInstalled)("real managed browser tabs", () => {
  it("lists, opens, selects and closes tabs, ending the session with the last tab", async () => {
    const managed = newManager();
    const tabs = new BrowserTabService({ manager: managed });
    const ref: WorkspaceRef = { kind: "project", folderId: "integration-tabs" };

    const open = await managed.runCommand(ref, ["open", "about:blank"]);
    expect(open.exitCode, open.stderr).toBe(0);

    const initial = await tabs.listTabs(ref);
    expect(initial).toHaveLength(1);
    // The stable CDP target id, not the ephemeral t<N>.
    expect(initial[0].targetId).toMatch(/^[0-9a-f]{32}$/i);
    expect(initial[0].tabId).toMatch(/^t\d+$/);

    const opened = await tabs.newTab(ref);
    expect(opened).toHaveLength(2);

    const selected = await tabs.selectTab(ref, initial[0].targetId);
    expect(selected.find((tab) => tab.targetId === initial[0].targetId)?.active).toBe(true);

    const firstClose = await tabs.closeTab(ref, initial[0].targetId);
    expect(firstClose.sessionClosed).toBe(false);
    expect(firstClose.tabs).toHaveLength(1);

    // The CLI refuses to close the final tab; the session close is the end.
    const lastClose = await tabs.closeTab(ref, firstClose.tabs[0].targetId);
    expect(lastClose).toEqual({ tabs: [], sessionClosed: true });
    expect(managed.listSessions()).toEqual([]);
  }, 180_000);
});
