import { describe, it, expect, afterAll } from "bun:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
  InMemoryTransport,
  McpServer,
  Server,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { mcpManager } from "@/services/mcp/manager.ts";
import { logger } from "@/lib/logger.ts";
import { createFixtureServer } from "../../fixtures/everything-server.ts";
import { serveStatelessMcpRequest } from "../../helpers/mcp-http-fixture.ts";

// DB isolation guard: tests/setup.ts (bunfig preload) redirects DATA_DIR to tmp.
describe("test isolation", () => {
  it("uses an isolated DATA_DIR, never the developer database", () => {
    expect(process.env.DATA_DIR ?? "").toContain("tbai-test");
  });
});

describe("v2 client over InMemoryTransport (era negotiation)", () => {
  it("connects, negotiates legacy era, discovers tools/resources/prompts", async () => {
    const server = createFixtureServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);

    const client = new Client(
      { name: "tbai-test", version: "1.0.0" },
      { versionNegotiation: { mode: "auto" }, capabilities: { roots: { listChanged: true } } },
    );
    await client.connect(clientTransport);

    expect(client.getProtocolEra()).toBe("legacy");
    const caps = client.getServerCapabilities();
    expect(caps?.tools).toBeDefined();
    expect(caps?.resources).toBeDefined();
    expect(caps?.prompts).toBeDefined();

    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toContain("echo");

    const resources = await client.listResources();
    expect(resources.resources.map((r) => r.uri)).toContain("fixture://config");

    const read = await client.readResource({ uri: "fixture://config" });
    const block = read.contents[0];
    expect(block && "text" in block ? block.text : "").toBe("v1");

    const prompts = await client.listPrompts();
    expect(prompts.prompts.map((p) => p.name)).toContain("greeting");

    const prompt = await client.getPrompt({ name: "greeting", arguments: { name: "World" } });
    expect(prompt.messages.length).toBeGreaterThan(0);

    await client.close();
    await server.close();
  });

  it("executes tools and surfaces tool-level errors as isError", async () => {
    const server = createFixtureServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "tbai-test", version: "1.0.0" });
    await client.connect(clientTransport);

    const ok = await client.callTool({ name: "echo", arguments: { text: "hello" } });
    expect(JSON.stringify(ok)).toContain("hello");

    const bad = await client.callTool({ name: "fail", arguments: {} });
    expect(bad.isError).toBe(true);

    await client.close();
    await server.close();
  });

  it("answers roots/list and sends roots list-changed without error", async () => {
    const server = createFixtureServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client(
      { name: "tbai-test", version: "1.0.0" },
      { capabilities: { roots: { listChanged: true } } },
    );
    client.setRequestHandler("roots/list", () => ({
      roots: [{ uri: "file:///tmp" }],
    }));
    await client.connect(clientTransport);
    await client.sendRootsListChanged();
    await client.close();
    await server.close();
  });

  it("listTools() auto-follows server pagination: every page aggregated, no nextCursor in the result", async () => {
    // The reference McpServer returns all tools in one page, so a cursor
    // walk cannot be observed through it. The low-level Server lets this
    // fixture own the tools/list handler and emit one page at a time with
    // a nextCursor — the client's no-cursor listTools() must follow the
    // cursor to the end and hand back the complete aggregate (v2.3.1:
    // ClientOptions.listMaxPages caps the walk; 2 pages is far inside it).
    const ALL = ["alpha", "beta", "gamma", "delta"];
    const PAGE_SIZE = 2;
    const server = new Server(
      { name: "fixture-paged", version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler("tools/list", (request) => {
      const start = request.params?.cursor ? Number(request.params.cursor) : 0;
      const next = start + PAGE_SIZE;
      return {
        tools: ALL.slice(start, next).map((name) => ({
          name,
          inputSchema: { type: "object" as const, properties: {} },
        })),
        ...(next < ALL.length ? { nextCursor: String(next) } : {}),
      };
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    try {
      const client = new Client(
        { name: "tbai-test", version: "1.0.0" },
        { versionNegotiation: { mode: "auto" } },
      );
      await client.connect(clientTransport);
      const result = await client.listTools();
      expect(result.tools.map((t) => t.name)).toEqual(ALL);
      // The aggregate carries no nextCursor: the walk terminated on its own.
      expect(result.nextCursor).toBeUndefined();
      await client.close();
    } finally {
      await server.close();
    }
  }, 20000);
});

describe("Ajv/fast-uri $ref schemas (SDK 2.5.0)", () => {
  // SDK 2.5.0 bundles Ajv 8.18 with fast-uri 3.1.9, which rejects some
  // $id/$ref forms the older validator accepted. The client compiles each
  // tool's outputSchema lazily at callTool time; a compile failure must
  // surface as a clear InvalidParams error naming the tool — never a silent
  // skip — while ordinary internal $ref schemas keep working end to end.
  function refFixtureServer(outputSchema: Record<string, unknown>): Server {
    const server = new Server(
      { name: "fixture-ref", version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler("tools/list", () => ({
      tools: [
        {
          name: "ref_tool",
          description: "Tool whose outputSchema is supplied by the test.",
          inputSchema: { type: "object" as const, properties: { text: { type: "string" } } },
          outputSchema,
        },
      ],
    }));
    server.setRequestHandler("tools/call", (request) => {
      const args = request.params.arguments as { text?: string } | undefined;
      const text = args?.text ?? "";
      return {
        content: [{ type: "text" as const, text }],
        structuredContent: { echoed: text },
      };
    });
    return server;
  }

  it("accepts a tool whose outputSchema uses an internal $ref and validates structuredContent against it", async () => {
    const server = refFixtureServer({
      type: "object",
      properties: { echoed: { $ref: "#/$defs/echoed" } },
      required: ["echoed"],
      $defs: { echoed: { type: "string" } },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "tbai-test", version: "1.0.0" });
    await client.connect(clientTransport);
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name)).toContain("ref_tool");

      const result = await client.callTool({ name: "ref_tool", arguments: { text: "ref-ok" } });
      expect(result.structuredContent).toEqual({ echoed: "ref-ok" });
      const block = Array.isArray(result.content) ? result.content[0] : undefined;
      expect(block && "text" in block ? block.text : "").toBe("ref-ok");
    } finally {
      await client.close();
      await server.close();
    }
  }, 20000);

  it("surfaces a clear invalid-outputSchema error for an unresolvable external $ref (no silent swallow)", async () => {
    const server = refFixtureServer({
      type: "object",
      properties: { echoed: { $ref: "https://example.com/schemas/echoed.json" } },
      required: ["echoed"],
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "tbai-test", version: "1.0.0" });
    await client.connect(clientTransport);
    try {
      // Listing still works: the schema is only compiled at call time.
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name)).toContain("ref_tool");

      await expect(
        client.callTool({ name: "ref_tool", arguments: { text: "ref-bad" } }),
      ).rejects.toThrow(/invalid outputSchema/);
    } finally {
      await client.close();
      await server.close();
    }
  }, 20000);
});

