/**
 * Live artifact source publisher (P4a-2 wiring of the P4a-0 registry).
 *
 * A chat host mounts `ArtifactSourceBridge` inside its runtime provider; the
 * registry must then answer with THAT runtime's messages, in runtime part
 * order (the order the artifact identity provider indexes), read live rather
 * than mirrored, and must be withdrawn on unmount. The registry is module
 * state, so each test resets it.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { ArtifactSourceBridge } from "@web/features/right-panel/artifact/liveSource";
import {
  readLiveConversationSource,
  resetLiveConversationSourcesForTests,
} from "@web/features/right-panel/state/artifactSource";

const CONVERSATION = "conv-live";

function Scene({
  conversationId,
  messages,
}: {
  conversationId: string | null;
  messages: ThreadMessageLike[];
}) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages,
    isRunning: false,
    convertMessage: (message) => message,
    onNew: async () => {},
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ArtifactSourceBridge conversationId={conversationId} />
    </AssistantRuntimeProvider>
  );
}

function message(id: string, texts: string[]): ThreadMessageLike {
  return {
    id,
    role: "assistant",
    status: { type: "complete", reason: "stop" },
    content: texts.map((text) => ({ type: "text", text })),
  };
}

let container: HTMLElement;
let root: Root;

async function render(node: React.ReactNode): Promise<void> {
  await act(async () => {
    root.render(node);
  });
}

beforeEach(() => {
  resetLiveConversationSourcesForTests();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetLiveConversationSourcesForTests();
});

describe("ArtifactSourceBridge", () => {
  it("publishes the mounted runtime's messages with their runtime part order", async () => {
    await render(
      <Scene conversationId={CONVERSATION} messages={[message("msg-1", ["first", "second"])]} />,
    );
    const live = readLiveConversationSource(CONVERSATION);
    expect(live).not.toBeNull();
    expect(live!.messages()).toEqual([
      {
        id: "msg-1",
        parts: [
          { type: "text", text: "first" },
          { type: "text", text: "second" },
        ],
      },
    ]);
  });

  it("reads live state at resolve time, not a snapshot from mount", async () => {
    await render(<Scene conversationId={CONVERSATION} messages={[]} />);
    const live = readLiveConversationSource(CONVERSATION)!;
    expect(live.messages()).toEqual([]);

    await render(
      <Scene conversationId={CONVERSATION} messages={[message("msg-2", ["arrived later"])]} />,
    );
    expect(live.messages()).toEqual([
      { id: "msg-2", parts: [{ type: "text", text: "arrived later" }] },
    ]);
  });

  it("publishes nothing for a draft and withdraws on unmount", async () => {
    await render(<Scene conversationId={null} messages={[message("msg-1", ["draft"])]} />);
    expect(readLiveConversationSource(CONVERSATION)).toBeNull();

    await render(<Scene conversationId={CONVERSATION} messages={[message("msg-1", ["kept"])]} />);
    expect(readLiveConversationSource(CONVERSATION)).not.toBeNull();

    await act(async () => {
      root.unmount();
    });
    expect(readLiveConversationSource(CONVERSATION)).toBeNull();
    // Recreate for the shared afterEach unmount.
    root = createRoot(container);
  });
});
