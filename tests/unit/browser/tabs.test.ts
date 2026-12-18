/**
 * Typed tab operations over the managed session, with a fake CLI.
 *
 * The contract under test is identity: `targetId` is the only stored ref, and
 * `t<N>` is re-derived from a fresh `tab list --json` on every operation, so a
 * daemon restart (t<N> renumbered) reconciles by reading again. A failed or
 * unreadable listing must throw, never look like "no tabs".
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { WorkspaceRef } from "@/shared/workspaceRef.ts";
import type { BrowserCommandInvocation, BrowserCommandResult } from "@/services/browser.ts";
import { BrowserSessionManager, browserSessionName } from "@/services/browser/sessionManager.ts";
import { BrowserTabService, parseTabList } from "@/services/browser/tabs.ts";
import { ToolError } from "@/services/tools.ts";

const scope: WorkspaceRef = { kind: "project", folderId: "folder-tabs" };

const OK: BrowserCommandResult = { exitCode: 0, stdout: "", stderr: "" };

interface CliCall {
  args: string[];
  invocation: BrowserCommandInvocation;
}

/** Records every CLI call and answers through `respond`. */
function fakeCli(respond: (args: string[]) => BrowserCommandResult): {
  runner: (args: string[], invocation: BrowserCommandInvocation) => Promise<BrowserCommandResult>;
  calls: CliCall[];
} {
  const calls: CliCall[] = [];
  return {
    calls,
    runner: async (args, invocation) => {
      calls.push({ args, invocation });
      return respond(args);
    },
  };
}

/** A `tab list --json` payload as the real CLI emits it (unknown fields kept). */
function listPayload(
  tabs: Array<{ tabId: string; targetId: string } & Record<string, unknown>>,
): string {
  return JSON.stringify({
    success: true,
    data: {
      lifecycle: { launched: true },
      tabs: tabs.map((tab) => ({
        active: false,
        keep: "throttled",
        label: null,
        title: "",
        type: "page",
        url: "about:blank",
        ...tab,
      })),
    },
    error: null,
  });
}

let sandbox: string;

beforeEach(() => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-browser-tabs-"));
});

afterEach(() => {
  fs.rmSync(sandbox, { recursive: true, force: true });
});

function createService(respond: (args: string[]) => BrowserCommandResult): {
  service: BrowserTabService;
  manager: BrowserSessionManager;
  calls: CliCall[];
} {
  const { runner, calls } = fakeCli(respond);
  const manager = new BrowserSessionManager({
    dataDir: sandbox,
    now: () => 0,
    startReaper: false,
    runCli: runner,
  });
  return { service: new BrowserTabService({ manager }), manager, calls };
}

describe("parseTabList", () => {
  it("maps the CLI envelope onto the typed tab list", () => {
    const tabs = parseTabList(
      listPayload([
        {
          tabId: "t1",
          targetId: "AAA",
          active: true,
          label: "docs",
          title: "Docs",
          url: "https://d",
        },
        { tabId: "t2", targetId: "BBB" },
      ]),
    );

    expect(tabs).toHaveLength(2);
    expect(tabs[0]).toEqual({
      targetId: "AAA",
      tabId: "t1",
      label: "docs",
      title: "Docs",
      url: "https://d",
      active: true,
      keep: "throttled",
      type: "page",
    });
    expect(tabs[1]).toMatchObject({ targetId: "BBB", tabId: "t2", label: null });
  });

  it("throws instead of returning an empty list for an unreadable answer", () => {
    expect(() => parseTabList("not json")).toThrow(ToolError);
    expect(() => parseTabList(JSON.stringify({ success: false }))).toThrow(ToolError);
    expect(() => parseTabList(JSON.stringify({ success: true, data: null }))).toThrow(ToolError);
  });
});

