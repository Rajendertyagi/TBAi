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
import {
  BROWSER_MAX_OUTPUT_BYTES,
  type BrowserCommandInvocation,
  type BrowserCommandResult,
} from "@/services/browser.ts";
import { BrowserSessionManager, browserSessionName } from "@/services/browser/sessionManager.ts";
import { BrowserTabError, BrowserTabService, parseTabList } from "@/services/browser/tabs.ts";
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
function listPayload<T extends { tabId: string; targetId: string }>(tabs: T[]): string {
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

    const newCall = calls.find((call) => call.args.includes("new"));
    expect(newCall?.args.slice(2)).toEqual([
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

describe("tab ownership", () => {
  /**
   * Stateful fake CLI: `tab new`/`tab close`/`tab <tN>` mutate the live list,
   * so ownership and staleness are proven against a reconciling source.
   */
  function createStatefulService(): {
    service: BrowserTabService;
    calls: CliCall[];
  } {
    const state = {
      tabs: [{ tabId: "t1", targetId: "AAA", active: true }],
      next: 1,
    };
    const { service, calls } = createService((args) => {
      const cmd = args.slice(2);
      if (cmd[0] === "tab" && cmd[1] === "list") return { ...OK, stdout: listPayload(state.tabs) };
      if (cmd[0] === "tab" && cmd[1] === "new") {
        state.next += 1;
        state.tabs = [
          ...state.tabs,
          { tabId: `t${state.next}`, targetId: `T${state.next}`, active: false },
        ];
        return OK;
      }
      if (cmd[0] === "tab" && cmd[1] === "close") {
        state.tabs = state.tabs.filter((tab) => tab.tabId !== cmd[2]);
        return OK;
      }
      if (cmd[0] === "tab") {
        const selected = state.tabs.find((tab) => tab.tabId === cmd[1]);
        for (const tab of state.tabs) tab.active = tab.targetId === selected?.targetId;
        return OK;
      }
      return OK;
    });
    return { service, calls };
  }

  it("marks UI opens as user and agent opens as agent, pruning closed tabs", async () => {
    const { service } = createStatefulService();

    const userTabs = await service.newTab(scope);
    expect(userTabs.map((tab) => tab.owner)).toEqual(["user", "user"]);

    const agentTabs = await service.newTab(scope, { owner: "agent" });
    expect(agentTabs.find((tab) => tab.targetId === "T3")?.owner).toBe("agent");
    expect(agentTabs.find((tab) => tab.targetId === "T2")?.owner).toBe("user");

    // Closing prunes the owner entry: ownership never outlives its tab.
    const afterClose = await service.closeTab(scope, "T3");
    expect(afterClose.tabs.map((tab) => tab.targetId)).toEqual(["AAA", "T2"]);
    expect(afterClose.tabs.every((tab) => tab.owner === "user")).toBe(true);
  });

  it("drops a stale agent action instead of retargeting the active tab", async () => {
    const { service, calls } = createStatefulService();

    const opened = await service.newTab(scope, { owner: "agent" });
    const agentTarget = opened.find((tab) => tab.owner === "agent")?.targetId ?? "";
    await service.selectTab(scope, "AAA"); // the user switches back to AAA

    const dropped = await service.runAgentAction(scope, agentTarget, ["click", "@e1"]);
    expect(dropped).toEqual({ status: "dropped", targetId: agentTarget, reason: "tab_changed" });
    expect(calls.some((call) => call.args.includes("click"))).toBe(false);

    const ran = await service.runAgentAction(scope, "AAA", ["click", "@e1"]);
    expect(ran.status).toBe("ran");

    await expect(service.runAgentAction(scope, "GONE", ["click", "@e1"])).rejects.toBeInstanceOf(
      BrowserTabError,
    );
  });

  it("remembers the agent-owned open as the target of later actions", async () => {
    const { service } = createStatefulService();

    const opened = await service.newTab(scope, { owner: "agent" });
    const agentTarget = opened.find((tab) => tab.owner === "agent")?.targetId ?? "";
    expect(await service.resolveAgentTarget(scope)).toBe(agentTarget);

    // The user selects another tab; the remembered target never moves.
    await service.selectTab(scope, "AAA");
    expect(await service.resolveAgentTarget(scope)).toBe(agentTarget);
    expect(
      (await service.runAgentAction(scope, await service.resolveAgentTarget(scope), ["click"]))
        .status,
    ).toBe("dropped");
  });

  it("never falls back to a user-owned active tab", async () => {
    const { service } = createStatefulService();
    await expect(service.resolveAgentTarget(scope)).rejects.toBeInstanceOf(BrowserTabError);
  });

  it("falls back to an agent-owned active tab when nothing is remembered", async () => {
    const { service } = createStatefulService();
    await service.newTab(scope, { owner: "agent" }); // T2
    await service.newTab(scope, { owner: "agent" }); // T3, the remembered target
    await service.selectTab(scope, "T2");
    await service.closeTab(scope, "T3"); // forgets T3 only

    expect(await service.resolveAgentTarget(scope)).toBe("T2");
  });

  it("forgets a closed agent tab instead of resolving the dead id", async () => {
    const { service } = createStatefulService();
    const opened = await service.newTab(scope, { owner: "agent" });
    const agentTarget = opened.find((tab) => tab.owner === "agent")?.targetId ?? "";
    expect(await service.resolveAgentTarget(scope)).toBe(agentTarget);

    await service.closeTab(scope, agentTarget);

    // Never the dead id again: with no agent-owned tab left, resolution refuses.
    await expect(service.resolveAgentTarget(scope)).rejects.toBeInstanceOf(BrowserTabError);
  });

  it("forgets the agent target when the whole session is closed", async () => {
    const { service } = createStatefulService();
    await service.newTab(scope, { owner: "agent" });
    expect(await service.resolveAgentTarget(scope)).toBe("T2");

    await service.closeAllTabs(scope);

    await expect(service.resolveAgentTarget(scope)).rejects.toBeInstanceOf(BrowserTabError);
  });

  it("take control marks the tab user-owned and forgets the agent target", async () => {
    const { service } = createStatefulService();
    const opened = await service.newTab(scope, { owner: "agent" });
    const agentTarget = opened.find((tab) => tab.owner === "agent")?.targetId ?? "";
    expect(await service.resolveAgentTarget(scope)).toBe(agentTarget);

    const tabs = await service.takeControl(scope, agentTarget);

    expect(tabs.find((tab) => tab.targetId === agentTarget)?.owner).toBe("user");
    expect(service.ownerOf(scope, agentTarget)).toBe("user");
    // The next agent action cannot resolve the taken tab any more.
    await expect(service.resolveAgentTarget(scope)).rejects.toBeInstanceOf(BrowserTabError);
    await expect(service.takeControl(scope, "GONE")).rejects.toBeInstanceOf(BrowserTabError);
  });

  it("serializes concurrent opens so each diff attributes its own tab", async () => {
    // Async stateful fake: the first `tab new` is held, which is exactly the
    // window in which an unserialized second open would list and diff.
    const live = [{ tabId: "t1", targetId: "AAA", active: true }];
    let next = 1;
    let newCalls = 0;
    let releaseFirstNew: () => void = () => {};
    const firstNewGate = new Promise<void>((resolve) => {
      releaseFirstNew = resolve;
    });
    const events: string[] = [];
    const manager = new BrowserSessionManager({
      dataDir: sandbox,
      now: () => 0,
      startReaper: false,
      runCli: async (args) => {
        const command = args.slice(2).join(" ");
        events.push(command);
        if (command === "tab new") {
          newCalls += 1;
          if (newCalls === 1) await firstNewGate;
          next += 1;
          live.push({ tabId: `t${next}`, targetId: `T${next}`, active: false });
        }
        if (command === "tab list --json") return { ...OK, stdout: listPayload(live) };
        return OK;
      },
    });
    const service = new BrowserTabService({ manager });

    const userOpen = service.newTab(scope, { owner: "user" });
    const agentOpen = service.newTab(scope, { owner: "agent" });
    while (!events.includes("tab new")) await Bun.sleep(0);

    // While the first open holds the slot the second has issued nothing; an
    // unserialized sequence would already have probed and listed here.
    expect(events.filter((event) => event === "session info --json")).toHaveLength(1);
    expect(events.filter((event) => event === "tab list --json")).toHaveLength(1);

    releaseFirstNew();
    await Promise.all([userOpen, agentOpen]);

    // Each open owns exactly the tab it created, user and agent alike.
    expect(service.ownerOf(scope, "T2")).toBe("user");
    expect(service.ownerOf(scope, "T3")).toBe("agent");
  });
});

describe("cold start", () => {
  interface DaemonTab {
    tabId: string;
    targetId: string;
    active: boolean;
    url: string;
    title: string;
    label: string | null;
  }

  /**
   * Daemon-lifecycle fake: `session info` only REPORTS, while `tab list` -
   * like any command - starts a cold daemon with its own startup tab. That is
   * exactly the sequence that used to orphan the blank tab.
   */
  function createDaemonService(): {
    service: BrowserTabService;
    calls: CliCall[];
    daemon: () => { tabs: DaemonTab[] } | null;
  } {
    let daemon: { tabs: DaemonTab[]; next: number } | null = null;
    const started = () => {
      daemon ??= {
        tabs: [
          {
            tabId: "t1",
            targetId: "STARTUP",
            active: true,
            url: "about:blank",
            title: "",
            label: null,
          },
        ],
        next: 1,
      };
      return daemon;
    };
    const { service, calls } = createService((args) => {
      const cmd = args.slice(2);
      if (cmd[0] === "session") {
        return {
          ...OK,
          stdout: JSON.stringify({ success: true, data: { active: daemon !== null } }),
        };
      }
      if (cmd[0] === "tab" && cmd[1] === "list")
        return { ...OK, stdout: listPayload(started().tabs) };
      if (cmd[0] === "tab" && cmd[1] === "new") {
        const live = started();
        live.next += 1;
        for (const tab of live.tabs) tab.active = false;
        live.tabs = [
          ...live.tabs,
          {
            tabId: `t${live.next}`,
            targetId: `T${live.next}`,
            active: true,
            url: cmd.find((arg) => arg.startsWith("http")) ?? "about:blank",
            title: "",
            label: null,
          },
        ];
        return OK;
      }
      if (cmd[0] === "tab" && cmd[1] === "close") {
        started().tabs = started().tabs.filter((tab) => tab.tabId !== cmd[2]);
        return OK;
      }
      return OK;
    });
    return { service, calls, daemon: () => daemon };
  }

  it("closes the daemon's startup tab instead of orphaning it", async () => {
    const { service, calls, daemon } = createDaemonService();

    const tabs = await service.newTab(scope, { url: "http://localhost:3000", owner: "agent" });

    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ targetId: "T2", owner: "agent", active: true });
    expect(daemon()?.tabs.map((tab) => tab.targetId)).toEqual(["T2"]);
    // Closed by its live t<N>, the only selector a command may use.
    expect(calls.some((call) => call.args.slice(2).join(" ") === "tab close t1")).toBe(true);
  });

  it("keeps an existing blank tab when the daemon was already running", async () => {
    const { service, calls, daemon } = createDaemonService();
    await service.listTabs(scope); // the daemon starts with its startup tab

    await service.newTab(scope, { url: "http://localhost:3000" });

    expect(daemon()?.tabs.map((tab) => tab.targetId)).toEqual(["STARTUP", "T2"]);
    expect(calls.some((call) => call.args.includes("close"))).toBe(false);
  });

  it("closes nothing when the daemon probe is unreadable", async () => {
    // No `session info` JSON: the state is unknown, so the previous behavior
    // is kept instead of guessing a startup tab from a blank one.
    let listings = 0;
    const { service, calls } = createService((args) => {
      if (args.includes("info")) return OK;
      if (args.includes("list")) {
        listings += 1;
        return {
          ...OK,
          stdout: listPayload(
            listings === 1
              ? [{ tabId: "t1", targetId: "STARTUP" }]
              : [
                  { tabId: "t1", targetId: "STARTUP" },
                  { tabId: "t2", targetId: "T2", active: true },
                ],
          ),
        };
      }
      return OK;
    });

    const tabs = await service.newTab(scope);

    expect(tabs.map((tab) => tab.targetId)).toEqual(["STARTUP", "T2"]);
    expect(calls.some((call) => call.args.includes("close"))).toBe(false);
  });
});

describe("browser control commands", () => {
  it("refuses file: and javascript: navigation before building a command", async () => {
    const { service, calls } = createService(() => OK);

    await expect(service.navigate(scope, "file:///etc/passwd")).rejects.toBeInstanceOf(
      BrowserTabError,
    );
    await expect(service.navigate(scope, "javascript:alert(1)")).rejects.toBeInstanceOf(
      BrowserTabError,
    );
    expect(calls).toHaveLength(0);
  });

  it("navigates with the normalized URL, clamps the viewport and pins media", async () => {
    const { service, calls } = createService(() => OK);

    expect(await service.navigate(scope, "localhost:3000")).toBe("http://localhost:3000");
    expect(await service.setViewport(scope, 5000, 100)).toEqual({ width: 1440, height: 240 });
    expect(await service.setMedia(scope, "dark")).toBe("dark");

    expect(calls.map((call) => call.args.slice(2))).toEqual([
      ["open", "http://localhost:3000"],
      ["set", "viewport", "1440", "240"],
      ["set", "media", "dark"],
    ]);
  });

  it("hard reload re-navigates the current URL; a plain reload does not", async () => {
    const { service, calls } = createService((args) =>
      args.includes("get") ? { ...OK, stdout: "http://localhost:3000/app\n" } : OK,
    );

    await service.reload(scope, { hard: true });
    await service.reload(scope);

    expect(calls.map((call) => call.args.slice(2))).toEqual([
      ["get", "url"],
      ["open", "http://localhost:3000/app"],
      ["reload"],
    ]);
  });

  it("clears cookies inside the requested scope's session only", async () => {
    const other: WorkspaceRef = { kind: "project", folderId: "folder-other" };
    const { service, calls } = createService(() => OK);

    await service.clearCookies(scope);

    const cookieCalls = calls.filter((call) => call.args.includes("cookies"));
    expect(cookieCalls).toHaveLength(1);
    expect(cookieCalls[0].args.slice(0, 2)).toEqual(["--session", browserSessionName(scope)]);
    // Nothing was ever sent to the other scope's session.
    expect(calls.some((call) => call.args.includes(browserSessionName(other)))).toBe(false);
  });

  it("bounds page HTML to the CLI output ceiling", async () => {
    const { service } = createService(() => ({
      ...OK,
      stdout: "x".repeat(BROWSER_MAX_OUTPUT_BYTES + 10),
    }));

    const page = await service.pageHtml(scope);

    expect(page.html.length).toBe(BROWSER_MAX_OUTPUT_BYTES);
    expect(page.truncated).toBe(true);
    expect(page.bytes).toBe(BROWSER_MAX_OUTPUT_BYTES);
  });

  it("reports short page HTML as complete", async () => {
    const html = "<html><body>hello</body></html>";
    const { service } = createService(() => ({ ...OK, stdout: html }));

    const page = await service.pageHtml(scope);

    expect(page.html).toBe(html);
    expect(page.truncated).toBe(false);
    expect(page.bytes).toBe(html.length);
  });

  it("does not call output exactly at the ceiling truncated", async () => {
    // The cap cut nothing here: a length comparison that included the cap
    // itself would wrongly report truncation.
    const { service } = createService(() => ({
      ...OK,
      stdout: "x".repeat(BROWSER_MAX_OUTPUT_BYTES),
    }));

    const page = await service.pageHtml(scope);

    expect(page.html.length).toBe(BROWSER_MAX_OUTPUT_BYTES);
    expect(page.truncated).toBe(false);
  });

  it("redacts page HTML before handing it back", async () => {
    const { service } = createService(() => ({
      ...OK,
      stdout: "<html>Authorization: Bearer abc123</html>",
    }));

    const page = await service.pageHtml(scope);

    expect(page.html).toContain("Authorization: Bearer [redacted]");
    expect(page.html).not.toContain("abc123");
    expect(page.truncated).toBe(false);
  });

  it("close-all ends the session and reports an absent one honestly", async () => {
    const { service, manager } = createService(() => OK);
    await manager.ensureSession(scope);

    expect(await service.closeAllTabs(scope)).toBe(true);
    expect(manager.listSessions()).toEqual([]);
    expect(await service.closeAllTabs(scope)).toBe(false);
  });
});

describe("agent action atomicity and takeover", () => {
  /** Upper bound for "takeover must not wait for the action it aborts". */
  const TAKEOVER_DEADLOCK_TIMEOUT_MS = 500;

  /**
   * Async-CLI harness: `createService`'s responder is synchronous, and these
   * tests need to hold one CLI call while another is attempted. Calls record
   * the invocation, so the abort signal reaching the CLI is observable.
   */
  function createAsyncService(
    runner: (args: string[], invocation: BrowserCommandInvocation) => Promise<BrowserCommandResult>,
  ): { service: BrowserTabService; calls: CliCall[] } {
    const calls: CliCall[] = [];
    const manager = new BrowserSessionManager({
      dataDir: sandbox,
      now: () => 0,
      startReaper: false,
      runCli: async (args, invocation) => {
        calls.push({ args, invocation });
        return runner(args, invocation);
      },
    });
    return { service: new BrowserTabService({ manager }), calls };
  }

  /** Reject a hung promise instead of letting the test time out. */
  function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | "timeout"> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve("timeout"), ms);
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  it("cannot interleave a tab select between agent validation and execution", async () => {
    const events: string[] = [];
    let releaseAgentList: () => void = () => {};
    const agentListGate = new Promise<void>((resolve) => {
      releaseAgentList = resolve;
    });
    let firstList = true;
    const { service } = createAsyncService(async (args) => {
      const command = args.slice(2).join(" ");
      if (command === "tab list --json") {
        if (firstList) {
          firstList = false;
          events.push("agent-list:start");
          await agentListGate; // hold the agent action right after its listing
          events.push("agent-list:end");
        } else {
          events.push("select-list:start");
        }
        return {
          ...OK,
          stdout: listPayload([
            { tabId: "t1", targetId: "AAA", active: true },
            { tabId: "t2", targetId: "BBB" },
          ]),
        };
      }
      events.push(`run:${command}`);
      return OK;
    });

    const agent = service.runAgentAction(scope, "AAA", ["click", "@e1"]);
    while (events.length === 0) await Bun.sleep(0);
    const select = service.selectTab(scope, "BBB");
    releaseAgentList();
    await Promise.all([agent, select]);

    // The click resolved before the select's first CLI call was even issued:
    // the action holds the scope slot across validation and execution, so the
    // switch is queued behind it instead of landing in between.
    expect(events.indexOf("run:click @e1")).toBeGreaterThan(-1);
    expect(events.indexOf("run:click @e1")).toBeLessThan(events.indexOf("select-list:start"));
    expect(events.indexOf("run:tab t2")).toBeGreaterThan(events.indexOf("select-list:start"));
  });

  it("take control aborts a running agent action and reports it as aborted", async () => {
    let clickStarted = false;
    let clickSignal: AbortSignal | undefined;
    const { service } = createAsyncService(async (args, invocation) => {
      const command = args.slice(2).join(" ");
      if (command === "click @e1") {
        clickStarted = true;
        clickSignal = invocation.signal;
        // The real runner kills the child on abort; the fake proves the
        // signal arrives by settling only when it fires.
        return await new Promise<BrowserCommandResult>((resolve) => {
          const finish = () => resolve({ exitCode: null, stdout: "", stderr: "aborted" });
          if (invocation.signal?.aborted) finish();
          else invocation.signal?.addEventListener("abort", finish, { once: true });
        });
      }
      if (command === "tab list --json") {
        return { ...OK, stdout: listPayload([{ tabId: "t1", targetId: "AAA", active: true }]) };
      }
      return OK;
    });

    const action = service.runAgentAction(scope, "AAA", ["click", "@e1"]);
    while (!clickStarted) await Bun.sleep(0);

    const takeover = await withTimeout(
      service.takeControl(scope, "AAA"),
      TAKEOVER_DEADLOCK_TIMEOUT_MS,
    );
    // Not a deadlock: takeover aborted the slot's holder instead of queueing
    // behind it forever.
    if (takeover === "timeout") throw new Error("takeControl waited on the action it must abort");

    expect(takeover.find((tab) => tab.targetId === "AAA")?.owner).toBe("user");
    // The abort reached the CLI invocation (the real runner kills the child).
    expect(clickSignal?.aborted).toBe(true);
    expect(await action).toMatchObject({
      status: "aborted",
      targetId: "AAA",
      result: { ok: false },
    });
  });

  it("keeps a caller's own cancellation separate from a takeover abort", async () => {
    const caller = new AbortController();
    let clickSignal: AbortSignal | undefined;
    const { service } = createAsyncService(async (args, invocation) => {
      const command = args.slice(2).join(" ");
      if (command === "click @e1") {
        clickSignal = invocation.signal;
        caller.abort(); // the caller cancels while the action is in flight
        return await new Promise<BrowserCommandResult>((resolve) => {
          const finish = () => resolve({ exitCode: null, stdout: "", stderr: "cancelled" });
          if (invocation.signal?.aborted) finish();
          else invocation.signal?.addEventListener("abort", finish, { once: true });
        });
      }
      if (command === "tab list --json") {
        return { ...OK, stdout: listPayload([{ tabId: "t1", targetId: "AAA", active: true }]) };
      }
      return OK;
    });

    const action = service.runAgentAction(scope, "AAA", ["click", "@e1"], {
      abortSignal: caller.signal,
    });

    // A caller cancellation is still the cancellation it was: it propagates
    // instead of being relabelled as a takeover outcome.
    await expect(action).rejects.toMatchObject({ name: "BrowserTabError" });
    expect(clickSignal?.aborted).toBe(true);
  });
});
