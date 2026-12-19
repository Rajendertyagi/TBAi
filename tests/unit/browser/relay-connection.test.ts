/**
 * RelayConnection: generation scoping, inbound serialization, checked sends
 * and close handling.
 *
 * Everything is a fake here - fake downstream socket, fake upstream connector,
 * injected scheduler/dispatcher - so no browser and no network are involved.
 * The real stream is exercised by the integration suite.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { WorkspaceRef } from "@/shared/workspaceRef.ts";
import {
  forwardRelayAction,
  RELAY_MAX_CONSECUTIVE_SEND_FAILURES,
  RelayConnection,
  type RelayActionDispatcher,
  type RelayConnectionOptions,
  type RelayDownstream,
  type RelayScheduler,
  type RelayUpstream,
  type RelayUpstreamConnector,
  type RelayUpstreamHandlers,
} from "@/services/browser/relay.ts";
import { BrowserSessionManager } from "@/services/browser/sessionManager.ts";
import { BrowserTabService } from "@/services/browser/tabs.ts";

const REF: WorkspaceRef = { kind: "conversation", conversationId: "relay-unit-conversation" };
const STREAM_PORT = 43_210;

/** Bun's ServerWebSocket contract: send() reports the outcome. */
class FakeDownstream implements RelayDownstream {
  readyState = 1;
  readonly sent: string[] = [];
  readonly closes: Array<{ code?: number; reason?: string }> = [];
  status: (message: string) => number = () => 1;

  send(data: string): number {
    const status = this.status(data);
    if (status > 0) this.sent.push(data);
    return status;
  }

  close(code?: number, reason?: string): void {
    this.closes.push({ code, reason });
    this.readyState = 3;
  }

  messages(): Array<Record<string, unknown>> {
    return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
  }

  ofType(type: string): Array<Record<string, unknown>> {
    return this.messages().filter((message) => message.type === type);
  }
}

/** The native WebSocket client contract: send() returns void. */
class FakeUpstream implements RelayUpstream {
  readyState = 1;
  readonly sent: string[] = [];
  readonly closes: Array<{ code?: number; reason?: string }> = [];

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closes.push({ code, reason });
    this.readyState = 3;
  }
}

interface UpstreamAttempt {
  url: string;
  handlers: RelayUpstreamHandlers;
  socket: FakeUpstream;
}

interface Harness {
  connection: RelayConnection;
  downstream: FakeDownstream;
  attempts: UpstreamAttempt[];
}

function createHarness(
  overrides: Partial<
    Pick<RelayConnectionOptions, "dispatchAction" | "ownerOfTab" | "schedule">
  > = {},
): Harness {
  const downstream = new FakeDownstream();
  const attempts: UpstreamAttempt[] = [];
  const connectUpstream: RelayUpstreamConnector = (url, handlers) => {
    const socket = new FakeUpstream();
    attempts.push({ url, handlers, socket });
    return socket;
  };
  const connection = new RelayConnection({
    downstream,
    ref: REF,
    resolveStreamPort: async () => STREAM_PORT,
    connectUpstream,
    ...overrides,
  });
  return { connection, downstream, attempts };
}

describe("RelayConnection upstream wiring", () => {
  it("connects to the private loopback stream with ack pacing and never reports the port downstream", async () => {
    const { connection, downstream, attempts } = createHarness();

    await connection.start();

    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.url).toBe(`ws://127.0.0.1:${STREAM_PORT}/?pacing=ack&maxFps=10`);
    for (const raw of downstream.sent) {
      expect(raw).not.toContain(String(STREAM_PORT));
      expect(raw).not.toContain(`127.0.0.1:${STREAM_PORT}`);
    }
  });

  it("closes downstream with a typed state when the stream port cannot be resolved", async () => {
    const downstream = new FakeDownstream();
    const connection = new RelayConnection({
      downstream,
      ref: REF,
      resolveStreamPort: async () => {
        throw new Error("no stream");
      },
      connectUpstream: () => {
        throw new Error("must not connect");
      },
    });

    await connection.start();

    const states = downstream.ofType("relay_status").map((message) => message.state);
    expect(states).toEqual(["connecting", "stream_unavailable"]);
    expect(downstream.closes).toHaveLength(1);
    expect(downstream.closes[0]?.code).toBe(1011);
  });
});