describe("BrowserTabService", () => {
  it("lists tabs inside the managed session", async () => {
    const { service, calls } = createService(() => ({
      ...OK,
      stdout: listPayload([{ tabId: "t1", targetId: "AAA" }]),
    }));

    const tabs = await service.listTabs(scope);

    expect(tabs.map((tab) => tab.targetId)).toEqual(["AAA"]);
    expect(calls[0].args).toEqual([
      "--session",
      browserSessionName(scope),
      "tab",
      "list",
      "--json",
    ]);
  });

  it("refuses a failed listing rather than reporting zero tabs", async () => {
    const { service } = createService(() => ({ exitCode: 1, stdout: "", stderr: "boom" }));
    await expect(service.listTabs(scope)).rejects.toBeInstanceOf(ToolError);
  });

  it("reconciles t<N> from the live list after a daemon restart", async () => {
    // The same stable target is `t1` before the restart and `t5` after it:
    // nothing stores the selector, so each operation reads the current one.
    let currentTabId = "t1";
    const { service, calls } = createService((args) => {
      if (args.includes("list")) {
        return { ...OK, stdout: listPayload([{ tabId: currentTabId, targetId: "AAA" }]) };
      }
      return OK;
    });

    await service.selectTab(scope, "AAA");
    currentTabId = "t5";
    await service.selectTab(scope, "AAA");

    const tabCommands = calls
      .map((call) => call.args.slice(2).join(" "))
      .filter((args) => args.startsWith("tab ") && !args.startsWith("tab list"));
    expect(tabCommands).toEqual(["tab t1", "tab t5"]);
  });

  it("refuses an unknown targetId and never guesses another tab", async () => {
    const { service, calls } = createService(() => ({
      ...OK,
      stdout: listPayload([{ tabId: "t1", targetId: "AAA" }]),
    }));

    await expect(service.selectTab(scope, "GONE")).rejects.toBeInstanceOf(ToolError);
    expect(calls).toHaveLength(1); // only the listing
  });

  it("opens a tab with an optional label and validated url", async () => {
    const { service, calls } = createService((args) =>
      args.includes("list")
        ? { ...OK, stdout: listPayload([{ tabId: "t1", targetId: "AAA" }]) }
        : OK,
    );

    await service.newTab(scope, { url: "localhost:3000", label: "app" });

    expect(calls[0].args.slice(2)).toEqual([
      "tab",
      "new",
      "--label",
      "app",
      "http://localhost:3000",
    ]);
    await expect(service.newTab(scope, { url: "file:///secret" })).rejects.toBeInstanceOf(
      ToolError,
    );
  });

  it("closes the session instead of the last tab, which the CLI refuses", async () => {
    const { service, manager, calls } = createService((args) =>
      args.includes("list")
        ? { ...OK, stdout: listPayload([{ tabId: "t1", targetId: "AAA" }]) }
        : OK,
    );
    await manager.ensureSession(scope);

    const result = await service.closeTab(scope, "AAA");

    expect(result).toEqual({ tabs: [], sessionClosed: true });
    // No `tab close` for the final tab: the session close is the supported end.
    expect(calls.map((call) => call.args.slice(2))).toEqual([["tab", "list", "--json"], ["close"]]);
    expect(manager.listSessions()).toEqual([]);
  });

  it("keeps the session when another tab remains", async () => {
    let listCalls = 0;
    const { service, manager } = createService((args) => {
      if (!args.includes("list")) return OK;
      listCalls += 1;
      return {
        ...OK,
        stdout:
          listCalls === 1
            ? listPayload([
                { tabId: "t1", targetId: "AAA" },
                { tabId: "t2", targetId: "BBB" },
              ])
            : listPayload([{ tabId: "t2", targetId: "BBB" }]),
      };
    });
    await manager.ensureSession(scope);

    const result = await service.closeTab(scope, "AAA");

    expect(result.sessionClosed).toBe(false);
    expect(result.tabs.map((tab) => tab.targetId)).toEqual(["BBB"]);
    expect(manager.listSessions()).toHaveLength(1);
  });
});
