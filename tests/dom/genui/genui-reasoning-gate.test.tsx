/**
 * The reasoning gate must run BEFORE the lazy import.
 *
 * The GenUI fence module is mocked with a load counter, so this fails if the
 * wrapper ever imports it inside a reasoning panel (the plain-code case would
 * still pass on the pre alone - the counter is the discriminating assertion).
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

let fenceModuleLoads = 0;

mock.module("@web/features/genui/GenUIFence.tsx", () => {
  fenceModuleLoads += 1;
  return {
    GenUIFence: () => <div data-genui-surface="" data-mock-fence="" />,
  };
});

// Imported AFTER the mock is registered.
const { GenUIReasoningContext } = await import("@web/features/genui/context.ts");
const { MarkdownText } = await import("@web/components/assistant-ui/elements/markdown-text.tsx");

const SPEC_TEXT = [
  "```spec",
  '{"op":"add","path":"/root","value":"main"}',
  '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{},"children":[]}}',
  "```",
].join("\n");

function TextPart({ reasoning }: { reasoning: boolean }) {
  return reasoning ? (
    <GenUIReasoningContext.Provider value={true}>
      <MarkdownText />
    </GenUIReasoningContext.Provider>
  ) : (
    <MarkdownText />
  );
}

function Message({ reasoning }: { reasoning: boolean }) {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts components={{ Text: () => <TextPart reasoning={reasoning} /> }} />
    </MessagePrimitive.Root>
  );
}

function Scene({ reasoning }: { reasoning: boolean }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_reasoning_gate",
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
        <ThreadPrimitive.Messages
          components={{ Message: () => <Message reasoning={reasoning} /> }}
        />
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

async function mount(node: React.ReactNode): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
  });
  mounted.push({ root, container });
  return container;
}

async function settle(ms = 150): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

describe("reasoning gate before the lazy import", () => {
  it("never loads the GenUI fence module in a reasoning panel", async () => {
    const container = await mount(<Scene reasoning />);
    await settle();
    expect(container.querySelector("[data-genui-reasoning-code]")).not.toBeNull();
    // The discriminating assertion: the module was never imported.
    expect(fenceModuleLoads).toBe(0);
  }, 60000);

  it("loads it outside reasoning (proves the counter would catch an import)", async () => {
    const container = await mount(<Scene reasoning={false} />);
    await settle(500);
    expect(fenceModuleLoads).toBe(1);
    expect(container.querySelector("[data-mock-fence]")).not.toBeNull();
  }, 60000);
});
