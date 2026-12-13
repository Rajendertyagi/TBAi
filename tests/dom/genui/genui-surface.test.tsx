/**
 * The GenUI fence through the real MarkdownText (Phase 2 scope): a `spec`
 * fence renders generated UI, `json` is never claimed, and a spec fence inside
 * a reasoning panel renders plain code.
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
import { GenUIReasoningContext } from "@web/features/genui/context.ts";
import { MarkdownText } from "@web/components/assistant-ui/elements/markdown-text.tsx";

function TextPart() {
  return <MarkdownText />;
}

function ReasoningTextPart() {
  return (
    <GenUIReasoningContext.Provider value={true}>
      <MarkdownText />
    </GenUIReasoningContext.Provider>
  );
}

function Message({ reasoning = false }: { reasoning?: boolean }) {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts components={{ Text: reasoning ? ReasoningTextPart : TextPart }} />
    </MessagePrimitive.Root>
  );
}

function Scene({ text, reasoning = false }: { text: string; reasoning?: boolean }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_genui",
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
        <ThreadPrimitive.Messages
          components={{ Message: () => <Message reasoning={reasoning} /> }}
        />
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

async function waitFor(predicate: () => boolean, budgetMs = 60000): Promise<boolean> {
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

const SPEC_TEXT = [
  "```spec",
  '{"op":"add","path":"/root","value":"main"}',
  '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{"title":"Generated"},"children":["text"]}}',
  '{"op":"add","path":"/elements/text","value":{"type":"Text","props":{"text":"Body from the spec"},"children":[]}}',
  "```",
].join("\n");

describe("GenUI fence through MarkdownText", () => {
  it("renders a spec fence as generated UI", async () => {
    const entry = await mount(<Scene text={SPEC_TEXT} />);
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-surface]") !== null),
    ).toBe(true);
    expect(
      await waitFor(() => (entry.container.textContent ?? "").includes("Body from the spec")),
    ).toBe(true);
    expect(entry.container.textContent).toContain("Generated");
  }, 180000);

  it("never claims an ordinary json fence", async () => {
    const entry = await mount(<Scene text={'```json\n{"a":1}\n```'} />);
    expect(
      await waitFor(() => entry.container.querySelector('[data-streamdown="code-block"]') !== null),
    ).toBe(true);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(entry.container.querySelector("[data-genui-surface]")).toBeNull();
  }, 180000);

  it("renders a spec fence as plain code inside a reasoning panel", async () => {
    const entry = await mount(<Scene text={SPEC_TEXT} reasoning />);
    expect(
      await waitFor(() => entry.container.querySelector("[data-genui-reasoning-code]") !== null),
    ).toBe(true);
    expect(entry.container.querySelector("[data-genui-surface]")).toBeNull();
  }, 180000);
});
