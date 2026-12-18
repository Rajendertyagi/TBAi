/**
 * Chat link routing into the workbench: http(s) markdown links and URL-shaped
 * inline code spans open a Browser tab in the ORIGINATING chat's scope, while
 * Ctrl/Cmd+Click, middle-click and mailto go to the OS browser, and ordinary
 * inline code never becomes a link.
 *
 * The conversation probe is mocked (one request per probe in production);
 * `window.open` is stubbed to observe external opens. The workbench stores are
 * real, so the routed tab is asserted from state.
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

const { MarkdownText, MarkdownLink } = await import(
  "@web/components/assistant-ui/elements/markdown-text.tsx"
);
const { OriginatingConversationProvider } = await import(
  "@web/features/chat/context/originatingConversation.tsx"
);
const { useRightPanelStore } = await import("@web/features/right-panel/state/rightPanelStore.ts");
const { useDesktopLayout } = await import("@web/features/desktop/state/desktopLayout.ts");
const { useChatTabsStore } = await import("@web/features/chat/state/chatTabs.ts");
const { RIGHT_PANEL_DEFAULT_WIDTH } = await import("@web/lib/window-chrome.ts");

const TEXT = [
  "[secure](https://example.com/page)",
  "",
  "[dev](http://localhost:5173/app)",
  "",
  "[mail](mailto:a@b.com)",
  "",
  "`https://inline.example/x`",
  "",
  "`HTTPS://INLINE.example/UP`",
  "",
  "`http://bad:port:extra`",
  "",
  "`npm install ordinary`",
].join("\n");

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

function Scene({ conversationId = "conv-1" }: { conversationId?: string | null }) {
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
    <OriginatingConversationProvider conversationId={conversationId}>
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

function mount(conversationId: string | null = "conv-1"): void {
  container = document.createElement("div");
  document.body.append(container);
  act(() => {
    root = createRoot(container);
    root.render(<Scene conversationId={conversationId} />);
  });
}

function anchor(hrefPrefix: string): HTMLAnchorElement {
  const found = [...container.querySelectorAll<HTMLAnchorElement>("a")].find((element) =>
    (element.getAttribute("href") ?? "").startsWith(hrefPrefix),
  );
  if (!found) throw new Error(`anchor for ${hrefPrefix}`);
  return found;
}

function click(
  element: HTMLElement,
  init: { ctrlKey?: boolean; metaKey?: boolean; button?: number } = {},
): void {
  act(() => {
    if (init.button === 1) {
      element.dispatchEvent(
        new MouseEvent("auxclick", { bubbles: true, cancelable: true, ...init }),
      );
    } else {
      element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
    }
  });
}

beforeEach(() => {
  originalOpen = window.open;
  window.open = ((url: string | URL) => {
    openCalls.push(String(url));
    return { opener: null };
  }) as typeof window.open;
  openCalls.length = 0;
  useRightPanelStore.setState({ scopes: {}, pinnedScopeRef: null, artifactView: "visual" });
  useDesktopLayout.setState({
    rightPanelVisible: false,
    rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
    narrowPriority: "sidebar",
  });
  useChatTabsStore.setState({ localActiveKey: "chat:conv-1", hasLocalDraft: false });
});

afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
  window.open = originalOpen;
});

describe("chat http(s) links route to the originating chat's workbench", () => {
  it("opens a Browser tab in that chat's scope and opens the panel in one click", async () => {
    mount();
    await waitFor(() => container.querySelectorAll("a").length >= 3);

    click(anchor("https://example.com/page"));
    await settle();

    const bucket = useRightPanelStore.getState().scopes["conversation:conv-1"];
    expect(bucket?.tabs).toHaveLength(1);
    expect(bucket?.tabs[0]).toMatchObject({
      kind: "browser",
      url: "https://example.com/page",
    });
    expect(openCalls).toEqual([]);
    // Narrow-width one-click: showing also takes the workbench priority.
    expect(useDesktopLayout.getState().rightPanelVisible).toBe(true);
    expect(useDesktopLayout.getState().narrowPriority).toBe("workbench");
    // The chat itself is untouched.
    expect(useChatTabsStore.getState().localActiveKey).toBe("chat:conv-1");
  });

  it("routes http://localhost dev-server links too, reusing the same tab", async () => {
    mount();
    await waitFor(() => container.querySelectorAll("a").length >= 3);

    click(anchor("http://localhost:5173/app"));
    await settle();
    click(anchor("http://localhost:5173/app"));
    await settle();

    const tabs = useRightPanelStore.getState().scopes["conversation:conv-1"]?.tabs ?? [];
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ url: "http://localhost:5173/app" });
  });

  it("sends Ctrl/Cmd+Click and middle-click to the OS browser instead", async () => {
    mount();
    await waitFor(() => container.querySelectorAll("a").length >= 3);

    click(anchor("https://example.com/page"), { ctrlKey: true });
    click(anchor("https://example.com/page"), { metaKey: true });
    click(anchor("https://example.com/page"), { button: 1 });

    expect(openCalls).toEqual([
      "https://example.com/page",
      "https://example.com/page",
      "https://example.com/page",
    ]);
    expect(useRightPanelStore.getState().scopes["conversation:conv-1"]).toBeUndefined();
  });

  it("keeps mailto external", async () => {
    mount();
    await waitFor(() => container.querySelectorAll("a").length >= 3);

    click(anchor("mailto:a@b.com"));
    expect(openCalls).toEqual(["mailto:a@b.com"]);
    expect(useRightPanelStore.getState().scopes["conversation:conv-1"]).toBeUndefined();
  });

  it("falls back to the OS browser when the chat has no conversation identity", async () => {
    mount(null);
    await waitFor(() => container.querySelectorAll("a").length >= 3);

    click(anchor("https://example.com/page"));
    await settle();
    expect(openCalls).toEqual(["https://example.com/page"]);
    expect(useRightPanelStore.getState().scopes).toEqual({});
  });
});

describe("inline code", () => {
  it("linkifies only a whole URL-shaped span", async () => {
    mount();
    await waitFor(() => container.querySelectorAll("code").length >= 4);

    const inline = container.querySelector<HTMLAnchorElement>(
      "a[data-inline-url='true'][href='https://inline.example/x']",
    );
    expect(inline).not.toBeNull();

    // Ordinary code stays code - no anchor inside it.
    const codes = [...container.querySelectorAll("code")];
    const ordinary = codes.find((code) => code.textContent === "npm install ordinary");
    expect(ordinary).toBeDefined();
    expect(ordinary!.querySelector("a")).toBeNull();

    click(inline!);
    await settle();
    const tabs = useRightPanelStore.getState().scopes["conversation:conv-1"]?.tabs ?? [];
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ url: "https://inline.example/x" });

    click(inline!, { ctrlKey: true });
    expect(openCalls).toEqual(["https://inline.example/x"]);
  });

  it("normalizes an uppercase HTTPS span and keeps a malformed URL as plain code", async () => {
    mount();
    await waitFor(() => container.querySelectorAll("code").length >= 4);

    // Scheme matching is the normalizer's, not a case-sensitive regex.
    const upper = [
      ...container.querySelectorAll<HTMLAnchorElement>("a[data-inline-url='true']"),
    ].find((anchor) => anchor.textContent === "HTTPS://INLINE.example/UP");
    expect(upper).toBeDefined();
    expect(upper!.getAttribute("href")).toBe("https://inline.example/UP");

    // `http://bad:port:extra` is not a URL: it must stay inert code.
    const malformed = [...container.querySelectorAll("code")].find(
      (code) => code.textContent === "http://bad:port:extra",
    );
    expect(malformed).toBeDefined();
    expect(malformed!.querySelector("a")).toBeNull();
  });

  it("checks the link scheme case-insensitively at the click boundary", async () => {
    // rehype-harden blocks an uppercase-scheme href before the renderer (it
    // renders as "[blocked]"), so the component is mounted directly: an
    // uppercase HTTPS link must still route to the workbench, never be
    // prevented without opening anything.
    const host = document.createElement("div");
    document.body.append(host);
    const probeRoot = createRoot(host);
    act(() => {
      probeRoot.render(
        <OriginatingConversationProvider conversationId="conv-1">
          <MarkdownLink href="HTTPS://EXAMPLE.COM/caps">caps</MarkdownLink>
        </OriginatingConversationProvider>,
      );
    });
    const anchor = host.querySelector("a")!;
    expect(anchor.getAttribute("href")).toBe("HTTPS://EXAMPLE.COM/caps");

    click(anchor);
    await settle();

    const tabs = useRightPanelStore.getState().scopes["conversation:conv-1"]?.tabs ?? [];
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ kind: "browser", url: "https://example.com/caps" });
    expect(openCalls).toEqual([]);

    act(() => probeRoot.unmount());
    host.remove();
  });
});
