/**
 * The internal OpenCode browser bridge route
 * (`POST /api/internal/opencode-browser`).
 *
 * Proven here:
 * - authentication is the bridge pointer's per-launch bearer token, required
 *   even from loopback: missing, malformed, wrong (equal-length) and wrong
 *   (different-length) tokens are all 401 and never throw;
 * - a request addressed through a non-loopback authority is 403;
 * - an unknown (owner, session) pair is a stable 403 and never touches a
 *   browser session - no global/default fallback;
 * - a registered pair resolves to its conversation's scope, and each tool
 *   dispatches through the exact Direct-tool path: `newTab` with owner
 *   `agent` for open, `runCommandForConversation` for reads (content-boundary
 *   markers preserved, screenshot ids opaque), `resolveAgentTarget` +
 *   `runAgentAction` for actions (a stale action is dropped, not retargeted);
 * - two conversations in different projects stay isolated (each command runs
 *   in its own scope's managed session).
 *
 * The CLI is a stateful fake, so nothing here launches a browser. Isolation:
 * `tests/setup.ts` redirects DATA_DIR and WORKSPACE_DIR to a per-file sandbox,
 * and the bridge pointer is written into that sandbox.
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Hono } from "hono";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createOpenCodeBridgeApp } from "@/routes/opencodeBridge.ts";
import type { BrowserCommandInvocation, BrowserCommandResult } from "@/services/browser.ts";
import { BROWSER_REDACTED_VALUE } from "@/services/browser/redaction.ts";
import { BrowserSessionManager, browserSessionName } from "@/services/browser/sessionManager.ts";
import { BrowserTabService } from "@/services/browser/tabs.ts";
import { folderService } from "@/services/folders.ts";
import { conversationService } from "@/services/storage";
import {
  BRIDGE_POINTER_FILE,
  createBridgePointerWriter,
  type BrowserBridgePointer,
} from "@/services/opencode/browserPluginProvisioning.ts";
import { conversationInput } from "../../helpers/conversation-fixtures";

const BRIDGE_PATH = "/api/internal/opencode-browser";
const OK: BrowserCommandResult = { exitCode: 0, stdout: "", stderr: "" };

interface FakeTab {
  tabId: string;
  targetId: string;
  active: boolean;
  url: string;
  title: string;
}

interface FakeBrowser {
  calls: Array<{ args: string[]; invocation: BrowserCommandInvocation }>;
  tabs: FakeTab[];
  next: number;
  /** Printed by the screenshot command (a real PNG the store can register). */
  screenshotPath: string;
}

let sandbox: string;
let manager: BrowserSessionManager;
let tabs: BrowserTabService;
let app: Hono;
let fake: FakeBrowser;
let pointer: BrowserBridgePointer;
const createdDirs: string[] = [];

/** `tab list --json` payload as the real CLI emits it. */
function listPayload(tabs: FakeTab[]): string {
  return JSON.stringify({
    success: true,
    data: {
      lifecycle: { launched: true },
      tabs: tabs.map((tab) => ({
        keep: "throttled",
        label: null,
        type: "page",
        ...tab,
      })),
    },
    error: null,
  });
}

/** Stateful fake CLI: tab operations reconcile against one live list. */
function respond(args: string[]): BrowserCommandResult {
  const cmd = args.slice(2);
  if (cmd[0] === "tab" && cmd[1] === "list") return { ...OK, stdout: listPayload(fake.tabs) };
  if (cmd[0] === "tab" && cmd[1] === "new") {
    fake.next += 1;
    fake.tabs = [
      ...fake.tabs,
      {
        tabId: `t${fake.next}`,
        targetId: `target-${fake.next}`,
        active: false,
        url: cmd.find((arg) => arg.startsWith("http")) ?? "",
        title: "",
      },
    ];
    return OK;
  }
  if (cmd[0] === "tab" && cmd[1] === "close") {
    fake.tabs = fake.tabs.filter((tab) => tab.tabId !== cmd[2]);
    return OK;
  }
  if (cmd[0] === "tab") {
    const selected = fake.tabs.find((tab) => tab.tabId === cmd[1]);
    for (const tab of fake.tabs) tab.active = tab.targetId === selected?.targetId;
    return OK;
  }
  if (cmd[0] === "session" && cmd[1] === "info") {
    return { ...OK, stdout: JSON.stringify({ success: true, data: { active: true } }) };
  }
  if (cmd[0] === "screenshot") return { ...OK, stdout: `${fake.screenshotPath}\n` };
  if (cmd[0] === "snapshot" || cmd[0] === "get" || cmd[0] === "extract") {
    return { ...OK, stdout: "page text" };
  }
  return OK; // open/click/fill/press/act/close
}

