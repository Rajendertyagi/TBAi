/**
 * Browser tab lifecycle in the real RightPanel (P3b slice 2a): the blank tab
 * stays lazy, closing a Browser tab goes through the backend close route
 * (X and Delete), a failed close never crashes, agent-owned tabs are marked,
 * and the active Browser tab is routed through focusPanel for the displayed
 * scope. The conversation probe is mocked; stores, chrome and surfaces are real.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";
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

const { RightPanel } = await import("@web/features/right-panel/RightPanel.tsx");
const { useDesktopLayout } = await import("@web/features/desktop/state/desktopLayout.ts");
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs.ts");
const { useFoldersStore } = await import("@web/features/folders/state/foldersStore.ts");
const { useRightPanelStore } = await import("@web/features/right-panel/state/rightPanelStore.ts");
const { openWorkbenchContent } = await import(
  "@web/features/right-panel/state/workbenchContent.ts"
);
const { RIGHT_PANEL_DEFAULT_WIDTH } = await import("@web/lib/window-chrome.ts");

const FOLDER_A = {
  id: "folder-a",
  name: "Project A",
  alias: null,
  path: "D:/Temp/project-a",
  color: "#ef4444",
  isOpen: true,
  sortOrder: 0,
  kind: "regular" as const,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const projectA = { kind: "project", folderId: "folder-a" } as const;
const chat1 = { kind: "conversation", conversationId: "conv-1" } as const;

interface FetchCall {
  url: string;
  init?: RequestInit;
}

const originalFetch = globalThis.fetch;
let fetchCalls: FetchCall[] = [];

/** Replace fetch and record every call; the log transport shares the stub. */
function stubFetch(
  handler: (url: string) => Response | Promise<Response> = () =>
    new Response("{}", { status: 200 }),
): void {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fetchCalls.push({ url, init });
    return Promise.resolve(handler(url));
  }) as typeof fetch;
}

function browserCloseCalls(): FetchCall[] {
  return fetchCalls.filter((call) => call.url === "/api/workbench/browser/tabs/close");
}

function browserCloseAllCalls(): FetchCall[] {
  return fetchCalls.filter((call) => call.url === "/api/workbench/browser/tabs/close-all");
}

function browserTabsListCalls(): FetchCall[] {
  return fetchCalls.filter((call) => call.url.startsWith("/api/workbench/browser/tabs?scopeKey="));
}

let container: HTMLElement;
let root: Root;

function mount(): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(<RightPanel />);
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function tabWrapper(): HTMLElement {
  return container.querySelector<HTMLElement>("[data-tab-kind]")!;
}

function clickClose(): void {
  act(() =>
    tabWrapper()
      .querySelector<HTMLElement>("[data-tab-close]")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
}

function pressDelete(): void {
  act(() =>
    container
      .querySelector<HTMLElement>('[role="tablist"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })),
  );
}

/** A displayed project scope with one native Browser tab (or a URL-only one). */
function mountProjectBrowserTab(targetId?: string): void {
  useFoldersStore.setState({ folders: [FOLDER_A], foldersLoaded: true });
  nextProbe = {
    status: "exists",
    data: { workspaceMode: "project", workspaceFolderId: "folder-a" },
  };
  useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
  openWorkbenchContent(projectA, {
    kind: "browser",
    url: "https://a.example/",
    ...(targetId ? { tabRef: targetId } : {}),
  });
}

beforeEach(() => {
  nextProbe = { status: "unknown", data: null };
  fetchCalls = [];
  stubFetch();
  useDesktopLayout.setState({
    sidebarVisible: true,
    rightPanelVisible: true,
    rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
    narrowPriority: "workbench",
  });
  useChatTabsStore.setState({
    localActiveKey: undefined,
    hasLocalDraft: false,
    detachedRefs: {},
    membershipFailures: {},
    suppressedDelayedAdds: {},
  });
  useRightPanelStore.setState({ scopes: {}, pinnedScopeRef: null, artifactView: "visual" });
  useFoldersStore.setState({ folders: [], foldersLoaded: true });
});

afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
  globalThis.fetch = originalFetch;
});

