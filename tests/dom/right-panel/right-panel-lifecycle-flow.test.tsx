/**
 * Browser workbench hide/show lifecycle (behavior unchanged).
 *
 * The workbench intentionally unmounts while hidden: the Browser relay is
 * disposed (a clean 1000 close, never a protocol `close`) and a remount opens
 * exactly one fresh socket. This test drives the REAL RightPanel through the
 * whole user flow - switch tab, resize, hide with Ctrl+Shift+B, show, close -
 * against a fake WebSocket, and pins the two things that must never regress:
 *
 * - hiding unmounts ONLY the panel subtree (the chat route, chatTabs and the
 *   persistent Dockview chat host are untouched), disposes the relay exactly
 *   once, and schedules no reconnect;
 * - showing opens EXACTLY ONE new socket (no parallel sockets, no duplicates).
 *
 * The chat host is a probe mirroring AppShell's composition: Dockview is
 * mounted once beside the hoisted panel and never remounted by panel chrome.
 * The conversation probe is mocked - the shell only needs the active row.
 */
import { afterEach, beforeEach, describe, expect, it, jest, mock } from "bun:test";
import { act, useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";

type ProbeResult =
  | { status: "exists"; data: Record<string, unknown> }
  | { status: "gone"; data: null }
  | { status: "unknown"; data: null };

let nextProbe: ProbeResult = { status: "unknown", data: null };

mock.module("@web/features/chat/state/conversationExistence", () => ({
  probeConversation: () => Promise.resolve(nextProbe),
  classifyExistence: (status: number) =>
    status === 404 ? "gone" : status >= 200 && status < 300 ? "exists" : "unknown",
  reconcileConversations: async (ids: string[]) => new Map(ids.map((id) => [id, "unknown"])),
  ConversationNotFoundError: class ConversationNotFoundError extends Error {},
}));

/** Minimal WebSocket double: records instances, sends and clean closes. */
class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  closeCalls = 0;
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
    this.closeCalls += 1;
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
}

const { MemoryRouter, useLocation } = await import("react-router");
const { RightPanel } = await import("@web/features/right-panel/RightPanel.tsx");
const { useRightPanelShortcut } = await import(
  "@web/features/right-panel/state/useRightPanelShortcut.ts"
);
const { useDesktopLayout } = await import("@web/features/desktop/state/desktopLayout.ts");
const { useRightPanelStore } = await import("@web/features/right-panel/state/rightPanelStore.ts");
const { openWorkbenchContent } = await import(
  "@web/features/right-panel/state/workbenchContent.ts"
);
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs.ts");
const { useFoldersStore } = await import("@web/features/folders/state/foldersStore.ts");
const { RIGHT_PANEL_DEFAULT_WIDTH, RIGHT_PANEL_RESIZE_STEP } = await import(
  "@web/lib/window-chrome.ts"
);

const chatScope = { kind: "conversation", conversationId: "conv-1" } as const;

/** The persistent Dockview chat host: mounted once, never by panel chrome. */
let dockviewMounts = 0;
let dockviewUnmounts = 0;
let dockviewHost: HTMLElement | null = null;

function DockviewChatHostProbe() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    dockviewMounts += 1;
    dockviewHost = ref.current;
    return () => {
      dockviewUnmounts += 1;
    };
  }, []);
  return <div ref={ref} data-testid="dockview-chat-host" />;
}

/** Mirrors AppShell's composition: shortcut at the shell, panel beside <main>. */
function ShellProbe() {
  useRightPanelShortcut();
  const location = useLocation();
  return (
    <>
      <div data-testid="path" data-path={location.pathname} />
      <main data-testid="chat-surface">
        <DockviewChatHostProbe />
      </main>
      <RightPanel />
    </>
  );
}

let container: HTMLElement;
let root: Root;

function mount(): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(
      <MemoryRouter initialEntries={["/chat/conv-1"]}>
        <ShellProbe />
      </MemoryRouter>,
    );
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Let queued microtasks (relay URL resolution, probe continuations) run. */
async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  });
}

