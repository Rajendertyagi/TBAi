/**
 * Draft fallback intent is owned by the ORIGINATING context's draft record.
 *
 * A missing Code conversation falls back to a draft with OpenCode intent. The
 * intent is written as that context draft's pick (window-local record), never
 * as route state or a module-global handoff, so it cannot leak into another
 * context's draft or a later unrelated draft: discarding/resetting the record
 * discards the intent with it.
 */
import { describe, it, expect, beforeEach, mock } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO_ROOT } from "../../helpers/repo-root";

mock.module("@web/app/adapter.ts", () => ({
  threadListAdapter: {
    fetch: async () => {
      throw new Error("unexpected fetch in draft-intent test");
    },
  },
}));
mock.module(pathToFileURL(path.join(REPO_ROOT, "web/src/app/adapter.ts")).href, () => ({
  threadListAdapter: {
    fetch: async () => {
      throw new Error("unexpected fetch in draft-intent test");
    },
  },
}));

const { MemoryRouter, Route, Routes, useLocation, useNavigate } = await import("react-router");
const { useConversationTab } = await import("@web/features/chat/state/useConversationTab.ts");
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs.ts");
const { usePreferencesStore } = await import("@web/features/preferences/state/preferencesStore.ts");
const { DEFAULT_DRAFT_PICK, resetContextTabsForTests, useContextTabsStore } = await import(
  "@web/features/workspace/state/contextTabsStore.ts"
);
const { CHATS_CONTEXT } = await import("@web/features/workspace/state/workspaceContext.ts");

function resetStores() {
  resetContextTabsForTests();
  useChatTabsStore.setState({
    localActiveKey: undefined,
    hasLocalDraft: false,
    detachedRefs: {},
    membershipFailures: {},
    suppressedDelayedAdds: {},
    groupId: "main",
  });
  usePreferencesStore.setState({ snapshot: null } as any);
}

/** Record a validation-fallback OpenCode pick on a context's draft (as the hook does). */
function seedFallbackIntent(contextId: string, autoApprove = false): void {
  const contexts = useContextTabsStore.getState();
  const draft = contexts.ensureDraft(contextId);
  contexts.patchDraftPick(draft.draftId, {
    ...DEFAULT_DRAFT_PICK,
    engine: "opencode",
    autoApprove,
  });
}

function DraftProbe() {
  useConversationTab(undefined, "chat");
  const location = useLocation();
  const displayed = useContextTabsStore((s) => s.activeContextId ?? CHATS_CONTEXT);
  const pick = useContextTabsStore((s) => s.draftsByContext[displayed]?.pick ?? DEFAULT_DRAFT_PICK);
  return (
    <div
      data-testid="probe"
      data-engine={pick.engine}
      data-agent={pick.agent}
      data-model={pick.model}
      data-variant={pick.variant}
      data-auto={String(pick.autoApprove)}
      data-path={location.pathname}
    />
  );
}

function mount(initialEntries: Array<string | { pathname: string; state?: unknown }>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  let root: Root;
  act(() => {
    root = createRoot(container);
    root.render(
      <MemoryRouter initialEntries={initialEntries as any}>
        <Routes>
          <Route path="/chat/new" element={<DraftProbe />} />
          <Route path="/chat/:threadId" element={<DraftProbe />} />
        </Routes>
      </MemoryRouter>,
    );
  });
  return {
    container,
    unmount: () => {
      act(() => root!.unmount());
      container.remove();
    },
  };
}

describe("useConversationTab draft fallback intent (record-owned)", () => {
  beforeEach(() => {
    resetStores();
  });

  it("preserves the originating context draft's OpenCode pick and autoApprove", async () => {
    seedFallbackIntent(CHATS_CONTEXT, true);
    const { container, unmount } = mount(["/chat/new"]);
    await act(async () => {});
    const probe = container.querySelector('[data-testid="probe"]') as HTMLElement;
    expect(probe.dataset.engine).toBe("opencode");
    expect(probe.dataset.agent).toBe("");
    expect(probe.dataset.model).toBe("");
    expect(probe.dataset.variant).toBe("");
    expect(probe.dataset.auto).toBe("true");
    unmount();
  });

  it("initializes a genuinely fresh draft with Direct defaults", async () => {
    const { container, unmount } = mount(["/chat/new"]);
    await act(async () => {});
    const probe = container.querySelector('[data-testid="probe"]') as HTMLElement;
    expect(probe.dataset.engine).toBe("direct");
    expect(probe.dataset.agent).toBe("");
    expect(probe.dataset.model).toBe("");
    expect(probe.dataset.variant).toBe("");
    expect(probe.dataset.auto).toBe("false");
    unmount();
  });

  it("never leaks one context's fallback intent into another context's draft", async () => {
    seedFallbackIntent("project:alpha");
    useContextTabsStore.setState({ activeContextId: null });
    const { container, unmount } = mount(["/chat/new"]);
    await act(async () => {});
    let probe = container.querySelector('[data-testid="probe"]') as HTMLElement;
    expect(probe.dataset.engine).toBe("direct");
    unmount();

    useContextTabsStore.setState({ activeContextId: "project:alpha" });
    const again = mount(["/chat/new"]);
    await act(async () => {});
    probe = again.container.querySelector('[data-testid="probe"]') as HTMLElement;
    expect(probe.dataset.engine).toBe("opencode");
    again.unmount();
  });

  it("discarding the draft record discards its fallback intent with it", async () => {
    seedFallbackIntent(CHATS_CONTEXT);
    useContextTabsStore.getState().discardDraft(CHATS_CONTEXT);
    const { container, unmount } = mount(["/chat/new"]);
    await act(async () => {});
    const probe = container.querySelector('[data-testid="probe"]') as HTMLElement;
    expect(probe.dataset.engine).toBe("direct");
    unmount();
  });

  it("preserves the fallback pick across remount and back/forward navigation", async () => {
    seedFallbackIntent(CHATS_CONTEXT);
    const container = document.createElement("div");
    document.body.appendChild(container);
    let root: Root;
    function Controls() {
      const navigate = useNavigate();
      return (
        <div>
          <button type="button" data-testid="to-chat" onClick={() => navigate("/chat/abc")}>
            chat
          </button>
          <button type="button" data-testid="back" onClick={() => navigate(-1 as any)}>
            back
          </button>
        </div>
      );
    }
    act(() => {
      root = createRoot(container);
      root.render(
        <MemoryRouter initialEntries={["/chat/new", "/chat/abc"]} initialIndex={0}>
          <Routes>
            <Route
              path="/chat/new"
              element={
                <>
                  <DraftProbe />
                  <Controls />
                </>
              }
            />
            <Route
              path="/chat/:threadId"
              element={
                <>
                  <DraftProbe />
                  <Controls />
                </>
              }
            />
          </Routes>
        </MemoryRouter>,
      );
    });
    await act(async () => {});
    let probe = container.querySelector('[data-testid="probe"]') as HTMLElement;
    expect(probe.dataset.path).toBe("/chat/new");
    expect(probe.dataset.engine).toBe("opencode");

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="to-chat"]')!.click();
    });
    await act(async () => {});
    probe = container.querySelector('[data-testid="probe"]') as HTMLElement;
    expect(probe.dataset.path).toBe("/chat/abc");

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="back"]')!.click();
    });
    await act(async () => {});
    probe = container.querySelector('[data-testid="probe"]') as HTMLElement;
    expect(probe.dataset.path).toBe("/chat/new");
    expect(probe.dataset.engine).toBe("opencode");

    act(() => root!.unmount());
    container.remove();
  });
});
