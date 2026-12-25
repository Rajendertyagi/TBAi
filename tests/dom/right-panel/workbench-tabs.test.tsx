/**
 * Workbench tabs in the real RightPanel: per-scope tab display, artifact
 * identity across chat switches, focusPanel's background-scope refusal,
 * confirmed-only pruning and the chat-state boundary.
 *
 * The conversation probe is mocked (one request per probe in production); the
 * stores, chrome and surfaces are the real ones. No router is needed: the
 * workbench never changes the chat route.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

type ProbeResult =
  | { status: "exists"; data: Record<string, unknown> }
  | { status: "gone"; data: null }
  | { status: "unknown"; data: null };

let nextProbe: ProbeResult = { status: "unknown", data: null };
/** When set, probes hang until the test resolves them (pending-state coverage). */
let deferredProbe: {
  promise: Promise<ProbeResult>;
  resolve: (result: ProbeResult) => void;
} | null = null;

function deferProbe(): { resolve: (result: ProbeResult) => void } {
  let resolve!: (result: ProbeResult) => void;
  const promise = new Promise<ProbeResult>((res) => {
    resolve = res;
  });
  deferredProbe = { promise, resolve };
  return { resolve };
}

mock.module("@web/features/chat/state/conversationExistence", () => ({
  probeConversation: () => (deferredProbe ? deferredProbe.promise : Promise.resolve(nextProbe)),
  classifyExistence: (status: number) =>
    status === 404 ? "gone" : status >= 200 && status < 300 ? "exists" : "unknown",
  reconcileConversations: async (ids: string[]) => new Map(ids.map((id) => [id, "unknown"])),
  ConversationNotFoundError: class ConversationNotFoundError extends Error {},
}));

const { RightPanel } = await import("@web/features/right-panel/RightPanel.tsx");
const { useDesktopLayout } = await import("@web/features/desktop/state/desktopLayout.ts");
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs.ts");
const { useFoldersStore } = await import("@web/features/folders/state/foldersStore.ts");
const { useRightPanelStore, artifactTabId } = await import(
  "@web/features/right-panel/state/rightPanelStore.ts"
);
const { openWorkbenchContent } = await import(
  "@web/features/right-panel/state/workbenchContent.ts"
);
const { openChatLink } = await import("@web/features/right-panel/state/openChatLink.ts");
const { useFocusPanel } = await import("@web/features/right-panel/state/useFocusPanel.ts");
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
const FOLDER_B = { ...FOLDER_A, id: "folder-b", name: "Project B", path: "D:/Temp/project-b" };

const projectA = { kind: "project", folderId: "folder-a" } as const;
const projectB = { kind: "project", folderId: "folder-b" } as const;
const chat1 = { kind: "conversation", conversationId: "conv-1" } as const;

let container: HTMLElement;
let root: Root;
/** The latest focusPanel callback rendered by the probe. */
let focusPanel: ((scopeKey: string, target: unknown) => boolean) | null = null;

function FocusProbe() {
  const focus = useFocusPanel();
  focusPanel = focus as typeof focusPanel;
  return null;
}

function mount(): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(
      <>
        <RightPanel />
        <FocusProbe />
      </>,
    );
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function scopePill(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-testid="right-panel-scope"]');
}

function tabLabels(): string[] {
  return [...container.querySelectorAll<HTMLElement>('[role="tab"]')].map(
    (tab) => tab.querySelector("span")?.textContent ?? "",
  );
}

const realFetch = globalThis.fetch;
let folderStatuses: Record<string, number> = {};

/** Folder registry probe: the pruning authority is GET /api/folders/:id. */
function installFolderProbeStub(): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    for (const [id, status] of Object.entries(folderStatuses)) {
      if (url.includes(`/api/folders/${id}`)) {
        return new Response(status === 404 ? "missing" : "ok", { status });
      }
    }
    // The folder LIST endpoint must parse as JSON (the store assigns it).
    if (/\/api\/folders(\?|$)/.test(url)) {
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
}

beforeEach(() => {
  folderStatuses = {};
  installFolderProbeStub();
  nextProbe = { status: "unknown", data: null };
  deferredProbe = null;
  focusPanel = null;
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
  useRightPanelStore.setState({ scopes: {} });
  useFoldersStore.setState({ folders: [], foldersLoaded: true });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  if (root) act(() => root.unmount());
  container?.remove();
});

