/**
 * The provisioned OpenCode browser-bridge plugin, exercised as a module.
 *
 * The emitted plugin is written to the sandboxed DATA_DIR, imported, and run
 * with a fake plugin context. A real loopback HTTP server stands in for
 * TBAi's bridge, so what is proven is the whole contract the plugin owns:
 *
 * - setup registers exactly `browser` and `browser_action` through
 *   `ctx.tool.transform`, with the input schemas the bridge route validates;
 * - every execute builds the payload from TRUSTED context only - the session
 *   id from the executor context, the service owner from the bridge pointer -
 *   and forwards the model input verbatim;
 * - `browser_action` asserts permission first; a rejection never reaches the
 *   bridge;
 * - the bridge pointer is read per call: a listener restart (new baseUrl and
 *   new token) is used by the very next call, with no reload and no cache;
 * - a missing or incomplete pointer fails the call instead of guessing.
 *
 * The live OpenCode tool-call path (a real model turn, a real permission
 * prompt) is not reproducible here; that is the remaining live check.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { browserActionSchemaFull, browserReadSchema } from "@/lib/validation.ts";
import {
  BRIDGE_POINTER_FILE,
  BROWSER_PLUGIN_ENTRY_FILE,
  createBridgePointerWriter,
  provisionBrowserPlugin,
  type BrowserBridgePluginPointer,
} from "@/services/opencode/browserPluginProvisioning.ts";

/** The executor context OpenCode hands to a tool, as documented for V2. */
interface ExecuteContext {
  readonly sessionID: string;
  readonly agent: string;
  readonly messageID: string;
  readonly id: string;
  readonly signal: AbortSignal;
  progress(update: { readonly status?: string }): Promise<void>;
}

/** One tool as registered by the emitted plugin. */
interface PluginTool {
  readonly name: string;
  readonly description: string;
  readonly input: Record<string, unknown>;
  execute(input: unknown, context: ExecuteContext): Promise<{ content: string }>;
}

/** The subset of the plugin context this test drives. */
interface PluginContextLike {
  readonly permission: { assert(input: unknown): Promise<void> };
  readonly tool: {
    transform(callback: (editor: { add(tool: PluginTool): void }) => void): Promise<unknown>;
  };
}

/** The emitted module's default export. */
interface EmittedPlugin {
  readonly id: string;
  setup(ctx: PluginContextLike): Promise<void>;
}

/** A recorded bridge request. */
interface RecordedRequest {
  readonly authorization: string | null;
  readonly body: unknown;
}

/** A loopback stand-in for TBAi's bridge route. */
interface FakeBridge {
  readonly port: number;
  readonly requests: RecordedRequest[];
  stop(): void;
}

let plugin: EmittedPlugin;
const bridges: FakeBridge[] = [];

/** Start a fake bridge that answers every call with `result`. */
function startBridge(result: unknown, onRequest?: () => void): FakeBridge {
  const requests: RecordedRequest[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      onRequest?.();
      requests.push({
        authorization: req.headers.get("authorization"),
        body: await req.json(),
      });
      return Response.json({ result });
    },
  });
  const bridge: FakeBridge = {
    port: server.port ?? 0,
    requests,
    stop: () => {
      server.stop(true);
    },
  };
  bridges.push(bridge);
  return bridge;
}

/** Publish a pointer for `port`, optionally with a fresh writer (new token). */
function publishPointer(port: number, owner?: string): BrowserBridgePluginPointer {
  return createBridgePointerWriter(owner === undefined ? {} : { owner }).write(port);
}

/** A model-visible tool input context; identity fields default to trusted values. */
function executeContext(overrides: Partial<ExecuteContext> = {}): ExecuteContext {
  return {
    sessionID: "ses_trusted",
    agent: "build",
    messageID: "msg_trusted",
    id: "call_trusted",
    signal: new AbortController().signal,
    progress: async () => {},
    ...overrides,
  };
}

/** Run the plugin's setup with a fake context and return its tools by name. */
async function registerTools(
  assert: (input: unknown) => Promise<void>,
): Promise<Map<string, PluginTool>> {
  const added: PluginTool[] = [];
  await plugin.setup({
    permission: { assert },
    tool: {
      transform: async (callback) => {
        callback({ add: (tool) => added.push(tool) });
        return { dispose: async () => {} };
      },
    },
  });
  return new Map(added.map((tool) => [tool.name, tool]));
}

/** The tool with this name, failing loudly when the plugin did not register it. */
function toolNamed(tools: Map<string, PluginTool>, name: string): PluginTool {
  const tool = tools.get(name);
  if (!tool) throw new Error(`tool ${name} not registered`);
  return tool;
}

/** The recorded body of one bridge request. */
function requestBody(bridge: FakeBridge, index = 0): Record<string, unknown> {
  const request = bridge.requests[index];
  if (!request) throw new Error(`bridge request ${index} missing`);
  return request.body as Record<string, unknown>;
}

/** The JSON schema the emitted tool must advertise for a Zod input. */
function expectedInputSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

beforeAll(async () => {
  provisionBrowserPlugin();
  const module = (await import(pathToFileURL(BROWSER_PLUGIN_ENTRY_FILE).href)) as {
    default: EmittedPlugin;
  };
  plugin = module.default;
});

afterEach(() => {
  for (const bridge of bridges.splice(0)) bridge.stop();
  fs.rmSync(BRIDGE_POINTER_FILE, { force: true });
});

afterAll(() => {
  fs.rmSync(BRIDGE_POINTER_FILE, { force: true });
});

