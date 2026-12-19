/**
 * Cross-scope proof for the OpenCode browser bridge, at the plugin boundary.
 *
 * The real chain runs here: the emitted plugin (imported from the sandboxed
 * DATA_DIR) -> HTTP over loopback -> the bridge route -> (service owner,
 * session id) pair lookup -> the conversation's workspace scope -> a managed
 * browser session. Two conversations in different projects must resolve to
 * different Agent Browser sessions, and a pointer naming the wrong service
 * owner must be refused rather than mapped onto anything.
 *
 * The browser CLI is a recording fake, so no browser launches; the bridge
 * pointer and the plugin live in this file's DATA_DIR sandbox.
 */
import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { Hono } from "hono";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createOpenCodeBridgeApp } from "@/routes/opencodeBridge.ts";
import { BrowserSessionManager, browserSessionName } from "@/services/browser/sessionManager.ts";
import { BrowserTabService } from "@/services/browser/tabs.ts";
import { folderService } from "@/services/folders.ts";
import { conversationService } from "@/services/storage";
import {
  BRIDGE_POINTER_FILE,
  BROWSER_PLUGIN_ENTRY_FILE,
  createBridgePointerWriter,
  provisionBrowserPlugin,
} from "@/services/opencode/browserPluginProvisioning.ts";
import { conversationInput } from "../../helpers/conversation-fixtures";

const BRIDGE_PATH = "/api/internal/opencode-browser";

/** One tool as registered by the emitted plugin. */
interface PluginTool {
  readonly name: string;
  execute(input: unknown, context: ExecuteContext): Promise<{ content: string }>;
}

/** The executor context OpenCode hands to a tool (subset used here). */
interface ExecuteContext {
  readonly sessionID: string;
  readonly agent: string;
  readonly messageID: string;
  readonly id: string;
  readonly signal: AbortSignal;
  progress(update: { readonly status?: string }): Promise<void>;
}

/** The emitted module's default export. */
interface EmittedPlugin {
  setup(ctx: {
    permission: { assert(input: unknown): Promise<void> };
    tool: {
      transform(callback: (editor: { add(tool: PluginTool): void }) => void): Promise<unknown>;
    };
  }): Promise<void>;
}

let plugin: EmittedPlugin;
let manager: BrowserSessionManager | null = null;
let server: ReturnType<typeof Bun.serve> | null = null;
let recordedCalls: string[][] = [];
const createdDirs: string[] = [];

/** A project-scoped OpenCode conversation bound to one session id. */
async function projectConversation(sessionId: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-bridge-cross-scope-"));
  createdDirs.push(root);
  const folder = await folderService.openFolder({ path: root });
  const conversation = await conversationService.create(
    conversationInput({
      title: `OpenCode chat ${sessionId}`,
      engine: "opencode",
      workspaceMode: "project",
      workspaceFolderId: folder.id,
      opencodeSessionId: sessionId,
      opencodeServiceOwner: "local",
    }),
  );
  return { conversation, ref: { kind: "project" as const, folderId: folder.id } };
}

/** The trusted executor context for a session. */
function executeContext(sessionID: string): ExecuteContext {
  return {
    sessionID,
    agent: "build",
    messageID: "msg_cross_scope",
    id: "call_cross_scope",
    signal: new AbortController().signal,
    progress: async () => {},
  };
}

/**
 * Boot the real bridge route on a loopback listener with a recording fake CLI,
 * publish the pointer, and register the emitted plugin's tools.
 */
async function bootPluginAgainstBridge(): Promise<{
  browser: PluginTool;
  port: number;
}> {
  recordedCalls = [];
  manager = new BrowserSessionManager({
    startReaper: false,
    now: () => 0,
    runCli: async (args) => {
      recordedCalls.push(args);
      return { exitCode: 0, stdout: "page text", stderr: "" };
    },
  });
  const tabs = new BrowserTabService({ manager });
  const app = new Hono();
  app.route(BRIDGE_PATH, createOpenCodeBridgeApp({ sessions: manager, tabs }));
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => app.fetch(req) });
  const port = server.port ?? 0;
  createBridgePointerWriter().write(port);

  const registered: PluginTool[] = [];
  await plugin.setup({
    permission: { assert: async () => {} },
    tool: {
      transform: async (callback) => {
        callback({ add: (added) => registered.push(added) });
        return { dispose: async () => {} };
      },
    },
  });
  const browser = registered.find((candidate) => candidate.name === "browser");
  if (!browser) throw new Error("browser tool not registered");
  return { browser, port };
}

beforeAll(async () => {
  provisionBrowserPlugin();
  const module = (await import(pathToFileURL(BROWSER_PLUGIN_ENTRY_FILE).href)) as {
    default: EmittedPlugin;
  };
  plugin = module.default;
});

afterEach(async () => {
  await manager?.shutdownAll();
  manager = null;
  server?.stop(true);
  server = null;
  fs.rmSync(BRIDGE_POINTER_FILE, { force: true });
  for (const dir of createdDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  const { threads } = await conversationService.list();
  for (const row of threads) await conversationService.delete(row.id);
  for (const folder of await folderService.listAll()) await folderService.remove(folder.id);
});

describe("OpenCode bridge cross-scope isolation through the plugin", () => {
  it("sends two project conversations to their own browser sessions", async () => {
    const { browser } = await bootPluginAgainstBridge();
    const a = await projectConversation("ses_project_a");
    const b = await projectConversation("ses_project_b");

    const resultA = await browser.execute({ action: "snapshot" }, executeContext("ses_project_a"));
    expect(JSON.parse(resultA.content)).toMatchObject({ action: "snapshot", ok: true });
    const callsA = recordedCalls.splice(0);
    const resultB = await browser.execute({ action: "snapshot" }, executeContext("ses_project_b"));
    expect(JSON.parse(resultB.content)).toMatchObject({ action: "snapshot", ok: true });
    const callsB = recordedCalls.splice(0);

    const nameA = browserSessionName(a.ref);
    const nameB = browserSessionName(b.ref);
    expect(nameA).not.toBe(nameB);
    expect(callsA.length).toBeGreaterThan(0);
    expect(callsB.length).toBeGreaterThan(0);
    for (const call of callsA) expect(call.slice(0, 2)).toEqual(["--session", nameA]);
    for (const call of callsB) expect(call.slice(0, 2)).toEqual(["--session", nameB]);
    // Project A's session never appears in project B's traffic.
    expect(callsB.some((call) => call.includes(nameA))).toBe(false);
  }, 30_000);

  it("refuses an unmapped session and a pointer with the wrong owner", async () => {
    const { browser, port } = await bootPluginAgainstBridge();
    await projectConversation("ses_owner_check");

    // Unknown session id: refused by the bridge, never guessed.
    await expect(
      browser.execute({ action: "snapshot" }, executeContext("ses_unknown")),
    ).rejects.toThrow("session_unmapped");

    // The session exists, but the pointer claims another service owner: the
    // PAIR is the identity, so this is unmapped too.
    createBridgePointerWriter({ owner: "remote:https://other.example" }).write(port);
    await expect(
      browser.execute({ action: "snapshot" }, executeContext("ses_owner_check")),
    ).rejects.toThrow("session_unmapped");

    expect(recordedCalls).toHaveLength(0);
    expect(manager?.listSessions()).toEqual([]);
  }, 30_000);
});