function panel(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-testid="right-panel"]');
}

function browserSurface(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-testid="right-panel-browser"]');
}

function routePath(): string | null {
  return (
    container.querySelector<HTMLElement>('[data-testid="path"]')?.getAttribute("data-path") ?? null
  );
}

function pressShortcut(): void {
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "b", ctrlKey: true, shiftKey: true, bubbles: true }),
    );
  });
}

function openRelay(socket: FakeWebSocket): void {
  act(() => {
    socket.open();
    socket.receive({ type: "relay_generation", generation: 1 });
    socket.receive({ type: "relay_status", state: "streaming" });
  });
}

function liveSockets(): FakeWebSocket[] {
  return FakeWebSocket.instances.filter((socket) => socket.closed === null);
}

/** Run fake timers long enough that any scheduled relay reconnect would fire. */
async function advancePastReconnectBudget(): Promise<void> {
  await act(async () => {
    jest.advanceTimersByTime(60_000);
  });
  await flush();
}

const originalWebSocket = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
const originalFetch = globalThis.fetch;

beforeEach(() => {
  nextProbe = { status: "exists", data: { workspaceMode: "simple", workspaceFolderId: null } };
  FakeWebSocket.instances = [];
  dockviewMounts = 0;
  dockviewUnmounts = 0;
  dockviewHost = null;
  Object.defineProperty(globalThis, "WebSocket", {
    value: FakeWebSocket,
    configurable: true,
    writable: true,
  });
  globalThis.fetch = ((input: RequestInfo | URL) =>
    Promise.resolve(
      new Response(String(input).includes("/api/workbench/browser/tabs") ? '{"tabs":[]}' : "{}", {
        status: 200,
      }),
    )) as typeof fetch;

  useDesktopLayout.setState({
    sidebarVisible: true,
    rightPanelVisible: true,
    rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
    narrowPriority: "workbench",
  });
  useRightPanelStore.setState({ scopes: {}, pinnedScopeRef: null, artifactView: "visual" });
  useChatTabsStore.setState({
    localActiveKey: "chat:conv-1",
    hasLocalDraft: false,
    detachedRefs: {},
    membershipFailures: {},
    suppressedDelayedAdds: {},
  });
  useFoldersStore.setState({ folders: [], foldersLoaded: true });

  // Two Browser tabs so the flow can genuinely switch between them.
  openWorkbenchContent(chatScope, { kind: "browser", url: "https://a.example/" });
  openWorkbenchContent(chatScope, { kind: "browser", url: "https://b.example/" });
});

afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
  jest.useRealTimers();
  if (originalWebSocket) Object.defineProperty(globalThis, "WebSocket", originalWebSocket);
  globalThis.fetch = originalFetch;
});

