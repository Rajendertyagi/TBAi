/**
 * BrowserSessionManager: scope naming, profile ownership, LRU cap, idle
 * reaper, shutdown latch and lifecycle.
 *
 * The CLI is always a fake runner - no browser is launched here. The manager
 * is constructed per test with an isolated profiles root and a fake clock, so
 * every number (LRU order, idle window) is exact rather than timing-dependent.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { WorkspaceRef } from "@/shared/workspaceRef.ts";
import type {
  BrowserCommandInvocation,
  BrowserCommandResult,
  BrowserCommandRunner,
} from "@/services/browser.ts";
import {
  BrowserSessionManager,
  BrowserSessionManagerError,
  browserProfileDir,
  browserProfilesRoot,
  browserRuntimeConfigPath,
  browserScopeHash,
  browserSessionName,
  BROWSER_RUNTIME_CONFIG,
  ensureBrowserRuntimeConfig,
  type BrowserSessionManagerOptions,
} from "@/services/browser/sessionManager.ts";

const IDLE_MS = 20 * 60_000;

const projectA: WorkspaceRef = { kind: "project", folderId: "folder-a" };
const projectB: WorkspaceRef = { kind: "project", folderId: "folder-b" };
const projectC: WorkspaceRef = { kind: "project", folderId: "folder-c" };
const projectD: WorkspaceRef = { kind: "project", folderId: "folder-d" };
const projectE: WorkspaceRef = { kind: "project", folderId: "folder-e" };
const chatA: WorkspaceRef = { kind: "conversation", conversationId: "conv-a" };

interface CliCall {
  args: string[];
  invocation: BrowserCommandInvocation;
}

const OK: BrowserCommandResult = { exitCode: 0, stdout: "", stderr: "" };

/** Records every CLI call and answers through `respond` (default: success). */
function recordingRunner(
  respond: (args: string[]) => BrowserCommandResult | Promise<BrowserCommandResult> = () => OK,
): { runner: BrowserCommandRunner; calls: CliCall[] } {
  const calls: CliCall[] = [];
  const runner: BrowserCommandRunner = async (args, invocation) => {
    calls.push({ args, invocation });
    return respond(args);
  };
  return { runner, calls };
}

let sandbox: string;
let clock: number;

beforeEach(() => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-browser-manager-"));
  clock = 0;
});

afterEach(() => {
  fs.rmSync(sandbox, { recursive: true, force: true });
});

function createManager(overrides: Partial<BrowserSessionManagerOptions> = {}) {
  const { runner, calls } = recordingRunner();
  const manager = new BrowserSessionManager({
    dataDir: sandbox,
    now: () => clock,
    startReaper: false,
    runCli: runner,
    ...overrides,
  });
  return { manager, calls };
}

function scopeKeys(manager: BrowserSessionManager): string[] {
  return manager.listSessions().map((session) => session.scopeKey);
}

describe("scope naming", () => {
  it("is stable per scope and distinct across scopes", () => {
    expect(browserSessionName(projectA)).toBe(
      browserSessionName({ kind: "project", folderId: "folder-a" }),
    );
    expect(browserSessionName(projectA)).not.toBe(browserSessionName(projectB));
    expect(browserSessionName(projectA)).not.toBe(browserSessionName(chatA));
    expect(browserProfileDir(projectA, sandbox)).not.toBe(browserProfileDir(projectB, sandbox));
  });

  it("uses only Agent Browser's accepted label characters and no path", () => {
    for (const ref of [projectA, projectB, chatA]) {
      const name = browserSessionName(ref);
      expect(name).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(name).not.toContain("/");
      expect(name).not.toContain("\\");
      expect(name).not.toContain(":");
    }
  });

  it("puts the profile under browser-profiles keyed by the same hash", () => {
    expect(browserProfileDir(projectA, sandbox)).toBe(
      path.join(browserProfilesRoot(sandbox), browserScopeHash(projectA)),
    );
    expect(browserProfilesRoot(sandbox)).toBe(path.join(sandbox, "browser-profiles"));
  });
});

