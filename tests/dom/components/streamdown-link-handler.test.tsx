/**
 * Link routing proof for the PRODUCTION link handler (module-scope `a` in
 * `markdown-text.tsx`, via `MarkdownText`) and the platform
 * `openExternalUrl` browser path:
 *  - outside a chat identity provider every linkable scheme (http/https/mailto)
 *    falls back to the OS browser (stubbed `window.open`), relative stays
 *    blocked, `#` is untouched, middle-click gets the same treatment;
 *  - `openExternalUrl` nulls the opener after a successful open and throws only
 *    on a genuine block (`window.open` → null).
 *
 * The workbench-routing half (a real conversation context) lives in
 * `tests/dom/components/markdown-workbench-links.test.tsx`.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { MarkdownText } from "@web/components/assistant-ui/elements/markdown-text.tsx";
import { openExternalUrl } from "@web/lib/platform";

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

const LINK_TEXT =
  "[secure](https://example.com/page) [mail](mailto:a@b.com) [plain](http://example.com) " +
  "[rel](/local/path) [frag](#section)";

function Scene() {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_link_prod",
        role: "assistant",
        status: { type: "complete", reason: "stop" },
        content: [{ type: "text", text: LINK_TEXT }],
      },
    ],
    isRunning: false,
    convertMessage: (message) => message,
    onNew: async () => {},
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root>
        <ThreadPrimitive.Messages components={{ Message }} />
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}

interface Mounted {
  readonly root: Root;
  readonly container: HTMLElement;
}

const mounted: Mounted[] = [];
const openCalls: string[] = [];
let originalOpen: typeof window.open;

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  window.open = originalOpen;
  openCalls.length = 0;
});

async function waitFor(predicate: () => boolean, budgetMs = 15000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  }
  return predicate();
}

function stubOpen(impl: (url: string) => unknown): void {
  originalOpen = window.open;
  window.open = ((url: string | URL) => {
    openCalls.push(String(url));
    return impl(String(url));
  }) as typeof window.open;
}

describe("production MarkdownLink handler (D6)", () => {
  it("falls back to the OS browser for http/https/mailto, blocks relative, leaves # untouched", async () => {
    stubOpen(() => ({ opener: null }));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mounted.push({ root, container });
    await act(async () => {
      root.render(<Scene />);
    });

    await waitFor(() => container.querySelectorAll("a").length >= 5);
    const anchors = Array.from(container.querySelectorAll("a"));
    expect(anchors.length).toBeGreaterThanOrEqual(5);
    for (const anchor of anchors) {
      expect(anchor.hasAttribute("target")).toBe(false);
      expect(anchor.hasAttribute("rel")).toBe(false);
    }

    const dispatch = (href: string, type: string, button = 0): boolean => {
      const anchor = anchors.find((el) => (el.getAttribute("href") ?? "").startsWith(href));
      expect(anchor, `anchor for ${href}`).toBeDefined();
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button });
      return anchor!.dispatchEvent(event);
    };

    expect(dispatch("https://example.com/page", "click")).toBe(false);
    expect(openCalls).toEqual(["https://example.com/page"]);
    expect(dispatch("mailto:a@b.com", "click")).toBe(false);
    expect(openCalls).toEqual(["https://example.com/page", "mailto:a@b.com"]);

    // http is now a supported markdown protocol (local dev-server links), so
    // it routes like https rather than being stripped.
    expect(dispatch("http://example.com", "click")).toBe(false);
    expect(openCalls).toHaveLength(3);
    expect(openCalls[2]!.startsWith("http://example.com")).toBe(true);

    expect(dispatch("/local/path", "click")).toBe(false);
    expect(openCalls).toHaveLength(3);

    expect(dispatch("#section", "click")).toBe(true);
    expect(openCalls).toHaveLength(3);

    expect(dispatch("https://example.com/page", "auxclick", 1)).toBe(false);
    expect(openCalls).toHaveLength(4);
    expect(openCalls[3]).toBe("https://example.com/page");
  }, 30000);
});

describe("platform.openExternalUrl browser path", () => {
  it("nulls the opener after a successful open (no throw)", async () => {
    const fakeWindow = { opener: { href: "https://example.com" } as unknown };
    stubOpen(() => fakeWindow);

    await openExternalUrl("https://example.com/page");
    expect(openCalls).toEqual(["https://example.com/page"]);
    expect(fakeWindow.opener).toBeNull();
  });

  it("throws only on a genuine popup block (null return)", async () => {
    stubOpen(() => null);

    let caught: unknown = null;
    try {
      await openExternalUrl("https://example.com/page");
    } catch (cause) {
      caught = cause;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe("Popup blocked");
  });
});