describe("provisioned plugin tools", () => {
  it("registers browser and browser_action with the bridge's own input schemas", async () => {
    const tools = await registerTools(async () => {});
    expect([...tools.keys()].sort()).toEqual(["browser", "browser_action"]);

    const browser = toolNamed(tools, "browser");
    const action = toolNamed(tools, "browser_action");
    expect(browser.input).toEqual(expectedInputSchema(browserReadSchema));
    expect(action.input).toEqual(expectedInputSchema(browserActionSchemaFull));
    // The model can choose neither half of the (owner, session) identity.
    for (const tool of [browser, action]) {
      const properties = (tool.input.properties ?? {}) as Record<string, unknown>;
      expect(Object.keys(properties)).not.toContain("sessionID");
      expect(Object.keys(properties)).not.toContain("serviceOwner");
    }
  });

  it("dispatches to the bridge with the trusted owner/session pair and returns the result", async () => {
    const bridge = startBridge({ action: "snapshot", ok: true, stdout: "page text" });
    const pointer = publishPointer(bridge.port);
    const tools = await registerTools(async () => {});

    const result = await toolNamed(tools, "browser").execute(
      { action: "snapshot" },
      executeContext({ sessionID: "ses_alpha" }),
    );

    expect(bridge.requests).toHaveLength(1);
    expect(bridge.requests[0]?.authorization).toBe(`Bearer ${pointer.token}`);
    expect(bridge.requests[0]?.body).toEqual({
      serviceOwner: "local",
      sessionID: "ses_alpha",
      tool: "browser",
      input: { action: "snapshot" },
    });
    expect(result).toEqual({
      content: JSON.stringify({ action: "snapshot", ok: true, stdout: "page text" }),
    });
  });

  it("keeps identity out of model reach even when the input tries to smuggle it", async () => {
    const bridge = startBridge({ ok: true });
    publishPointer(bridge.port);
    const tools = await registerTools(async () => {});

    await toolNamed(tools, "browser").execute(
      {
        action: "snapshot",
        sessionID: "ses_model_supplied",
        serviceOwner: "remote:https://evil.example",
      },
      executeContext({ sessionID: "ses_trusted" }),
    );

    const body = requestBody(bridge);
    expect(body.serviceOwner).toBe("local");
    expect(body.sessionID).toBe("ses_trusted");
    // The model's fields stay inside the untrusted input the bridge validates.
    expect(body.input).toEqual({
      action: "snapshot",
      sessionID: "ses_model_supplied",
      serviceOwner: "remote:https://evil.example",
    });
  });

  it("asserts permission for browser_action before calling the bridge", async () => {
    const order: string[] = [];
    const bridge = startBridge({ ok: true }, () => order.push("bridge"));
    publishPointer(bridge.port);
    const asserted: unknown[] = [];
    const tools = await registerTools(async (input) => {
      order.push("assert");
      asserted.push(input);
    });

    const context = executeContext();
    await toolNamed(tools, "browser_action").execute({ action: "click", ref: "e1" }, context);

    expect(order).toEqual(["assert", "bridge"]);
    expect(asserted).toEqual([
      {
        sessionID: context.sessionID,
        agent: context.agent,
        source: { type: "tool", messageID: context.messageID, id: context.id },
        action: "browser_action",
        resources: ["click"],
      },
    ]);
    expect(bridge.requests).toHaveLength(1);
    expect(requestBody(bridge).tool).toBe("browser_action");
  });

  it("never reaches the bridge when the permission is rejected", async () => {
    const bridge = startBridge({ ok: true });
    publishPointer(bridge.port);
    const tools = await registerTools(async () => {
      throw new Error("permission rejected");
    });

    await expect(
      toolNamed(tools, "browser_action").execute({ action: "click", ref: "e1" }, executeContext()),
    ).rejects.toThrow("permission rejected");
    expect(bridge.requests).toHaveLength(0);
  });

  it("picks up a listener restart on the next call (pointer is never cached)", async () => {
    const first = startBridge({ from: "first" });
    publishPointer(first.port);
    const tools = await registerTools(async () => {});
    const browser = toolNamed(tools, "browser");

    await browser.execute({ action: "snapshot" }, executeContext());
    expect(first.requests).toHaveLength(1);

    // The listener moved: new port, new launch token.
    const second = startBridge({ from: "second" });
    const movedPointer = publishPointer(second.port);

    const result = await browser.execute({ action: "snapshot" }, executeContext());
    expect(first.requests).toHaveLength(1);
    expect(second.requests).toHaveLength(1);
    expect(second.requests[0]?.authorization).toBe(`Bearer ${movedPointer.token}`);
    expect(result.content).toBe(JSON.stringify({ from: "second" }));
  });

  it("refuses a missing or incomplete pointer instead of guessing an origin", async () => {
    const tools = await registerTools(async () => {});
    const browser = toolNamed(tools, "browser");
    fs.rmSync(BRIDGE_POINTER_FILE, { force: true });
    await expect(browser.execute({ action: "snapshot" }, executeContext())).rejects.toThrow(
      "bridge",
    );

    // Version 1 shape without the owner: the plugin must not call the bridge.
    const bridge = startBridge({ ok: true });
    fs.writeFileSync(
      BRIDGE_POINTER_FILE,
      JSON.stringify({ version: 1, baseUrl: `http://127.0.0.1:${bridge.port}`, token: "t" }),
    );
    await expect(browser.execute({ action: "snapshot" }, executeContext())).rejects.toThrow(
      "pointer is incomplete",
    );
    expect(bridge.requests).toHaveLength(0);
  });
});
