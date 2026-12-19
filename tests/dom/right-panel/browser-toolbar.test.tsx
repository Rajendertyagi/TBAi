/**
 * Browser toolbar (P3b slice 3) in the real BrowserSurface: smart address
 * display, blank-tab focus, device presets posting their clamped size, page
 * scheme toggle, width-driven overflow folding, history autocomplete with
 * forget, click-vs-drag selection, and the read-only zoom pill.
 *
 * The relay transport seams are stubbed at the DOM boundary (fake WebSocket,
 * rAF, image codec, ResizeObserver) while the component, hooks and stores are
 * real.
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

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly targets: Element[] = [];
  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.targets.push(target);
  }

  unobserve(): void {}

  disconnect(): void {}

  fire(target: Element, width: number, height: number): void {
    this.callback(
      [{ target, contentRect: { width, height } } as ResizeObserverEntry],
      this as unknown as ResizeObserver,
    );
  }
}

const { BrowserSurface } = await import("@web/features/right-panel/components/BrowserSurface.tsx");
const { browserViewportCopy } = await import("@web/features/right-panel/browser/browserCopy.ts");
const { browserHistory } = await import("@web/features/right-panel/browser/history.ts");
const { useRightPanelStore } = await import("@web/features/right-panel/state/rightPanelStore.ts");

const projectA = { kind: "project", folderId: "folder-a" } as const;

const liveTab: BrowserTabRecord = {
  id: "workbench:tab-1",
  kind: "browser",
  url: "https://a.example/next",
  agentBrowserTabRef: "target-1",
  owner: "user",
};

const blankTab: BrowserTabRecord = { id: "workbench:blank", kind: "browser", url: "" };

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

function byTestId<T extends HTMLElement = HTMLElement>(testId: string): T | null {
  return container.querySelector<T>(`[data-testid="${testId}"]`);
}

// -- environment stubs -------------------------------------------------------

interface FetchCall {
  url: string;
  init?: RequestInit;
}

const originalWebSocket = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
const originalRaf = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
const originalResizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
const originalGetContext = Object.getOwnPropertyDescriptor(
  HTMLCanvasElement.prototype,
  "getContext",
);
const originalBitmap = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
const originalFetch = globalThis.fetch;

let rafQueue: FrameRequestCallback[] = [];
let fetchCalls: FetchCall[] = [];

function install(property: object, key: string, value: unknown): void {
  Object.defineProperty(property, key, { value, configurable: true, writable: true });
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function stubFetch(): void {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fetchCalls.push({ url, init });
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (url === "/api/workbench/browser/viewport") {
      return Promise.resolve(json({ width: body.width, height: body.height }));
    }
    if (url === "/api/workbench/browser/navigate") {
      return Promise.resolve(json({ ok: true, url: body.url }));
    }
    if (url === "/api/workbench/browser/media") {
      return Promise.resolve(json({ colorScheme: body.colorScheme }));
    }
    return Promise.resolve(json({}));
  }) as typeof fetch;
}

function callsTo(path: string): FetchCall[] {
  return fetchCalls.filter((call) => call.url === path);
}

function bodyOf(call: FetchCall | undefined): Record<string, unknown> {
  return call?.init?.body ? (JSON.parse(String(call.init.body)) as Record<string, unknown>) : {};
}

/** Fire the fake ResizeObserver watching `testId`, as a real one would. */
function fireResize(testId: string, width: number, height = 200): void {
  for (const observer of FakeResizeObserver.instances) {
    const target = observer.targets.find(
      (element) => (element as HTMLElement).dataset.testid === testId,
    );
    if (!target) continue;
    act(() => observer.fire(target, width, height));
    return;
  }
  throw new Error(`no ResizeObserver target for ${testId}`);
}

