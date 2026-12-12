/**
 * Phase 2 DOM proof for the code dispatcher
 * (`web/src/components/assistant-ui/elements/streamdownCode.tsx`) through the
 * real `MarkdownText` surface:
 *  - an ordinary fence renders NATIVE Streamdown highlighted token spans;
 *  - an oversized fence is bounded BEFORE the native highlighter (marker,
 *    rendered rows within budget) and the header copy gets only the bounded
 *    text while "Copy full" returns the whole fence;
 *  - `diff` fences still route to the CodeDiff stack;
 *  - `mermaid` fences route through the dispatcher into the Mermaid renderer
 *    (the engine is faked here: this proves ROUTING, not Mermaid rendering);
 *  - inline code takes the native inline path, never the block pipeline.
 *
 * Imports are `@web/*` app code only.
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

// The Mermaid ENGINE is faked: the dispatcher's job is the branch, and a real
// mermaid render would make this suite slow and its outcome depend on the
// engine. `loadMermaidPlugin` imports this module lazily at render time, so a
// mock registered in the module body still intercepts it.
mock.module("@streamdown/mermaid", () => ({
  mermaid: {
    name: "mermaid",
    type: "diagram",
    language: "mermaid",
    getMermaid: () => ({
      initialize: () => {},
      render: async (_id: string, source: string) => ({ svg: `<svg data-src="${source}"/>` }),
    }),
  },
}));

import { MarkdownText } from "@web/components/assistant-ui/elements/markdown-text.tsx";
import { toolsConfig } from "@web/config/tools";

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

function Scene({ text }: { text: string }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_code_dispatcher",
        role: "assistant",
        status: { type: "complete", reason: "stop" },
        content: [{ type: "text", text }],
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
      await new Promise((resolve) => setTimeout(resolve, 50));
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

/** Records clipboard writes; happy-dom has no real clipboard. */
function stubClipboard(): string[] {
  const written: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (value: string) => {
        written.push(value);
      },
    },
  });
  return written;
}

const TS_MESSAGE = "```ts\nconst answer: number = 42;\n```";