describe("RelayConnection generation scoping", () => {
  it("bumps on navigation, mutes stale actions and forwards current ones without relay metadata", async () => {
    const { connection, downstream, attempts } = createHarness();
    await connection.start();
    const upstream = attempts[0]!;
    upstream.handlers.onOpen();

    // First url is the baseline; a changed url is a navigation.
    upstream.handlers.onMessage(JSON.stringify({ type: "url", url: "http://page/one" }));
    expect(connection.generation).toBe(1);
    upstream.handlers.onMessage(JSON.stringify({ type: "url", url: "http://page/two" }));
    expect(connection.generation).toBe(2);
    // The same url again is not a change.
    upstream.handlers.onMessage(JSON.stringify({ type: "url", url: "http://page/two" }));
    expect(connection.generation).toBe(2);

    expect(downstream.ofType("relay_generation").map((message) => message.generation)).toEqual([
      1, 2,
    ]);

    connection.onClientMessage(JSON.stringify({ type: "input_mouse", generation: 1, x: 10 }));
    await connection.whenInboundSettled();
    expect(upstream.socket.sent).toEqual([]);

    connection.onClientMessage(JSON.stringify({ type: "input_mouse", generation: 2, x: 20 }));
    await connection.whenInboundSettled();
    expect(upstream.socket.sent).toEqual([JSON.stringify({ type: "input_mouse", x: 20 })]);
  });

  it("bumps when the active tab changes, and not when it is unchanged", async () => {
    const { connection, attempts } = createHarness();
    await connection.start();
    const upstream = attempts[0]!;

    upstream.handlers.onMessage(
      JSON.stringify({ type: "tabs", tabs: [{ active: true, targetId: "target-a" }] }),
    );
    expect(connection.generation).toBe(1);
    upstream.handlers.onMessage(
      JSON.stringify({ type: "tabs", tabs: [{ active: true, targetId: "target-b" }] }),
    );
    expect(connection.generation).toBe(2);
    upstream.handlers.onMessage(
      JSON.stringify({ type: "tabs", tabs: [{ active: true, targetId: "target-b" }] }),
    );
    expect(connection.generation).toBe(2);
  });

  it("stamps every proxied message with the current generation", async () => {
    const { connection, downstream, attempts } = createHarness();
    await connection.start();
    attempts[0]!.handlers.onMessage(JSON.stringify({ type: "status", connected: true }));

    const status = downstream.ofType("status")[0];
    expect(status?.connected).toBe(true);
    expect(status?.generation).toBe(1);
  });

  it("drops a non-JSON upstream frame instead of forwarding raw bytes", async () => {
    const { connection, downstream, attempts } = createHarness();
    await connection.start();
    const before = downstream.sent.length;

    attempts[0]!.handlers.onMessage("not json");

    expect(downstream.sent).toHaveLength(before);
    expect(downstream.sent).not.toContain("not json");
    // One bad frame does not kill the stream: the next valid frame arrives.
    attempts[0]!.handlers.onMessage(JSON.stringify({ type: "status", connected: true }));
    expect(downstream.ofType("status")[0]?.generation).toBe(1);
    expect(downstream.closes).toHaveLength(0);
  });

  it("forwards acks even after a bump (they only release pacing)", async () => {
    const { connection, attempts } = createHarness();
    await connection.start();
    const upstream = attempts[0]!;
    upstream.handlers.onOpen();
    upstream.handlers.onMessage(JSON.stringify({ type: "url", url: "http://page/one" }));
    upstream.handlers.onMessage(JSON.stringify({ type: "url", url: "http://page/two" }));
    expect(connection.generation).toBe(2);

    connection.onClientMessage(JSON.stringify({ type: "ack", seq: 7, generation: 1 }));
    await connection.whenInboundSettled();

    expect(upstream.socket.sent).toEqual([JSON.stringify({ type: "ack", seq: 7 })]);
  });
});

describe("RelayConnection tab ownership", () => {
  it("attaches recorded ownership to live tabs messages and leaves other types unchanged", async () => {
    const recorded: Record<string, "user" | "agent"> = { "target-agent": "agent" };
    const { connection, downstream, attempts } = createHarness({
      ownerOfTab: (_ref, targetId) => recorded[targetId] ?? "user",
    });
    await connection.start();

    attempts[0]!.handlers.onMessage(
      JSON.stringify({
        type: "tabs",
        tabs: [
          { active: true, targetId: "target-agent", url: "https://a.example/" },
          { active: false, targetId: "target-user" },
          { active: false, url: "https://no-target" },
        ],
      }),
    );

    const tabs = downstream.ofType("tabs")[0]?.tabs as Array<Record<string, unknown>>;
    expect(tabs[0]).toMatchObject({ targetId: "target-agent", owner: "agent" });
    expect(tabs[1]).toMatchObject({ targetId: "target-user", owner: "user" });
    // No targetId means no identity to look ownership up by: the entry is
    // forwarded untouched rather than guessed at.
    expect(tabs[2]?.owner).toBeUndefined();

    // Only `tabs` is enriched: every other message is forwarded as-is.
    attempts[0]!.handlers.onMessage(
      JSON.stringify({ type: "url", url: "https://a.example/", owner: "upstream" }),
    );
    expect(downstream.ofType("url")[0]).toMatchObject({
      url: "https://a.example/",
      owner: "upstream",
      generation: 1,
    });
  });
});

