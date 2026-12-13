/**
 * Render purity of the per-block state LRU.
 *
 * A sibling throws into a boundary mounted above the transcript, so React
 * discards the whole render. The GenUI fence renders inside that pass; a
 * render-time LRU insert would leave a key behind that no committed block
 * owns. The lazy wrapper is mocked to render the fence synchronously (its real
 * form defers the fence to an effect, which a discarded pass never runs).
 */
import { afterEach, describe, expect, it, mock } from "bun:test";
import { Component, act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";

mock.module("@web/components/assistant-ui/elements/streamdownGenUI.tsx", async () => {
  const { GenUIFence } = await import("@web/features/genui/GenUIFence.tsx");
  return {
    StreamdownGenUIRenderer: ({ code, isIncomplete }: { code: string; isIncomplete: boolean }) => (
      <GenUIFence code={code} isIncomplete={isIncomplete} identity="fence:0" />
    ),
  };
});

const { MarkdownText } = await import("@web/components/assistant-ui/elements/markdown-text.tsx");
const { __genUIStateKeysForTests, __resetGenUIStateForTests } = await import(
  "@web/features/genui/GenUIFence.tsx"
);

const SPEC_TEXT = [
  "```spec",
  '{"op":"add","path":"/root","value":"main"}',
  '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{},"children":[]}}',
  "```",
].join("\n");

class RenderBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  render(): ReactNode {
    return this.state.failed ? <div data-testid="boundary-fallback" /> : this.props.children;
  }
}

function Throwing({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) throw new Error("sibling render failed");
  return null;
}

function Message() {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts components={{ Text: () => <MarkdownText /> }} />
    </MessagePrimitive.Root>
  );
}

function Scene({ messageId, children }: { messageId: string; children?: ReactNode }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: messageId,
        role: "assistant",
        status: { type: "complete", reason: "stop" },
        content: [{ type: "text", text: SPEC_TEXT }],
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
      {children}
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

async function mount(node: ReactNode): Promise<{ root: Root; container: HTMLElement }> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

describe("GenUI LRU render purity", () => {
  it("does not mutate the LRU from a discarded render", async () => {
    __resetGenUIStateForTests();
    // A committed block owns one key.
    await mount(<Scene messageId="msg_committed" />);
    expect(__genUIStateKeysForTests()).toHaveLength(1);
    const committed = [...__genUIStateKeysForTests()];

    // A new block renders, then a sibling throws: the pass is discarded.
    await mount(
      <RenderBoundary>
        <Scene messageId="msg_discarded" />
        <Throwing shouldThrow={true} />
      </RenderBoundary>,
    );
    expect(__genUIStateKeysForTests()).toEqual(committed);

    // Committing that block is what adds its key.
    await mount(<Scene messageId="msg_discarded" />);
    expect(__genUIStateKeysForTests()).toHaveLength(2);
  }, 180000);
});
