/**
 * R2 activity live-wiring regressions:
 * - top Project tabs aggregate ALL open conversations in a context by priority
 *   (a later `failed` chat must not overwrite an earlier `needs-approval`);
 * - a mounted Dockview `chat:new` tab re-binds its live activity subscription
 *   when the draft materializes, without relying on alias binding order.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { DockviewReact as DockviewReactImpl } from "../../../web/node_modules/dockview-react/dist/package/main.esm.mjs";
import type { DockviewReact as DockviewReactDeclared } from "../../../web/node_modules/dockview-react/dist/cjs/index.d.ts";
import type { WorkspacePreferencesSnapshot } from "@web/features/preferences/state/types";

const DockviewReact: typeof DockviewReactDeclared = DockviewReactImpl;

const { ContextTabs } = await import("@web/features/workspace/components/ContextTabs.tsx");
const { createDockviewChatTab } = await import(
  "@web/features/workspace/components/DockviewChatTab.tsx"
);
const { useConversationActivityStore } = await import(
  "@web/features/chat/state/conversationActivity.ts"
);
const { useContextTabsStore, resetContextTabsForTests } = await import(
  "@web/features/workspace/state/contextTabsStore.ts"
);
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs.ts");
const { useFoldersStore } = await import("@web/features/folders/state/foldersStore.ts");
const { usePreferencesStore } = await import("@web/features/preferences/state/preferencesStore.ts");
const { invalidateConversationMeta } = await import("@web/features/chat/state/conversationMeta.ts");
const { DRAFT_PANEL_ID } = await import("@web/features/workspace/draftAlias.ts");

const APPROVAL = "alpha-approval";
const FAILED = "alpha-failed";
const MATERIALIZED = "conv-mat";
const CONTEXT = "project:alpha";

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

const SNAPSHOT: WorkspacePreferencesSnapshot = {
  revision: 1,
  sharedTabs: [
    { kind: "chat", ref: APPROVAL },
    { kind: "chat", ref: FAILED },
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
};

const realFetch = globalThis.fetch;
let container: HTMLDivElement | null = null;
let root: Root | null = null;

function mount(element: React.ReactElement): HTMLDivElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(element));
  return container;
}

function statusOf(host: HTMLElement): HTMLElement | null {
  return host.querySelector<HTMLElement>('[role="status"]');
}

beforeEach(() => {
  invalidateConversationMeta();
  resetContextTabsForTests();
  useConversationActivityStore.setState({ entries: {} });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const ref = [APPROVAL, FAILED].find((id) => url.includes(`/api/conversations/${id}`));
    if (ref) {
      return new Response(
        JSON.stringify({
          id: ref,
          title: ref,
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
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  useFoldersStore.setState({ folders: [FOLDER], foldersLoaded: true });
  usePreferencesStore.setState({ hydration: "ready", hydrationError: null });
  usePreferencesStore.getState().applySnapshot(SNAPSHOT);
  useChatTabsStore.setState({
    localActiveKey: `chat:${APPROVAL}`,
    hasLocalDraft: false,
    detachedRefs: {},
    membershipFailures: {},
    suppressedDelayedAdds: {},
  });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  resetContextTabsForTests();
  useConversationActivityStore.setState({ entries: {} });
});

describe("mounted ContextTabs activity aggregation", () => {
  it("shows needs-approval when it precedes failed in chatContextById for the same project", async () => {
    // `needs-approval` is inserted BEFORE `failed`; a per-conversation loop
    // that overwrites by context would show `failed` instead.
    useContextTabsStore.setState({
      activeContextId: CONTEXT,
      chatContextById: { [APPROVAL]: CONTEXT, [FAILED]: CONTEXT },
    });
    useConversationActivityStore.getState().publish(APPROVAL, {
      execution: "running",
      waitingForUser: true,
    });
    useConversationActivityStore.getState().publish(FAILED, { execution: "failed" });

    mount(
      <MemoryRouter initialEntries={[`/chat/${APPROVAL}`]}>
        <ContextTabs />
      </MemoryRouter>,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const alphaTab = [...container!.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (tab) => tab.textContent === "Alpha",
    )!;
    expect(statusOf(alphaTab.parentElement!)?.getAttribute("data-activity")).toBe("needs-approval");
  });
});

describe("mounted DockviewChatTab draft materialization", () => {
  it("binds live activity on chat:new materialization and clears it on reconnect", () => {
    useContextTabsStore.setState({
      activeContextId: CONTEXT,
      draftsByContext: {
        [CONTEXT]: {
          draftId: "draft-1",
          clientRequestId: "req-1",
          engine: "direct",
          materializedKey: null,
          pick: null,
        },
      },
    });
    const Tab = createDockviewChatTab(() => null, CONTEXT);

    mount(
      <DockviewReact
        components={{ draft: () => <div data-testid="draft-host" /> }}
        defaultTabComponent={Tab}
        onReady={(event) => {
          event.api.addPanel({ id: DRAFT_PANEL_ID, component: "draft" });
        }}
      />,
    );

    const tab = container!.querySelector<HTMLElement>(`[data-tab-panel-id="${DRAFT_PANEL_ID}"]`)!;
    expect(tab).not.toBeNull();
    const status = statusOf(tab)!;
    expect(status.getAttribute("data-activity")).toBeNull();

    // Activity published before materialization must not leak onto the draft.
    useConversationActivityStore.getState().publish(MATERIALIZED, { execution: "running" });
    expect(status.getAttribute("data-activity")).toBeNull();

    act(() => {
      useContextTabsStore.setState({
        draftsByContext: {
          [CONTEXT]: {
            draftId: "draft-1",
            clientRequestId: "req-1",
            engine: "direct",
            materializedKey: MATERIALIZED,
            pick: null,
          },
        },
      });
    });
    expect(status.getAttribute("data-activity")).toBe("running");

    act(() =>
      useConversationActivityStore.getState().publish(MATERIALIZED, {
        execution: "running",
        waitingForUser: true,
      }),
    );
    expect(status.getAttribute("data-activity")).toBe("needs-approval");

    act(() =>
      useConversationActivityStore.getState().publish(MATERIALIZED, {
        execution: "failed",
        waitingForUser: false,
      }),
    );
    expect(status.getAttribute("data-activity")).toBe("failed");

    act(() => useConversationActivityStore.getState().clear(MATERIALIZED));
    expect(statusOf(tab)).toBe(status);
    expect(status.getAttribute("data-activity")).toBeNull();
    expect(status.textContent).toBe("");
  });
});