/** POST the bridge with optional header overrides. */
function bridgePost(body: unknown, headers: Record<string, string> = {}) {
  return app.request(`http://127.0.0.1${BRIDGE_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

/** Bearer-authenticated bridge call. */
function authenticated(body: unknown, headers: Record<string, string> = {}) {
  return bridgePost(body, { Authorization: `Bearer ${pointer.token}`, ...headers });
}

function newProjectDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-bridge-proj-"));
  createdDirs.push(dir);
  return dir;
}

/** A project-scoped OpenCode conversation bound to one session id. */
async function projectConversation(sessionId: string, owner = "local") {
  const root = newProjectDir();
  const folder = await folderService.openFolder({ path: root });
  const conversation = await conversationService.create(
    conversationInput({
      title: `OpenCode chat ${sessionId}`,
      engine: "opencode",
      workspaceMode: "project",
      workspaceFolderId: folder.id,
      opencodeSessionId: sessionId,
      opencodeServiceOwner: owner,
    }),
  );
  return { conversation, folder, ref: { kind: "project" as const, folderId: folder.id } };
}

/** The request body for one bridge tool call. */
function bridgeBody(
  sessionID: string,
  tool: "browser" | "browser_action",
  input: Record<string, unknown>,
  serviceOwner = "local",
) {
  return { serviceOwner, sessionID, tool, input };
}

beforeEach(() => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-bridge-data-"));
  // A real PNG signature is all the media store checks before registering.
  const screenshotPath = path.join(sandbox, "shot.png");
  fs.writeFileSync(
    screenshotPath,
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]),
  );
  fake = {
    calls: [],
    tabs: [
      {
        tabId: "t1",
        targetId: "0123456789abcdef0123456789abcdef",
        active: true,
        url: "https://example.com/",
        title: "Example",
      },
    ],
    next: 1,
    screenshotPath,
  };
  manager = new BrowserSessionManager({
    dataDir: sandbox,
    startReaper: false,
    now: () => 0,
    runCli: async (args, invocation) => {
      fake.calls.push({ args, invocation });
      return respond(args);
    },
  });
  tabs = new BrowserTabService({ manager });
  // The pointer is the production one, inside this file's DATA_DIR sandbox.
  pointer = createBridgePointerWriter().write(4321);
  app = new Hono();
  app.route(BRIDGE_PATH, createOpenCodeBridgeApp({ sessions: manager, tabs }));
});

afterEach(async () => {
  await manager.shutdownAll();
  fs.rmSync(sandbox, { recursive: true, force: true });
  fs.rmSync(BRIDGE_POINTER_FILE, { force: true });
  for (const dir of createdDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const { threads } = await conversationService.list();
  for (const row of threads) await conversationService.delete(row.id);
  for (const folder of await folderService.listAll()) await folderService.remove(folder.id);
});

describe("bridge authentication", () => {
  it("requires the pointer token even from loopback", async () => {
    const { conversation } = await projectConversation("ses_auth");
    const body = bridgeBody(conversation.opencodeSessionId ?? "", "browser", {
      action: "snapshot",
    });

    const res = await bridgePost(body, { host: "127.0.0.1:4321" });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
    expect(fake.calls).toHaveLength(0);
  });

  it("refuses a missing, malformed or wrong token without throwing on length mismatch", async () => {
    const { conversation } = await projectConversation("ses_token");
    const body = bridgeBody(conversation.opencodeSessionId ?? "", "browser", {
      action: "snapshot",
    });

    const cases: Array<string | null> = [
      null,
      "Basic abc",
      "Bearer",
      "Bearer ",
      "Bearer a b",
      `Bearer ${"0".repeat(pointer.token.length)}`, // same length, wrong bytes
      "Bearer short", // different length: must answer 401, not throw
      `Bearer ${pointer.token}extra`, // longer than the pointer token
    ];
    for (const authorization of cases) {
      const headers: Record<string, string> = authorization ? { Authorization: authorization } : {};
      const res = await bridgePost(body, headers);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthorized" });
    }
    expect(fake.calls).toHaveLength(0);
  });

  it("reports an unavailable bridge when the pointer is missing or unreadable", async () => {
    const { conversation } = await projectConversation("ses_pointer");
    const body = bridgeBody(conversation.opencodeSessionId ?? "", "browser", {
      action: "snapshot",
    });

    fs.rmSync(BRIDGE_POINTER_FILE, { force: true });
    const missing = await authenticated(body);
    expect(missing.status).toBe(503);
    expect(await missing.json()).toEqual({ error: "bridge_unavailable" });

    fs.writeFileSync(BRIDGE_POINTER_FILE, "{not json");
    const unreadable = await authenticated(body);
    expect(unreadable.status).toBe(503);

    fs.writeFileSync(
      BRIDGE_POINTER_FILE,
      JSON.stringify({ version: 99, baseUrl: "http://127.0.0.1:4321", token: pointer.token }),
    );
    const unsupported = await authenticated(body);
    expect(unsupported.status).toBe(503);
    expect(fake.calls).toHaveLength(0);
  });
});

describe("bridge caller locality", () => {
  it("refuses a request addressed through a non-loopback authority", async () => {
    const { conversation } = await projectConversation("ses_lan");
    const body = bridgeBody(conversation.opencodeSessionId ?? "", "browser", {
      action: "snapshot",
    });

    const lan = await authenticated(body, { host: "192.168.1.5:4321" });
    expect(lan.status).toBe(403);
    expect(await lan.json()).toEqual({ error: "non_loopback" });

    const evilOrigin = await authenticated(body, { origin: "https://evil.example" });
    expect(evilOrigin.status).toBe(403);

    // ...while loopback (with the same token) is served.
    const loopback = await authenticated(body, { host: "127.0.0.1:4321" });
    expect(loopback.status).toBe(200);
  });
});

describe("bridge session resolution", () => {
  it("refuses an unknown (owner, session) pair and never falls back to a session", async () => {
    await projectConversation("ses_known");

    const unknown = await authenticated(
      bridgeBody("ses_unknown", "browser", { action: "snapshot" }),
    );
    expect(unknown.status).toBe(403);
    expect(await unknown.json()).toEqual({ error: "session_unmapped" });

    // The session id exists, but under a different service owner: the PAIR is
    // the identity, so this is unmapped too.
    const wrongOwner = await authenticated(
      bridgeBody("ses_known", "browser", { action: "snapshot" }, "remote:https://other.example"),
    );
    expect(wrongOwner.status).toBe(403);
    expect(await wrongOwner.json()).toEqual({ error: "session_unmapped" });

    expect(fake.calls).toHaveLength(0);
    expect(manager.listSessions()).toEqual([]);
  });

  it("validates the request body strictly before resolving anything", async () => {
    const { conversation } = await projectConversation("ses_body");
    const sessionID = conversation.opencodeSessionId ?? "";

    const badBodies = [
      {},
      { sessionID, tool: "browser", input: { action: "snapshot" } }, // no owner
      { serviceOwner: "local", tool: "browser", input: { action: "snapshot" } }, // no session
      { serviceOwner: "local", sessionID: "", tool: "browser", input: { action: "snapshot" } },
      { serviceOwner: "local", sessionID, tool: "browser", input: { action: "nope" } },
      { serviceOwner: "local", sessionID, tool: "browser", input: { action: "extract" } }, // no prompt
      { serviceOwner: "local", sessionID, tool: "browser_action", input: { action: "click" } },
      { serviceOwner: "local", sessionID, tool: "other", input: {} },
      // Strict: an unknown key never widens the request.
      {
        serviceOwner: "local",
        sessionID,
        tool: "browser",
        input: { action: "snapshot" },
        ref: { kind: "project", folderId: "smuggled" },
      },
    ];
    for (const body of badBodies) {
      const res = await authenticated(body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
    expect(fake.calls).toHaveLength(0);
  });

  it("resolves a registered pair to its conversation scope for a read", async () => {
    const { conversation, ref } = await projectConversation("ses_read");
    const runSpy = spyOn(manager, "runCommandForConversation");

    const res = await authenticated(
      bridgeBody(conversation.opencodeSessionId ?? "", "browser", { action: "snapshot" }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      result: {
        action: "snapshot",
        ok: true,
        exitCode: 0,
        stdout: "page text",
        stderr: "",
      },
    });
    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(runSpy.mock.calls[0]).toEqual([
      conversation.id,
      ["snapshot", "--content-boundaries"],
      { abortSignal: expect.any(AbortSignal) },
    ]);
    const [call] = fake.calls;
    expect(call?.args.slice(0, 2)).toEqual(["--session", browserSessionName(ref)]);
  });
});

describe("bridge cancellation", () => {
  it("threads the request's abort signal down to the CLI runner", async () => {
    const { conversation } = await projectConversation("ses_abort");
    const controller = new AbortController();

    const res = await app.request(`http://127.0.0.1${BRIDGE_PATH}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${pointer.token}`,
      },
      body: JSON.stringify(
        bridgeBody(conversation.opencodeSessionId ?? "", "browser", { action: "snapshot" }),
      ),
      signal: controller.signal,
    });

    expect(res.status).toBe(200);
    // The runner received the request's signal (not `undefined`), and it is
    // still live until the caller aborts - then it fires.
    const signal = fake.calls.at(-1)?.invocation.signal;
    expect(signal).toBeDefined();
    expect(signal?.aborted).toBe(false);
    controller.abort();
    expect(signal?.aborted).toBe(true);
  });
});

