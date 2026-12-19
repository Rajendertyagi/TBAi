/**
 * Browser control routes (`/api/workbench/browser/*`): the HTTP boundary over
 * the managed tab/control service.
 *
 * Proven here:
 * - every route proves its `WorkspaceRef` through the read-only scope
 *   resolver: a missing/malformed scope is 400, a gone identity 404;
 * - the strict URL policy rejects `file:`, `javascript:`, `data:` and
 *   `chrome:` with 400 before any browser command is built;
 * - cookie clearing runs inside the requested scope's own session only;
 * - closing the last tab ends the managed session (and close-all does too);
 * - tab lists carry owner metadata: route (UI) opens are `user`, an agent
 *   open is `agent`;
 * - diagnostics is the typed install result;
 * - no response ever contains a host path.
 *
 * The CLI is a stateful fake, so nothing here launches a browser. Isolation:
 * `tests/setup.ts` redirects DATA_DIR and WORKSPACE_DIR to a per-file sandbox.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Hono } from "hono";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWorkbenchApp } from "@/routes/workbench.ts";
import type { BrowserCommandInvocation, BrowserCommandResult } from "@/services/browser.ts";
import type { BrowserInstallDiagnostic } from "@/services/browser/diagnostics.ts";
import { BrowserSessionManager, browserSessionName } from "@/services/browser/sessionManager.ts";
import { BrowserTabError, BrowserTabService } from "@/services/browser/tabs.ts";
import { folderService } from "@/services/folders.ts";
import { conversationService } from "@/services/storage";
import { getWorkspaceDir } from "@/services/tools.ts";
import { conversationInput } from "../../helpers/conversation-fixtures";

const OK: BrowserCommandResult = { exitCode: 0, stdout: "", stderr: "" };

/** Stable fake diagnostic: the route projects it onto the allowlisted DTO. */
const DIAGNOSTIC: BrowserInstallDiagnostic = {
  state: "ready",
  message: "agent-browser is ready",
  installHint: null,
  version: "0.45.1",
  checks: [{ id: "chrome.installed", category: "browser", status: "pass", fix: null }],
  failedChecks: [],
  exitCode: 0,
};

/** What the route may return for {@link DIAGNOSTIC}. */
const DIAGNOSTIC_DTO = {
  state: "ready",
  message: "agent-browser is ready",
  installHint: null,
  version: "0.45.1",
  failedChecks: [],
  failedCheckCategories: {},
};

/** Mutable inspector answer; a test can replace it with a hostile payload. */
let nextDiagnostic: BrowserInstallDiagnostic = DIAGNOSTIC;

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
}

let sandbox: string;
let manager: BrowserSessionManager;
let service: BrowserTabService;
let app: Hono;
let fake: FakeBrowser;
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
  if (cmd[0] === "get" && cmd[1] === "url") return { ...OK, stdout: "https://example.com/\n" };
  if (cmd[0] === "get" && cmd[1] === "html") {
    return { ...OK, stdout: "<html><body>hello</body></html>" };
  }
  return OK; // open/back/forward/reload/set/cookies/close
}

function appFetch(routePath: string, init: RequestInit = {}) {
  return (async () => {
    const res = await app.request(routePath, init);
    const text = await res.text();
    return {
      status: res.status,
      text,
      json: <T = Record<string, unknown>>() => JSON.parse(text) as T,
    };
  })();
}

