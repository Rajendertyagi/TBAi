/**
 * Blank Browser tab address entry: submitting a URL from a blank tab opens a
 * NEW native tab (never navigates whatever Chromium tab is active), binds the
 * created native record, activates it and drops the placeholder. A live tab
 * still navigates in place. Failures keep the blank tab, the typed address and
 * show an error state.
 *
 * BrowserSurface, the hooks and the stores are real; only `fetch` (the REST
 * transport) and `WebSocket` (the relay transport) are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { BrowserTabRecord } from "@web/features/right-panel/state/rightPanelStore";

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(): void {}

  close(): void {
    this.readyState = 3;
  }
}

const { BrowserSurface } = await import("@web/features/right-panel/components/BrowserSurface.tsx");
const { useRightPanelStore } = await import("@web/features/right-panel/state/rightPanelStore.ts");

const projectA = { kind: "project", folderId: "folder-a" } as const;
const projectKey = "project:folder-a";

const blankTab: BrowserTabRecord = { id: "workbench:blank", kind: "browser", url: "" };
const liveTab: BrowserTabRecord = {
  id: "workbench:live",
  kind: "browser",
  url: "https://a.example/next",
  agentBrowserTabRef: "target-1",
  owner: "user",
};

interface FetchCall {
  url: string;
  init?: RequestInit;
}

let fetchCalls: FetchCall[] = [];
/** Overrides the `POST /tabs` answer; null resolves a plain live list. */
let tabsResponse: (() => Promise<Response>) | null = null;
let container: HTMLElement;
let root: Root | null = null;