describe("bridge tool execution paths", () => {
  it("opens an agent-owned tab for browser open", async () => {
    const { conversation, ref } = await projectConversation("ses_open");
    const newTabSpy = spyOn(tabs, "newTab");

    const res = await authenticated(
      bridgeBody(conversation.opencodeSessionId ?? "", "browser", {
        action: "open",
        url: "https://example.com/docs",
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      result: {
        action: "open",
        ok: true,
        exitCode: 0,
        stdout: "https://example.com/docs",
        stderr: "",
      },
    });
    expect(newTabSpy).toHaveBeenCalledTimes(1);
    expect(newTabSpy.mock.calls[0]).toEqual([
      ref,
      { url: "https://example.com/docs", owner: "agent" },
    ]);
  });

  it("redacts query tokens from the open result while keeping the URL readable", async () => {
    const { conversation } = await projectConversation("ses_open_redact");
    const url = "https://example.com/page?token=super-secret&next=1";

    const res = await authenticated(
      bridgeBody(conversation.opencodeSessionId ?? "", "browser", { action: "open", url }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { stdout: string } };
    expect(body.result.stdout).toBe(
      `https://example.com/page?token=${BROWSER_REDACTED_VALUE}&next=1`,
    );
    expect(body.result.stdout).not.toContain("super-secret");
    // The URL itself stays readable: host, path and the non-secret parameter.
    expect(body.result.stdout).toContain("example.com/page");
    expect(body.result.stdout).toContain("next=1");
  });

  it("keeps the typed read command for extract and the opaque screenshot id", async () => {
    const { conversation } = await projectConversation("ses_tools");
    const sessionID = conversation.opencodeSessionId ?? "";
    const runSpy = spyOn(manager, "runCommandForConversation");

    const extract = await authenticated(
      bridgeBody(sessionID, "browser", { action: "extract", prompt: "summarize" }),
    );
    expect(extract.status).toBe(200);
    expect(runSpy.mock.calls.at(-1)).toEqual([
      conversation.id,
      ["extract", "--content-boundaries", "summarize"],
      { abortSignal: expect.any(AbortSignal) },
    ]);

    const shot = await authenticated(bridgeBody(sessionID, "browser", { action: "screenshot" }));
    const shotBody = (await shot.json()) as {
      result: { stdout: string; screenshot?: { screenshotId: string; mimeType: string } };
    };
    expect(shotBody.result.stdout).not.toContain(fake.screenshotPath);
    expect(shotBody.result.stdout).toContain("[screenshot]");
    expect(shotBody.result.screenshot?.screenshotId).toBeTruthy();
    expect(shotBody.result.screenshot?.mimeType).toBe("image/png");
    expect(JSON.stringify(shotBody)).not.toContain(fake.screenshotPath);
  });

  it("runs browser_action through resolveAgentTarget + runAgentAction", async () => {
    const { conversation, ref } = await projectConversation("ses_action");
    // An agent-owned, active tab is the only thing an action may resolve.
    await tabs.newTab(ref, { owner: "agent" });
    const agentTarget = await tabs.resolveAgentTarget(ref);
    await tabs.selectTab(ref, agentTarget);
    const resolveSpy = spyOn(tabs, "resolveAgentTarget");
    const actionSpy = spyOn(tabs, "runAgentAction");

    const res = await authenticated(
      bridgeBody(conversation.opencodeSessionId ?? "", "browser_action", {
        action: "click",
        ref: "e1",
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      result: { action: "click", ok: true, exitCode: 0, stdout: "", stderr: "" },
    });
    expect(resolveSpy).toHaveBeenCalledTimes(1);
    expect(resolveSpy.mock.calls[0]).toEqual([ref]);
    expect(actionSpy).toHaveBeenCalledTimes(1);
    expect(actionSpy.mock.calls[0]).toEqual([
      ref,
      agentTarget,
      ["click", "e1"],
      { abortSignal: expect.any(AbortSignal) },
    ]);
  });

  it("drops a stale action instead of retargeting it at the new active tab", async () => {
    const { conversation, ref } = await projectConversation("ses_stale");
    const sessionID = conversation.opencodeSessionId ?? "";

    // The agent owns a tab and has it active; its id is the remembered target.
    await tabs.newTab(ref, { owner: "agent" });
    const agentTarget = await tabs.resolveAgentTarget(ref);
    await tabs.selectTab(ref, agentTarget);

    const first = await authenticated(
      bridgeBody(sessionID, "browser_action", { action: "click", ref: "e1" }),
    );
    expect(first.status).toBe(200);

    // The user switches tabs: the remembered target is no longer active.
    fake.tabs = [
      ...fake.tabs,
      {
        tabId: "t9",
        targetId: "fedcba9876543210fedcba9876543210",
        active: true,
        url: "https://example.com/other",
        title: "Other",
      },
    ];
    for (const tab of fake.tabs) tab.active = tab.targetId.startsWith("fedcba");
    const clicksBefore = fake.calls.filter((call) => call.args.includes("click")).length;

    const second = await authenticated(
      bridgeBody(sessionID, "browser_action", { action: "click", ref: "e2" }),
    );
    const body = (await second.json()) as { result: { ok: boolean; stderr: string } };
    expect(second.status).toBe(200);
    expect(body.result.ok).toBe(false);
    expect(body.result.stderr).toContain("dropped");
    // No click was ever sent for the new active tab.
    expect(fake.calls.filter((call) => call.args.includes("click")).length).toBe(clicksBefore);
    // And the remembered target was never rewritten to the new active tab.
    expect(await tabs.resolveAgentTarget(ref)).toBe(agentTarget);
  });
});

describe("bridge workspace isolation", () => {
  it("keeps two conversations in different projects in their own sessions", async () => {
    const a = await projectConversation("ses_project_a");
    const b = await projectConversation("ses_project_b");

    const resA = await authenticated(
      bridgeBody(a.conversation.opencodeSessionId ?? "", "browser", { action: "snapshot" }),
    );
    expect(resA.status).toBe(200);
    const callsA = fake.calls.splice(0);

    const resB = await authenticated(
      bridgeBody(b.conversation.opencodeSessionId ?? "", "browser", { action: "snapshot" }),
    );
    expect(resB.status).toBe(200);
    const callsB = fake.calls.splice(0);

    expect(callsA.length).toBeGreaterThan(0);
    expect(callsB.length).toBeGreaterThan(0);
    for (const call of callsA) {
      expect(call.args.slice(0, 2)).toEqual(["--session", browserSessionName(a.ref)]);
    }
    for (const call of callsB) {
      expect(call.args.slice(0, 2)).toEqual(["--session", browserSessionName(b.ref)]);
    }
    // Project A's session name never appears in project B's traffic.
    for (const call of callsB) {
      expect(call.args).not.toContain(browserSessionName(a.ref));
    }
  });
});