describe("code dispatcher through MarkdownText", () => {
  it("renders native Streamdown highlighted spans for an ordinary fence", async () => {
    const { container } = await mount(<Scene text={TS_MESSAGE} />);

    const highlighted = await waitFor(
      () =>
        Array.from(container.querySelectorAll<HTMLElement>("span[style]")).some(
          (el) => el.textContent === "const",
        ),
      20000,
    );
    expect(highlighted).toBe(true);
    // Native block markup, not the assistant-ui adapter's wrapper.
    expect(container.querySelector('[data-streamdown="code-block"]')).not.toBeNull();
    expect(container.querySelector(".aui-code-truncated")).toBeNull();
  }, 30000);

  it("bounds an oversized fence before the native highlighter", async () => {
    const hugeLine = "x".repeat(toolsConfig.limits.codeBlockMaxChars + 4096);
    const { container } = await mount(<Scene text={`\`\`\`text\n${hugeLine}\n\`\`\``} />);

    expect(
      await waitFor(() => container.querySelector(".aui-code-truncated") !== null, 20000),
    ).toBe(true);
    const marker = container.querySelector(".aui-code-truncated");
    expect(marker?.parentElement?.classList.contains("aui-code-block")).toBe(true);

    const rendered = container.querySelector("code")?.textContent ?? "";
    expect(rendered.length).toBeLessThanOrEqual(toolsConfig.limits.codeBlockMaxChars);
    expect(rendered.length).toBeGreaterThan(0);
  }, 30000);

  it("header copy gets the bounded text; Copy full returns the whole fence", async () => {
    const written = stubClipboard();
    const hugeLine = "x".repeat(toolsConfig.limits.codeBlockMaxChars + 4096);
    const { container } = await mount(<Scene text={`\`\`\`text\n${hugeLine}\n\`\`\``} />);

    expect(
      await waitFor(() => container.querySelector(".aui-code-truncated") !== null, 20000),
    ).toBe(true);

    const copyFull = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Copy full"),
    );
    expect(copyFull).toBeDefined();
    await act(async () => {
      copyFull?.click();
    });
    expect(written.at(-1)?.startsWith(hugeLine)).toBe(true);
    expect(written.at(-1)?.length).toBeGreaterThanOrEqual(hugeLine.length);

    // The native header always has a copy control; it copies what the native
    // block received, which is the bounded text - never the whole fence.
    const headerCopy = container.querySelector<HTMLButtonElement>(
      '[data-streamdown="code-block-copy-button"]',
    );
    expect(headerCopy).not.toBeNull();
    await act(async () => {
      headerCopy?.click();
    });
    const headerWritten = written.at(-1) ?? "";
    expect(headerWritten.length).toBeGreaterThan(0);
    expect(headerWritten.length).toBeLessThanOrEqual(toolsConfig.limits.codeBlockMaxChars);
    expect(hugeLine.startsWith(headerWritten)).toBe(true);
  }, 30000);

  it("routes diff fences to the CodeDiff stack", async () => {
    const diff = [
      "```diff",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,1 +1,1 @@",
      "-const a = 1;",
      "+const a = 2;",
      "```",
    ].join("\n");
    const { container } = await mount(<Scene text={diff} />);

    expect(await waitFor(() => container.querySelector('[data-slot="code-diff"]') !== null)).toBe(
      true,
    );
    expect(container.textContent).toContain("+const a = 2;");
    expect(container.querySelector('[data-streamdown="code-block"]')).toBeNull();
  }, 30000);

  it("hands an oversized diff to its renderer whole (its own budget applies once)", async () => {
    // A single file of few-but-huge rows, so the diff preview's own trim keeps
    // only a handful of rows to render while the fence still exceeds the
    // shared code budget. The last row is the witness: it is beyond the code
    // budget's cutoff, so a dispatcher that bounded first would drop it.
    const hugeRow = `+${"x".repeat(10_000)}`;
    const rows: string[] = ["--- a/src/big.ts", "+++ b/src/big.ts", "@@ -1,1 +1,1 @@"];
    let size = rows.join("\n").length;
    while (size < toolsConfig.limits.codeBlockMaxChars + 8192) {
      rows.push(hugeRow);
      size += hugeRow.length + 1;
    }
    rows.push("+TAIL-MARKER");
    const { container } = await mount(<Scene text={`\`\`\`diff\n${rows.join("\n")}\n\`\`\``} />);

    expect(await waitFor(() => container.querySelector('[data-slot="code-diff"]') !== null)).toBe(
      true,
    );
    // The dispatcher did not pre-bound: its truncation notice is absent...
    expect(container.querySelector(".aui-code-truncated")).toBeNull();
    // ...the diff preview's own omission marker is what bounded it...
    expect(container.textContent).toContain("more diff lines omitted");
    // ...and the fence's tail reached the renderer.
    expect(container.textContent).toContain("TAIL-MARKER");
  }, 60000);

  it("routes mermaid fences through the dispatcher into the Mermaid renderer", async () => {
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
    try {
      const { container } = await mount(<Scene text={"```mermaid\ngraph TD; A-->B;\n```"} />);

      // The Mermaid renderer's own inline diagram, drawn from the fake engine:
      // proof the dispatcher took the Mermaid branch and handed the fence over.
      const routed = await waitFor(
        () => container.querySelector('[data-slot="mermaid-diagram"]') !== null,
        20000,
      );
      expect(routed).toBe(true);
      expect(container.querySelector('[data-slot="mermaid-diagram"]')?.innerHTML).toContain(
        "graph TD",
      );
    } finally {
      globalThis.IntersectionObserver = originalIO;
    }
  }, 30000);

  it("renders inline code through the native inline path", async () => {
    const { container } = await mount(<Scene text={"Use `useState` here."} />);

    expect(
      await waitFor(() => container.querySelector('[data-streamdown="inline-code"]') !== null),
    ).toBe(true);
    expect(container.querySelector('[data-streamdown="inline-code"]')?.textContent).toBe(
      "useState",
    );
    expect(container.querySelector('[data-streamdown="code-block"]')).toBeNull();
    expect(container.querySelector(".aui-code-truncated")).toBeNull();
  }, 30000);
});
