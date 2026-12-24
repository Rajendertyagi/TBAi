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

// Prevent network probes during draft-only tests. Mock both alias and relative-resolved paths.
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
const { useWelcomeEngineStore } = await import("@web/features/chat/state/welcomeEngine.ts");
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs.ts");
const { usePreferencesStore } = await import("@web/features/preferences/state/preferencesStore.ts");
const { resetContextTabsForTests, useContextTabsStore } = await import(
  "@web/features/workspace/state/contextTabsStore.ts"
);
const { CHATS_CONTEXT } = await import("@web/features/workspace/state/workspaceContext.ts");

function resetStores() {
  resetContextTabsForTests();
  useWelcomeEngineStore.setState({
    engine: "direct",
    agent: "",
    model: "",
    variant: "",
    autoApprove: false,
  });
  useChatTabsStore.setState({
    tabs: [],
    activeKey: null,
    groupId: "main",
    detachedRefs: new Set<string>(),
  } as any);
  usePreferencesStore.setState({ snapshot: null } as any);
}

/** Record a validation-fallback OpenCode pick on a context's draft (as the hook does). */
function seedFallbackIntent(contextId: string): void {
  const contexts = useContextTabsStore.getState();
  contexts.ensureDraft(contextId);
  contexts.setDraftPick(contextId, {
    engine: "opencode",
    agent: "",
    model: "",
    variant: "",
    autoApprove: useWelcomeEngineStore.getState().autoApprove,
  });
}

function DraftProbe() {
  useConversationTab(undefined, "chat");
  const location = useLocation();
  const welcome = useWelcomeEngineStore();
  return (
    <div
      data-testid="probe"
      data-engine={welcome.engine}
      data-agent={welcome.agent}
      data-model={welcome.model}
      data-variant={welcome.variant}
      data-auto={String(welcome.autoApprove)}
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

  it("restores the originating context draft's OpenCode pick and preserves autoApprove", async () => {
    useWelcomeEngineStore.setState({ autoApprove: true });
    seedFallbackIntent(CHATS_CONTEXT);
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

  it("initializes a genuinely fresh draft with Direct defaults and preserves autoApprove", async () => {
    useWelcomeEngineStore.setState({
      engine: "opencode",
      agent: "a",
      model: "m",
      variant: "v",
      autoApprove: true,
    });
    const { container, unmount } = mount(["/chat/new"]);
    await act(async () => {});
    const probe = container.querySelector('[data-testid="probe"]') as HTMLElement;
    expect(probe.dataset.engine).toBe("direct");
    expect(probe.dataset.agent).toBe("");
    expect(probe.dataset.model).toBe("");
    expect(probe.dataset.variant).toBe("");
    expect(probe.dataset.auto).toBe("true");
    unmount();
  });

  it("never leaks one context's fallback intent into another context's draft", async () => {
    // Intent recorded for Alpha's draft...
    seedFallbackIntent("project:alpha");
    // ...but the displayed context is Chats: its draft must start Direct.
    useContextTabsStore.setState({ activeContextId: null });
    const { container, unmount } = mount(["/chat/new"]);
    await act(async () => {});
    let probe = container.querySelector('[data-testid="probe"]') as HTMLElement;
    expect(probe.dataset.engine).toBe("direct");
    unmount();

    // Switching the displayed context to Alpha restores Alpha's own intent.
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
