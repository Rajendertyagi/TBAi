/**
 * BrowserSurface relay wiring (P3b slice 2b) against a fake WebSocket:
 * connect on mount, clean close (no protocol message) on unmount, blank tabs
 * stay lazy, status/tabs messages update the store and the surface, frames are
 * painted before their ack, the agent notice can be taken over, and a missing
 * CLI renders the diagnostics card.
 *
 * No real socket, no real rAF and no real image codec: the relay's transport
 * seams are stubbed at the DOM boundary while the component and hook are real.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { BrowserTabRecord } from "@web/features/right-panel/state/rightPanelStore";

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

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

  sentMessages(): Record<string, unknown>[] {
    return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
  }
}

const { BrowserSurface } = await import("@web/features/right-panel/components/BrowserSurface.tsx");
const { useRightPanelStore } = await import("@web/features/right-panel/state/rightPanelStore.ts");

const projectA = { kind: "project", folderId: "folder-a" } as const;

const liveTab: BrowserTabRecord = {
  id: "workbench:tab-1",
  kind: "browser",
  url: "https://a.example/",
  agentBrowserTabRef: "target-1",
  owner: "user",
};

let container: HTMLElement;
let root: Root | null = null;

function mount(tab: BrowserTabRecord = liveTab): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(<BrowserSurface tab={tab} scopeRef={projectA} />);
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Click one testid'd control and let its async handler settle. */
async function click(testId: string): Promise<void> {
  act(() => {
    container
      .querySelector<HTMLElement>(`[data-testid="${testId}"]`)!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await settle();
}

function surface(): HTMLElement {
  return container.querySelector<HTMLElement>('[data-testid="right-panel-browser"]')!;
}

// -- environment stubs -------------------------------------------------------

const originalWebSocket = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
const originalRaf = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
const originalGetContext = Object.getOwnPropertyDescriptor(
  HTMLCanvasElement.prototype,
  "getContext",
);
const originalBitmap = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
const originalFetch = globalThis.fetch;

let rafQueue: FrameRequestCallback[] = [];
const drawCalls: string[] = [];

interface FetchCall {
  url: string;
  method: string;
  body: string | null;
}

const fetchCalls: FetchCall[] = [];

function install(property: object, key: string, value: unknown): void {
  Object.defineProperty(property, key, { value, configurable: true, writable: true });
}

function stubFetch(handler: (url: string, init?: RequestInit) => Response): void {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fetchCalls.push({
      url,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : null,
    });
    return Promise.resolve(handler(url, init));
  }) as typeof fetch;
}

beforeEach(() => {
  FakeWebSocket.instances = [];
  rafQueue = [];
  drawCalls.length = 0;
  fetchCalls.length = 0;
  install(globalThis, "WebSocket", FakeWebSocket);
  install(globalThis, "requestAnimationFrame", (callback: FrameRequestCallback) => {
    rafQueue.push(callback);
    return rafQueue.length;
  });
  install(HTMLCanvasElement.prototype, "getContext", () => ({
    drawImage: () => {
      drawCalls.push("draw");
    },
  }));
  install(globalThis, "createImageBitmap", async () => ({
    width: 640,
    height: 360,
    close: () => {},
  }));
  stubFetch(() => new Response("{}", { status: 200 }));
  useRightPanelStore.setState({
    scopes: {
      "project:folder-a": { tabs: [liveTab], activeTabId: liveTab.id },
    },
    pinnedScopeRef: null,
    artifactView: "visual",
  });
});

afterEach(() => {
  if (root) act(() => root.unmount());
  root = null;
  container?.remove();
  if (originalWebSocket) Object.defineProperty(globalThis, "WebSocket", originalWebSocket);
  if (originalRaf) Object.defineProperty(globalThis, "requestAnimationFrame", originalRaf);
  if (originalGetContext) {
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", originalGetContext);
  }
  if (originalBitmap) Object.defineProperty(globalThis, "createImageBitmap", originalBitmap);
  globalThis.fetch = originalFetch;
});

/** Open the relay socket and announce a generation. */
function openRelay(generation = 1): FakeWebSocket {
  const socket = FakeWebSocket.instances.at(-1)!;
  act(() => {
    socket.open();
    socket.receive({ type: "relay_generation", generation });
  });
  return socket;
}

function frame(seq: number): Record<string, unknown> {
  return {
    type: "frame",
    seq,
    data: "/9j/AA==",
    metadata: { deviceWidth: 640, deviceHeight: 360, pageScaleFactor: 1 },
    generation: 1,
  };
}