describe("per-scope tab display", () => {
  it("shares one project's tabs across its chats and isolates another project", async () => {
    useFoldersStore.setState({ folders: [FOLDER_A, FOLDER_B], foldersLoaded: true });
    openWorkbenchContent(projectA, { kind: "browser", url: "https://a.example/" });
    openWorkbenchContent(projectB, { kind: "browser", url: "https://b.example/" });

    nextProbe = {
      status: "exists",
      data: { workspaceMode: "project", workspaceFolderId: "folder-a" },
    };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    mount();
    await settle();

    expect(scopePill()?.textContent).toBe("Project A");
    expect(tabLabels()).toEqual(["a.example"]);
    // The P2 Browser placeholder names its target and keeps it one click from
    // the OS browser (the live viewport is P3).
    expect(container.querySelector('[data-testid="browser-target-url"]')?.textContent).toBe(
      "https://a.example/",
    );
    expect(container.querySelector('[data-testid="browser-open-external"]')).not.toBeNull();

    // A sibling chat in the same project sees the SAME bucket...
    nextProbe = {
      status: "exists",
      data: { workspaceMode: "project", workspaceFolderId: "folder-a" },
    };
    act(() => useChatTabsStore.setState({ localActiveKey: "chat:conv-2" }));
    await settle();
    expect(scopePill()?.textContent).toBe("Project A");
    expect(tabLabels()).toEqual(["a.example"]);

    // ...while another project has its own.
    nextProbe = {
      status: "exists",
      data: { workspaceMode: "project", workspaceFolderId: "folder-b" },
    };
    act(() => useChatTabsStore.setState({ localActiveKey: "chat:conv-3" }));
    await settle();
    expect(scopePill()?.textContent).toBe("Project B");
    expect(tabLabels()).toEqual(["b.example"]);

    // A simple chat is isolated: no project tabs leak in.
    nextProbe = { status: "exists", data: { workspaceMode: "simple", workspaceFolderId: null } };
    act(() => useChatTabsStore.setState({ localActiveKey: "chat:conv-4" }));
    await settle();
    expect(scopePill()?.textContent).toBe("Chat");
    expect(tabLabels()).toEqual([]);
  });

  it("keeps an artifact bound to its source message while a sibling chat is active", async () => {
    useFoldersStore.setState({ folders: [FOLDER_A], foldersLoaded: true });
    openWorkbenchContent(projectA, {
      kind: "artifact",
      artifactRef: { conversationId: "conv-1", messageId: "msg-9", partId: "part-3" },
    });
    nextProbe = {
      status: "exists",
      data: { workspaceMode: "project", workspaceFolderId: "folder-a" },
    };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-2" });
    mount();
    await settle();

    const source = container.querySelector<HTMLElement>('[data-testid="artifact-source-ref"]')!;
    expect(source).not.toBeNull();
    expect(source.getAttribute("data-conversation-id")).toBe("conv-1");
    expect(source.getAttribute("data-message-id")).toBe("msg-9");
    expect(source.getAttribute("data-part-id")).toBe("part-3");

    // The P4a-3 toolbar: per-tab view + viewport preset + the real artifact
    // actions (sandbox-only actions disabled here because this ref's source is
    // unavailable, but present and labelled).
    const toolbar = [
      ...container.querySelectorAll<HTMLElement>('[data-testid="right-panel-artifact"] button'),
    ].map((button) => button.textContent);
    expect(toolbar).toEqual([
      "Preview",
      "Code",
      "Split",
      "Fit",
      "Desktop",
      "Tablet",
      "Phone",
      "Reload",
      "Copy Code",
      "Download",
      "Fullscreen",
      "Open in window",
      "Open in External Browser",
      "Console",
    ]);

    // The view and preset are THIS tab's own state, not a global.
    const artifactTab = () =>
      useRightPanelStore
        .getState()
        .scopes["project:folder-a"]?.tabs.find((tab) => tab.kind === "artifact");
    const code = container.querySelector<HTMLElement>(
      '[data-testid="artifact-view-toggle"] [data-view="code"]',
    )!;
    act(() => code.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(artifactTab()).toMatchObject({ view: "code", viewportPreset: "fit" });

    const phone = container.querySelector<HTMLElement>(
      '[data-testid="artifact-viewport-toggle"] [data-preset="phone"]',
    )!;
    act(() => phone.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(artifactTab()).toMatchObject({ view: "code", viewportPreset: "phone" });

    expect(useChatTabsStore.getState().localActiveKey).toBe("chat:conv-2");
  });
});

describe("focusPanel targets only the displayed scope", () => {
  it("ignores a background scope and accepts the displayed one", async () => {
    nextProbe = { status: "exists", data: { workspaceMode: "simple", workspaceFolderId: null } };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    mount();
    await settle();
    expect(focusPanel).not.toBeNull();

    act(() => {
      expect(
        focusPanel!("conversation:conv-other", { kind: "browser", url: "https://other.example/" }),
      ).toBe(false);
    });
    expect(useRightPanelStore.getState().scopes["conversation:conv-other"]).toBeUndefined();
    expect(useRightPanelStore.getState().scopes["conversation:conv-1"]).toBeUndefined();

    act(() => {
      expect(
        focusPanel!("conversation:conv-1", { kind: "browser", url: "https://mine.example/" }),
      ).toBe(true);
    });
    expect(useRightPanelStore.getState().scopes["conversation:conv-1"]?.tabs).toHaveLength(1);
  });

  it("does nothing while the displayed scope is pending", async () => {
    const deferred = deferProbe();
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    mount();
    await settle();
    expect(scopePill()?.getAttribute("data-scope-pending")).toBe("true");

    act(() => {
      expect(
        focusPanel!("conversation:conv-1", { kind: "browser", url: "https://mine.example/" }),
      ).toBe(false);
    });
    expect(useRightPanelStore.getState().scopes["conversation:conv-1"]).toBeUndefined();

    await act(async () => {
      deferred.resolve({
        status: "exists",
        data: { workspaceMode: "simple", workspaceFolderId: null },
      });
      deferredProbe = null;
      await Promise.resolve();
    });
    await settle();

    act(() => {
      expect(
        focusPanel!("conversation:conv-1", { kind: "browser", url: "https://mine.example/" }),
      ).toBe(true);
    });
    expect(useRightPanelStore.getState().scopes["conversation:conv-1"]?.tabs).toHaveLength(1);
  });
});

describe("confirmed-only pruning through the panel", () => {
  it("keeps project scopes while the folder list is unloaded", async () => {
    useFoldersStore.setState({ foldersLoaded: false, folders: [] });
    openWorkbenchContent(projectA, { kind: "browser", url: "https://a.example/" });
    mount();
    await settle();
    expect(useRightPanelStore.getState().scopes["project:folder-a"]).toBeDefined();
  });

  it("keeps a project scope when the folder merely leaves the OPEN list (closed, not deleted)", async () => {
    folderStatuses = { "folder-a": 200, "folder-b": 200 };
    installFolderProbeStub();
    useFoldersStore.setState({ folders: [FOLDER_A, FOLDER_B], foldersLoaded: true });
    openWorkbenchContent(projectA, { kind: "browser", url: "https://a.example/" });
    openWorkbenchContent(projectB, { kind: "browser", url: "https://b.example/" });
    mount();
    await settle();
    expect(useRightPanelStore.getState().scopes["project:folder-a"]).toBeDefined();
    expect(useRightPanelStore.getState().scopes["project:folder-b"]).toBeDefined();

    // "Remove from workspace" hides the folder from /api/folders (is_open = 0).
    act(() => useFoldersStore.setState({ folders: [FOLDER_A], foldersLoaded: true }));
    await settle();
    // Both buckets survive: a closed folder is not a deleted folder.
    expect(useRightPanelStore.getState().scopes["project:folder-a"]).toBeDefined();
    expect(useRightPanelStore.getState().scopes["project:folder-b"]).toBeDefined();
  });

  it("prunes a project scope on a confirmed 404 folder probe", async () => {
    folderStatuses = { "folder-a": 200, "folder-b": 404 };
    installFolderProbeStub();
    useFoldersStore.setState({ folders: [FOLDER_A, FOLDER_B], foldersLoaded: true });
    openWorkbenchContent(projectA, { kind: "browser", url: "https://a.example/" });
    openWorkbenchContent(projectB, { kind: "browser", url: "https://b.example/" });
    mount();
    await settle();
    expect(useRightPanelStore.getState().scopes["project:folder-a"]).toBeDefined();
    expect(useRightPanelStore.getState().scopes["project:folder-b"]).toBeUndefined();
  });

  it("never prunes a conversation scope on an unknown probe", async () => {
    nextProbe = { status: "unknown", data: null };
    openWorkbenchContent(chat1, { kind: "browser", url: "https://one.example/" });
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    mount();
    await settle();
    expect(useRightPanelStore.getState().scopes["conversation:conv-1"]).toBeDefined();
  });

  it("prunes a conversation scope on a confirmed gone probe", async () => {
    nextProbe = { status: "gone", data: null };
    openWorkbenchContent(chat1, { kind: "browser", url: "https://one.example/" });
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1" });
    mount();
    await settle();
    expect(useRightPanelStore.getState().scopes["conversation:conv-1"]).toBeUndefined();
    expect(scopePill()?.textContent).toBe("No chat");
  });
});

describe("corrupt persistence never crosses stores", () => {
  it("resets the right-panel store to empty and leaves desktopLayout untouched", async () => {
    useDesktopLayout.setState({ rightPanelVisible: true, rightPanelWidth: 500 });
    localStorage.setItem(
      "tbai:rightPanelStore",
      JSON.stringify({
        state: { scopes: "garbage", pinnedScopeRef: { kind: "nope" } },
        version: 1,
      }),
    );

    await act(async () => {
      await useRightPanelStore.persist.rehydrate();
    });

    expect(useRightPanelStore.getState().scopes).toEqual({});
    expect(useRightPanelStore.getState()).not.toHaveProperty("pinnedScopeRef");
    // The other device-local store is untouched by the corrupt payload.
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(true);
    expect(useDesktopLayout.getState().rightPanelWidth).toBe(500);
  });

  it("migrates a persisted v1 payload on rehydrate: the global view lands on the tab", async () => {
    const ref = { conversationId: "conv-1", messageId: "msg-1", partId: "part-1" };
    const tabId = artifactTabId(ref);
    localStorage.setItem(
      "tbai:rightPanelStore",
      JSON.stringify({
        state: {
          scopes: {
            "project:folder-a": {
              activeTabId: tabId,
              tabs: [{ id: tabId, kind: "artifact", artifactRef: ref }],
            },
          },
          artifactView: "code",
        },
        version: 1,
      }),
    );

    await act(async () => {
      await useRightPanelStore.persist.rehydrate();
    });

    const tab = useRightPanelStore.getState().scopes["project:folder-a"]?.tabs[0];
    expect(tab).toMatchObject({
      id: tabId,
      artifactId: tabId,
      versions: [ref],
      selectedVersionIndex: 0,
      view: "code",
      viewportPreset: "fit",
    });
    // The retired global field is gone from the live state.
    expect(useRightPanelStore.getState()).not.toHaveProperty("artifactView");
  });
});

describe("workbench tab actions never touch chat state", () => {
  it("keeps localActiveKey, draft and detached refs while focusing and closing tabs", async () => {
    useFoldersStore.setState({ folders: [FOLDER_A], foldersLoaded: true });
    nextProbe = {
      status: "exists",
      data: { workspaceMode: "project", workspaceFolderId: "folder-a" },
    };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-1", hasLocalDraft: false });
    const first = openWorkbenchContent(projectA, { kind: "browser", url: "https://a.example/" })!;
    openWorkbenchContent(projectA, { kind: "browser", url: "https://b.example/" });
    mount();
    await settle();

    const before = useChatTabsStore.getState();
    const tabs = [...container.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(tabs).toHaveLength(2);
    act(() => tabs[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(useRightPanelStore.getState().scopes["project:folder-a"]?.activeTabId).toBe(first);

    const close = tabs[1]!
      .closest("[data-tab-id]")!
      .querySelector<HTMLElement>("[data-tab-close]")!;
    act(() => close.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(useRightPanelStore.getState().scopes["project:folder-a"]?.tabs).toHaveLength(1);

    const after = useChatTabsStore.getState();
    expect(after.localActiveKey).toBe(before.localActiveKey);
    expect(after.hasLocalDraft).toBe(before.hasLocalDraft);
    expect(after.detachedRefs).toBe(before.detachedRefs);
  });
});

describe("explicit opens and background actions keep scope ownership", () => {
  it("opens an explicit chat link in the originating chat's scope", async () => {
    useFoldersStore.setState({ folders: [FOLDER_A, FOLDER_B], foldersLoaded: true });
    nextProbe = {
      status: "exists",
      data: { workspaceMode: "project", workspaceFolderId: "folder-b" },
    };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-pin-b" });
    mount();
    await settle();
    // The displayed scope is the selected context's scope (folder B here).
    expect(scopePill()?.textContent).toBe("Project B");
    expect(tabLabels()).toEqual([]);

    await act(async () => {
      openChatLink("https://b.example/", { conversationId: "conv-pin-b" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle();

    // The tab landed in the originating scope's bucket and is visible there;
    // no other scope's bucket was created.
    expect(useRightPanelStore.getState().scopes["project:folder-b"]?.tabs).toHaveLength(1);
    expect(useRightPanelStore.getState().scopes["project:folder-a"]).toBeUndefined();
    expect(scopePill()?.textContent).toBe("Project B");
    expect(tabLabels()).toEqual(["b.example"]);
  });

  it("refuses a background focusPanel for a scope that is not displayed", async () => {
    useFoldersStore.setState({ folders: [FOLDER_A, FOLDER_B], foldersLoaded: true });
    nextProbe = {
      status: "exists",
      data: { workspaceMode: "project", workspaceFolderId: "folder-b" },
    };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-pin-b" });
    mount();
    await settle();

    act(() => {
      expect(focusPanel!("project:folder-a", { kind: "browser", url: "https://a.example/" })).toBe(
        false,
      );
    });

    // A background caller can never steal the displayed scope or create
    // cross-context ownership.
    expect(useRightPanelStore.getState().scopes["project:folder-a"]).toBeUndefined();
    expect(scopePill()?.textContent).toBe("Project B");
  });
});

describe("APG tabs pattern", () => {
  async function mountWithTwoTabs(): Promise<{ first: string; second: string }> {
    useFoldersStore.setState({ folders: [FOLDER_A], foldersLoaded: true });
    nextProbe = {
      status: "exists",
      data: { workspaceMode: "project", workspaceFolderId: "folder-a" },
    };
    useChatTabsStore.setState({ localActiveKey: "chat:conv-apg" });
    const first = openWorkbenchContent(projectA, { kind: "browser", url: "https://a.example/" })!;
    const second = openWorkbenchContent(projectA, { kind: "browser", url: "https://b.example/" })!;
    mount();
    await settle();
    return { first, second };
  }

  it("keeps role=tab a button with a sibling close button and wires the tabpanel", async () => {
    const { second } = await mountWithTwoTabs();

    const tabs = [...container.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(tabs).toHaveLength(2);
    for (const tab of tabs) {
      expect(tab.tagName).toBe("BUTTON");
      // APG: a tab never nests another interactive element.
      expect(tab.querySelector("button")).toBeNull();
      expect(tab.getAttribute("aria-controls")).toBe("right-panel-tabpanel");
    }
    // Roving tabindex: exactly the active tab is in the tab order.
    expect(tabs.filter((tab) => tab.tabIndex === 0)).toHaveLength(1);
    expect(tabs.find((tab) => tab.tabIndex === 0)?.getAttribute("aria-selected")).toBe("true");

    // One close button per tab, a SIBLING outside role=tab, pointer-only.
    const closes = [...container.querySelectorAll<HTMLElement>("[data-tab-close]")];
    expect(closes).toHaveLength(2);
    for (const close of closes) {
      expect(close.tabIndex).toBe(-1);
      expect(tabs.some((tab) => tab.contains(close))).toBe(false);
    }

    const panel = container.querySelector<HTMLElement>('[role="tabpanel"]');
    expect(panel).not.toBeNull();
    expect(panel!.id).toBe("right-panel-tabpanel");
    expect(panel!.getAttribute("aria-labelledby")).toBe(`right-panel-tab-${second}`);
  });

  it("handles Home, End and Delete alongside the arrows", async () => {
    const { first, second } = await mountWithTwoTabs();
    const tablist = container.querySelector<HTMLElement>('[role="tablist"]')!;
    const press = (key: string) =>
      act(() => tablist.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));

    press("Home");
    expect(useRightPanelStore.getState().scopes["project:folder-a"]?.activeTabId).toBe(first);
    expect(document.activeElement?.id).toBe(`right-panel-tab-${first}`);

    press("End");
    expect(useRightPanelStore.getState().scopes["project:folder-a"]?.activeTabId).toBe(second);
    expect(document.activeElement?.id).toBe(`right-panel-tab-${second}`);

    press("Delete");
    const bucket = useRightPanelStore.getState().scopes["project:folder-a"];
    expect(bucket?.tabs.map((tab) => tab.id)).toEqual([first]);
    expect(bucket?.activeTabId).toBe(first);
    expect(document.activeElement?.id).toBe(`right-panel-tab-${first}`);
  });
});
