/**
 * Chat -> workbench send bridge (P3b slice 3, hoisted dispatch).
 *
 * The right workbench is mounted OUTSIDE every AssistantRuntimeProvider (a
 * sibling of <main> in AppShell), so a Browser toolbar action cannot reach a
 * thread through React context. This mounts the real composition - a runtime
 * host subtree beside the real RightPanel - and proves:
 * - one toolbar click appends exactly once, and a same-tick repeat is refused
 *   by the synchronous one-shot guard;
 * - the runtime's own running gate still disables the action through the
 *   bridge (the entry mirrors live render state);
 * - dispatch is keyed by the DISPLAYED scope: a pinned scope with no
 *   publishing chat gets no send, even while another chat is mounted.
 *
 * The conversation probe is mocked; the runtime, stores, chrome and surfaces
 * are the real ones.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";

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
const { usePublishChatSend } = await import("@web/features/right-panel/browser/fixWithAi.ts");
const { resetChatSendBridgeForTests, useChatSendBridgeStore } = await import(
  "@web/features/right-panel/state/chatSendBridge.ts"
);
const { useAvailabilityStore } = await import("@web/features/availability/availabilityStore.ts");
const { RIGHT_PANEL_DEFAULT_WIDTH } = await import("@web/lib/window-chrome.ts");

const conversation1 = { kind: "conversation", conversationId: "conv-1" } as const;

/** What the fake runtime received, in order. */
const sent: string[] = [];

function textOf(message: { content: readonly { type: string; text?: string }[] }): string {
  return message.content.map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("");
}

/** Publishes from INSIDE the runtime, exactly as DirectChatHost does. */
function SendBridgeProbe({ conversationId }: { conversationId: string }) {
  usePublishChatSend(conversationId, { workspaceMode: "simple", workspaceFolderId: null });
  return null;
}

function RuntimeHost({
  running = false,
  conversationId = "conv-1",
}: {
  running?: boolean;
  conversationId?: string;
}) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [],
    isRunning: running,
    onNew: async (message) => {
      sent.push(textOf(message));
    },
    convertMessage: (message) => message,
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <SendBridgeProbe conversationId={conversationId} />
    </AssistantRuntimeProvider>
  );
}

/** AppShell's topology for this concern: the chat subtree and the hoisted panel. */
function ShellComposition({
  running = false,
  conversationId = "conv-1",
}: {
  running?: boolean;
  conversationId?: string;
}) {
  return (
    <>
      <RuntimeHost running={running} conversationId={conversationId} />
      <RightPanel />
    </>
  );
}

let container: HTMLElement;
let root: Root;

function mount(element: ReactElement): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(element);
  });
}

function rerender(element: ReactElement): void {
  act(() => root.render(element));
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function byTestId<T extends HTMLElement = HTMLElement>(testId: string): T | null {
  return container.querySelector<T>(`[data-testid="${testId}"]`);
}

function click(element: Element | null): void {
  act(() => element?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

beforeEach(() => {
  sent.length = 0;
  nextProbe = { status: "exists", data: { workspaceMode: "simple", workspaceFolderId: null } };
  resetChatSendBridgeForTests();
  useAvailabilityStore.setState({ status: "online" });
  useDesktopLayout.setState({
    sidebarVisible: true,
    rightPanelVisible: true,
    rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
    narrowPriority: "workbench",
  });
  useChatTabsStore.setState({
    localActiveKey: "chat:conv-1",
    hasLocalDraft: false,
    detachedRefs: {},
    membershipFailures: {},
    suppressedDelayedAdds: {},
  });
  useRightPanelStore.setState({ scopes: {}, pinnedScopeRef: null, artifactView: "visual" });
  useFoldersStore.setState({ folders: [], foldersLoaded: true });
  openWorkbenchContent(conversation1, { kind: "browser", url: "https://a.example/" });
});

afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
});

describe("the hoisted workbench dispatches into a published chat", () => {
  it("appends exactly once per click, even for two clicks in the same tick", async () => {
    mount(<ShellComposition />);
    await settle();

    const send = byTestId<HTMLButtonElement>("browser-action-send");
    expect(send).not.toBeNull();
    expect(send!.disabled).toBe(false);

    act(() => {
      send!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      send!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle();

    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("https://a.example/");

    // A repeat after the render commits is still refused: the one-shot guard
    // remembers the key, not just the disabled attribute.
    click(byTestId("browser-action-send"));
    await settle();
    expect(sent).toHaveLength(1);
  });

  it("keeps the runtime's running gate disabled through the bridge", async () => {
    mount(<ShellComposition />);
    await settle();
    expect(byTestId<HTMLButtonElement>("browser-action-send")!.disabled).toBe(false);

    rerender(<ShellComposition running />);
    await settle();

    const send = byTestId<HTMLButtonElement>("browser-action-send")!;
    expect(send.disabled).toBe(true);
    click(send);
    await settle();
    expect(sent).toHaveLength(0);
  });

  it("does not dispatch to a chat outside the displayed scope", async () => {
    // The panel is pinned to conv-2; only conv-1 publishes.
    useRightPanelStore.setState({
      pinnedScopeRef: { kind: "conversation", conversationId: "conv-2" },
      scopes: {
        "conversation:conv-2": {
          tabs: [{ id: "workbench:other", kind: "browser", url: "https://b.example/" }],
          activeTabId: "workbench:other",
        },
      },
    });
    mount(<ShellComposition />);
    await settle();

    const send = byTestId<HTMLButtonElement>("browser-action-send")!;
    expect(send.disabled).toBe(true);
    click(send);
    await settle();
    expect(sent).toHaveLength(0);
  });

  it("stays render-safe and publishes nothing without an AuiProvider", async () => {
    // A host composition that does not mount the full assistant-ui provider:
    // the publish hook reads only through the optional seam, so it renders,
    // and with no runtime to send through it registers no entry at all.
    mount(<SendBridgeProbe conversationId="conv-1" />);
    await settle();

    expect(useChatSendBridgeStore.getState().byScope).toEqual({});
  });
});
