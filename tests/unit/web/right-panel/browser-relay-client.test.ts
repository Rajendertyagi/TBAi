/**
 * BrowserRelayClient: the renderer half of the relay.
 *
 * Deterministic fakes for the socket, reconnect timer and paint scheduler -
 * no real WebSocket, no real rAF, no browser. Covers generation stamping on
 * every input type, ack-after-paint coalescing, format-independent frame
 * handling, the close-1001 branches and bounded reconnect backoff.
 */
import { describe, expect, it } from "bun:test";
import type { NativeBrowserTab } from "@web/features/right-panel/state/rightPanelStore";
import {
  BrowserRelayClient,
  RELAY_ACK_TYPE,
  RELAY_INPUT_MESSAGE_TYPES,
  RELAY_RECONNECT_DELAYS_MS,
  type RelaySnapshot,
  type RelaySocket,
} from "@web/features/right-panel/browser/relayClient";

class FakeSocket implements RelaySocket {
  readyState = 0;
  sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(readonly url: string) {}

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  receive(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  receiveRaw(raw: string): void {
    this.onmessage?.({ data: raw });
  }

  serverClose(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }

  sentMessages(): Record<string, unknown>[] {
    return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
  }
}

interface ReconnectEntry {
  delay: number;
  run: () => void;
  cancelled: boolean;
}

function setup() {
  const sockets: FakeSocket[] = [];
  const urls: string[] = [];
  const reconnects: ReconnectEntry[] = [];
  const paints: (() => void)[] = [];
  const paintedSeqs: number[] = [];
  const sentAtPaint: number[] = [];
  const snapshots: RelaySnapshot[] = [];
  const tabsEvents: NativeBrowserTab[][] = [];
  const client = new BrowserRelayClient({
    scopeKey: "project:folder-a",
    paintFrame: (frame) => {
      paintedSeqs.push(frame.seq);
      sentAtPaint.push(sockets.at(-1)?.sent.length ?? 0);
      return true;
    },
    onSnapshot: (snapshot) => snapshots.push(snapshot),
    onTabs: (tabs) => tabsEvents.push(tabs),
    resolveUrl: async (path) => {
      urls.push(path);
      return `ws://relay${path}`;
    },
    createSocket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    scheduleReconnect: (delay, run) => {
      const entry: ReconnectEntry = { delay, run, cancelled: false };
      reconnects.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
    schedulePaint: (run) => {
      paints.push(run);
    },
  });
  return {
    client,
    sockets,
    urls,
    reconnects,
    paints,
    paintedSeqs,
    sentAtPaint,
    snapshots,
    tabsEvents,
  };
}

type Harness = ReturnType<typeof setup>;

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** Connect the newest socket and announce a generation. */
function openRelay(harness: Harness, generation = 1): FakeSocket {
  const socket = harness.sockets.at(-1)!;
  socket.open();
  socket.receive({ type: "relay_generation", generation });
  return socket;
}

function frameMessage(
  seq: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: "frame",
    seq,
    data: "/9j/AAAA",
    metadata: { deviceWidth: 640, deviceHeight: 360, pageScaleFactor: 1 },
    generation: 1,
    ...overrides,
  };
}

function acks(socket: FakeSocket): Record<string, unknown>[] {
  return socket.sentMessages().filter((message) => message.type === RELAY_ACK_TYPE);
}

describe("connection", () => {
  it("resolves the relay URL for the encoded scope key", async () => {
    const harness = setup();
    harness.client.start();
    harness.client.start(); // idempotent
    await flush();

    expect(harness.urls).toEqual(["/api/browser/ws?scopeKey=project%3Afolder-a"]);
    expect(harness.sockets).toHaveLength(1);
    expect(harness.sockets[0]!.url).toBe("ws://relay/api/browser/ws?scopeKey=project%3Afolder-a");
  });

  it("disposes with a normal closure and no protocol close message", async () => {
    const harness = setup();
    harness.client.start();
    await flush();
    const socket = openRelay(harness);

    harness.client.dispose();

    expect(socket.closed).toEqual({ code: 1000, reason: "panel_hidden" });
    expect(socket.sentMessages()).toHaveLength(0);
  });

  it("cancels a pending reconnect on dispose", async () => {
    const harness = setup();
    harness.client.start();
    await flush();
    harness.sockets[0]!.serverClose(1006);

    expect(harness.reconnects).toHaveLength(1);
    harness.client.dispose();
    expect(harness.reconnects[0]!.cancelled).toBe(true);
  });

  it("retries a failed URL resolution with backoff instead of throwing", async () => {
    const harness = setup();
    let fail = true;
    const client = new BrowserRelayClient({
      scopeKey: "project:folder-a",
      paintFrame: () => true,
      resolveUrl: async () => {
        if (fail) throw new Error("backend origin unknown");
        return "ws://relay/api/browser/ws";
      },
      createSocket: () => new FakeSocket("ws://relay"),
      scheduleReconnect: (delay, run) => {
        const entry: ReconnectEntry = { delay, run, cancelled: false };
        harness.reconnects.push(entry);
        return () => {
          entry.cancelled = true;
        };
      },
      schedulePaint: (run) => harness.paints.push(run),
    });
    client.start();
    await flush();

    expect(harness.reconnects).toHaveLength(1);
    expect(harness.reconnects[0]!.delay).toBe(RELAY_RECONNECT_DELAYS_MS[0]);
    fail = false;
    harness.reconnects[0]!.run();
    await flush();
    expect(client.getSnapshot().phase).toBe("reconnecting");
  });
});

describe("generation protocol", () => {
  it("refuses input before the relay announced a generation", async () => {
    const harness = setup();
    harness.client.start();
    await flush();
    const socket = harness.sockets[0]!;
    socket.open();

    expect(harness.client.sendInput({ type: "input_mouse", eventType: "mouseMoved" })).toBe(false);
    expect(socket.sent).toHaveLength(0);
  });

  it("stamps every input type with the current generation", async () => {
    const harness = setup();
    harness.client.start();
    await flush();
    const socket = openRelay(harness, 7);

    expect(harness.client.sendInput({ type: "input_mouse", eventType: "mouseMoved" })).toBe(true);
    expect(harness.client.sendInput({ type: "input_keyboard", eventType: "keyDown" })).toBe(true);
    expect(harness.client.sendInput({ type: "input_touch", eventType: "touchStart" })).toBe(true);

    const messages = socket.sentMessages();
    expect(messages.map((message) => message.type)).toEqual([...RELAY_INPUT_MESSAGE_TYPES]);
    expect(messages.map((message) => message.generation)).toEqual([7, 7, 7]);
  });

  it("follows a generation bump announced by the relay", async () => {
    const harness = setup();
    harness.client.start();
    await flush();
    const socket = openRelay(harness, 1);
    socket.receive({ type: "relay_generation", generation: 2 });

    harness.client.sendInput({ type: "input_mouse", eventType: "mousePressed" });
    expect(socket.sentMessages().at(-1)!.generation).toBe(2);
  });

  it("refuses non-input messages and input on a closed socket", async () => {
    const harness = setup();
    harness.client.start();
    await flush();
    const socket = openRelay(harness);

    expect(harness.client.sendInput({ type: "ack", seq: 1 })).toBe(false);
    expect(harness.client.sendInput({ type: "config", maxFps: 10 })).toBe(false);
    socket.readyState = 3;
    expect(harness.client.sendInput({ type: "input_mouse" })).toBe(false);
    expect(socket.sent).toHaveLength(0);
  });
});

describe("ack pacing", () => {
  it("coalesces to the latest seq and acks only after the paint", async () => {
    const harness = setup();
    harness.client.start();
    await flush();
    const socket = openRelay(harness);

    socket.receive(frameMessage(1));
    socket.receive(frameMessage(2));
    socket.receive(frameMessage(3));

    // One scheduled paint for three frames, nothing painted or acked yet.
    expect(harness.paints).toHaveLength(1);
    expect(harness.paintedSeqs).toEqual([]);
    expect(acks(socket)).toEqual([]);

    harness.paints.shift()!();
    await flush();

    expect(harness.paintedSeqs).toEqual([3]);
    expect(harness.sentAtPaint).toEqual([0]);
    expect(acks(socket)).toEqual([{ type: RELAY_ACK_TYPE, seq: 3 }]);
    expect(acks(socket)[0]!).not.toHaveProperty("generation");
  });

  it("paints and acks a later frame after the first paint finishes", async () => {
    const harness = setup();
    harness.client.start();
    await flush();
    const socket = openRelay(harness);

    socket.receive(frameMessage(1));
    harness.paints.shift()!();
    socket.receive(frameMessage(2));
    await flush();

    expect(harness.paintedSeqs).toEqual([1]);
    expect(harness.paints).toHaveLength(1);
    harness.paints.shift()!();
    await flush();

    expect(harness.paintedSeqs).toEqual([1, 2]);
    expect(acks(socket)).toEqual([
      { type: "ack", seq: 1 },
      { type: "ack", seq: 2 },
    ]);
  });

  it("never paints a superseded generation's frame but still acks it", async () => {
    const harness = setup();
    harness.client.start();
    await flush();
    const socket = openRelay(harness, 2);

    socket.receive(frameMessage(5, { generation: 1 }));
    harness.paints.shift()!();
    await flush();

    expect(harness.paintedSeqs).toEqual([]);
    expect(acks(socket)).toEqual([{ type: "ack", seq: 5 }]);
  });

  it("drops malformed frames without painting or acking", async () => {
    const harness = setup();
    harness.client.start();
    await flush();
    const socket = openRelay(harness);

    socket.receive({ type: "frame", seq: 1 }); // no data/metadata
    socket.receive(frameMessage(2, { metadata: { deviceWidth: 0, deviceHeight: 0 } }));
    socket.receiveRaw("not json");

    expect(harness.paints).toHaveLength(0);
    expect(acks(socket)).toEqual([]);
  });
});

describe("close handling and bounded backoff", () => {
  it("stops reconnecting on 1001 when the relay reported upstream_closed", async () => {
    const harness = setup();
    harness.client.start();
    await flush();
    const socket = openRelay(harness);
    socket.receive({ type: "relay_status", state: "upstream_closed" });

    socket.serverClose(1001);

    expect(harness.reconnects).toHaveLength(0);
    expect(harness.client.getSnapshot().phase).toBe("closed");
    expect(harness.client.getSnapshot().relayState).toBe("upstream_closed");
  });

  it("reconnects on 1001 when the upstream did not close (listener restart)", async () => {
    const harness = setup();
    harness.client.start();
    await flush();
    const socket = openRelay(harness);

    socket.serverClose(1001);

    expect(harness.reconnects).toHaveLength(1);
    expect(harness.reconnects[0]!.delay).toBe(RELAY_RECONNECT_DELAYS_MS[0]);
    harness.reconnects[0]!.run();
    await flush();

    // The URL is re-resolved for every attempt: the backend port can change.
    expect(harness.urls).toHaveLength(2);
    expect(harness.sockets).toHaveLength(2);
  });

  it("backs off through the bounded schedule, then reports unavailable", async () => {
    const harness = setup();
    harness.client.start();
    await flush();

    const delays: number[] = [];
    for (let index = 0; index < RELAY_RECONNECT_DELAYS_MS.length; index += 1) {
      harness.sockets.at(-1)!.serverClose(1006);
      const entry = harness.reconnects.at(-1)!;
      delays.push(entry.delay);
      entry.run();
      await flush();
    }
    expect(delays).toEqual([...RELAY_RECONNECT_DELAYS_MS]);

    // One more loss exhausts the budget: no sixth reconnect, terminal state.
    harness.sockets.at(-1)!.serverClose(1006);
    expect(harness.reconnects).toHaveLength(RELAY_RECONNECT_DELAYS_MS.length);
    expect(harness.client.getSnapshot().phase).toBe("unavailable");
  });

  it("a working relay resets the crash budget", async () => {
    const harness = setup();
    harness.client.start();
    await flush();
    harness.sockets[0]!.serverClose(1006);
    harness.reconnects[0]!.run();
    await flush();
    openRelay(harness, 1); // relay_generation = healthy connection

    harness.sockets.at(-1)!.serverClose(1006);
    expect(harness.reconnects.at(-1)!.delay).toBe(RELAY_RECONNECT_DELAYS_MS[0]);
  });

  it("retry after unavailable starts a fresh budget", async () => {
    const harness = setup();
    harness.client.start();
    await flush();
    for (let index = 0; index < RELAY_RECONNECT_DELAYS_MS.length; index += 1) {
      harness.sockets.at(-1)!.serverClose(1006);
      harness.reconnects.at(-1)!.run();
      await flush();
    }
    harness.sockets.at(-1)!.serverClose(1006);
    expect(harness.client.getSnapshot().phase).toBe("unavailable");

    harness.client.retry();
    await flush();

    expect(harness.sockets).toHaveLength(RELAY_RECONNECT_DELAYS_MS.length + 2);
    expect(harness.client.getSnapshot().phase).toBe("connecting");
  });
});

describe("inbound state", () => {
  it("mirrors status, tabs, url and relay state into the snapshot", async () => {
    const harness = setup();
    harness.client.start();
    await flush();
    const socket = openRelay(harness);

    socket.receive({
      type: "status",
      connected: true,
      engine: "chrome",
      recording: false,
      screencasting: true,
      viewportWidth: 1280,
      viewportHeight: 720,
    });
    socket.receive({
      type: "tabs",
      tabs: [
        { active: true, targetId: "t1", url: "https://a.example/", title: "A", owner: "agent" },
        { active: false, targetId: "t2", url: "https://b.example/" },
      ],
    });
    socket.receive({ type: "url", url: "https://a.example/next" });
    socket.receive({ type: "relay_status", state: "streaming" });

    const snapshot = harness.client.getSnapshot();
    expect(snapshot.phase).toBe("streaming");
    expect(snapshot.relayState).toBe("streaming");
    expect(snapshot.streamStatus).toMatchObject({ engine: "chrome", viewportWidth: 1280 });
    expect(snapshot.pageUrl).toBe("https://a.example/next");
    expect(harness.tabsEvents).toEqual([
      [
        { targetId: "t1", active: true, url: "https://a.example/", title: "A", owner: "agent" },
        { targetId: "t2", active: false, url: "https://b.example/" },
      ],
    ]);
  });

  it("maps relay_status states to visible phases", async () => {
    const harness = setup();
    harness.client.start();
    await flush();
    const socket = openRelay(harness);

    const phases: string[] = [];
    for (const state of ["connecting", "streaming", "upstream_closed", "stream_unavailable"]) {
      socket.receive({ type: "relay_status", state });
      phases.push(harness.client.getSnapshot().phase);
    }
    expect(phases).toEqual(["connecting", "streaming", "closed", "unavailable"]);
  });
});
