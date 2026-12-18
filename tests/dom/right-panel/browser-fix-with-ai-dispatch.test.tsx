/**
 * Fix with AI, composition side (P3b slice 3): the hoisted dispatch.
 *
 * The RightPanel is hoisted OUTSIDE every `AssistantRuntimeProvider`, so the
 * toolbar cannot reach a thread through context. This mounts the real shell
 * shape - a real `DirectChatHost` (inside its own `AssistantRuntimeProvider`)
 * beside the real `RightPanel` - and proves the bridge carries the click into
 * the displayed scope's runtime:
 *
 * - one click on Fix with AI appends exactly one message to that runtime;
 * - two clicks in the SAME tick still append once (the synchronous ref guard,
 *   which the disabled attribute cannot provide: it is one render behind);
 * - the appended prompt carries the active page's console error.
 *
 * The runtime factory is the only heavy seam faked (a real assistant-ui
 * external-store runtime records `onNew`); stores, bridge, panel, chrome and
 * relay are real. The relay transport is a fake WebSocket, so no browser runs.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useExternalStoreRuntime, type ThreadMessageLike } from "@assistant-ui/react";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO_ROOT } from "../../helpers/repo-root";

// --- the runtime seam -------------------------------------------------------
// A real assistant-ui runtime: the host's provider, bridge publisher and the
// append path all run for real; only the network-backed factory is replaced.

/** One message the fake runtime received, with the host that received it. */
interface Append {
  threadId: string | undefined;
  text: string;
}

const appended: Append[] = [];

function textOf(message: { content: readonly { type: string; text?: string }[] }): string {
  return message.content.map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("");
}

function useFakeChatRuntime(
  _adapter: unknown,
  threadId: string | undefined,
  _onThreadIdChange: (id: string | undefined) => void,
) {
  return useExternalStoreRuntime<ThreadMessageLike>({
    messages: [],
    isRunning: false,
    onNew: async (message) => {
      appended.push({ threadId, text: textOf(message) });
    },
    convertMessage: (message) => message,
  });
}

const runtimeModule = () => ({ useAppChatRuntime: useFakeChatRuntime });
mock.module("@web/runtime", runtimeModule);
mock.module(pathToFileURL(path.join(REPO_ROOT, "web/src/runtime.ts")).href, runtimeModule);

// The thread-list adapter is an identity token here; no HTTP is ever issued.
const adapterModule = () => ({ threadListAdapter: { id: "thread-list-adapter" } });
mock.module("@web/app/adapter", adapterModule);
mock.module(pathToFileURL(path.join(REPO_ROOT, "web/src/app/adapter.ts")).href, adapterModule);

// Heavy leaves become markers; the host composition around them stays real.
const chatWindowModule = () => ({
  ChatWindow: ({ isDraft }: { isDraft?: boolean }) => (
    <div data-testid="chat-window" data-draft={String(Boolean(isDraft))} />
  ),
});
mock.module("@web/components/ChatWindow", chatWindowModule);
mock.module(
  pathToFileURL(path.join(REPO_ROOT, "web/src/components/ChatWindow.tsx")).href,
  chatWindowModule,
);

const chatHeaderModule = () => ({
  ChatHeader: ({ threadId }: { threadId: string }) => (
    <div data-testid="chat-header" data-thread-id={threadId} />
  ),
});
mock.module("@web/features/chat/components/ChatHeader", chatHeaderModule);
mock.module(
  pathToFileURL(path.join(REPO_ROOT, "web/src/features/chat/components/ChatHeader.tsx")).href,
  chatHeaderModule,
);

// Scope resolution asks the server who the active chat is; answer deterministically.
mock.module("@web/features/chat/state/conversationExistence", () => ({
  probeConversation: () =>
    Promise.resolve({
      status: "exists",
      data: { workspaceMode: "simple", workspaceFolderId: null },
    }),
  classifyExistence: (status: number) =>
    status === 404 ? "gone" : status >= 200 && status < 300 ? "exists" : "unknown",
  reconcileConversations: async (ids: string[]) => new Map(ids.map((id) => [id, "unknown"])),
  ConversationNotFoundError: class ConversationNotFoundError extends Error {},
}));

const { DirectChatHost } = await import("@web/features/workspace/components/DirectChatHost.tsx");
const { RightPanel } = await import("@web/features/right-panel/RightPanel.tsx");
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs.ts");
const { useRightPanelStore } = await import("@web/features/right-panel/state/rightPanelStore.ts");
const { useDesktopLayout } = await import("@web/features/desktop/state/desktopLayout.ts");
const { useFoldersStore } = await import("@web/features/folders/state/foldersStore.ts");
const { useAvailabilityStore } = await import("@web/features/availability/availabilityStore.ts");
const { RIGHT_PANEL_DEFAULT_WIDTH } = await import("@web/lib/window-chrome.ts");

