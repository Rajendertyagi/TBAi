/**
 * The single renderer registry: every custom fence language routes through
 * `plugins.renderers` exactly once, with the WHOLE fence text.
 *
 * `@streamdown/mermaid` is faked (recording render sources); everything else -
 * MarkdownText, Streamdown, the registry - is real. Imports are `@web/*` app
 * code only.
 */
import { afterEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";

const renders: string[] = [];

mock.module("@streamdown/mermaid", () => ({
  mermaid: {
    name: "mermaid",
    type: "diagram",
    language: "mermaid",
    getMermaid: () => ({
      initialize: () => {},
      render: async (_id: string, source: string) => {
        renders.push(source);
        return { svg: `<svg data-src="${source}"/>` };
      },
    }),
  },
}));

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
        id: "assistant_renderer_registry",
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

async function mount(node: React.ReactNode): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

describe("renderer registry", () => {
  it("routes a mermaid fence once through plugins.renderers with the whole fence", async () => {
    const originalIO = globalThis.IntersectionObserver;
    class ImmediateIO {
      constructor(
        private readonly callback: (entries: Array<{ isIntersecting: boolean }>) => void,
      ) {}
      observe(): void {
        this.callback([{ isIntersecting: true }]);
      }
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.IntersectionObserver = ImmediateIO as unknown as typeof IntersectionObserver;
    const source = ["flowchart TD", "  A[Start] --> B{Done?}", "  B -->|yes| C[Done]"].join("\n");
    try {
      const { container } = await mount(<Scene text={`\`\`\`mermaid\n${source}\n\`\`\``} />);

      // The Mermaid renderer's own inline diagram is the routing proof.
      expect(
        await waitFor(() => container.querySelector('[data-slot="mermaid-diagram"]') !== null),
      ).toBe(true);
      // The native mermaid wrapper was NOT taken (that is a different branch).
      expect(container.querySelector('[data-streamdown="mermaid-block"]')).toBeNull();
      // The WHOLE fence reached the engine, and only once: a second route
      // (renderer + native branch) would push the source twice. The fence text
      // keeps its trailing newline.
      expect(renders).toHaveLength(1);
      expect(renders[0]?.trimEnd()).toBe(source);
    } finally {
      globalThis.IntersectionObserver = originalIO;
    }
  }, 30000);

  it("passes an incomplete mermaid fence to the entry, which waits for the close", async () => {
    const originalIO = globalThis.IntersectionObserver;
    class ImmediateIO {
      constructor(
        private readonly callback: (entries: Array<{ isIntersecting: boolean }>) => void,
      ) {}
      observe(): void {
        this.callback([{ isIntersecting: true }]);
      }
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.IntersectionObserver = ImmediateIO as unknown as typeof IntersectionObserver;
    renders.length = 0;
    const open = "```mermaid\nflowchart TD\n  A-->B";
    try {
      const entry = await mount(<Scene text={open} running />);

      // The entry got isIncomplete=true: the skeleton renders and the engine is
      // NOT enqueued. (An entry that ignored the flag would call render() here -
      // the skeleton alone would still show while that promise is pending, so
      // the enqueue count is the decisive assertion.)
      expect(
        await waitFor(
          () =>
            entry.container.querySelector('[data-testid="streamdown-mermaid-loading"]') !== null,
        ),
      ).toBe(true);
      expect(renders).toEqual([]);

      // The fence closes: the entry re-renders with isIncomplete=false.
      await act(async () => {
        entry.root.render(<Scene text={`${open}\n\`\`\``} running />);
      });
      expect(
        await waitFor(
          () => entry.container.querySelector('[data-slot="mermaid-diagram"]') !== null,
        ),
      ).toBe(true);
      expect(renders).toHaveLength(1);
      expect(renders[0]).toContain("flowchart TD");
    } finally {
      globalThis.IntersectionObserver = originalIO;
    }
  }, 30000);
});