describe("browser workbench hide/show lifecycle", () => {
  it("disposes on hide and reconnects exactly once on show, without touching chat", async () => {
    mount();
    await settle();

    // -- a connected Browser relay -----------------------------------------
    expect(FakeWebSocket.instances).toHaveLength(1);
    const first = FakeWebSocket.instances[0]!;
    openRelay(first);
    expect(browserSurface()?.getAttribute("data-relay-phase")).toBe("streaming");

    const chatTabsBefore = useChatTabsStore.getState();
    const routeBefore = routePath();
    const chatHostNode = dockviewHost!;
    expect(chatHostNode).not.toBeNull();

    // -- switch tab: same relay, no second socket --------------------------
    const tabButtons = [...container.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(tabButtons).toHaveLength(2);
    const activeTabId = useRightPanelStore.getState().scopes["conversation:conv-1"]!.activeTabId;
    const otherTab = tabButtons.find((tab) => tab.id !== `right-panel-tab-${activeTabId}`)!;
    act(() => otherTab.dispatchEvent(new MouseEvent("click", { bubbles: true })));

    expect(useRightPanelStore.getState().scopes["conversation:conv-1"]!.activeTabId).not.toBe(
      activeTabId,
    );
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(FakeWebSocket.instances[0]).toBe(first);

    // -- resize: still the same relay --------------------------------------
    const widthBefore = useDesktopLayout.getState().rightPanelWidth;
    const separator = container.querySelector<HTMLElement>('[role="separator"]')!;
    act(() =>
      separator.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })),
    );
    expect(useDesktopLayout.getState().rightPanelWidth).toBe(widthBefore + RIGHT_PANEL_RESIZE_STEP);
    expect(FakeWebSocket.instances).toHaveLength(1);

    // -- hide (Ctrl+Shift+B) ----------------------------------------------
    jest.useFakeTimers();
    pressShortcut();

    expect(panel()).toBeNull();
    // The relay was disposed EXACTLY once, with a clean normal closure.
    expect(first.closeCalls).toBe(1);
    expect(first.closed).toEqual({ code: 1000, reason: "panel_hidden" });
    // Only the panel subtree unmounted; the chat host is the same node.
    expect(container.querySelector('[data-testid="chat-surface"]')).not.toBeNull();
    expect(container.contains(chatHostNode)).toBe(true);
    expect(dockviewHost).toBe(chatHostNode);
    expect(dockviewMounts).toBe(1);
    expect(dockviewUnmounts).toBe(0);
    expect(routePath()).toBe(routeBefore);
    expect(useChatTabsStore.getState().localActiveKey).toBe(chatTabsBefore.localActiveKey);

    // No reconnect was scheduled by the hide.
    await advancePastReconnectBudget();
    expect(FakeWebSocket.instances).toHaveLength(1);

    // -- show: exactly ONE new socket -------------------------------------
    pressShortcut();
    await flush();
    expect(panel()).not.toBeNull();
    expect(FakeWebSocket.instances).toHaveLength(2);
    jest.useRealTimers();
    await settle();

    const second = FakeWebSocket.instances[1]!;
    expect(second).not.toBe(first);
    expect(second.url).toBe(first.url);
    openRelay(second);
    expect(browserSurface()?.getAttribute("data-relay-phase")).toBe("streaming");
    // Exactly one live socket: no parallel sockets, no duplicates.
    expect(liveSockets()).toEqual([second]);

    // -- close the panel ---------------------------------------------------
    const collapse = container.querySelector<HTMLElement>(
      'button[aria-label="Collapse workbench"]',
    )!;
    act(() => collapse.dispatchEvent(new MouseEvent("click", { bubbles: true })));

    expect(panel()).toBeNull();
    expect(second.closeCalls).toBe(1);
    expect(second.closed).toEqual({ code: 1000, reason: "panel_hidden" });
    expect(liveSockets()).toEqual([]);
    expect(FakeWebSocket.instances.every((socket) => socket.closed !== null)).toBe(true);

    // ...and no reconnect after the close either.
    jest.useFakeTimers();
    await advancePastReconnectBudget();
    expect(FakeWebSocket.instances).toHaveLength(2);

    // -- chat route / chatTabs / Dockview host untouched throughout --------
    expect(routePath()).toBe(routeBefore);
    const chatTabsAfter = useChatTabsStore.getState();
    expect(chatTabsAfter.localActiveKey).toBe(chatTabsBefore.localActiveKey);
    expect(chatTabsAfter.hasLocalDraft).toBe(chatTabsBefore.hasLocalDraft);
    expect(chatTabsAfter.detachedRefs).toBe(chatTabsBefore.detachedRefs);
    expect(chatTabsAfter.membershipFailures).toBe(chatTabsBefore.membershipFailures);
    expect(chatTabsAfter.suppressedDelayedAdds).toBe(chatTabsBefore.suppressedDelayedAdds);
    expect(dockviewHost).toBe(chatHostNode);
    expect(dockviewMounts).toBe(1);
    expect(dockviewUnmounts).toBe(0);
  });
});