function postJson(routePath: string, body: unknown) {
  return appFetch(routePath, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function newProjectDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-wb-browser-"));
  createdDirs.push(dir);
  return dir;
}

async function projectConversation(): Promise<{ folderId: string; root: string }> {
  const root = newProjectDir();
  const folder = await folderService.openFolder({ path: root });
  await conversationService.create(
    conversationInput({
      title: "Project chat",
      workspaceMode: "project",
      workspaceFolderId: folder.id,
    }),
  );
  return { folderId: folder.id, root };
}

/** The whole point of the API: identities go out, host paths never do. */
function expectNoHostPath(text: string, roots: string[]): void {
  for (const root of roots) expect(text.includes(root)).toBe(false);
  // Windows drive paths ("C:\\...") - "https://" is not one.
  expect(text).not.toMatch(/[A-Za-z]:\\/);
  expect(text).not.toMatch(/\/(?:home|Users|tmp)\//);
}

beforeEach(() => {
  nextDiagnostic = DIAGNOSTIC;
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-wb-browser-data-"));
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
  service = new BrowserTabService({ manager });
  const parent = new Hono();
  parent.route(
    "/api/workbench",
    createWorkbenchApp({
      browserTabs: service,
      inspectInstall: async () => nextDiagnostic,
    }),
  );
  app = parent;
});

afterEach(async () => {
  await manager.shutdownAll();
  fs.rmSync(sandbox, { recursive: true, force: true });
  for (const dir of createdDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const { threads } = await conversationService.list();
  for (const row of threads) await conversationService.delete(row.id);
  for (const folder of await folderService.listAll()) await folderService.remove(folder.id);
});

describe("browser route scope validation", () => {
  it("rejects a missing, malformed or unknown scope", async () => {
    expect((await appFetch("/api/workbench/browser/tabs")).status).toBe(400);
    expect((await appFetch("/api/workbench/browser/tabs?scopeKey=global:1")).status).toBe(400);
    expect((await appFetch("/api/workbench/browser/diagnostics")).status).toBe(400);
    expect(
      (await postJson("/api/workbench/browser/navigate", { url: "https://example.com" })).status,
    ).toBe(400);

    const unknown = await appFetch("/api/workbench/browser/tabs?scopeKey=conversation:nope");
    expect(unknown.status).toBe(404);
    expect(unknown.json().error).toBe("conversation_missing");
  });

  it("rejects an unknown targetId with a typed 404", async () => {
    const { folderId } = await projectConversation();
    const res = await postJson("/api/workbench/browser/tabs/select", {
      ref: { kind: "project", folderId },
      targetId: "does-not-exist",
    });
    expect(res.status).toBe(404);
    expect(res.json().error).toBe("tab_not_found");
  });
});

describe("browser route URL policy", () => {
  it("rejects file:, javascript:, data: and chrome: before any command", async () => {
    const { folderId } = await projectConversation();
    const ref = { kind: "project", folderId };

    for (const url of [
      "file:///C:/secret.txt",
      "javascript:alert(1)",
      "data:text/html,<h1>x</h1>",
      "chrome://settings",
    ]) {
      const navigate = await postJson("/api/workbench/browser/navigate", { ref, url });
      expect(navigate.status).toBe(400);
      expect(navigate.json().error).toBe("invalid_url");

      const newTab = await postJson("/api/workbench/browser/tabs", { ref, url });
      expect(newTab.status).toBe(400);
      expect(newTab.json().error).toBe("invalid_url");
    }

    expect(fake.calls).toHaveLength(0);
  });
});

describe("browser route session operations", () => {
  it("clears cookies only in the requested scope's session", async () => {
    const a = await projectConversation();
    const b = await projectConversation();

    const res = await postJson("/api/workbench/browser/cookies/clear", {
      ref: { kind: "project", folderId: a.folderId },
    });
    expect(res.status).toBe(200);
    expect(res.json()).toEqual({ cleared: true });

    const cookieCalls = fake.calls.filter((call) => call.args.includes("cookies"));
    expect(cookieCalls).toHaveLength(1);
    expect(cookieCalls[0].args.slice(0, 2)).toEqual([
      "--session",
      browserSessionName({ kind: "project", folderId: a.folderId }),
    ]);
    expect(
      fake.calls.some((call) =>
        call.args.includes(browserSessionName({ kind: "project", folderId: b.folderId })),
      ),
    ).toBe(false);
  });

  it("closes the managed session when the last tab closes", async () => {
    const { folderId } = await projectConversation();
    const ref = { kind: "project", folderId };

    const res = await postJson("/api/workbench/browser/tabs/close", {
      ref,
      targetId: fake.tabs[0].targetId,
    });

    expect(res.status).toBe(200);
    expect(res.json()).toEqual({ tabs: [], sessionClosed: true });
    expect(manager.listSessions()).toEqual([]);
  });

  it("closes the whole session on close-all", async () => {
    const { folderId } = await projectConversation();
    const ref = { kind: "project", folderId };

    await postJson("/api/workbench/browser/tabs", { ref });
    const res = await postJson("/api/workbench/browser/tabs/close-all", { ref });

    expect(res.status).toBe(200);
    expect(res.json()).toEqual({ closed: true });
    expect(manager.listSessions()).toEqual([]);
  });
});

describe("browser route tab ownership", () => {
  it("lists route-opened tabs as user and agent-opened tabs as agent", async () => {
    const { folderId } = await projectConversation();
    const ref = { kind: "project", folderId } as const;

    const opened = await postJson("/api/workbench/browser/tabs", { ref });
    expect(opened.status).toBe(200);
    const userTabs = opened.json().tabs as Array<{ owner: string }>;
    expect(userTabs.every((tab) => tab.owner === "user")).toBe(true);

    await service.newTab(ref, { owner: "agent" });
    const listed = await appFetch(`/api/workbench/browser/tabs?scopeKey=project:${folderId}`);
    const tabs = listed.json().tabs as Array<{ owner: string; targetId: string }>;
    expect(tabs.find((tab) => tab.targetId === "target-3")?.owner).toBe("agent");
  });
});

describe("browser route takeover", () => {
  it("hands a tab back to the user and drops later agent actions", async () => {
    const { folderId } = await projectConversation();
    const ref = { kind: "project", folderId } as const;

    await service.newTab(ref, { owner: "agent" });
    const agentTarget = await service.resolveAgentTarget(ref);

    const res = await postJson("/api/workbench/browser/take-control", {
      ref,
      targetId: agentTarget,
    });
    expect(res.status).toBe(200);
    expect(res.json()).toEqual({ ok: true });

    const listed = await appFetch(`/api/workbench/browser/tabs?scopeKey=project:${folderId}`);
    const tabs = listed.json().tabs as Array<{ owner: string; targetId: string }>;
    expect(tabs.find((tab) => tab.targetId === agentTarget)?.owner).toBe("user");

    // The agent can no longer resolve the taken tab: the next action refuses
    // instead of running against the user's tab.
    await expect(service.resolveAgentTarget(ref)).rejects.toBeInstanceOf(BrowserTabError);
  });

  it("refuses a take-control for an unknown targetId", async () => {
    const { folderId } = await projectConversation();
    const res = await postJson("/api/workbench/browser/take-control", {
      ref: { kind: "project", folderId },
      targetId: "does-not-exist",
    });
    expect(res.status).toBe(404);
    expect(res.json().error).toBe("tab_not_found");
  });
});

describe("browser route diagnostics", () => {
  it("returns the allowlisted install result", async () => {
    const { folderId } = await projectConversation();

    const res = await appFetch(`/api/workbench/browser/diagnostics?scopeKey=project:${folderId}`);

    expect(res.status).toBe(200);
    expect(res.json()).toEqual(DIAGNOSTIC_DTO);
  });

  it("never echoes doctor text, exit codes or unknown fields", async () => {
    const { folderId } = await projectConversation();
    // Hostile inspector output: paths in the fields the old passthrough
    // returned verbatim (check `fix`, a passing check's id/category), plus an
    // unknown field the DTO must not know about.
    nextDiagnostic = {
      state: "doctor_failed",
      message: "agent-browser doctor reported a problem",
      installHint: "agent-browser doctor --fix",
      version: "0.45.1",
      checks: [
        {
          id: "chrome.installed",
          category: "browser",
          status: "fail",
          fix: "install at C:\\Users\\secret\\chrome.exe",
        },
        {
          id: "C:\\Users\\secret\\passing.exe",
          category: "C:\\Users\\secret",
          status: "pass",
          fix: null,
        },
      ],
      failedChecks: ["chrome.installed"],
      exitCode: 7,
    } as BrowserInstallDiagnostic;
    (nextDiagnostic as unknown as Record<string, unknown>).binaryPath =
      "C:\\Users\\secret\\agent-browser.exe";

    const res = await appFetch(`/api/workbench/browser/diagnostics?scopeKey=project:${folderId}`);

    expect(res.status).toBe(200);
    expect(res.json()).toEqual({
      state: "doctor_failed",
      message: "agent-browser doctor reported a problem",
      installHint: "agent-browser doctor --fix",
      version: "0.45.1",
      failedChecks: ["chrome.installed"],
      failedCheckCategories: { "chrome.installed": "browser" },
    });
    expect(res.text).not.toContain("secret");
    expect(res.text).not.toContain("C:\\");
    expect(res.text).not.toContain("exitCode");
  });
});

describe("browser route path privacy", () => {
  it("never returns a host path", async () => {
    const { folderId, root } = await projectConversation();
    const ref = { kind: "project", folderId };

    const responses = [
      await appFetch(`/api/workbench/browser/tabs?scopeKey=project:${folderId}`),
      await postJson("/api/workbench/browser/navigate", { ref, url: "https://example.com/" }),
      await postJson("/api/workbench/browser/viewport", { ref, width: 800, height: 600 }),
      await postJson("/api/workbench/browser/media", { ref, colorScheme: "dark" }),
      await postJson("/api/workbench/browser/html", { ref }),
      await appFetch(`/api/workbench/browser/diagnostics?scopeKey=project:${folderId}`),
    ];

    for (const res of responses) {
      expect(res.status).toBe(200);
      expectNoHostPath(res.text, [root, sandbox, getWorkspaceDir()]);
    }
  });
});
