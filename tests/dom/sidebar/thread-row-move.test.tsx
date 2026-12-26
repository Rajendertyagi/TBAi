/**
 * R2g: sidebar row "Move to…" workspace reassignment.
 *
 * The real `SidebarThreadRow` is mounted with the real stores; only fetch is
 * stubbed (the conversation probe + the PATCH). Proven here:
 *  - a closed, idle conversation moves simple -> project (PATCH body, list
 *    refresh callback, remembered-chat cleanup for the old context);
 *  - a conversation OPEN in this window is refused (no dialog, no PATCH);
 *  - a RUNNING conversation is refused the same way.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const { SidebarThreadRow } = await import("@web/features/sidebar/components/SidebarThreadRow.tsx");
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs.ts");
const { useConversationActivityStore } = await import(
  "@web/features/chat/state/conversationActivity.ts"
);
const { invalidateConversationMeta } = await import("@web/features/chat/state/conversationMeta.ts");
const { useFoldersStore } = await import("@web/features/folders/state/foldersStore.ts");
const { usePreferencesStore } = await import("@web/features/preferences/state/preferencesStore.ts");
const { useContextTabsStore, resetContextTabsForTests } = await import(
  "@web/features/workspace/state/contextTabsStore.ts"
);

const CONV = "conv-move";
const FOLDER_B = {
  id: "folder-b",
  name: "Project B",
  alias: null,
  path: "D:/Temp/project-b",
  color: null,
  isOpen: true,
  sortOrder: 0,
  kind: "regular" as const,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const realFetch = globalThis.fetch;
let container: HTMLElement | null = null;
let root: Root | null = null;
let patchBodies: unknown[] = [];
let mutated = 0;

function stubFetch(): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes(`/api/conversations/${CONV}`) && init?.method === "PATCH") {
      patchBodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ id: CONV }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes(`/api/conversations/${CONV}`)) {
      return new Response(
        JSON.stringify({
          id: CONV,
          title: "Move me",
          status: "regular",
          engine: "direct",
          workspaceMode: "simple",
          workspaceFolderId: "hidden-chat-folder",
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
}

function mount(): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container!);
    root.render(
      <SidebarThreadRow
        item={{ remoteId: CONV, title: "Move me", engine: null }}
        onOpenThread={() => {}}
        onMutate={() => {
          mutated += 1;
        }}
      />,
    );
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function openMoveMenu(): Promise<void> {
  const trigger = container!.querySelector<HTMLElement>('[aria-label="More options"]')!;
  expect(trigger).not.toBeNull();
  // Radix DropdownMenu opens on pointerdown, not click.
  act(() => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await settle();
  await settle();
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
    el.textContent?.includes("Move to"),
  );
  expect(item).toBeDefined();
  act(() => {
    item!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await settle();
}

beforeEach(() => {
  patchBodies = [];
  mutated = 0;
  stubFetch();
  invalidateConversationMeta();
  resetContextTabsForTests();
  useFoldersStore.setState({ folders: [FOLDER_B], foldersLoaded: true });
  usePreferencesStore.setState({
    hydration: "ready",
    hydrationError: null,
    snapshot: { revision: 1, sharedTabs: [], preferences: {} },
  } as never);
  useChatTabsStore.setState({
    localActiveKey: undefined,
    hasLocalDraft: false,
    detachedRefs: {},
    membershipFailures: {},
    suppressedDelayedAdds: {},
  });
  useConversationActivityStore.setState({ entries: {} });
  useContextTabsStore.setState({
    lastChatByContext: { chats: CONV },
    chatContextById: { [CONV]: "chats" },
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

describe("sidebar row move (R2g)", () => {
  it("moves a closed, idle conversation to a project and cleans the old remembered chat", async () => {
    mount();
    await settle();
    await openMoveMenu();

    const target = document.querySelector<HTMLElement>('[data-testid="move-target-folder-b"]');
    expect(target).not.toBeNull();
    act(() => {
      target!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle();

    expect(patchBodies).toEqual([{ workspaceMode: "project", workspaceFolderId: "folder-b" }]);
    expect(mutated).toBe(1);
    expect(useContextTabsStore.getState().lastChatByContext.chats).toBeUndefined();
    // Sticky placement is cleared too, so reopening can never snap the chat
    // back to its old context.
    expect(useContextTabsStore.getState().chatContextById[CONV]).toBeUndefined();
  });

  it("refuses to move a conversation that is open in this window", async () => {
    usePreferencesStore.setState({
      snapshot: {
        revision: 1,
        sharedTabs: [{ kind: "chat", ref: CONV }],
        preferences: {},
      },
    } as never);
    mount();
    await settle();
    await openMoveMenu();

    expect(document.querySelector('[data-testid="move-target-folder-b"]')).toBeNull();
    expect(patchBodies).toEqual([]);
  });

  it("refuses to move a running conversation", async () => {
    useConversationActivityStore.getState().publish(CONV, { execution: "running" });
    mount();
    await settle();
    await openMoveMenu();

    expect(document.querySelector('[data-testid="move-target-folder-b"]')).toBeNull();
    expect(patchBodies).toEqual([]);
  });
});