describe("RelayConnection upstream reconnect", () => {
  it("bumps on reconnect and drops late messages from the replaced socket", async () => {
    const scheduled: Array<() => void> = [];
    const schedule: RelayScheduler = (_delayMs, run) => {
      scheduled.push(run);
      return () => {};
    };
    const { connection, downstream, attempts } = createHarness({ schedule });
    await connection.start();
    const first = attempts[0]!;
    first.handlers.onOpen();

    first.handlers.onClose(1006, "");
    expect(connection.generation).toBe(2);
    expect(scheduled).toHaveLength(1);

    scheduled[0]!();
    await Bun.sleep(0);
    const second = attempts[1]!;
    second.handlers.onOpen();

    // The replaced socket speaks no more.
    first.handlers.onMessage(JSON.stringify({ type: "status", connected: false }));
    expect(downstream.ofType("status")).toHaveLength(0);

    second.handlers.onMessage(JSON.stringify({ type: "status", connected: true }));
    expect(downstream.ofType("status")).toHaveLength(1);
  });

  it("does not reconnect when the upstream says 1001 (going away)", async () => {
    const scheduled: Array<() => void> = [];
    const schedule: RelayScheduler = (_delayMs, run) => {
      scheduled.push(run);
      return () => {};
    };
    const { connection, downstream, attempts } = createHarness({ schedule });
    await connection.start();
    attempts[0]!.handlers.onOpen();

    attempts[0]!.handlers.onClose(1001, "going away");

    expect(scheduled).toHaveLength(0);
    expect(downstream.closes[0]?.code).toBe(1001);
  });

  it("handles a downstream 1001 by closing upstream cleanly without reconnecting", async () => {
    const scheduled: Array<() => void> = [];
    const schedule: RelayScheduler = (_delayMs, run) => {
      scheduled.push(run);
      return () => {};
    };
    const { connection, attempts } = createHarness({ schedule });
    await connection.start();
    const upstream = attempts[0]!;

    connection.onDownstreamClose(1001);

    expect(upstream.socket.closes[0]?.code).toBe(1000);
    expect(scheduled).toHaveLength(0);
  });

  it("gives up after the reconnect budget", async () => {
    const scheduled: Array<() => void> = [];
    const schedule: RelayScheduler = (_delayMs, run) => {
      scheduled.push(run);
      return () => {};
    };
    const { connection, downstream, attempts } = createHarness({ schedule });
    await connection.start();

    // Every reconnect attempt fails immediately with an unexpected close.
    for (let attempt = 0; attempt < 4; attempt++) {
      attempts[attempt]!.handlers.onClose(1006, "");
      scheduled[attempt]?.();
      await Bun.sleep(0);
    }

    expect(downstream.closes[0]?.code).toBe(1011);
  });
});

describe("RelayConnection checked downstream sends", () => {
  it("tolerates individual drops but closes after a run of failed sends", async () => {
    const { connection, downstream, attempts } = createHarness();
    await connection.start();
    const upstream = attempts[0]!;
    upstream.handlers.onOpen();

    downstream.status = () => -1;
    for (let index = 0; index < RELAY_MAX_CONSECUTIVE_SEND_FAILURES - 1; index++) {
      upstream.handlers.onMessage(JSON.stringify({ type: "frame", seq: index, data: "x" }));
    }
    expect(downstream.closes).toHaveLength(0);

    upstream.handlers.onMessage(JSON.stringify({ type: "frame", seq: 99, data: "x" }));
    expect(downstream.closes).toHaveLength(1);
    expect(downstream.closes[0]?.code).toBe(1013);
  });

  it("resets the failure run after a successful send (0 = dropped counts too)", async () => {
    const { connection, downstream, attempts } = createHarness();
    await connection.start();
    const upstream = attempts[0]!;
    upstream.handlers.onOpen();

    let status = 0;
    downstream.status = () => status;
    for (let index = 0; index < RELAY_MAX_CONSECUTIVE_SEND_FAILURES * 2; index++) {
      upstream.handlers.onMessage(JSON.stringify({ type: "frame", seq: index, data: "x" }));
      status = index % 2 === 0 ? 0 : 1;
    }

    expect(downstream.closes).toHaveLength(0);
  });

  it("ends the socket when a control message cannot be delivered", async () => {
    const { connection, downstream, attempts } = createHarness();
    await connection.start();
    const upstream = attempts[0]!;
    upstream.handlers.onMessage(JSON.stringify({ type: "url", url: "http://page/one" }));

    downstream.status = () => -1;
    upstream.handlers.onMessage(JSON.stringify({ type: "url", url: "http://page/two" }));

    expect(downstream.closes).toHaveLength(1);
    expect(downstream.closes[0]?.code).toBe(1013);
  });
});