describe("session lifecycle", () => {
  it("creates one profile dir per scope and reuses it", async () => {
    const { manager, calls } = createManager();
    const first = await manager.ensureSession(projectA);
    const second = await manager.ensureSession(projectA);

    expect(second.sessionName).toBe(first.sessionName);
    expect(second.profileDir).toBe(first.profileDir);
    expect(manager.listSessions()).toHaveLength(1);
    // Ensuring a session is bookkeeping; the daemon starts on the first command.
    expect(calls).toHaveLength(0);
    expect(fs.statSync(first.profileDir).isDirectory()).toBe(true);
  });

  it("writes and repairs the pinned runtime config", async () => {
    const { manager } = createManager();
    await manager.ensureSession(projectA);

    const file = browserRuntimeConfigPath(sandbox);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual(BROWSER_RUNTIME_CONFIG);

    // A project-level or stale file can never remain the effective config.
    fs.writeFileSync(file, '{"headed":true,"idleTimeout":0,"maxOutput":1}');
    ensureBrowserRuntimeConfig(sandbox);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual(BROWSER_RUNTIME_CONFIG);
  });

  it("runs typed commands in the managed session and pins the environment", async () => {
    const { manager, calls } = createManager();
    const session = await manager.ensureSession(projectA);
    clock = 10 * 60_000;

    const result = await manager.runCommand(projectA, ["get", "url"]);

    expect(result.exitCode).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual(["--session", session.sessionName, "get", "url"]);
    const env = calls[0].invocation.env;
    expect(env.AGENT_BROWSER_SESSION).toBe(session.sessionName);
    expect(env.AGENT_BROWSER_PROFILE).toBe(session.profileDir);
    expect(env.AGENT_BROWSER_IDLE_TIMEOUT_MS).toBe(String(IDLE_MS));
    expect(env.AGENT_BROWSER_NO_VERSION_CHECK).toBe("1");
    expect(env.AGENT_BROWSER_CONFIG).toBe(browserRuntimeConfigPath(sandbox));
    expect(env.AGENT_BROWSER_NAMESPACE).toBeString();
    expect(calls[0].invocation.timeoutMs).toBeGreaterThan(0);
  });

  it("threads cancellation into the CLI invocation", async () => {
    const { manager, calls } = createManager();
    const controller = new AbortController();

    await manager.runCommand(projectA, ["get", "url"], { abortSignal: controller.signal });

    expect(calls[0].invocation.signal).toBe(controller.signal);
  });

  it("registers a screenshot and scrubs its host path in the managed path", async () => {
    const file = path.join(sandbox, "capture.png");
    fs.writeFileSync(file, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const { manager } = createManager({
      runCli: recordingRunner(() => ({ exitCode: 0, stdout: `${file}\n`, stderr: "" })).runner,
    });

    const result = await manager.runCommand(projectA, ["screenshot"]);

    expect(result.action).toBe("screenshot");
    expect(result.screenshot).toMatchObject({ mimeType: "image/png" });
    expect(result.stdout).not.toContain(sandbox);
  });

  it("closes on last tab and keeps the profile for the next open", async () => {
    const { manager, calls } = createManager();
    const session = await manager.ensureSession(projectA);

    expect(await manager.closeSession(projectA)).toBe(true);
    expect(calls[0].args).toEqual(["--session", session.sessionName, "close"]);
    expect(manager.listSessions()).toEqual([]);
    expect(fs.statSync(session.profileDir).isDirectory()).toBe(true);
    expect(await manager.closeSession(projectA)).toBe(false);
  });
});

describe("LRU daemon cap", () => {
  it("closes the least recently used session when a fifth opens", async () => {
    const { manager, calls } = createManager({ maxDaemons: 4 });
    for (const ref of [projectA, projectB, chatA, projectC]) {
      clock += 1;
      await manager.ensureSession(ref);
    }

    clock += 1;
    await manager.ensureSession(projectD);

    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual(["--session", browserSessionName(projectA), "close"]);
    expect(scopeKeys(manager)).toEqual([
      "project:folder-b",
      "conversation:conv-a",
      "project:folder-c",
      "project:folder-d",
    ]);
    // Eviction closes the daemon only; the profile (logins) survives.
    expect(fs.statSync(browserProfileDir(projectA, sandbox)).isDirectory()).toBe(true);
  });

  it("activity moves a scope to the front of the eviction order", async () => {
    const { manager, calls } = createManager({ maxDaemons: 4 });
    for (const ref of [projectA, projectB, chatA, projectC]) {
      clock += 1;
      await manager.ensureSession(ref);
    }

    expect(manager.activity(projectA)).toBe(true);
    clock += 1;
    await manager.ensureSession(projectE);

    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual(["--session", browserSessionName(projectB), "close"]);
    expect(scopeKeys(manager)).toEqual([
      "conversation:conv-a",
      "project:folder-c",
      "project:folder-a",
      "project:folder-e",
    ]);
    // The evicted scope reopens into the same profile.
    clock += 1;
    const reopened = await manager.ensureSession(projectB);
    expect(reopened.profileDir).toBe(browserProfileDir(projectB, sandbox));
  });

  it("never seeks activity for an unmanaged scope", () => {
    const { manager } = createManager();
    expect(manager.activity(projectA)).toBe(false);
  });
});

describe("busy-session safety and command serialization", () => {
  /** A gate the fake CLI waits on, so a command can be held in flight. */
  function heldRunner() {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { runner, calls } = recordingRunner(async (args) => {
      // Closes stay fast; only the command itself is held.
      if (!args.includes("close")) await gate;
      return OK;
    });
    return { runner, calls, release: () => release() };
  }

  it("evicts the LRU idle session, never a busy one", async () => {
    const { runner, calls, release } = heldRunner();
    const { manager } = createManager({ maxDaemons: 4, runCli: runner });
    for (const ref of [projectA, projectB, chatA, projectC]) {
      clock += 1;
      await manager.ensureSession(ref);
    }

    const command = manager.runCommand(projectA, ["get", "url"]);
    while (calls.length < 1) await Bun.sleep(0);
    // Make the busy session the least recently used one: age alone must not
    // make it an eviction victim.
    for (const ref of [projectB, chatA, projectC]) {
      clock += 1;
      await manager.ensureSession(ref);
    }

    clock += 1;
    await manager.ensureSession(projectD);

    const closes = calls.filter((call) => call.args.includes("close"));
    expect(closes).toHaveLength(1);
    expect(closes[0]?.args).toEqual(["--session", browserSessionName(projectB), "close"]);
    expect(scopeKeys(manager)).toContain("project:folder-a");
    expect(scopeKeys(manager)).not.toContain("project:folder-b");

    release();
    await command;
  });

  it("refuses a fifth scope with a typed capacity error when every session is busy", async () => {
    const { runner, calls, release } = heldRunner();
    const { manager } = createManager({ maxDaemons: 4, runCli: runner });
    const scopes = [projectA, projectB, chatA, projectC];
    for (const ref of scopes) {
      clock += 1;
      await manager.ensureSession(ref);
    }

    const commands = scopes.map((ref) => manager.runCommand(ref, ["get", "url"]));
    while (calls.length < scopes.length) await Bun.sleep(0);

    await expect(manager.ensureSession(projectD)).rejects.toMatchObject({ code: "capacity" });
    expect(calls.filter((call) => call.args.includes("close"))).toHaveLength(0);
    expect(manager.listSessions()).toHaveLength(4);
    // The refused open created no profile either.
    expect(fs.existsSync(browserProfileDir(projectD, sandbox))).toBe(false);

    release();
    await Promise.all(commands);
  });

  it("defers a last-tab close until the in-flight command finishes", async () => {
    const { runner, calls, release } = heldRunner();
    const { manager } = createManager({ runCli: runner });
    await manager.ensureSession(projectA);

    const command = manager.runCommand(projectA, ["get", "url"]);
    while (calls.length < 1) await Bun.sleep(0);

    expect(await manager.closeSession(projectA)).toBe(true);
    // Accepted, not performed: no close under the running command.
    expect(calls.filter((call) => call.args.includes("close"))).toHaveLength(0);
    expect(scopeKeys(manager)).toEqual(["project:folder-a"]);

    release();
    await command;

    expect(calls.filter((call) => call.args.includes("close"))).toHaveLength(1);
    expect(manager.listSessions()).toEqual([]);
  });

  it("runs one scope's commands one at a time while different scopes run concurrently", async () => {
    const events: string[] = [];
    const gates: Array<() => void> = [];
    const active = new Map<string, number>();
    const maxActive = new Map<string, number>();
    const { runner } = recordingRunner(async (args) => {
      const scope = args[1] ?? "";
      events.push(`start:${scope}`);
      const running = (active.get(scope) ?? 0) + 1;
      active.set(scope, running);
      maxActive.set(scope, Math.max(maxActive.get(scope) ?? 0, running));
      await new Promise<void>((resolve) => gates.push(resolve));
      active.set(scope, (active.get(scope) ?? 0) - 1);
      events.push(`end:${scope}`);
      return OK;
    });
    const { manager } = createManager({ runCli: runner });
    const nameA = browserSessionName(projectA);
    const nameB = browserSessionName(projectB);

    const firstA = manager.runCommand(projectA, ["get", "url"]);
    const secondA = manager.runCommand(projectA, ["get", "title"]);
    const otherB = manager.runCommand(projectB, ["get", "url"]);
    while (events.filter((event) => event.startsWith("start:")).length < 2) {
      await Bun.sleep(0);
    }

    // One command per scope runs, and the two scopes run at the same time.
    expect(events).toEqual([`start:${nameA}`, `start:${nameB}`]);
    expect(maxActive.get(nameA)).toBe(1);
    expect(maxActive.get(nameB)).toBe(1);

    gates[0]!(); // finish A's first command; A's second may now start
    await Bun.sleep(0);
    expect(events).toEqual([`start:${nameA}`, `start:${nameB}`, `end:${nameA}`, `start:${nameA}`]);

    gates[1]!(); // finish B
    gates[2]!(); // finish A's second command
    await Promise.all([firstA, secondA, otherB]);

    expect(maxActive.get(nameA)).toBe(1);
    expect(maxActive.get(nameB)).toBe(1);
  });
});

describe("compound operations (runExclusive)", () => {
  it("holds the scope's slot across the whole task, including several CLI calls", async () => {
    const events: string[] = [];
    const gates: Array<() => void> = [];
    const { runner } = recordingRunner(async (args) => {
      const command = args.slice(2).join(" ");
      events.push(`start:${command}`);
      await new Promise<void>((resolve) => gates.push(resolve));
      events.push(`end:${command}`);
      return OK;
    });
    const { manager } = createManager({ runCli: runner });

    const compound = manager.runExclusive(projectA, async (run) => {
      await run(["first"]);
      await run(["second"]);
    });
    const queued = manager.runCommand(projectA, ["third"]);

    while (gates.length < 1) await Bun.sleep(0);
    expect(events).toEqual(["start:first"]);

    gates[0]!();
    while (gates.length < 2) await Bun.sleep(0);
    // The task's second call runs inside the same held slot; the plain
    // command queued behind it has not started.
    expect(events).toEqual(["start:first", "end:first", "start:second"]);

    gates[1]!();
    await compound;
    while (gates.length < 3) await Bun.sleep(0);
    expect(events).toEqual([
      "start:first",
      "end:first",
      "start:second",
      "end:second",
      "start:third",
    ]);

    gates[2]!();
    await queued;
  });

  it("leaves different scopes independent inside compound tasks", async () => {
    const events: string[] = [];
    const gates = new Map<string, () => void>();
    const { runner } = recordingRunner(async (args) => {
      const session = args[1] ?? "";
      events.push(`start:${session}`);
      await new Promise<void>((resolve) => gates.set(session, resolve));
      events.push(`end:${session}`);
      return OK;
    });
    const { manager } = createManager({ runCli: runner });
    const nameA = browserSessionName(projectA);
    const nameB = browserSessionName(projectB);

    const a = manager.runExclusive(projectA, (run) => run(["get", "url"]));
    const b = manager.runExclusive(projectB, (run) => run(["get", "url"]));

    while (gates.size < 2) await Bun.sleep(0);
    // Both scopes are inside their slot at the same time: the slot is
    // per-scope, not a global lock.
    expect(events).toEqual([`start:${nameA}`, `start:${nameB}`]);

    gates.get(nameA)!();
    gates.get(nameB)!();
    await Promise.all([a, b]);
  });
});

describe("idle reaper", () => {
  it("closes only sessions idle for the whole window", async () => {
    const { manager, calls } = createManager({ idleTimeoutMs: IDLE_MS });
    clock = 0;
    await manager.ensureSession(projectA);
    clock = 5 * 60_000;
    await manager.ensureSession(projectB);

    expect(await manager.reapIdle(20 * 60_000 + 1)).toEqual(["project:folder-a"]);
    expect(calls.map((call) => call.args)).toEqual([
      ["--session", browserSessionName(projectA), "close"],
    ]);
    expect(scopeKeys(manager)).toEqual(["project:folder-b"]);

    expect(await manager.reapIdle(25 * 60_000 + 1)).toEqual(["project:folder-b"]);
  });

  it("activity resets the idle clock", async () => {
    const { manager } = createManager({ idleTimeoutMs: IDLE_MS });
    clock = 0;
    await manager.ensureSession(projectA);

    clock = 19 * 60_000;
    expect(manager.activity(projectA)).toBe(true);
    clock = 20 * 60_000 + 1;
    expect(await manager.reapIdle()).toEqual([]);

    clock = 39 * 60_000 + 2;
    expect(await manager.reapIdle()).toEqual(["project:folder-a"]);
  });

  it("never reaps a session with a command in flight", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { runner } = recordingRunner(async () => {
      await gate;
      return OK;
    });
    const { manager } = createManager({ idleTimeoutMs: IDLE_MS, runCli: runner });
    clock = 0;
    await manager.ensureSession(projectA);

    const command = manager.runCommand(projectA, ["get", "url"]);
    clock = 21 * 60_000;
    expect(await manager.reapIdle()).toEqual([]);

    release();
    await command;
    clock += IDLE_MS + 1;
    expect(await manager.reapIdle()).toEqual(["project:folder-a"]);
  });

  it("does nothing once shutdown started", async () => {
    const { manager, calls } = createManager({ idleTimeoutMs: IDLE_MS });
    await manager.ensureSession(projectA);
    await manager.shutdownAll();

    clock = 10 * IDLE_MS;
    expect(await manager.reapIdle()).toEqual([]);
    expect(calls).toHaveLength(1); // only the shutdown close
  });
});