// --- relay transport stub ---------------------------------------------------

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  receive(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

class FakeResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const originalWebSocket = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
const originalResizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
const originalFetch = globalThis.fetch;

function install(property: object, key: string, value: unknown): void {
  Object.defineProperty(property, key, { value, configurable: true, writable: true });
}

let container: HTMLElement;
let root: Root;

function mount(hostIds: string[] = ["conv-1"]): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    // The shell shape that matters: the panel is a SIBLING of the chat hosts,
    // never inside one of their runtime providers.
    root.render(
      <>
        {hostIds.map((id) => (
          <DirectChatHost key={id} threadId={id} />
        ))}
        <RightPanel />
      </>,
    );
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function fixButton(): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>('[data-testid="browser-action-fix"]');
}

function clickFix(times = 1): void {
  const button = fixButton();
  if (!button) throw new Error("Fix with AI button not rendered");
  act(() => {
    for (let index = 0; index < times; index += 1) {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
  });
}

const browserTab = {
  id: "workbench:tab-1",
  kind: "browser" as const,
  url: "https://a.example/app",
  title: "Project A app",
};

beforeEach(() => {
  appended.length = 0;
  FakeWebSocket.instances = [];
  install(globalThis, "WebSocket", FakeWebSocket);
  install(globalThis, "ResizeObserver", FakeResizeObserver);
  globalThis.fetch = (() =>
    Promise.resolve(
      new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }),
    )) as unknown as typeof fetch;
  useAvailabilityStore.setState({ status: "online" });
  useFoldersStore.setState({ folders: [], foldersLoaded: true });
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
  useRightPanelStore.setState({
    scopes: { "conversation:conv-1": { tabs: [browserTab], activeTabId: browserTab.id } },
    pinnedScopeRef: null,
    artifactView: "visual",
  });
});

afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
  if (originalWebSocket) Object.defineProperty(globalThis, "WebSocket", originalWebSocket);
  if (originalResizeObserver) {
    Object.defineProperty(globalThis, "ResizeObserver", originalResizeObserver);
  }
  globalThis.fetch = originalFetch;
});

/** Open the relay and report one console error of the current generation. */
async function reportConsoleError(text: string): Promise<void> {
  const socket = FakeWebSocket.instances.at(-1);
  if (!socket) throw new Error("no relay socket was opened");
  act(() => {
    socket.open();
    socket.receive({ type: "relay_generation", generation: 1 });
    socket.receive({ type: "console", level: "error", text });
  });
  await settle();
}

describe("Fix with AI from the hoisted RightPanel", () => {
  it("appends exactly one message to the displayed scope's chat runtime", async () => {
    mount();
    await settle();
    await reportConsoleError("TypeError: boom");

    const button = fixButton();
    expect(button).not.toBeNull();
    expect(button!.disabled).toBe(false);

    clickFix();
    await settle();

    expect(appended).toHaveLength(1);
    expect(appended[0]!.threadId).toBe("conv-1");
    expect(appended[0]!.text).toContain("TypeError: boom");
    expect(appended[0]!.text).toContain("https://a.example/app");
  });

  it("still appends once for two clicks in the same tick (sync ref guard)", async () => {
    mount();
    await settle();
    await reportConsoleError("TypeError: boom");

    // No render between the clicks: the disabled attribute cannot stop the
    // second one, only the guard can.
    clickFix(2);
    await settle();

    expect(appended).toHaveLength(1);
  });

  it("dispatches to the pinned scope, not the active chat", async () => {
    // conv-1 is the active chat; the panel is pinned to conv-2. Both hosts are
    // mounted, so a wrong resolution would append to conv-1's runtime.
    useRightPanelStore.setState({
      pinnedScopeRef: { kind: "conversation", conversationId: "conv-2" },
      scopes: {
        "conversation:conv-2": { tabs: [browserTab], activeTabId: browserTab.id },
      },
    });
    mount(["conv-1", "conv-2"]);
    await settle();
    await reportConsoleError("TypeError: boom");

    clickFix();
    await settle();

    expect(appended).toHaveLength(1);
    expect(appended[0]!.threadId).toBe("conv-2");
  });

  it("does not dispatch when no chat host is mounted for the scope", async () => {
    mount([]);
    await settle();
    await reportConsoleError("TypeError: boom");

    const button = fixButton();
    expect(button).not.toBeNull();
    expect(button!.disabled).toBe(true);

    clickFix();
    await settle();

    expect(appended).toHaveLength(0);
  });
});