describe("RelayConnection inbound serialization", () => {
  it("processes concurrent arrivals one at a time, in order", async () => {
    const order: string[] = [];
    const gates: Array<() => void> = [];
    const dispatchAction: RelayActionDispatcher = async (action) => {
      order.push(`start:${action.type}`);
      await new Promise<void>((resolve) => gates.push(resolve));
      order.push(`end:${action.type}`);
    };
    const { connection, attempts } = createHarness({ dispatchAction });
    await connection.start();
    attempts[0]!.handlers.onOpen();

    // Two messages arrive back-to-back, as Bun's concurrent message handler
    // would deliver them.
    connection.onClientMessage(JSON.stringify({ type: "input_key", generation: 1, key: "a" }));
    connection.onClientMessage(JSON.stringify({ type: "input_mouse", generation: 1, x: 1 }));

    await Bun.sleep(0);
    expect(order).toEqual(["start:input_key"]);

    gates[0]!();
    await Bun.sleep(0);
    expect(order).toEqual(["start:input_key", "end:input_key", "start:input_mouse"]);

    gates[1]!();
    await connection.whenInboundSettled();
    expect(order).toEqual([
      "start:input_key",
      "end:input_key",
      "start:input_mouse",
      "end:input_mouse",
    ]);
  });

  it("drops malformed client JSON and reports a typed error", async () => {
    const { connection, downstream, attempts } = createHarness();
    await connection.start();
    attempts[0]!.handlers.onOpen();

    connection.onClientMessage("not json");
    await connection.whenInboundSettled();

    expect(downstream.ofType("relay_error")[0]?.code).toBe("invalid_message");
  });

  it("reports upstream_unavailable when the stream is not open yet", async () => {
    const downstream = new FakeDownstream();
    const connecting = new FakeUpstream();
    connecting.readyState = 0;
    const connection = new RelayConnection({
      downstream,
      ref: REF,
      resolveStreamPort: async () => STREAM_PORT,
      connectUpstream: () => connecting,
    });
    await connection.start();

    connection.onClientMessage(JSON.stringify({ type: "input_key", generation: 1, key: "a" }));
    await connection.whenInboundSettled();

    expect(downstream.ofType("relay_error")[0]?.code).toBe("upstream_unavailable");
  });
});