describe("shutdown latch", () => {
  it("refuses new sessions and creates no profile after teardown starts", async () => {
    const { manager } = createManager();
    await manager.shutdownAll();

    expect(manager.isShuttingDown()).toBe(true);
    await expect(manager.ensureSession(projectA)).rejects.toBeInstanceOf(
      BrowserSessionManagerError,
    );
    await expect(manager.ensureSession(projectA)).rejects.toMatchObject({
      code: "shutting_down",
    });
    expect(fs.existsSync(browserProfileDir(projectA, sandbox))).toBe(false);
  });

  it("closes every session, clears state and is idempotent", async () => {
    const { manager, calls } = createManager();
    await manager.ensureSession(projectA);
    await manager.ensureSession(projectB);

    expect(await manager.shutdownAll()).toBe(2);
    expect(calls).toHaveLength(2);
    expect(manager.listSessions()).toEqual([]);

    expect(await manager.shutdownAll()).toBe(2);
    expect(calls).toHaveLength(2);
  });

  it("keeps closing when one close fails", async () => {
    const { runner } = recordingRunner((args) => {
      if (args.includes(browserSessionName(projectA))) throw new Error("cli failed");
      return OK;
    });
    const manager = new BrowserSessionManager({
      dataDir: sandbox,
      now: () => clock,
      startReaper: false,
      runCli: runner,
    });
    await manager.ensureSession(projectA);
    await manager.ensureSession(projectB);

    expect(await manager.shutdownAll()).toBe(1);
    expect(manager.listSessions()).toEqual([]);
  });

  it("counts a non-zero close exit as a failed close", async () => {
    const { runner } = recordingRunner(() => ({ exitCode: 1, stdout: "", stderr: "no" }));
    const manager = new BrowserSessionManager({
      dataDir: sandbox,
      now: () => clock,
      startReaper: false,
      runCli: runner,
    });
    await manager.ensureSession(projectA);
    expect(await manager.shutdownAll()).toBe(0);
  });
});

