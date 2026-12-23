/**
 * Active workbench scope resolution.
 *
 * The selected PROJECT context owns the workbench even with zero chats or an
 * unsent draft; `Chats` resolves through the active standalone conversation.
 * Pinned scope behaviour is untouched (R2h owns full pin removal).
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ActiveWorkbenchScope } from "@web/features/right-panel/state/useActiveWorkbenchScope";

const { useActiveWorkbenchScope, scopeKeyOf } = await import(
  "@web/features/right-panel/state/useActiveWorkbenchScope.ts"
);
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs.ts");
const { useContextTabsStore, resetContextTabsForTests } = await import(
  "@web/features/workspace/state/contextTabsStore.ts"
);
const { useFoldersStore } = await import("@web/features/folders/state/foldersStore.ts");
const { invalidateConversationMeta } = await import("@web/features/chat/state/conversationMeta.ts");

const FOLDER = {
  id: "p1",
  name: "Project One",
  alias: null,
  path: "D:/Temp/project-one",
  color: "#22c55e",
  isOpen: true,
  sortOrder: 0,
  kind: "regular" as const,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const realFetch = globalThis.fetch;
let container: HTMLElement | null = null;
let root: Root | null = null;
let latest: ActiveWorkbenchScope | null = null;

function ScopeProbe() {
  latest = useActiveWorkbenchScope();
  return <div data-testid="scope" data-json={JSON.stringify(latest)} />;
}

function mount(): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container!);
    root.render(<ScopeProbe />);
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function scope(): { kind: string; folderId?: string; conversationId?: string } {
  return latest as { kind: string; folderId?: string; conversationId?: string };
}

function stubProbes(): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const match = url.match(/\/api\/conversations\/([^/?]+)/);
    if (!match) {
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    }
    const id = decodeURIComponent(match[1]!);
    const project = id.startsWith("proj-");
    return new Response(
      JSON.stringify({
        id,
        title: id,
        status: "regular",
        engine: "direct",
        workspaceMode: project ? "project" : "simple",
        workspaceFolderId: project ? "p1" : `hidden-${id}`,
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
}

beforeEach(() => {
  invalidateConversationMeta();
  resetContextTabsForTests();
  stubProbes();
  latest = null;
  useFoldersStore.setState({ folders: [FOLDER], foldersLoaded: true });
  useChatTabsStore.setState({
    localActiveKey: undefined,
    hasLocalDraft: false,
    detachedRefs: {},
    membershipFailures: {},
    suppressedDelayedAdds: {},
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

describe("useActiveWorkbenchScope", () => {
  it("(a) resolves an empty selected project, with no chat at all", async () => {
    useContextTabsStore.setState({ activeContextId: "project:p1" });
    mount();
    await settle();
    expect(scope().kind).toBe("project");
    expect(scope().folderId).toBe("p1");
  });

  it("(b) resolves a project that only has an unsent draft", async () => {
    useContextTabsStore.setState({ activeContextId: "project:p1" });
    useChatTabsStore.setState({ localActiveKey: "chat:new", hasLocalDraft: true });
    mount();
    await settle();
    expect(scope().kind).toBe("project");
    expect(scope().folderId).toBe("p1");
  });

  it("keeps Chats without an active conversation as none", async () => {
    useContextTabsStore.setState({ activeContextId: "chats" });
    useChatTabsStore.setState({ localActiveKey: "chat:new", hasLocalDraft: true });
    mount();
    await settle();
    expect(scope().kind).toBe("none");
  });

  it("(c) keeps two standalone chats' scopes isolated inside Chats", async () => {
    useContextTabsStore.setState({ activeContextId: "chats" });
    useChatTabsStore.setState({ localActiveKey: "chat:s1" });
    mount();
    await settle();
    expect(scope()).toMatchObject({ kind: "conversation", conversationId: "s1" });
    const firstKey = scopeKeyOf(latest!);

    act(() => useChatTabsStore.getState().presentChat("s2"));
    await settle();
    expect(scope()).toMatchObject({ kind: "conversation", conversationId: "s2" });
    const secondKey = scopeKeyOf(latest!);

    // Distinct store keys: the two standalone chats never share workbench state.
    expect(firstKey).not.toBe(secondKey);

    act(() => useChatTabsStore.getState().presentChat("s1"));
    await settle();
    expect(scope()).toMatchObject({ kind: "conversation", conversationId: "s1" });
    expect(scopeKeyOf(latest!)).toBe(firstKey);
  });
});
