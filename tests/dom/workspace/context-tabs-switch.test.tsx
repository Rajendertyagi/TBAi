/**
 * Active-project-close / Chats selection regression.
 *
 * The strip must SWITCH the workspace context even while conversation metadata
 * is pending or unknown. The bug: dismissing the active project (or clicking
 * Chats) nulled the selected context, then the Chats resolution returned early
 * on a pending probe - leaving the window on a project conversation with a
 * Chats-selected strip and no actual switch.
 *
 * Real `ContextTabs` container inside a MemoryRouter; conversation probes are
 * answered by a fetch stub (one confirmed project chat, one unknown remembered
 * standalone).
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const { MemoryRouter, useLocation, useNavigate } = await import("react-router");
const { ContextTabs } = await import("@web/features/workspace/components/ContextTabs.tsx");
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs.ts");
const { useContextTabsStore, resetContextTabsForTests } = await import(
  "@web/features/workspace/state/contextTabsStore.ts"
);
const { invalidateConversationMeta } = await import("@web/features/chat/state/conversationMeta.ts");
const { useFoldersStore } = await import("@web/features/folders/state/foldersStore.ts");
const { usePreferencesStore } = await import("@web/features/preferences/state/preferencesStore.ts");

const ALPHA_CHAT = "alpha-chat";
const REMEMBERED = "remembered-standalone";

const FOLDER = {
  id: "alpha",
  name: "Alpha",
  alias: null,
  path: "D:/Temp/alpha",
  color: "#ef4444",
  isOpen: true,
  sortOrder: 0,
  kind: "regular" as const,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const realFetch = globalThis.fetch;
let container: HTMLElement | null = null;
let root: Root | null = null;

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="path" data-path={location.pathname} />;
}

function GoSettingsButton() {
  const navigate = useNavigate();
  return (
    <button type="button" data-testid="go-settings" onClick={() => navigate("/settings")}>
      Settings
    </button>
  );
}

function mount(initialPath: string = `/chat/${ALPHA_CHAT}`): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container!);
    root.render(
      <MemoryRouter initialEntries={[initialPath]}>
        <ContextTabs />
        <LocationProbe />
        <GoSettingsButton />
      </MemoryRouter>,
    );
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function path(): string | null {
  return (
    container?.querySelector<HTMLElement>('[data-testid="path"]')?.getAttribute("data-path") ?? null
  );
}

function tabSelected(label: string): string | null {
  const tabs = [...(container?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
  return (
    tabs.find((tab) => tab.textContent?.includes(label))?.getAttribute("aria-selected") ?? null
  );
}

function stubConversationProbes(): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes(`/api/conversations/${ALPHA_CHAT}`)) {
      return new Response(
        JSON.stringify({
          id: ALPHA_CHAT,
          title: "Alpha chat",
          status: "regular",
          engine: "direct",
          workspaceMode: "project",
          workspaceFolderId: "alpha",
          opencodeAgent: null,
          opencodeModel: null,
          opencodeVariant: null,
          opencodeAutoApprove: false,
          createdAt: "",
          updatedAt: "",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes(`/api/conversations/${REMEMBERED}`)) {
      // Existence undetermined: never evicted, never navigated to.
      return new Response("boom", { status: 500 });
    }
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

beforeEach(() => {
  invalidateConversationMeta();
  resetContextTabsForTests();
  stubConversationProbes();
  useFoldersStore.setState({ folders: [FOLDER], foldersLoaded: true });
  usePreferencesStore.setState({
    hydration: "ready",
    hydrationError: null,
    snapshot: {
      revision: 1,
      sharedTabs: [
        { kind: "chat", ref: ALPHA_CHAT },
        { kind: "chat", ref: REMEMBERED },
      ],
      preferences: {
        appearance: {
          themeMode: "system",
          lightTheme: "default",
          darkTheme: "default",
          typography: "default",
        },
        desktop: {
          sidebarVisible: true,
          statusBarVisible: true,
          chatWidth: "comfortable",
          sidebarSort: "updated",
          sectionOrder: [],
          sectionCollapsed: {},
          showCompleted: false,
          spellCheck: true,
        },
        welcome: {
          engine: "direct",
          quickActionTab: "coding",
          scopeMode: "simple",
          folderId: null,
        },
        navigation: { selectedFolderId: null, folderExpanded: {} },
      },
    },
  } as never);
  useChatTabsStore.setState({
    localActiveKey: `chat:${ALPHA_CHAT}`,
    hasLocalDraft: false,
    detachedRefs: {},
    membershipFailures: {},
    suppressedDelayedAdds: {},
  });
  useContextTabsStore.setState({
    activeContextId: "project:alpha",
    lastChatByContext: { chats: REMEMBERED, "project:alpha": ALPHA_CHAT },
    chatContextById: { [ALPHA_CHAT]: "project:alpha", [REMEMBERED]: "chats" },
  });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  if (root) act(() => root!.unmount());
  root = null;
  container?.remove();
  container = null;
  resetContextTabsForTests();
});

describe("context strip always switches context", () => {
  it("clicking Chats with an unresolved remembered standalone starts a standalone draft", async () => {
    mount();
    await settle();
    expect(path()).toBe(`/chat/${ALPHA_CHAT}`);

    act(() => {
      [...container!.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find((tab) => tab.textContent?.includes("Chats"))!
        .click();
    });
    await settle();

    // The remembered target is UNKNOWN, so it must not be navigated to; the
    // context switch still happens through a deterministic standalone draft.
    expect(path()).toBe("/chat/new");
    expect(tabSelected("Chats")).toBe("true");
  });

  it("closing the active project tab leaves the project conversation even when Chats is unresolved", async () => {
    mount();
    await settle();
    expect(path()).toBe(`/chat/${ALPHA_CHAT}`);

    act(() => {
      container!.querySelector<HTMLElement>('[aria-label="Hide Alpha tab"]')!.click();
    });
    await settle();

    expect(path()).toBe("/chat/new");
    expect(tabSelected("Chats")).toBe("true");
    // Dismissal is presentation only: the project chat and its folder row stay.
    expect(useContextTabsStore.getState().dismissedContextIds).toEqual(["project:alpha"]);
    const chatsDraft = useContextTabsStore.getState().draftsByContext.chats;
    expect(chatsDraft).toBeDefined();
    expect(useChatTabsStore.getState().localActiveKey).toBe(`draft:${chatsDraft!.draftId}`);
  });

  it("navigates to the remembered standalone only when its row is confirmed", async () => {
    // Same setup, but the remembered chat is confirmed standalone.
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      const id = url.includes(REMEMBERED)
        ? REMEMBERED
        : url.includes(ALPHA_CHAT)
          ? ALPHA_CHAT
          : null;
      if (!id) {
        return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      }
      const project = id === ALPHA_CHAT;
      return new Response(
        JSON.stringify({
          id,
          title: id,
          status: "regular",
          engine: "direct",
          workspaceMode: project ? "project" : "simple",
          workspaceFolderId: project ? "alpha" : "hidden-chat-folder",
          opencodeAgent: null,
          opencodeModel: null,
          opencodeVariant: null,
          opencodeAutoApprove: false,
          createdAt: "",
          updatedAt: "",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    invalidateConversationMeta();

    mount();
    await settle();
    act(() => {
      [...container!.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find((tab) => tab.textContent?.includes("Chats"))!
        .click();
    });
    await settle();

    expect(path()).toBe(`/chat/${REMEMBERED}`);
    expect(tabSelected("Chats")).toBe("true");
  });
});

describe("pending project selection", () => {
  it("selects the clicked project, marks it busy and never navigates on unresolved metadata", async () => {
    let resolveAlpha!: (response: Response) => void;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/api/conversations/${ALPHA_CHAT}`)) {
        return new Promise<Response>((resolve) => {
          resolveAlpha = resolve;
        });
      }
      if (url.includes("/api/conversations/standalone-1")) {
        return new Response(
          JSON.stringify({
            id: "standalone-1",
            title: "standalone",
            status: "regular",
            engine: "direct",
            workspaceMode: "simple",
            workspaceFolderId: "hidden",
            opencodeAgent: null,
            opencodeModel: null,
            opencodeVariant: null,
            opencodeAutoApprove: false,
            createdAt: "",
            updatedAt: "",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    invalidateConversationMeta();
    usePreferencesStore.setState({
      snapshot: {
        ...(usePreferencesStore.getState().snapshot as object),
        sharedTabs: [
          { kind: "chat", ref: ALPHA_CHAT },
          { kind: "chat", ref: "standalone-1" },
        ],
      },
    } as never);
    useChatTabsStore.setState({ localActiveKey: "chat:standalone-1" });
    useContextTabsStore.setState({
      activeContextId: "chats",
      lastChatByContext: {},
      chatContextById: {},
    });

    mount("/chat/standalone-1");
    await settle();
    expect(path()).toBe("/chat/standalone-1");

    act(() => {
      [...container!.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find((tab) => tab.textContent?.includes("Alpha"))!
        .click();
    });
    await settle();

    // Acknowledged and busy, but the PREVIOUS context stays selected (and
    // keeps owning the right panel) while the metadata is unresolved: no
    // split-brain, no navigation.
    expect(tabSelected("Alpha")).toBe("false");
    expect(tabSelected("Chats")).toBe("true");
    expect(useContextTabsStore.getState().activeContextId).toBe("chats");
    const alphaTab = [...container!.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) =>
      tab.textContent?.includes("Alpha"),
    )!;
    expect(alphaTab.getAttribute("aria-busy")).toBe("true");
    expect(path()).toBe("/chat/standalone-1");

    // Once the row resolves, the click completes.
    await act(async () => {
      resolveAlpha(
        new Response(
          JSON.stringify({
            id: ALPHA_CHAT,
            title: "alpha",
            status: "regular",
            engine: "direct",
            workspaceMode: "project",
            workspaceFolderId: "alpha",
            opencodeAgent: null,
            opencodeModel: null,
            opencodeVariant: null,
            opencodeAutoApprove: false,
            createdAt: "",
            updatedAt: "",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await expect.poll(() => path(), { timeout: 5000 }).toBe(`/chat/${ALPHA_CHAT}`);
    expect(tabSelected("Alpha")).toBe("true");
  });

  it("cancels a pending selection when the user navigates elsewhere meanwhile", async () => {
    let resolveAlpha!: (response: Response) => void;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/api/conversations/${ALPHA_CHAT}`)) {
        return new Promise<Response>((resolve) => {
          resolveAlpha = resolve;
        });
      }
      if (url.includes("/api/conversations/standalone-1")) {
        return new Response(
          JSON.stringify({
            id: "standalone-1",
            title: "standalone",
            status: "regular",
            engine: "direct",
            workspaceMode: "simple",
            workspaceFolderId: "hidden",
            opencodeAgent: null,
            opencodeModel: null,
            opencodeVariant: null,
            opencodeAutoApprove: false,
            createdAt: "",
            updatedAt: "",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    invalidateConversationMeta();
    usePreferencesStore.setState({
      snapshot: {
        ...(usePreferencesStore.getState().snapshot as object),
        sharedTabs: [
          { kind: "chat", ref: ALPHA_CHAT },
          { kind: "chat", ref: "standalone-1" },
        ],
      },
    } as never);
    useChatTabsStore.setState({ localActiveKey: "chat:standalone-1" });
    useContextTabsStore.setState({
      activeContextId: "chats",
      lastChatByContext: {},
      chatContextById: {},
    });

    mount("/chat/standalone-1");
    await settle();
    act(() => {
      [...container!.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find((tab) => tab.textContent?.includes("Alpha"))!
        .click();
    });
    await settle();
    expect(useContextTabsStore.getState().pendingContextId).toBe("project:alpha");

    // The user clicks Chats meanwhile: pending is overwritten/cleared.
    act(() => {
      [...container!.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find((tab) => tab.textContent?.includes("Chats"))!
        .click();
    });
    await settle();
    expect(useContextTabsStore.getState().pendingContextId).toBeNull();

    // The slow probe resolves late: it must NOT yank the user to Alpha.
    await act(async () => {
      resolveAlpha(
        new Response(
          JSON.stringify({
            id: ALPHA_CHAT,
            title: "alpha",
            status: "regular",
            engine: "direct",
            workspaceMode: "project",
            workspaceFolderId: "alpha",
            opencodeAgent: null,
            opencodeModel: null,
            opencodeVariant: null,
            opencodeAutoApprove: false,
            createdAt: "",
            updatedAt: "",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle();
    expect(path()).toBe("/chat/standalone-1");
    expect(tabSelected("Alpha")).toBe("false");
  });

  it("cancels a pending selection when the user leaves the route (e.g. opens Settings)", async () => {
    let resolveAlpha!: (response: Response) => void;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/api/conversations/${ALPHA_CHAT}`)) {
        return new Promise<Response>((resolve) => {
          resolveAlpha = resolve;
        });
      }
      if (url.includes("/api/conversations/standalone-1")) {
        return new Response(
          JSON.stringify({
            id: "standalone-1",
            title: "standalone",
            status: "regular",
            engine: "direct",
            workspaceMode: "simple",
            workspaceFolderId: "hidden",
            opencodeAgent: null,
            opencodeModel: null,
            opencodeVariant: null,
            opencodeAutoApprove: false,
            createdAt: "",
            updatedAt: "",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    invalidateConversationMeta();
    usePreferencesStore.setState({
      snapshot: {
        ...(usePreferencesStore.getState().snapshot as object),
        sharedTabs: [
          { kind: "chat", ref: ALPHA_CHAT },
          { kind: "chat", ref: "standalone-1" },
        ],
      },
    } as never);
    useChatTabsStore.setState({ localActiveKey: "chat:standalone-1" });
    useContextTabsStore.setState({
      activeContextId: "chats",
      lastChatByContext: {},
      chatContextById: {},
    });

    mount("/chat/standalone-1");
    await settle();
    act(() => {
      [...container!.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find((tab) => tab.textContent?.includes("Alpha"))!
        .click();
    });
    await settle();
    expect(useContextTabsStore.getState().pendingContextId).toBe("project:alpha");

    // The user opens Settings while the probe is still in flight.
    act(() => {
      container!.querySelector<HTMLElement>('[data-testid="go-settings"]')!.click();
    });
    await settle();
    expect(path()).toBe("/settings");
    expect(useContextTabsStore.getState().pendingContextId).toBeNull();

    // The delayed probe resolves: it must NOT navigate away from Settings.
    await act(async () => {
      resolveAlpha(
        new Response(
          JSON.stringify({
            id: ALPHA_CHAT,
            title: "alpha",
            status: "regular",
            engine: "direct",
            workspaceMode: "project",
            workspaceFolderId: "alpha",
            opencodeAgent: null,
            opencodeModel: null,
            opencodeVariant: null,
            opencodeAutoApprove: false,
            createdAt: "",
            updatedAt: "",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle();
    expect(path()).toBe("/settings");
  });

  it("cancels a pending selection when the user switches context via the Sidebar while on /chat/new", async () => {
    // Audit regression: on an unsent draft the route (/chat/new) and the active
    // ref (null) do not change when the user switches projects from the
    // Sidebar, so neither existing guard can cancel the pending click. The
    // store-level fix clears pendingContextId inside setActiveContext.
    let resolveAlpha!: (response: Response) => void;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/api/conversations/${ALPHA_CHAT}`)) {
        return new Promise<Response>((resolve) => {
          resolveAlpha = resolve;
        });
      }
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    invalidateConversationMeta();
    useChatTabsStore.setState({ localActiveKey: "chat:new", hasLocalDraft: true });
    useContextTabsStore.setState({
      activeContextId: "project:alpha",
      lastChatByContext: {},
      chatContextById: {},
    });

    mount("/chat/new");
    await settle();
    expect(path()).toBe("/chat/new");

    // Clicking the already-displayed Alpha tab still starts a pending
    // selection in this harness (its probe is deferred); the Sidebar switch
    // below is what must cancel it.
    act(() => {
      [...container!.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find((tab) => tab.textContent?.includes("Alpha"))!
        .click();
    });
    await settle();
    expect(useContextTabsStore.getState().pendingContextId).toBe("project:alpha");

    // The user switches context from the Sidebar while staying on /chat/new:
    // setActiveContext is the Sidebar's selection path.
    act(() => {
      useContextTabsStore.getState().setActiveContext("chats");
    });
    await settle();
    expect(useContextTabsStore.getState().pendingContextId).toBeNull();
    expect(path()).toBe("/chat/new");

    // The delayed probe resolves: it must NOT yank the user to Alpha.
    await act(async () => {
      resolveAlpha(
        new Response(
          JSON.stringify({
            id: ALPHA_CHAT,
            title: "alpha",
            status: "regular",
            engine: "direct",
            workspaceMode: "project",
            workspaceFolderId: "alpha",
            opencodeAgent: null,
            opencodeModel: null,
            opencodeVariant: null,
            opencodeAutoApprove: false,
            createdAt: "",
            updatedAt: "",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle();
    expect(path()).toBe("/chat/new");
    expect(useContextTabsStore.getState().activeContextId).toBe("chats");
  });
});
