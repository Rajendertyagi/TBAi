/**
 * Phase 3 render-level regression suite for math through the production
 * `MarkdownText` surface: constructed nodes (tight `$...$`, `\(...\)`,
 * `\[...\]`) and native `$$...$$` render KaTeX; currency/loose dollars
 * stay literal; fenced/inline-code dollars are untouched; GFM tables
 * still render under the composed remark wiring.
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

function Scene({ text }: { text: string }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_math_prod",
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

async function mountText(text: string): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Scene text={text} />);
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

describe("production math rendering", () => {
  it("renders $x$ after a currency mention (a failed closer reopens)", async () => {
    // Runs first so math starts from idle: the only trigger is the pairing
    // decision under test. The middle dollar cannot close the `$5` mention
    // (space on its left) and must reopen for the real `$x$`.
    const { container } = await mountText("It costs $5 and $x$");
    expect(await waitFor(() => container.querySelectorAll(".katex").length >= 1)).toBe(true);
  }, 30000);

  it("renders a tight $...$ formula longer than the trigger overlap window", async () => {
    // Streamed in chunks: the closing dollar arrives long after the opening
    // one left the 64-char window, so only the remembered pairing can trigger
    // the engine. Runs first in this file so math starts from idle.
    const formula = "x".repeat(120);
    const chunks = [
      `Value $${formula.slice(0, 20)}`,
      formula.slice(20, 60),
      formula.slice(60, 100),
      formula.slice(100),
      "$ here.",
    ];
    let text = chunks[0];
    const entry = await mountText(text);
    for (const chunk of chunks.slice(1)) {
      text += chunk;
      await act(async () => {
        entry.root.render(<Scene text={text} />);
      });
    }
    expect(await waitFor(() => entry.container.querySelectorAll(".katex").length >= 1)).toBe(true);
  }, 30000);

  it("keeps currency and loose dollars literal (control proves engine alive)", async () => {
    const text = [
      "Price $9.99 today.",
      "",
      "Home is $HOME here.",
      "",
      "Just $1.",
      "",
      "Range $5 and $7 total.",
      "",
      "Spaced $ x $ end.",
      "",
      "Escaped \\$ dollar.",
      "",
      "Escaped pair \\$x$ end.",
      "",
      "Unbalanced $$x$ end.",
      "",
      // Control: a tight construct in the SAME mount must render, so a
      // dead engine cannot pass the zero-KaTeX assertions vacuously.
      "Control $x^2$ renders.",
    ].join("\n");
    const { container } = await mountText(text);
    // Wait for the control to render (engine proven alive), then assert
    // the literals contributed no further KaTeX elements.
    expect(await waitFor(() => container.querySelectorAll(".katex").length >= 1)).toBe(true);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    expect(container.querySelectorAll(".katex").length).toBe(1);
    expect(container.textContent).toContain("$9.99");
    expect(container.textContent).toContain("$HOME");
    expect(container.textContent).toContain("$5 and $7");
  }, 30000);

  it("renders tight $x^2$ as KaTeX", async () => {
    const { container } = await mountText("Value $x^2$ here.");
    expect(await waitFor(() => container.querySelectorAll(".katex").length >= 1)).toBe(true);
  }, 30000);

  it("renders line-start $x$ inline", async () => {
    const { container } = await mountText("$x$");
    expect(await waitFor(() => container.querySelectorAll(".katex").length >= 1)).toBe(true);
    expect(container.querySelector(".katex-display")).toBeNull();
  }, 30000);

  it("leaves $x$ inside fences and code spans untouched", async () => {
    const { container } = await mountText("```\n$x$\n```\n\nInline `$x$` code.");
    await waitFor(() => container.textContent !== null, 3000);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 800));
    });
    expect(container.querySelectorAll(".katex").length).toBe(0);
    expect(container.textContent).toContain("$x$");
  }, 30000);

  it("renders \\(...\\) as inline KaTeX (no display wrapper)", async () => {
    const { container } = await mountText("Inline \\(x^2\\) here.");
    expect(await waitFor(() => container.querySelectorAll(".katex").length >= 1)).toBe(true);
    expect(container.querySelector(".katex-display")).toBeNull();
  }, 30000);

  it("renders sole-paragraph \\[...\\] as display math", async () => {
    const { container } = await mountText("\\[y^2 + 1\\]");
    expect(await waitFor(() => container.querySelector(".katex-display") !== null)).toBe(true);
  }, 30000);

  it("renders phrasing-context \\[...\\] as inline math", async () => {
    const { container } = await mountText("See \\[y^2\\] now.");
    expect(await waitFor(() => container.querySelectorAll(".katex").length >= 1)).toBe(true);
    expect(container.querySelector(".katex-display")).toBeNull();
  }, 30000);

  it("renders block $$...$$ natively as display math", async () => {
    const { container } = await mountText("$$\nz^2\n$$");
    expect(await waitFor(() => container.querySelector(".katex-display") !== null)).toBe(true);
  }, 30000);

  it("still renders GFM tables under the composed remark wiring", async () => {
    const { container } = await mountText("| A | B |\n|---|---|\n| 1 | 2 |");
    expect(await waitFor(() => container.querySelector("table") !== null)).toBe(true);
    expect(container.querySelector("th")?.textContent).toContain("A");
  }, 30000);
});