describe("RelayConnection input arbitration", () => {
  const OK = { exitCode: 0, stdout: "", stderr: "" };
  const TAB_LIST_STDOUT = JSON.stringify({
    success: true,
    data: { tabs: [{ tabId: "t1", targetId: "AAA", active: true }] },
  });

  interface ArbitrationHarness {
    connection: RelayConnection;
    attempts: UpstreamAttempt[];
    service: BrowserTabService;
    commands: string[];
    clickStarted: () => boolean;
    clickSignal: () => AbortSignal | undefined;
  }

  let sandbox: string;

  beforeEach(() => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-browser-relay-"));
  });

  afterEach(() => {
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  /**
   * Real manager + tab service, fake CLI: a `click` agent action hangs until
   * its abort signal fires (the real runner kills the child on abort). The
   * relay dispatches through the production forwarder, so the abort is the
   * one a live canvas input would trigger.
   */
  function createArbitrationHarness(): ArbitrationHarness {
    let clickStarted = false;
    let clickSignal: AbortSignal | undefined;
    const commands: string[] = [];
    const manager = new BrowserSessionManager({
      dataDir: sandbox,
      now: () => 0,
      startReaper: false,
      runCli: async (args, invocation) => {
        const command = args.slice(2).join(" ");
        commands.push(command);
        if (command === "click @e1") {
          clickStarted = true;
          clickSignal = invocation.signal;
          return await new Promise((resolve) => {
            const finish = () => resolve({ exitCode: null, stdout: "", stderr: "aborted" });
            if (invocation.signal?.aborted) finish();
            else invocation.signal?.addEventListener("abort", finish, { once: true });
          });
        }
        if (command === "tab list --json") return { ...OK, stdout: TAB_LIST_STDOUT };
        return OK;
      },
    });
    const service = new BrowserTabService({ manager });
    const { connection, attempts } = createHarness({
      dispatchAction: (action, upstream) =>
        forwardRelayAction(REF, action, upstream, (scope) => service.yieldToHumanInput(scope)),
    });
    return {
      connection,
      attempts,
      service,
      commands,
      clickStarted: () => clickStarted,
      clickSignal: () => clickSignal,
    };
  }

  /** Race a stage against a deadline so a hang names itself. */
  function withDeadline<T>(promise: Promise<T>, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`stuck at: ${label}`)), 2_000);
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

  /**
   * Connect the relay and start a click that holds the scope's slot. The
   * action is returned as a property, not as the resolved value: resolving an
   * async function with a pending promise would adopt it and wait for the
   * click to settle.
   */
  async function startHeldClick(harness: ArbitrationHarness): Promise<{
    action: ReturnType<BrowserTabService["runAgentAction"]>;
  }> {
    await withDeadline(harness.connection.start(), "connection.start");
    harness.attempts[0]!.handlers.onOpen();
    const action = harness.service.runAgentAction(REF, "AAA", ["click", "@e1"]);
    for (let tick = 0; tick < 100 && !harness.clickStarted(); tick++) {
      await Bun.sleep(0);
    }
    if (!harness.clickStarted()) {
      throw new Error(`click never started: cmds=[${harness.commands.join(",")}]`);
    }
    return { action };
  }

  it("active human input aborts the running agent action and still forwards upstream", async () => {
    const activeInputs = [
      { type: "input_mouse", eventType: "mousePressed", x: 1, y: 2 },
      { type: "input_mouse", eventType: "mouseWheel", x: 3, y: 4, deltaY: 10 },
      { type: "input_keyboard", eventType: "keyDown", key: "a", modifiers: 0 },
    ];
    for (const input of activeInputs) {
      const harness = createArbitrationHarness();
      const { action } = await startHeldClick(harness);

      harness.connection.onClientMessage(JSON.stringify({ ...input, generation: 1 }));
      await withDeadline(harness.connection.whenInboundSettled(), "whenInboundSettled");

      // Read the outcome before cleanup, so a missing abort reports as a
      // failed assertion rather than a hanging await.
      const aborted = harness.clickSignal()?.aborted;
      harness.service.yieldToHumanInput(REF); // release even when the abort is missing
      expect(aborted).toBe(true);
      expect(await withDeadline(action, "action settlement")).toMatchObject({
        status: "aborted",
        targetId: "AAA",
      });
      // The input itself is never swallowed: it reached upstream unchanged.
      expect(harness.attempts[0]!.socket.sent).toEqual([JSON.stringify(input)]);
    }
  });

  it("passive pointer moves forward without aborting the running agent action", async () => {
    const harness = createArbitrationHarness();
    const { action } = await startHeldClick(harness);
    const move = { type: "input_mouse", eventType: "mouseMoved", x: 5, y: 6 };

    harness.connection.onClientMessage(JSON.stringify({ ...move, generation: 1 }));
    await harness.connection.whenInboundSettled();

    const aborted = harness.clickSignal()?.aborted;
    expect(harness.attempts[0]!.socket.sent).toEqual([JSON.stringify(move)]);
    expect(aborted).toBe(false);
    harness.service.yieldToHumanInput(REF);
    expect(await action).toMatchObject({ status: "aborted" });
  });

  it("forwards acks without touching the running agent action", async () => {
    const harness = createArbitrationHarness();
    const { action } = await startHeldClick(harness);

    harness.connection.onClientMessage(JSON.stringify({ type: "ack", seq: 3 }));
    await harness.connection.whenInboundSettled();

    const aborted = harness.clickSignal()?.aborted;
    expect(harness.attempts[0]!.socket.sent).toEqual([JSON.stringify({ type: "ack", seq: 3 })]);
    expect(aborted).toBe(false);
    harness.service.yieldToHumanInput(REF);
    expect(await action).toMatchObject({ status: "aborted" });
  });
});
