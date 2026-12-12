/**
 * The direct substrate: core `<Streamdown>` rendered by `MarkdownText`.
 *
 * These cases assert what the direct path owns and the wrapper used to:
 * liveness props instead of a `mode` flip, `data-status`, the D6 harden
 * override, the in-page footnote handler, and `useDeferredValue` text.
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

function Scene({ text, running = false }: { text: string; running?: boolean }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_direct_substrate",
        role: "assistant",
        status: running ? { type: "running" } : { type: "complete", reason: "stop" },
        content: [{ type: "text", text }],
      },
    ],
    isRunning: running,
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

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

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

async function mountText(
  text: string,
  running = false,
): Promise<Mounted & { render(next: { text: string; running?: boolean }): Promise<void> }> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Scene text={text} running={running} />);
  });
  const entry = {
    root,
    container,
    async render(next: { text: string; running?: boolean }) {
      await act(async () => {
        root.render(<Scene text={next.text} running={next.running ?? false} />);
      });
    },
  };
  mounted.push(entry);
  return entry;
}

function markdownRoot(container: HTMLElement): HTMLElement {
  const element = container.querySelector<HTMLElement>(".aui-md");
  if (!element) throw new Error("missing .aui-md root");
  return element;
}

describe("direct Streamdown substrate", () => {
  it("reports liveness through data-status and never through mode", async () => {
    const entry = await mountText("hello **world**", false);
    expect(markdownRoot(entry.container).getAttribute("data-status")).toBe("complete");

    await entry.render({ text: "hello **world**", running: true });
    expect(markdownRoot(entry.container).getAttribute("data-status")).toBe("running");
    // isAnimating follows the running part: animated text markers appear only
    // while running (the wrapper's isAnimating wiring, now ours).
    expect(await waitFor(() => entry.container.querySelector("[data-sd-animate]") !== null)).toBe(
      true,
    );

    await entry.render({ text: "hello **world**", running: false });
    expect(markdownRoot(entry.container).getAttribute("data-status")).toBe("complete");
  }, 30000);

  it("applies the D6 harden override to protocols the default allows", async () => {
    // `tel:` survives Streamdown's own sanitize schema (it adds tel), so a
    // blocked tel link is proof the narrowed harden policy is the one applied.
    const entry = await mountText("[call](tel:+15551234)");
    expect(await waitFor(() => entry.container.textContent?.includes("call") ?? false)).toBe(true);
    expect(entry.container.querySelector('a[href^="tel:"]')).toBeNull();
  }, 30000);

  it("follows an in-page footnote link to its sanitized target without changing the URL", async () => {
    const entry = await mountText('[1](#note)\n\n<span id="note">the note</span>');
    const anchor = await (async () => {
      await waitFor(
        () =>
          entry.container.querySelector('a[href$="#note"], a[href$="user-content-note"]') !== null,
      );
      return entry.container.querySelector<HTMLAnchorElement>(
        'a[href$="#note"], a[href$="user-content-note"]',
      );
    })();
    expect(anchor).not.toBeNull();
    const target = [...entry.container.querySelectorAll("[id]")].find(
      (element) => element.id === "user-content-note",
    );
    expect(target).toBeDefined();
    const hashBefore = window.location.hash;

    act(() => anchor?.click());

    expect(document.activeElement?.id).toBe("user-content-note");
    expect(window.location.hash).toBe(hashBefore);
  }, 30000);

  it("renders deferred text once it settles", async () => {
    const entry = await mountText("first version");
    await entry.render({ text: "second version" });
    expect(
      await waitFor(() => entry.container.textContent?.includes("second version") ?? false),
    ).toBe(true);
    expect(entry.container.textContent).not.toContain("first version");
  }, 30000);
});