beforeEach(() => {
  FakeWebSocket.instances = [];
  FakeResizeObserver.instances = [];
  rafQueue = [];
  fetchCalls = [];
  browserHistory.clearAll();
  install(globalThis, "WebSocket", FakeWebSocket);
  install(globalThis, "ResizeObserver", FakeResizeObserver);
  install(globalThis, "requestAnimationFrame", (callback: FrameRequestCallback) => {
    rafQueue.push(callback);
    return rafQueue.length;
  });
  install(HTMLCanvasElement.prototype, "getContext", () => ({
    drawImage: () => {},
  }));
  install(globalThis, "createImageBitmap", async () => ({
    width: 640,
    height: 360,
    close: () => {},
  }));
  stubFetch();
  useRightPanelStore.setState({
    scopes: { "project:folder-a": { tabs: [liveTab], activeTabId: liveTab.id } },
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
  if (originalResizeObserver) {
    Object.defineProperty(globalThis, "ResizeObserver", originalResizeObserver);
  }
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

/** Set a controlled input's value the way a user's typing does. */
function type(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(input: HTMLInputElement, key: string): void {
  act(() =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
  );
}

function click(element: Element | null): void {
  act(() => element?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

function focus(input: HTMLInputElement): void {
  act(() => input.dispatchEvent(new FocusEvent("focusin", { bubbles: true })));
}

function blur(input: HTMLInputElement): void {
  act(() => input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
}

describe("address display", () => {
  it("highlights the host and dims the path", async () => {
    mount();
    await settle();
    expect(byTestId("browser-address-host")?.textContent).toBe("a.example");
    expect(byTestId("browser-address-path")?.textContent).toBe("/next");
    // Full URL still available as text for assistive tech.
    expect(byTestId("browser-target-url")?.textContent).toBe("https://a.example/next");
  });

  it("a blank tab focuses the input and never shows about:blank", async () => {
    mount(blankTab);
    await settle();
    const input = byTestId<HTMLInputElement>("browser-address-input")!;
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(container.textContent).not.toContain("about:blank");
    expect(byTestId("browser-canvas")).toBeNull();
  });

  it("single click selects all, drag keeps its substring", async () => {
    mount();
    await settle();
    const input = byTestId<HTMLInputElement>("browser-address-input")!;
    focus(input);
    await settle();

    act(() => {
      input.setSelectionRange(4, 4);
      input.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);

    act(() => {
      input.setSelectionRange(2, 5);
      input.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    expect(input.selectionStart).toBe(2);
    expect(input.selectionEnd).toBe(5);
  });
});

describe("history autocomplete", () => {
  it("Home lists only local dev servers from history", async () => {
    browserHistory.record("project:folder-a", "http://localhost:5173/", 2);
    browserHistory.record("project:folder-a", "https://docs.example/guide", 1);
    mount();
    await settle();

    click(byTestId("browser-home"));
    await settle();

    const items = [...container.querySelectorAll('[data-testid="browser-history-item"]')].map(
      (item) => item.textContent,
    );
    expect(items).toEqual(["http://localhost:5173/"]);
  });

  it("suggests, keyboard-navigates, navigates and forgets", async () => {
    browserHistory.record("project:folder-a", "http://localhost:5173/", 3);
    browserHistory.record("project:folder-a", "https://docs.example/guide", 2);
    mount();
    await settle();

    const input = byTestId<HTMLInputElement>("browser-address-input")!;
    focus(input);
    await settle();
    type(input, "local");
    await settle();

    const items = container.querySelectorAll('[data-testid="browser-history-item"]');
    expect(items).toHaveLength(1);
    expect(items[0]?.textContent).toContain("http://localhost:5173/");

    press(input, "ArrowDown");
    press(input, "Enter");
    await settle();

    const navigate = callsTo("/api/workbench/browser/navigate").at(-1);
    expect(bodyOf(navigate)).toEqual({ ref: projectA, url: "http://localhost:5173/" });

    // Forget removes the entry from this scope's history.
    focus(input);
    await settle();
    type(input, "docs");
    await settle();
    click(byTestId("browser-history-forget"));
    await settle();
    expect(container.querySelectorAll('[data-testid="browser-history-item"]')).toHaveLength(0);
    expect(browserHistory.list("project:folder-a").map((entry) => entry.url)).toEqual([
      "http://localhost:5173/",
    ]);
    blur(input);
  });
});

describe("device bar", () => {
  it("posts the preset size immediately and clamps Tablet", async () => {
    mount();
    await settle();

    click(byTestId("browser-device-desktop"));
    await settle();
    expect(bodyOf(callsTo("/api/workbench/browser/viewport").at(-1))).toEqual({
      ref: projectA,
      width: 1280,
      height: 800,
    });

    click(byTestId("browser-device-tablet"));
    await settle();
    expect(bodyOf(callsTo("/api/workbench/browser/viewport").at(-1))).toEqual({
      ref: projectA,
      width: 768,
      height: 900,
    });
    expect(byTestId("browser-viewport-size")?.textContent).toBe("768 x 900");
  });

  it("toggles the page colour scheme through the media route", async () => {
    mount();
    await settle();
    const toggle = byTestId("browser-media-toggle")!;
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    click(toggle);
    await settle();
    expect(bodyOf(callsTo("/api/workbench/browser/media").at(-1))).toEqual({
      ref: projectA,
      colorScheme: "dark",
    });
    expect(byTestId("browser-media-toggle")!.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("action row folding", () => {
  it("moves trailing actions into the overflow when narrow", async () => {
    mount();
    await settle();
    // Unmeasured: every action is visible.
    expect(byTestId("browser-open-external")).not.toBeNull();
    expect(byTestId("browser-overflow")).toBeNull();

    fireResize("browser-action-row", 60);
    await settle();
    expect(byTestId("browser-overflow")).not.toBeNull();
    expect(byTestId("browser-open-external")).toBeNull();
    // 60px, 28 reserved for the trigger -> one 28px action fits.
    expect(
      container.querySelectorAll(
        '[data-testid^="browser-action-"]:not([data-testid="browser-action-row"]), [data-testid="browser-open-external"]',
      ),
    ).toHaveLength(1);

    fireResize("browser-action-row", 1000);
    await settle();
    expect(byTestId("browser-overflow")).toBeNull();
    expect(byTestId("browser-open-external")).not.toBeNull();
  });
});

describe("egress disclosure", () => {
  it("states that local browser controls are not a network egress firewall", async () => {
    mount();
    await settle();
    const note = byTestId("browser-egress-note");
    expect(note).not.toBeNull();
    expect(note?.textContent).toBe(browserViewportCopy.egressDisclosure);
    // Plainly says what it is not, not just a vague caution.
    expect(note?.textContent).toContain("not a network egress firewall");
  });
});

describe("zoom pill", () => {
  it("shows the frame's page scale as a read-only indicator", async () => {
    mount();
    await settle();
    const socket = openRelay();

    act(() => {
      socket.receive({
        type: "frame",
        seq: 1,
        data: "/9j/AA==",
        metadata: { deviceWidth: 640, deviceHeight: 360, pageScaleFactor: 1.25 },
        generation: 1,
      });
    });
    await act(async () => {
      for (const callback of rafQueue) callback(0);
      rafQueue = [];
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const pill = byTestId("browser-zoom-pill");
    expect(pill?.textContent).toBe("125%");
    // Browser zoom cannot be driven from the page input wire, so the pill is
    // an indicator, not a control.
    expect(pill?.tagName).toBe("SPAN");
    expect(socket.sentMessages().filter((message) => message.type === "input_keyboard")).toEqual(
      [],
    );
  });
});

describe("removed find/zoom controls", () => {
  it("renders no find bar or find/zoom actions", async () => {
    mount();
    await settle();
    expect(byTestId("browser-find-input")).toBeNull();
    const ids = [
      ...container.querySelectorAll(
        '[data-testid^="browser-action-"]:not([data-testid="browser-action-row"]), [data-testid="browser-open-external"]',
      ),
    ].map((element) => element.getAttribute("data-testid"));
    expect(ids).toEqual([
      "browser-action-send",
      "browser-action-fix",
      "browser-action-copy-url",
      "browser-action-copy-html",
      "browser-open-external",
      "browser-action-hard-reload",
      "browser-action-clear-cookies",
      "browser-action-close-all",
    ]);
    expect(byTestId("browser-action-find")).toBeNull();
    expect(byTestId("browser-action-zoom-in")).toBeNull();
    expect(byTestId("browser-action-zoom-out")).toBeNull();
  });
});