describe("conversation resolution", () => {
  it("keys by the resolved scope, so project chats share and simple chats isolate", async () => {
    const manager = new BrowserSessionManager({
      dataDir: sandbox,
      now: () => clock,
      startReaper: false,
      runCli: recordingRunner().runner,
      resolveScopeRef: async (conversationId) =>
        conversationId.startsWith("project-chat")
          ? projectA
          : { kind: "conversation", conversationId },
    });

    const first = await manager.ensureSessionForConversation("project-chat-1");
    const second = await manager.ensureSessionForConversation("project-chat-2");
    const simple = await manager.ensureSessionForConversation("simple-1");

    expect(first.scopeKey).toBe("project:folder-a");
    expect(second.sessionName).toBe(first.sessionName);
    expect(simple.scopeKey).toBe("conversation:simple-1");
    expect(manager.listSessions()).toHaveLength(2);
  });

  it("runs a command in the resolved scope's session", async () => {
    const { runner, calls } = recordingRunner();
    const manager = new BrowserSessionManager({
      dataDir: sandbox,
      now: () => clock,
      startReaper: false,
      runCli: runner,
      resolveScopeRef: async () => projectA,
    });

    const result = await manager.runCommandForConversation("conv-1", ["get", "url"]);

    expect(result).toMatchObject({ action: "get", ok: true, exitCode: 0 });
    expect(calls[0].args).toEqual(["--session", browserSessionName(projectA), "get", "url"]);
  });
});
