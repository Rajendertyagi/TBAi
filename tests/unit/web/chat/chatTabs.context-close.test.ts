/**
 * Close-tab neighbour selection is scoped to the DISPLAYED context.
 *
 * With one Dockview per workspace context, choosing the next active tab from
 * the global shared list can activate a chat that is parked in another project
 * (or in Chats) while the window stays on the closed one. The neighbour must
 * come from the chats placed in the displayed context; when none remains, the
 * window stays there on a fresh draft.
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { usePreferencesStore } from "@web/features/preferences/state/preferencesStore";
import { chatKey, useChatTabsStore } from "@web/features/chat/state/chatTabs";
import {
  resetContextTabsForTests,
  useContextTabsStore,
} from "@web/features/workspace/state/contextTabsStore";

const originalCloseSharedTab = usePreferencesStore.getState().closeSharedTab;

function snap(sharedTabs: Array<{ kind: "chat" | "agent"; ref: string }>, revision = 2) {
  return {
    revision,
    sharedTabs,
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
      welcome: { engine: "direct", quickActionTab: "coding", scopeMode: "simple", folderId: null },
      navigation: { selectedFolderId: null, folderExpanded: {} },
    },
  } as never;
}

function reset(): void {
  resetContextTabsForTests();
  useChatTabsStore.setState({
    localActiveKey: chatKey("a"),
    hasLocalDraft: false,
    detachedRefs: {},
    membershipFailures: {},
    suppressedDelayedAdds: {},
  });
  usePreferencesStore.setState({
    snapshot: snap([
      { kind: "chat", ref: "a" },
      { kind: "chat", ref: "b" },
    ]),
    hydration: "ready",
    hydrationError: null,
    mutationQueue: Promise.resolve(),
    closeSharedTab: originalCloseSharedTab,
  } as never);
  useContextTabsStore.setState({
    activeContextId: "project:alpha",
    chatContextById: { a: "project:alpha", b: "project:beta" },
  });
}

describe("closing a chat stays in the displayed context", () => {
  beforeEach(reset);

  it("requestSharedClose never jumps to another project's chat", async () => {
    usePreferencesStore.setState({
      closeSharedTab: async () => ({ ok: true, snapshot: snap([{ kind: "chat", ref: "b" }]) }),
    } as never);

    await useChatTabsStore.getState().requestSharedClose("a");

    // Beta's chat is still in shared membership, but it is not in Alpha.
    const alphaDraft = useContextTabsStore.getState().draftsByContext["project:alpha"];
    expect(alphaDraft).toBeDefined();
    expect(useChatTabsStore.getState().localActiveKey).toBe(`draft:${alphaDraft!.draftId}`);
  });

  it("closeLocal never jumps to another project's chat", () => {
    useChatTabsStore.getState().closeLocal(chatKey("a"));
    const alphaDraft = useContextTabsStore.getState().draftsByContext["project:alpha"];
    expect(alphaDraft).toBeDefined();
    expect(useChatTabsStore.getState().localActiveKey).toBe(`draft:${alphaDraft!.draftId}`);
  });

  it("never selects an unknown-placement neighbour (fail-closed, same predicate as shortcuts)", async () => {
    // b has NO placement yet (probe unresolved): it must not be chosen as the
    // neighbour, because it might belong to another project.
    usePreferencesStore.setState({
      closeSharedTab: async () =>
        ({
          ok: true,
          snapshot: snap([
            { kind: "chat", ref: "b" },
            { kind: "chat", ref: "c" },
          ]),
        }) as never,
    } as never);
    useContextTabsStore.setState({
      chatContextById: { a: "project:alpha", c: "project:beta" },
    });

    await useChatTabsStore.getState().requestSharedClose("a");

    const alphaDraft = useContextTabsStore.getState().draftsByContext["project:alpha"];
    expect(alphaDraft).toBeDefined();
    expect(useChatTabsStore.getState().localActiveKey).toBe(`draft:${alphaDraft!.draftId}`);
  });

  it("an async close never overrides a newer user selection", async () => {
    let resolveClose!: (value: { ok: true; snapshot: never }) => void;
    usePreferencesStore.setState({
      closeSharedTab: () =>
        new Promise((resolve) => {
          resolveClose = resolve;
        }),
    } as never);

    const closing = useChatTabsStore.getState().requestSharedClose("a");
    // The user switches to Beta's chat while the close is in flight.
    useChatTabsStore.setState({ localActiveKey: chatKey("b") });
    resolveClose({ ok: true, snapshot: snap([{ kind: "chat", ref: "b" }]) });
    await closing;

    // The stale close must not yank the user back to Alpha's draft/neighbour.
    expect(useChatTabsStore.getState().localActiveKey).toBe(chatKey("b"));
  });

  it("still selects the next neighbour within the same context", async () => {
    usePreferencesStore.setState({
      snapshot: snap([
        { kind: "chat", ref: "a" },
        { kind: "chat", ref: "a2" },
        { kind: "chat", ref: "b" },
      ]),
    } as never);
    useContextTabsStore.setState({
      chatContextById: { a: "project:alpha", a2: "project:alpha", b: "project:beta" },
    });
    usePreferencesStore.setState({
      closeSharedTab: async () =>
        ({
          ok: true,
          snapshot: snap([
            { kind: "chat", ref: "a2" },
            { kind: "chat", ref: "b" },
          ]),
        }) as never,
    } as never);

    await useChatTabsStore.getState().requestSharedClose("a");

    expect(useChatTabsStore.getState().localActiveKey).toBe(chatKey("a2"));
  });
});