describe("closing a Browser tab goes through the backend route", () => {
  it("marks an agent-owned tab and closes it with the stable target id on X", async () => {
    mountProjectBrowserTab("target-1");
    useRightPanelStore.getState().syncBrowserTabs(projectA, [
      {
        targetId: "target-1",
        url: "https://a.example/",
        title: "A",
        active: true,
        owner: "agent",
      },
    ]);
    mount();
    await settle();

    const wrapper = tabWrapper();
    expect(wrapper.getAttribute("data-tab-owner")).toBe("agent");
    expect(wrapper.querySelector("[data-agent-tab]")).not.toBeNull();

    clickClose();

    const calls = browserCloseCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
      ref: projectA,
      targetId: "target-1",
    });
    expect(useRightPanelStore.getState().scopes["project:folder-a"]?.tabs).toHaveLength(0);
  });

  it("closes the focused tab through the same route on Delete", async () => {
    mountProjectBrowserTab("target-2");
    mount();
    await settle();

    pressDelete();

    const calls = browserCloseCalls();
    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
      ref: projectA,
      targetId: "target-2",
    });
    expect(useRightPanelStore.getState().scopes["project:folder-a"]?.tabs).toHaveLength(0);
  });

  it("keeps the local close when the backend request fails", async () => {
    stubFetch((url) =>
      url === "/api/workbench/browser/tabs/close"
        ? Promise.reject(new Error("offline"))
        : new Response("{}", { status: 200 }),
    );
    mountProjectBrowserTab("target-3");
    mount();
    await settle();

    clickClose();
    await settle();

    expect(browserCloseCalls()).toHaveLength(1);
    expect(useRightPanelStore.getState().scopes["project:folder-a"]?.tabs).toHaveLength(0);
    // The panel still renders its empty state: the failure did not crash it.
    expect(container.querySelector('[data-testid="right-panel-empty"]')).not.toBeNull();
  });

  it("never calls the browser route when an Artifact tab closes", async () => {
    useFoldersStore.setState({ folders: [FOLDER_A], foldersLoaded: true });
    nextProbe = {
      status: "exists",
      data: { workspaceMode: "project", workspaceFolderId: "folder-a" },
    };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    openWorkbenchContent(projectA, {
      kind: "artifact",
      artifactRef: { conversationId: "conv-1", messageId: "msg-1", partId: "part-1" },
    });
    mount();
    await settle();

    clickClose();

    expect(browserCloseCalls()).toHaveLength(0);
    expect(useRightPanelStore.getState().scopes["project:folder-a"]?.tabs).toHaveLength(0);
  });

  it("resolves a URL-only live tab's target from the native list and closes it", async () => {
    stubFetch((url) =>
      url.startsWith("/api/workbench/browser/tabs?")
        ? new Response(
            JSON.stringify({
              tabs: [{ targetId: "target-9", url: "https://a.example/", active: true }],
            }),
            { status: 200 },
          )
        : new Response("{}", { status: 200 }),
    );
    mountProjectBrowserTab();
    mount();
    await settle();

    clickClose();
    await settle();

    // The record had no native id, so the live list supplied the exact one.
    expect(browserTabsListCalls()).toHaveLength(1);
    const calls = browserCloseCalls();
    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
      ref: projectA,
      targetId: "target-9",
    });
    expect(browserCloseAllCalls()).toHaveLength(0);
  });

  it("closes the scope when a URL-only live tab was the last Browser tab", async () => {
    mountProjectBrowserTab();
    mount();
    await settle();

    clickClose();
    await settle();

    // No native tab matched, but this record was the relay's last holder:
    // the scope-level close ends the session instead of leaking it.
    expect(browserTabsListCalls()).toHaveLength(1);
    expect(browserCloseCalls()).toHaveLength(0);
    const calls = browserCloseAllCalls();
    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ ref: projectA });
    expect(useRightPanelStore.getState().scopes["project:folder-a"]?.tabs).toHaveLength(0);
  });
});

describe("the blank tab is lazy and the live tab goes through focusPanel", () => {
  it("does not focus/open or request a browser session for a blank tab", async () => {
    nextProbe = { status: "exists", data: { workspaceMode: "simple", workspaceFolderId: null } };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    useRightPanelStore.getState().openBrowserTab(chat1, { url: "" });
    // Any focus/open action would take the narrow priority back.
    useDesktopLayout.setState({ narrowPriority: "sidebar" });
    mount();
    await settle();

    expect(useRightPanelStore.getState().scopes["conversation:conv-1"]?.tabs).toHaveLength(1);
    expect(useDesktopLayout.getState().narrowPriority).toBe("sidebar");
    expect(fetchCalls.filter((call) => call.url.startsWith("/api/workbench/browser"))).toHaveLength(
      0,
    );
  });

  it("routes the active Browser tab through focusPanel for the displayed scope", async () => {
    nextProbe = { status: "exists", data: { workspaceMode: "simple", workspaceFolderId: null } };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    openWorkbenchContent(chat1, { kind: "browser", url: "https://mine.example/" });
    useDesktopLayout.setState({ narrowPriority: "sidebar" });
    mount();
    await settle();

    // focusPanel -> openWorkbenchContent -> setRightPanelVisible(true) is the
    // observable effect; it only runs when the scope matches the displayed one.
    expect(useDesktopLayout.getState().narrowPriority).toBe("workbench");
    expect(useRightPanelStore.getState().scopes["conversation:conv-1"]?.tabs).toHaveLength(1);
  });
});