/** Run queued rAF callbacks and let the paint promise settle. */
async function flushPaint(): Promise<void> {
  await act(async () => {
    const queued = rafQueue;
    rafQueue = [];
    for (const callback of queued) callback(0);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("relay lifecycle", () => {
  it("connects on mount, closes cleanly on unmount, reconnects on remount", async () => {
    mount();
    await settle();

    expect(FakeWebSocket.instances).toHaveLength(1);
    const socket = FakeWebSocket.instances[0]!;
    expect(socket.url).toBe("ws://localhost/api/browser/ws?scopeKey=project%3Afolder-a");

    act(() => root!.unmount());
    root = null;
    expect(socket.closed).toEqual({ code: 1000, reason: "panel_hidden" });
    // A clean client closure, never a protocol `close` that could end the daemon.
    expect(socket.sentMessages().filter((message) => message.type === "close")).toHaveLength(0);

    mount();
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it("never connects for a blank tab", async () => {
    mount({ id: "workbench:blank", kind: "browser", url: "" });
    await settle();

    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(container.querySelector('[data-testid="browser-canvas"]')).toBeNull();
  });
});

describe("relay messages", () => {
  it("applies status and tabs to the surface and the right-panel store", async () => {
    mount();
    await settle();
    const socket = openRelay(3);

    act(() => {
      socket.receive({
        type: "status",
        connected: true,
        engine: "chrome",
        screencasting: true,
        viewportWidth: 1280,
        viewportHeight: 720,
      });
      socket.receive({ type: "relay_status", state: "streaming" });
      socket.receive({
        type: "tabs",
        tabs: [
          {
            active: true,
            targetId: "target-1",
            url: "https://a.example/next",
            title: "Next",
            owner: "agent",
          },
        ],
      });
      socket.receive({ type: "url", url: "https://a.example/next" });
    });

    expect(surface().getAttribute("data-relay-phase")).toBe("streaming");
    expect(surface().getAttribute("data-generation")).toBe("3");
    expect(container.querySelector('[data-testid="browser-target-url"]')?.textContent).toBe(
      "https://a.example/next",
    );
    expect(container.querySelector('[data-testid="browser-relay-status"]')?.textContent).toContain(
      "1280 x 720",
    );
    const stored = useRightPanelStore.getState().scopes["project:folder-a"]!.tabs[0]!;
    expect(stored).toMatchObject({
      agentBrowserTabRef: "target-1",
      url: "https://a.example/next",
      title: "Next",
      owner: "agent",
    });
  });

  it("shows the agent notice and lets the user take control", async () => {
    stubFetch((url) =>
      url.includes("/api/workbench/browser/take-control")
        ? new Response(JSON.stringify({ ok: true }), { status: 200 })
        : new Response("{}", { status: 200 }),
    );
    mount();
    await settle();
    const socket = openRelay();

    act(() => {
      socket.receive({
        type: "tabs",
        tabs: [{ active: true, targetId: "target-1", url: "https://a.example/", owner: "agent" }],
      });
    });
    expect(container.querySelector('[data-testid="browser-agent-banner"]')).not.toBeNull();

    await click("browser-take-control");

    const takeover = fetchCalls.find((call) =>
      call.url.includes("/api/workbench/browser/take-control"),
    );
    expect(takeover?.method).toBe("POST");
    expect(JSON.parse(takeover!.body!)).toEqual({ ref: projectA, targetId: "target-1" });
    expect(container.querySelector('[data-testid="browser-agent-banner"]')).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('[data-testid="browser-canvas"]'));
  });

  it("keeps the agent notice and shows the error when takeover fails", async () => {
    stubFetch((url) =>
      url.includes("/api/workbench/browser/take-control")
        ? new Response(JSON.stringify({ error: "command_failed" }), { status: 502 })
        : new Response("{}", { status: 200 }),
    );
    mount();
    await settle();
    const socket = openRelay();

    act(() => {
      socket.receive({
        type: "tabs",
        tabs: [{ active: true, targetId: "target-1", url: "https://a.example/", owner: "agent" }],
      });
    });

    await click("browser-take-control");

    expect(container.querySelector('[data-testid="browser-agent-banner"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="browser-take-control-error"]')).not.toBeNull();
  });

  it("shows the reconnect banner after an unexpected close", async () => {
    mount();
    await settle();
    const socket = openRelay();

    act(() => socket.onclose?.({ code: 1006 }));

    expect(surface().getAttribute("data-relay-phase")).toBe("reconnecting");
    const banner = container.querySelector('[data-testid="browser-relay-state"]');
    expect(banner?.getAttribute("data-state")).toBe("reconnecting");
    expect(banner?.textContent).toContain("Attempt 1 of 5");
  });
});

describe("frame pacing", () => {
  it("paints only the latest frame and acks it after the paint", async () => {
    mount();
    await settle();
    const socket = openRelay();

    act(() => {
      socket.receive(frame(1));
      socket.receive(frame(2));
    });

    expect(rafQueue).toHaveLength(1);
    expect(drawCalls).toEqual([]);
    expect(socket.sentMessages().filter((message) => message.type === "ack")).toEqual([]);

    await flushPaint();

    expect(drawCalls).toEqual(["draw"]);
    expect(socket.sentMessages().filter((message) => message.type === "ack")).toEqual([
      { type: "ack", seq: 2 },
    ]);
  });
});

describe("install states", () => {
  it("renders the diagnostics card when the stream is unavailable", async () => {
    stubFetch(
      () =>
        new Response(
          JSON.stringify({
            state: "cli_missing",
            message: "agent-browser CLI is not installed",
            installHint: "npm i -g agent-browser && agent-browser install",
            version: null,
            checks: [],
            failedChecks: [],
            exitCode: null,
          }),
          { status: 200 },
        ),
    );
    mount();
    await settle();
    const socket = openRelay();

    act(() => socket.receive({ type: "relay_status", state: "stream_unavailable" }));
    await settle();

    const card = container.querySelector<HTMLElement>('[data-testid="browser-diagnostics"]');
    expect(card).not.toBeNull();
    expect(card!.getAttribute("data-install-state")).toBe("cli_missing");
    expect(card!.textContent).toContain("agent-browser CLI is not installed");
    expect(container.querySelector('[data-testid="browser-diagnostics-hint"]')?.textContent).toBe(
      "npm i -g agent-browser && agent-browser install",
    );
  });
});