describe("Streamable HTTP round-trip (real Bun server)", () => {
  it("connects, negotiates and calls a tool over HTTP", async () => {
    const httpServer = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const url = new URL(req.url);
        if (url.pathname === "/mcp") {
          return serveStatelessMcpRequest(() => {
            const reqServer = new McpServer({ name: "fixture-http", version: "1.0.0" });
            reqServer.registerTool("ping_tool", { description: "Returns pong." }, async () => ({
              content: [{ type: "text" as const, text: "pong" }],
            }));
            return reqServer;
          }, req);
        }
        return new Response("nf", { status: 404 });
      },
    });
    try {
      const client = new Client(
        { name: "tbai-test", version: "1.0.0" },
        { versionNegotiation: { mode: "auto" } },
      );
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`http://localhost:${httpServer.port}/mcp`)),
      );
      expect(client.getProtocolEra()).toBe("legacy");
      const result = await client.callTool({ name: "ping_tool", arguments: {} });
      const block = Array.isArray(result.content) ? result.content[0] : undefined;
      expect(block && "text" in block ? block.text : "").toBe("pong");
      await client.close();
    } finally {
      httpServer.stop(true);
    }
  }, 20000);
});

describe("F3 — unexpected session/transport loss", () => {
  it("transitions to error and reconnects when transport closes unexpectedly", async () => {
    const id = await createStdioFixture("v2-session-loss");
    try {
      // 1. Verify initial connected state and capture lastConnectedAt
      const conn = (mcpManager as any).connections.get(id);
      expect(conn).toBeDefined();
      expect(conn.status).toBe("connected");
      const initialConnectedAt = conn.lastConnectedAt;
      expect(typeof initialConnectedAt).toBe("number");

      // Verify child process exists on stdio transport
      const pid = conn.transport.pid;
      expect(typeof pid).toBe("number");
      expect(pid).toBeGreaterThan(0);

      const cutoff = logger.lastSeq;

      // 2. Kill the child process directly (simulating unexpected process crash / kill)
      process.kill(pid, "SIGTERM");

      // 3. Wait for the manager to observe the loss.
      //
      // The state machine is: onclose -> status "error" + the connect-error
      // log + scheduleReconnect(id) (a 5s retry timer, one attempt). Two things
      // make a fixed 5s window wrong:
      //
      // - 5s IS the retry delay. A 50 x 100 ms window therefore expired at the
      //   same instant the retry was due, so a close that took longer to be
      //   detected than the delay left no observation time at all (measured
      //   6-12 ms locally, but seconds under CI load: the 5,735 ms failure).
      // - Status is only "error" until the reconnect completes, so polling the
      //   log and reading status once afterwards is itself a race.
      //
      // So both markers are observed inside ONE deadline-bounded loop: the
      // durable structured log entry (emitted synchronously inside onclose,
      // before the timer is armed) and the "error" status with its message.
      // The contract is unchanged - the transition must be observed - only the
      // window is no longer coupled to the retry delay.
      const observationDeadlineMs = 30_000;
      const observationStartedAt = Date.now();
      let errorLogs: ReturnType<typeof logger.getRecentEntries> = [];
      let errorStatus: ReturnType<typeof mcpManager.getStatuses>[number] | undefined;
      while (Date.now() - observationStartedAt < observationDeadlineMs) {
        errorLogs = logger
          .getRecentEntries(cutoff)
          .filter(
            (e) =>
              e.event === "mcp.operation" &&
              e.op === "connect" &&
              e.outcome === "error" &&
              e.mcpServer === "v2-session-loss",
          );
        const current = mcpManager.getStatuses().find((s) => s.id === id);
        if (current?.status === "error") errorStatus = current;
        if (errorLogs.length >= 1 && errorStatus) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(
        errorLogs.length,
        `no connect-error log within ${observationDeadlineMs} ms of the transport loss`,
      ).toBeGreaterThanOrEqual(1);
      expect(errorLogs[0].message).toContain("Transport closed unexpectedly");

      // 3b. The onclose handler sets status "error" synchronously before
      // arming the timer, and "Transport closed unexpectedly" is its literal
      // message. Assert the state transition itself was observed.
      expect(errorStatus?.status).toBe("error");
      expect(errorStatus?.error).toBe("Transport closed unexpectedly");

      // 4. Wait for the auto-reconnect to succeed. The retry timer fires
      // exactly once (one attempt); scheduleReconnect logs "op=reconnect
      // outcome=started" at fire time - that entry is the marker the delay
      // has elapsed and the connect attempt has begun, which removes the
      // load-dependent flake of waiting for a wall-clock window.
      //
      // Transport readiness is not capability readiness. `runConnect()` sets
      // status "connected" immediately after `client.connect()` resolves and
      // only then awaits discovery, which talks to a freshly spawned child; on
      // a loaded runner that gap was 290 ms in CI. Reading `getAiTools()` the
      // instant status flipped therefore observed an empty tool list while the
      // reconnect itself was still succeeding: in CI the read happened at
      // 47.902 s and beat that attempt's own `outcome=ok` line, which is only
      // emitted after discovery. The loop waits for the tool this case needs,
      // not for the transport flag.
      let toolsReady = false;
      for (let i = 0; i < 80; i++) {
        const started = logger
          .getRecentEntries(cutoff)
          .some(
            (e) =>
              e.event === "mcp.operation" &&
              e.op === "reconnect" &&
              e.outcome === "started" &&
              e.mcpServer === "v2-session-loss",
          );
        const st = mcpManager.getStatuses().find((s) => s.id === id);
        toolsReady = st?.tools.some((t) => t.name === "echo") ?? false;
        if (started && st?.status === "connected" && toolsReady) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      expect(toolsReady).toBe(true);
      const reconnectedConn = (mcpManager as any).connections.get(id);
      expect(reconnectedConn?.status).toBe("connected");
      expect(reconnectedConn?.lastConnectedAt).toBeGreaterThan(initialConnectedAt!);

      // 5. Assert the recovered connection can successfully execute a tool call
      const tools = mcpManager.getAiTools();
      const toolName = `mcp__${id}__echo`;
      expect(tools[toolName]).toBeDefined();
      const res = await tools[toolName].execute({ text: "recovered-hello" }, {});
      expect(String(res)).toContain("recovered-hello");
    } finally {
      await mcpManager.disconnect(id);
    }
  }, 45000);

  it("does not reconnect on intentional disconnect", async () => {
    const id = await createStdioFixture("v2-intentional-disconnect");
    try {
      const conn = (mcpManager as any).connections.get(id);
      expect(conn?.status).toBe("connected");

      const cutoff = logger.lastSeq;

      // Intentional disconnect should NOT trigger reconnect
      await mcpManager.disconnect(id);
      expect(mcpManager.getStatuses().find((s) => s.id === id)?.status).toBe("disconnected");

      // Wait 6 seconds (exceeding the 5s RECONNECT_DELAY_MS)
      await new Promise((r) => setTimeout(r, 6000));

      // Status must remain disconnected
      const st = mcpManager.getStatuses().find((s) => s.id === id);
      expect(st?.status).toBe("disconnected");

      // No reconnect operation should have started
      const reconnectLogs = logger
        .getRecentEntries(cutoff)
        .filter(
          (e) =>
            e.event === "mcp.operation" &&
            e.op === "reconnect" &&
            e.mcpServer === "v2-intentional-disconnect",
        );
      expect(reconnectLogs.length).toBe(0);
    } finally {
      await mcpManager.disconnect(id);
    }
  }, 30000);
});

const createdIds: string[] = [];
afterAll(async () => {
  for (const id of createdIds) {
    try {
      mcpManager.deleteConfig(id);
    } catch {
      /* ignore */
    }
  }
});

async function createStdioFixture(name: string) {
  const created = mcpManager.createConfig({
    name,
    transport: "stdio",
    command: "bun",
    args: ["run", "tests/fixtures/everything-server.ts", "stdio"],
    enabled: true,
    autoConnect: false,
  });
  createdIds.push(created.id);
  await mcpManager.connect(created.id);
  // connect() is async fire-and-record; poll for terminal state.
  for (let i = 0; i < 100; i++) {
    const st = mcpManager.getStatuses().find((s) => s.id === created.id);
    if (st?.status === "connected" || st?.status === "error") return created.id;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`fixture ${name} never reached terminal state`);
}

describe("canonical manager lifecycle over STDIO (v2)", () => {
  it("connects with auto era negotiation and snapshots capabilities", async () => {
    const id = await createStdioFixture("v2-stdio-1");
    const st = mcpManager.getStatuses().find((s) => s.id === id);
    expect(st?.status).toBe("connected");
    expect(st?.protocolEra).toBe("legacy");
    expect(st?.tools.some((t) => t.name === "echo")).toBe(true);
    expect(st?.resources.some((r) => r.uri === "fixture://config")).toBe(true);
    expect(st?.prompts.some((p) => p.name === "greeting")).toBe(true);
    await mcpManager.disconnect(id);
    expect(mcpManager.getStatuses().find((s) => s.id === id)?.status).toBe("disconnected");
  }, 30000);

  it("bridges server tools to AI SDK tools with namespacing; errors throw", async () => {
    const id = await createStdioFixture("v2-stdio-2");
    try {
      const tools = mcpManager.getAiTools();
      const name = `mcp__${id}__echo`;
      expect(tools[name]).toBeDefined();
      const out = await tools[name].execute({ text: "bridge-works" }, {});
      expect(String(out)).toContain("bridge-works");
      try {
        await tools[`mcp__${id}__fail`].execute({}, {});
        expect(true).toBe(false); // should have thrown
      } catch (e: any) {
        expect(e.message).toBe("intentional failure");
      }
    } finally {
      await mcpManager.disconnect(id);
    }
  }, 30000);

  it("routes server elicitation to the pending map and resolves via UI action", async () => {
    const id = await createStdioFixture("v2-stdio-3");
    try {
      const tools = mcpManager.getAiTools();
      const pending = tools[`mcp__${id}__ask_user`].execute(
        {},
        { toolCallId: "t-elicit", messages: [] },
      );
      let info: ReturnType<typeof mcpManager.getPendingElicitation>;
      for (let i = 0; i < 100; i++) {
        info = mcpManager.getPendingElicitation();
        if (info?.serverId === id) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(info?.serverId).toBe(id);
      expect(info?.message).toContain("project name");
      const ok = mcpManager.resolveElicitation(id, info!.elicitationId, "accept", {
        projectName: "TBAi",
      });
      expect(ok).toBe(true);
      const result = await pending;
      expect(String(result)).toContain("TBAi");
      expect(mcpManager.getPendingElicitation()).toBeUndefined();
    } finally {
      await mcpManager.disconnect(id);
    }
  }, 30000);

  it("pushes roots list-changed on roots-only updates without reconnect", async () => {
    const id = await createStdioFixture("v2-stdio-4");
    try {
      const ok = await mcpManager.notifyRootsChanged(id);
      expect(ok).toBe(true);
      mcpManager.updateConfig(id, { roots: ["file:///tmp"] });
      // Roots-only edit must not tear the connection down.
      await new Promise((r) => setTimeout(r, 500));
      expect(mcpManager.getStatuses().find((s) => s.id === id)?.status).toBe("connected");
      const ok2 = await mcpManager.notifyRootsChanged(id);
      expect(ok2).toBe(true);
    } finally {
      await mcpManager.disconnect(id);
    }
  }, 30000);

  it("supports two concurrent servers with distinct namespaced tools", async () => {
    const a = await createStdioFixture("v2-multi-a");
    const b = await createStdioFixture("v2-multi-b");
    try {
      const tools = mcpManager.getAiTools();
      expect(tools[`mcp__${a}__echo`]).toBeDefined();
      expect(tools[`mcp__${b}__echo`]).toBeDefined();
      expect(await tools[`mcp__${a}__echo`].execute({ text: "A" }, {})).toContain("A");
      expect(await tools[`mcp__${b}__echo`].execute({ text: "B" }, {})).toContain("B");
    } finally {
      await mcpManager.disconnect(a);
      await mcpManager.disconnect(b);
    }
  }, 60000);

  it("records error status for bad commands and survives enable/disable round-trip", async () => {
    const created = mcpManager.createConfig({
      name: "v2-bad",
      transport: "stdio",
      command: "definitely-not-a-real-command-xyz",
      args: [],
      enabled: true,
      autoConnect: false,
    });
    createdIds.push(created.id);
    await mcpManager.connect(created.id);
    for (let i = 0; i < 50; i++) {
      const st = mcpManager.getStatuses().find((s) => s.id === created.id);
      if (st?.status === "error") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(mcpManager.getStatuses().find((s) => s.id === created.id)?.status).toBe("error");

    const id = await createStdioFixture("v2-toggle");
    mcpManager.setEnabled(id, false);
    // disconnect() is fire-and-forget; poll for terminal state.
    for (let i = 0; i < 50; i++) {
      if (mcpManager.getStatuses().find((s) => s.id === id)?.status === "disconnected") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(mcpManager.getStatuses().find((s) => s.id === id)?.status).toBe("disconnected");
    mcpManager.setEnabled(id, true);
    for (let i = 0; i < 100; i++) {
      if (mcpManager.getStatuses().find((s) => s.id === id)?.status === "connected") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(mcpManager.getStatuses().find((s) => s.id === id)?.status).toBe("connected");
    await mcpManager.disconnect(id);
  }, 60000);

  it("tool execution settles (never hangs) when the abort signal is already fired", async () => {
    const id = await createStdioFixture("v2-abort");
    try {
      const tools = mcpManager.getAiTools();
      const controller = new AbortController();
      controller.abort();
      const settled = await Promise.race([
        tools[`mcp__${id}__echo`].execute({ text: "x" }, { abortSignal: controller.signal }).then(
          () => "resolved" as const,
          () => "rejected" as const,
        ),
        new Promise((r) => setTimeout(() => r("timeout" as const), 15000)),
      ]);
      expect(settled).not.toBe("timeout");
    } finally {
      await mcpManager.disconnect(id);
    }
  }, 30000);
});

// z usage guard: fixture + tests exercise zod v4 runtime under Bun.
describe("zod v4 runtime", () => {
  it("validates basic schemas", () => {
    const s = z.object({ text: z.string() });
    expect(s.parse({ text: "ok" })).toEqual({ text: "ok" });
  });
});

const RECONNECT_DELAY_MS = 5000;

function statusOf(id: string): string {
  return mcpManager.getStatuses().find((s) => s.id === id)?.status ?? "missing";
}

function badCommandConfig(name: string) {
  const created = mcpManager.createConfig({
    name,
    transport: "stdio",
    command: "definitely-not-a-real-command-xyz",
    args: [],
    enabled: true,
    autoConnect: false,
  });
  createdIds.push(created.id);
  return created.id;
}

async function failToErrorState(id: string): Promise<void> {
  await mcpManager.connect(id);
  for (let i = 0; i < 50; i++) {
    if (statusOf(id) === "error") return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`bad server ${id} did not reach error state`);
}

async function waitForStatus(id: string, ...statuses: string[]): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (statuses.includes(statusOf(id))) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`server ${id} did not reach [${statuses.join("|")}]`);
}

function reconcileWindowMs(maxAttempts: number, delayMs: number): number {
  // Each failing connect schedules exactly one reconnect timer; a capped
  // chain therefore fires maxAttempts times in ~(maxAttempts-1)*delayMs.
  // Add one full delay of slack so the capped chain is fully observable.
  return maxAttempts * delayMs;
}

async function expectReconnectsBounded(
  id: string,
  serverName: string,
  maxAttempts: number,
  delayMs: number,
): Promise<void> {
  const cutoff = logger.lastSeq;
  const windowMs = reconcileWindowMs(maxAttempts, delayMs);
  const start = Date.now();
  let sawConnected = false;
  while (Date.now() - start < windowMs) {
    await new Promise((r) => setTimeout(r, 500));
    if (statusOf(id) === "connected") sawConnected = true;
  }
  expect(sawConnected).toBe(false);
  // The capped timer chain must be exhausted by now: no NEW reconnect timers
  // fire. Upper-bound check only — the "mcp" log scope is throttled, so
  // buffered entries may understate actual firings; an over-count beyond the
  // cap is the violation signal.
  await new Promise((r) => setTimeout(r, 2000));
  const reconnects = logger
    .getRecentEntries(cutoff)
    .filter(
      (e) => e.event === "mcp.operation" && e.op === "reconnect" && e.mcpServer === serverName,
    );
  expect(
    reconnects.length,
    `expected <= ${maxAttempts} reconnects for ${serverName}`,
  ).toBeLessThanOrEqual(maxAttempts);
}

describe("MCP lifecycle (Phase 4)", () => {
  it("disconnectAll wins over a pending HTTP connect; late settlement cannot resurrect it", async () => {
    const cutoff = logger.lastSeq;
    let markRequestStarted!: () => void;
    const requestStarted = new Promise<void>((resolve) => {
      markRequestStarted = resolve;
    });
    let releaseResponse!: () => void;
    const responseGate = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });

    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        if (new URL(request.url).pathname !== "/mcp") {
          return new Response("not found", { status: 404 });
        }
        const payload = (await request
          .clone()
          .json()
          .catch(() => undefined)) as { method?: string } | undefined;
        const isInitialize = payload?.method === "initialize";

        // Stateless Streamable HTTP (SDK 2.3.1): a transport cannot be reused
        // across requests, and the response body streams asynchronously, so the
        // per-request server/transport must stay alive until the body drains.
        // This mirrors serveStatelessMcpRequest but gates the initialize reply.
        const protocolServer = new McpServer({
          name: "p4-race-pending-http",
          version: "1.0.0",
        });
        const serverTransport = new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
        await protocolServer.connect(serverTransport);

        const teardown = () => {
          serverTransport.close().catch(() => {});
          protocolServer.close().catch(() => {});
        };
        request.signal?.addEventListener("abort", teardown, { once: true });

        const response = await serverTransport.handleRequest(request);
        if (isInitialize) {
          markRequestStarted();
          // The official SDK prepares a valid initialize response, but the
          // response is withheld until disconnectAll has been initiated.
          await responseGate;
        }

        const contentType = response.headers.get("content-type") ?? "";
        if (response.body === null || !contentType.includes("text/event-stream")) {
          teardown();
          return response;
        }

        const reader = response.body.getReader();
        let tornDown = false;
        const completeExchange = () => {
          if (!tornDown) {
            tornDown = true;
            teardown();
          }
        };
        const monitoredBody = new ReadableStream({
          pull: async (controller) => {
            try {
              const { done, value } = await reader.read();
              if (done) {
                completeExchange();
                controller.close();
                return;
              }
              if (value !== undefined) controller.enqueue(value);
            } catch (error) {
              completeExchange();
              controller.error(error);
            }
          },
          cancel: (reason) => {
            completeExchange();
            return reader.cancel(reason).catch(() => {});
          },
        });
        return new Response(monitoredBody, {
          status: response.status,
          headers: response.headers,
        });
      },
    });
    const created = mcpManager.createConfig({
      name: "p4-race-pending-http",
      transport: "http",
      url: `http://127.0.0.1:${server.port}/mcp`,
      enabled: true,
      autoConnect: false,
    });
    createdIds.push(created.id);

    const connectAttempt = mcpManager.connect(created.id);
    try {
      const didStart = await Promise.race([
        requestStarted.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
      ]);
      expect(didStart, "HTTP initialize request should be pending before disconnect").toBe(true);
      expect(statusOf(created.id)).toBe("connecting");

      // The test holds one HTTP initialize response, starts disconnectAll(), then
      // releases that response so the pending connect settles late. The test
      // verifies that this late settlement cannot resurrect the connection or
      // schedule a reconnect.
      const disconnecting = mcpManager.disconnectAll();
      releaseResponse();
      await disconnecting;
      await connectAttempt;

      await new Promise((r) => setTimeout(r, RECONNECT_DELAY_MS + 1000));
      expect(statusOf(created.id)).toBe("disconnected");
      const reconnects = logger
        .getRecentEntries(cutoff)
        .filter(
          (e) =>
            e.event === "mcp.operation" &&
            e.op === "reconnect" &&
            e.mcpServer === "p4-race-pending-http",
        );
      expect(reconnects).toHaveLength(0);
    } finally {
      releaseResponse();
      await Promise.allSettled([connectAttempt, mcpManager.disconnect(created.id)]);
      server.stop(true);
    }
  }, 20000);

  it("close/reconnect race: disconnectAll wins, no resurrection timer (connecting → error)", async () => {
    const cutoff = logger.lastSeq;
    const good = await createStdioFixture("p4-race-good");
    const badId = badCommandConfig("p4-race-bad");
    await mcpManager.connect(badId);
    for (let i = 0; i < 25; i++) {
      const st = statusOf(badId);
      if (st === "connecting" || st === "error" || st === "disconnected") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    // Shut down immediately mid-connect/error: whichever state the failing
    // server is in (connecting, error, or a scheduled timer), disconnectAll
    // must settle it and clear any reconnect timer.
    await mcpManager.disconnectAll();
    await waitForStatus(badId, "disconnected");
    expect(statusOf(good)).toBe("disconnected");
    // Past the 5s reconnect delay: the cleared timer did NOT fire — no
    // resurrection and no reconnect log line for the bad server.
    await new Promise((r) => setTimeout(r, 6000));
    expect(statusOf(badId)).toBe("disconnected");
    expect(statusOf(good)).toBe("disconnected");
    expect(
      logger
        .getRecentEntries(cutoff)
        .filter(
          (e) =>
            e.event === "mcp.operation" && e.op === "reconnect" && e.mcpServer === "p4-race-bad",
        ).length,
    ).toBe(0);
  }, 60000);

  it("error state: disconnectAll covers connecting/error, no reconnect timer fires afterward", async () => {
    const good = await createStdioFixture("p4-err-good");
    const badId = badCommandConfig("p4-err-bad");
    await failToErrorState(badId);
    expect(statusOf(good)).toBe("connected");
    expect(statusOf(badId)).toBe("error");

    const cutoff = logger.lastSeq;
    await mcpManager.disconnectAll();
    expect(statusOf(good)).toBe("disconnected");
    expect(statusOf(badId)).toBe("disconnected");

    // The error server had a pending reconnect timer; it must NOT fire after
    // disconnect: still disconnected after the delay, and no reconnect
    // started log line for it.
    await new Promise((r) => setTimeout(r, 6000));
    expect(statusOf(badId)).toBe("disconnected");
    const reconnects = logger
      .getRecentEntries(cutoff)
      .filter(
        (e) => e.event === "mcp.operation" && e.op === "reconnect" && e.mcpServer === "p4-err-bad",
      );
    expect(reconnects.length).toBe(0);
    await mcpManager.disconnectAll();
  }, 60000);

  it("reconnect cap: a bad server's reconnect chain is bounded at MAX_RECONNECT_ATTEMPTS", async () => {
    const badId = badCommandConfig("p4-cap-bad");
    await failToErrorState(badId);
    expect(statusOf(badId)).toBe("error");
    // No disconnect: let the capped timer chain run. It must fire at most 5
    // times total, then stop — a 6th timer would be unbounded re-scheduling.
    await expectReconnectsBounded(badId, "p4-cap-bad", 5, RECONNECT_DELAY_MS);
    // The helper's window is exactly maxAttempts * delayMs, so the FIFTH and
    // final reconnect fires right at the boundary. Its `connect()` is still in
    // flight at that point (status "connecting") and, under suite load, a
    // failing spawn can outlast the helper's fixed settle wait — which made an
    // instant assertion here fail intermittently. Wait for the chain to settle
    // instead: this is strictly stronger than the instant check, because it
    // fails if the status never reaches "error" (the cap is the whole point).
    await waitForStatus(badId, "error");
    expect(statusOf(badId)).toBe("error");
    // The cap constant is honored: MAX_RECONNECT_ATTEMPTS (5) bounds
    // reconnectAttempts; scheduleReconnect schedules at most one timer per
    // failing connect, so the chain terminates (verified above behaviorally,
    // no source assertion here).
  }, 60000);

  it("repeated disconnect is safe and idempotent", async () => {
    const id = await createStdioFixture("p4-repeated");
    try {
      await mcpManager.disconnect(id);
      expect(mcpManager.getStatuses().find((s) => s.id === id)?.status).toBe("disconnected");
      await mcpManager.disconnect(id);
      await mcpManager.disconnect(id);
      expect(mcpManager.getStatuses().find((s) => s.id === id)?.status).toBe("disconnected");
    } finally {
      await mcpManager.disconnect(id);
    }
  }, 30000);

  it("disconnectAll operates on connecting/error state, not just connected", async () => {
    const good = await createStdioFixture("p4-mixed-good");
    const bad = badCommandConfig("p4-mixed-bad");
    await failToErrorState(bad);
    expect(statusOf(good)).toBe("connected");
    expect(statusOf(bad)).toBe("error");

    await mcpManager.disconnectAll();

    expect(statusOf(good)).toBe("disconnected");
    expect(statusOf(bad)).toBe("disconnected");
  }, 60000);

  it("reconnect attempts are bounded: disconnect clears the timer, no resurrection, manual connect still works", async () => {
    const bad = badCommandConfig("p4-bounded");
    await failToErrorState(bad);
    expect(statusOf(bad)).toBe("error");

    // Disconnect clears the scheduled reconnect timer and resets the attempt counter.
    await mcpManager.disconnect(bad);
    expect(statusOf(bad)).toBe("disconnected");
    // Past the 5s reconnect delay: the timer must NOT fire and resurrect the connection.
    await new Promise((r) => setTimeout(r, 6000));
    expect(statusOf(bad)).toBe("disconnected");

    // Manual connect is still allowed afterward (re-enable path works post-disconnect).
    const good = await createStdioFixture("p4-bounded-good");
    await mcpManager.disconnect(good);
    await mcpManager.connect(good);
    await waitForStatus(good, "connected");
    expect(statusOf(good)).toBe("connected");
    await mcpManager.disconnect(bad);
    await mcpManager.disconnect(good);
  }, 60000);

  it("pending elicitation settles on connect-replacement (reconnect cancels it)", async () => {
    const id = await createStdioFixture("p4-elicit-reconnect");
    try {
      const tools = mcpManager.getAiTools();
      const pending = tools[`mcp__${id}__ask_user`].execute(
        {},
        { toolCallId: "t-elicit-reconnect", messages: [] },
      );
      let info: ReturnType<typeof mcpManager.getPendingElicitation>;
      for (let i = 0; i < 100; i++) {
        info = mcpManager.getPendingElicitation();
        if (info?.serverId === id) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(info?.serverId).toBe(id);

      // reconnect() tears down the prior connection; the NEW Phase 4 code path
      // cancels its pending elicitation BEFORE closing the transport.
      // Attach the drain handler BEFORE awaiting reconnect so the original
      // promise never reaches an unhandled-rejection state.
      const drained = pending.catch(() => {});
      await mcpManager.reconnect(id);

      // The elicitation slot cannot survive connection replacement.
      expect(mcpManager.getPendingElicitation()).toBeUndefined();
      // The old tool-level promise must NOT still be pending. It either
      // resolved (cancel propagated through the SDK before close) or
      // rejected with the SDK's "Connection closed" — either way settled.
      const settled = await Promise.race([
        pending.then(
          (out) => ({ outcome: "resolved" as const, out: String(out) }),
          () => ({ outcome: "rejected" as const, out: "" }),
        ),
        new Promise<null>((r) => setTimeout(() => r(null), 10000)),
      ]);
      expect(settled).not.toBeNull();
      await drained;
      // The replacement connection reached "connected".
      const st = mcpManager.getStatuses().find((s) => s.id === id);
      expect(st?.status).toBe("connected");
    } finally {
      await mcpManager.disconnect(id);
    }
  }, 60000);

  it("answer→disconnect race settles exactly once (double settlement is harmless)", async () => {
    const id = await createStdioFixture("p4-elicit-race");
    try {
      const tools = mcpManager.getAiTools();
      const pending = tools[`mcp__${id}__ask_user`].execute(
        {},
        { toolCallId: "t-elicit-race", messages: [] },
      );
      let info: ReturnType<typeof mcpManager.getPendingElicitation>;
      for (let i = 0; i < 100; i++) {
        info = mcpManager.getPendingElicitation();
        if (info?.serverId === id) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(info?.serverId).toBe(id);

      // UI answers first (resolves the slot), then disconnect re-cancels (no-op).
      const answered = mcpManager.resolveElicitation(id, info!.elicitationId, "accept", {
        projectName: "TBAi",
      });
      expect(answered).toBe(true);
      // Await the tool result BEFORE disconnecting: resolution of the elicitation
      // answer must propagate to the server's tool response before the transport
      // closes. This is the behavioral proof of "settled exactly once, with the
      // accepted content".
      const result = await pending;
      expect(String(result)).toContain("TBAi");
      // Now disconnect: cancelPendingElicitation is a no-op (slot already cleared
      // by resolveElicitation) — double settlement is harmless.
      await mcpManager.disconnect(id);

      expect(mcpManager.getPendingElicitation()).toBeUndefined();
      // The slot was already cleared, so a second resolve finds nothing.
      expect(mcpManager.resolveElicitation(id, info!.elicitationId, "cancel")).toBe(false);
    } finally {
      await mcpManager.disconnect(id);
    }
  }, 30000);

  it("disconnectAll on a mid-connect (connecting state) connection is safe and ends disconnected", async () => {
    // A stdio fixture whose child takes a moment to start: disconnectAll must
    // be callable while client.connect() is still in flight and must leave the
    // connection in a stable disconnected state (SDK close during connect is
    // safe — the in-flight connect rejects with CONNECTION_CLOSED).
    // `createConfig` returns the created CONFIG; every other call in this file takes
    // its `id`, so keep this one consistent rather than passing the object where a
    // server id is expected.
    const id = mcpManager.createConfig({
      name: "p4-midconnect",
      transport: "stdio",
      command: "bun",
      args: ["run", "tests/fixtures/everything-server.ts", "stdio"],
      enabled: true,
      autoConnect: false,
    }).id;
    createdIds.push(id);
    // Start connect but do NOT await it: disconnectAll races the in-flight
    // connect. Both must settle; the connection must end disconnected.
    const connectP = mcpManager.connect(id);
    // Give the connect a moment to reach the connecting state.
    await new Promise((r) => setTimeout(r, 150));
    await mcpManager.disconnectAll();
    // The racing connect() promise settles (resolves or rejects) — drain it.
    // NOTE: getStatuses() is row-driven (configs table); the connection slot
    // itself is absent during an interrupted connect, so statusOf reports
    // "missing" (the getStatuses fallback) once the in-memory entry is gone.
    // "disconnected" and "missing" are both the stable, no-connection state —
    // the invariant we assert is "not connected and not reconnecting".
    await connectP.catch(() => {});
    const st = statusOf(id);
    expect(
      st !== "connected" && st !== "reconnecting",
      `interrupted connect left the connection live as "${st}"`,
    ).toBe(true);
    // Idempotent: a second disconnectAll is safe regardless of slot presence.
    await mcpManager.disconnectAll();
    const st2 = statusOf(id);
    expect(
      st2 !== "connected" && st2 !== "reconnecting",
      `a second disconnectAll left the connection live as "${st2}"`,
    ).toBe(true);
  }, 30000);

  it("shutdown (disconnectAll) does not resurrect a connection via reconnect timers", async () => {
    const id = await createStdioFixture("p4-shutdown");
    await mcpManager.disconnectAll();
    expect(mcpManager.getStatuses().find((s) => s.id === id)?.status).toBe("disconnected");
    // Past the 5s reconnect delay: no timer fired and resurrected the connection.
    await new Promise((r) => setTimeout(r, 6000));
    expect(mcpManager.getStatuses().find((s) => s.id === id)?.status).toBe("disconnected");
  }, 30000);
});

describe("disconnectAll (shutdown spine)", () => {
  it("disconnects every connected server and never throws", async () => {
    const a = await createStdioFixture("disc-all-a");
    const b = await createStdioFixture("disc-all-b");
    try {
      const before = mcpManager.getStatuses();
      expect(before.find((s) => s.id === a)?.status).toBe("connected");
      expect(before.find((s) => s.id === b)?.status).toBe("connected");

      // Must resolve without throwing, regardless of individual outcomes.
      await mcpManager.disconnectAll();

      const after = mcpManager.getStatuses();
      expect(after.find((s) => s.id === a)?.status).toBe("disconnected");
      expect(after.find((s) => s.id === b)?.status).toBe("disconnected");
    } finally {
      // Idempotent: safe to call again on already-disconnected servers.
      await mcpManager.disconnectAll();
    }
  }, 60000);

  it("resolves a pending elicitation on disconnect (no unresolved elicitation left)", async () => {
    const id = await createStdioFixture("disc-all-elicit");
    try {
      const tools = mcpManager.getAiTools();
      const pending = tools[`mcp__${id}__ask_user`].execute(
        {},
        { toolCallId: "t-elicit-shutdown", messages: [] },
      );
      let info: ReturnType<typeof mcpManager.getPendingElicitation>;
      for (let i = 0; i < 100; i++) {
        info = mcpManager.getPendingElicitation();
        if (info?.serverId === id) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(info?.serverId).toBe(id);

      // disconnectAll cancels the pending elicitation (manager state) and then
      // closes the transport; the in-flight tool-level promise settles with
      // the SDK's "Connection closed" error (expected — the transport is gone).
      await mcpManager.disconnectAll();

      // The manager's elicitation slot is cleared: nothing is left unresolved.
      expect(mcpManager.getPendingElicitation()).toBeUndefined();
      expect(mcpManager.getStatuses().find((s) => s.id === id)?.status).toBe("disconnected");
      // The tool-level promise has settled (rejected by the SDK close) and
      // does not hang — await it with a catch to drain it.
      await pending.catch(() => {});
    } finally {
      await mcpManager.disconnectAll();
    }
  }, 60000);
});
