/**
 * Chat link right-click routing menu + one-time notice (P4a-4).
 *
 * Through the real markdown surface (Streamdown + MarkdownLink):
 *  - right-clicking an http(s) link opens Open in Built-in Browser /
 *    Open in External Browser / Copy URL;
 *  - each item performs its routing (workbench tab, OS browser, clipboard);
 *  - a non-http(s) link (mailto) gets no routing menu;
 *  - the link-routing notice is shown once, on the first built-in open.
 *
 * The conversation probe is mocked; sonner is captured, not rendered.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";

const toastCalls: Array<{ title: unknown; options?: unknown }> = [];
const toastFn = Object.assign(
  (title: unknown, options?: unknown) => {
    toastCalls.push({ title, options });
    return 0;
  },
  {
    success: (title: unknown, options?: unknown) => {
      toastCalls.push({ title, options });
      return 0;
    },
    error: (title: unknown, options?: unknown) => {
      toastCalls.push({ title, options });
      return 0;
    },
    info: (title: unknown, options?: unknown) => {
      toastCalls.push({ title, options });
      return 0;
    },
  },
);
mock.module("sonner", () => ({ toast: toastFn, Toaster: () => null }));

mock.module("@web/features/chat/state/conversationExistence", () => ({
  probeConversation: async () => ({
    status: "exists",
    data: { workspaceMode: "simple", workspaceFolderId: null },
  }),
  classifyExistence: (status: number) =>
    status === 404 ? "gone" : status >= 200 && status < 300 ? "exists" : "unknown",
  reconcileConversations: async (ids: string[]) => new Map(ids.map((id) => [id, "unknown"])),
  ConversationNotFoundError: class ConversationNotFoundError extends Error {},
}));

const { MarkdownText } = await import("@web/components/assistant-ui/elements/markdown-text.tsx");
const { OriginatingConversationProvider } = await import(
  "@web/features/chat/context/originatingConversation.tsx"
);
const { useRightPanelStore } = await import("@web/features/right-panel/state/rightPanelStore.ts");
const { useDesktopLayout } = await import("@web/features/desktop/state/desktopLayout.ts");
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs.ts");
const { LINK_ROUTING_NOTICE_KEY } = await import(
  "@web/features/right-panel/state/linkRoutingNotice.ts"
);
const { rightPanelConfig } = await import("@web/features/right-panel/config.ts");
const { RIGHT_PANEL_DEFAULT_WIDTH } = await import("@web/lib/window-chrome.ts");

const TEXT = ["[secure](https://example.com/page)", "", "[mail](mailto:a@b.com)"].join("\n");

function TextPart() {
  return <MarkdownText />;
}

function Message() {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts components={{ Text: TextPart }} />
    </MessagePrimitive.Root>
  );
}

function Scene() {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_links",
        role: "assistant",
        status: { type: "complete", reason: "stop" },
        content: [{ type: "text", text: TEXT }],
      },
    ],
    isRunning: false,
    convertMessage: (message) => message,
    onNew: async () => {},
  });
  return (
    <OriginatingConversationProvider conversationId="conv-1">
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root>
          <ThreadPrimitive.Messages components={{ Message }} />
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </OriginatingConversationProvider>
  );
}

let container: HTMLElement;
let root: Root;
let originalOpen: typeof window.open;
const openCalls: string[] = [];

async function waitFor(predicate: () => boolean, budgetMs = 15000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
  return predicate();
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function anchor(hrefPrefix: string): HTMLAnchorElement {
  const found = [...container.querySelectorAll<HTMLAnchorElement>("a")].find((element) =>
    (element.getAttribute("href") ?? "").startsWith(hrefPrefix),
  );
  if (!found) throw new Error(`anchor for ${hrefPrefix}`);
  return found;
}

function rightClick(element: HTMLElement): void {
  act(() => {
    element.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: 40,
        clientY: 40,
      }),
    );
  });
}

function menuItem(name: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="chat-link-menu-${name}"]`);
}

function clickMenu(name: string): void {
  const item = menuItem(name);
  if (!item) throw new Error(`menu item ${name} not open`);
  act(() => {
    item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

beforeEach(async () => {
  originalOpen = window.open;
  window.open = ((url: string | URL) => {
    openCalls.push(String(url));
    return { opener: null };
  }) as typeof window.open;
  openCalls.length = 0;
  toastCalls.length = 0;
  localStorage.removeItem(LINK_ROUTING_NOTICE_KEY);
  useRightPanelStore.setState({ scopes: {}, pinnedScopeRef: null });
  useDesktopLayout.setState({
    rightPanelVisible: false,
    rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
    narrowPriority: "sidebar",
  });
  useChatTabsStore.setState({ localActiveKey: "chat:conv-1", hasLocalDraft: false });

  container = document.createElement("div");
  document.body.append(container);
  act(() => {
    root = createRoot(container);
    root.render(<Scene />);
  });
  await waitFor(() => container.querySelectorAll("a").length >= 2);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  window.open = originalOpen;
});

describe("link routing context menu", () => {
  it("opens the three routing actions on an http(s) link", async () => {
    rightClick(anchor("https://example.com/page"));
    expect(await waitFor(() => menuItem("builtin") !== null)).toBe(true);
    expect(menuItem("builtin")!.textContent).toBe(rightPanelConfig.copy.linkMenuBuiltIn);
    expect(menuItem("external")!.textContent).toBe(rightPanelConfig.copy.linkMenuExternal);
    expect(menuItem("copy")!.textContent).toBe(rightPanelConfig.copy.linkMenuCopy);
  });

  it("routes built-in, external and copy from the menu items", async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          written.push(text);
        },
      },
    });

    // Built-in: a Browser tab in the originating chat's scope, no OS browser.
    rightClick(anchor("https://example.com/page"));
    expect(await waitFor(() => menuItem("builtin") !== null)).toBe(true);
    clickMenu("builtin");
    await settle();
    expect(openCalls).toEqual([]);
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(true);
    const tabs = useRightPanelStore.getState().scopes["conversation:conv-1"]?.tabs ?? [];
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ kind: "browser", url: "https://example.com/page" });

    // External: the OS browser.
    rightClick(anchor("https://example.com/page"));
    expect(await waitFor(() => menuItem("external") !== null)).toBe(true);
    clickMenu("external");
    expect(openCalls).toEqual(["https://example.com/page"]);

    // Copy URL: the clipboard.
    rightClick(anchor("https://example.com/page"));
    expect(await waitFor(() => menuItem("copy") !== null)).toBe(true);
    clickMenu("copy");
    await settle();
    expect(written).toEqual(["https://example.com/page"]);

    delete (navigator as { clipboard?: unknown }).clipboard;
  });

  it("has no routing menu on a non-http(s) link", async () => {
    rightClick(anchor("mailto:a@b.com"));
    await settle();
    expect(menuItem("builtin")).toBeNull();
    expect(menuItem("external")).toBeNull();
    expect(menuItem("copy")).toBeNull();
  });

  it("shows the routing notice once, on the first built-in open", async () => {
    const noticeCalls = () =>
      toastCalls.filter((call) => call.title === rightPanelConfig.copy.linkRoutingTitle);

    act(() => {
      anchor("https://example.com/page").dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    await settle();
    expect(noticeCalls()).toHaveLength(1);
    expect(localStorage.getItem(LINK_ROUTING_NOTICE_KEY)).toBe("1");

    // Dismissed or not, the second open is silent.
    act(() => {
      anchor("https://example.com/page").dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    await settle();
    expect(noticeCalls()).toHaveLength(1);
  });
});
