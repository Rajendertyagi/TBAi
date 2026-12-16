/**
 * Dangling child-ID guard at the fence: a settled spec is stripped of child
 * references to missing elements (renderer console noise gone), while a
 * STREAMING spec keeps them - a parent can arrive before its children.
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
import { __resetGenUIStateForTests } from "@web/features/genui/GenUIFence.tsx";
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
        id: "assistant_dangling",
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

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

afterEach(() => {
  __resetGenUIStateForTests();
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

async function waitFor(predicate: () => boolean, budgetMs = 30000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
  return predicate();
}

/** A spec whose Grid references one real and one missing child. */
const SPEC_LINES = [
  '{"op":"add","path":"/root","value":"main"}',
  '{"op":"add","path":"/elements/main","value":{"type":"Stack","props":{},"children":["grid"]}}',
  '{"op":"add","path":"/elements/grid","value":{"type":"Grid","props":{"columns":2},"children":["real","missing"]}}',
  '{"op":"add","path":"/elements/real","value":{"type":"Text","props":{"text":"kept"},"children":[]}}',
];

function fence(incomplete: boolean): string {
  return ["```spec", ...SPEC_LINES, ...(incomplete ? [] : ["```"])].join("\n");
}

async function mountAndCollectWarnings(
  text: string,
): Promise<{ warnings: string[]; container: HTMLElement }> {
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<Scene text={text} />);
    });
    mounted.push({ root, container });
    await waitFor(() => container.textContent?.includes("kept") ?? false);
    return { warnings, container };
  } finally {
    console.warn = originalWarn;
  }
}

describe("dangling GenUI child ids", () => {
  it("strips a missing child on a settled spec (no renderer warning)", async () => {
    const { warnings } = await mountAndCollectWarnings(fence(false));
    expect(warnings.some((line) => line.includes('Missing element "missing"'))).toBe(false);
  }, 60000);

  it("renders an incomplete spec without stripping (structural, see note)", async () => {
    // Why this is not a warning assertion: @json-render/react suppresses the
    // missing-element warning while `loading` is true (streaming), and a
    // stripped vs kept reference to a MISSING element renders identically -
    // so the "kept while streaming" half is not observable through the DOM.
    // It is guaranteed by construction (the fence strips only when
    // !isIncomplete) and by stripDanglingChildren's unit tests; here we prove
    // the streaming path still renders the real child and does not crash.
    const { container } = await mountAndCollectWarnings(fence(true));
    expect(container.textContent).toContain("kept");
    expect(container.querySelector("[data-genui-error]")).toBeNull();
  }, 60000);
});