const originalFetch = globalThis.fetch;
const originalWebSocket = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function stubFetch(): void {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fetchCalls.push({ url, init });
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (url === "/api/workbench/browser/tabs" && tabsResponse) return tabsResponse();
    if (url === "/api/workbench/browser/tabs") {
      return Promise.resolve(
        json({
          tabs: [{ targetId: "new-target", url: body.url, active: true, owner: "user" }],
        }),
      );
    }
    if (url === "/api/workbench/browser/navigate") {
      return Promise.resolve(json({ ok: true, url: body.url }));
    }
    if (url === "/api/workbench/browser/viewport") {
      return Promise.resolve(json({ width: body.width, height: body.height }));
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

function mount(tab: BrowserTabRecord): void {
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

/** Set a controlled input's value the way a user's typing does. */
function type(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function pressEnter(input: HTMLInputElement): void {
  act(() =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    ),
  );
}

function bucket() {
  return useRightPanelStore.getState().scopes[projectKey];
}

beforeEach(() => {
  fetchCalls = [];
  tabsResponse = null;
  FakeWebSocket.instances = [];
  Object.defineProperty(globalThis, "WebSocket", {
    value: FakeWebSocket,
    configurable: true,
    writable: true,
  });
  stubFetch();
  useRightPanelStore.setState({ scopes: {}, pinnedScopeRef: null, artifactView: "visual" });
  useRightPanelStore.getState().openBrowserTab(projectA, { url: "" });
  // Point the bucket at the exact record the surface is mounted with.
  useRightPanelStore.setState((state) => ({
    scopes: {
      ...state.scopes,
      [projectKey]: { tabs: [blankTab], activeTabId: blankTab.id },
    },
  }));
});

afterEach(() => {
  if (root) act(() => root.unmount());
  root = null;
  container?.remove();
  globalThis.fetch = originalFetch;
  if (originalWebSocket) Object.defineProperty(globalThis, "WebSocket", originalWebSocket);
});

describe("submitting a URL from a blank tab", () => {
  it("opens a new native tab instead of navigating the active one, then binds and activates it", async () => {
    mount(blankTab);
    await settle();
    const input = byTestId<HTMLInputElement>("browser-address-input")!;

    type(input, "example.com");
    pressEnter(input);
    await settle();

    const newTabCalls = callsTo("/api/workbench/browser/tabs");
    expect(newTabCalls).toHaveLength(1);
    expect(bodyOf(newTabCalls[0])).toEqual({ ref: projectA, url: "http://example.com/" });
    expect(callsTo("/api/workbench/browser/navigate")).toHaveLength(0);

    const tabs = bucket()?.tabs ?? [];
    const created = tabs.find(
      (tab) => tab.kind === "browser" && tab.agentBrowserTabRef === "new-target",
    );
    expect(created).toMatchObject({ kind: "browser", url: "http://example.com/" });
    expect(bucket()?.activeTabId).toBe(created?.id);
    // The blank placeholder is gone: the native record replaced it.
    expect(tabs.some((tab) => tab.id === blankTab.id)).toBe(false);
    expect(byTestId("browser-address-error")).toBeNull();
  });

  it("explicitly selects the created tab when the CLI left another tab active", async () => {
    tabsResponse = () =>
      Promise.resolve(
        json({
          tabs: [
            { targetId: "old-target", url: "https://old.example/", active: true, owner: "user" },
            { targetId: "new-target", url: "http://example.com/", active: false, owner: "user" },
          ],
        }),
      );
    mount(blankTab);
    await settle();
    const input = byTestId<HTMLInputElement>("browser-address-input")!;

    type(input, "example.com");
    pressEnter(input);
    await settle();

    const selectCalls = callsTo("/api/workbench/browser/tabs/select");
    expect(selectCalls).toHaveLength(1);
    expect(bodyOf(selectCalls[0])).toEqual({ ref: projectA, targetId: "new-target" });
  });

  it("keeps the blank tab, the typed address and an error state when the new tab fails", async () => {
    tabsResponse = () => Promise.resolve(json({ error: "browser_command_failed" }, 502));
    mount(blankTab);
    await settle();
    const input = byTestId<HTMLInputElement>("browser-address-input")!;

    type(input, "example.com");
    pressEnter(input);
    await settle();

    expect(callsTo("/api/workbench/browser/navigate")).toHaveLength(0);
    const tabs = bucket()?.tabs ?? [];
    expect(tabs.map((tab) => tab.id)).toEqual([blankTab.id]);
    expect(bucket()?.activeTabId).toBe(blankTab.id);
    // The typed address survives for a retry, and the failure is visible.
    expect(input.value).toBe("example.com");
    expect(byTestId("browser-address-error")).not.toBeNull();
  });

  it("never binds an unrelated active tab when no same-URL tab was created", async () => {
    // The answer's only tab is active but at another address: it cannot be
    // the tab we just created, so it must not be hijacked.
    tabsResponse = () =>
      Promise.resolve(
        json({
          tabs: [
            {
              targetId: "other-target",
              url: "https://other.example/",
              active: true,
              owner: "user",
            },
          ],
        }),
      );
    mount(blankTab);
    await settle();
    const input = byTestId<HTMLInputElement>("browser-address-input")!;

    type(input, "example.com");
    pressEnter(input);
    await settle();

    expect(callsTo("/api/workbench/browser/tabs/select")).toHaveLength(0);
    expect(bucket()?.tabs.map((tab) => tab.id)).toEqual([blankTab.id]);
    expect(bucket()?.activeTabId).toBe(blankTab.id);
    expect(input.value).toBe("example.com");
    expect(byTestId("browser-address-error")).not.toBeNull();

    // The live tabs sync reconciles: the real native tab becomes its own
    // record instead of the placeholder being pointed at a stranger.
    act(() =>
      useRightPanelStore
        .getState()
        .syncBrowserTabs(projectA, [
          { targetId: "new-target", url: "http://example.com/", active: true },
        ]),
    );
    const reconciled = (bucket()?.tabs ?? []).find(
      (tab) => tab.kind === "browser" && tab.agentBrowserTabRef === "new-target",
    );
    expect(reconciled).toBeDefined();
    expect(bucket()?.activeTabId).toBe(reconciled?.id);
  });
});

describe("submitting a URL from a live tab", () => {
  it("navigates in place and never creates another tab", async () => {
    useRightPanelStore.setState((state) => ({
      scopes: { ...state.scopes, [projectKey]: { tabs: [liveTab], activeTabId: liveTab.id } },
    }));
    mount(liveTab);
    await settle();
    const input = byTestId<HTMLInputElement>("browser-address-input")!;

    type(input, "https://next.example/page");
    pressEnter(input);
    await settle();

    expect(callsTo("/api/workbench/browser/tabs")).toHaveLength(0);
    expect(bodyOf(callsTo("/api/workbench/browser/navigate").at(-1))).toEqual({
      ref: projectA,
      url: "https://next.example/page",
    });
    expect(byTestId("browser-address-error")).toBeNull();
  });
});
