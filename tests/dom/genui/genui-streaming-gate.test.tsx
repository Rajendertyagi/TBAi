/**
 * Isolates WHICH layer gates streaming GenUI:
 *  - layer 1: the plain MarkdownText path with an incomplete spec fence;
 *  - layer 2: the v2 projection with a settled message holding an unclosed fence.
 *
 * This job only observes and records; it does not change the gating.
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

const OPEN_FENCE = [
  "```spec",
  '{"op":"add","path":"/root","value":"c1"}',
  '{"op":"add","path":"/elements/c1","value":{"type":"Card","props":{"title":"Streamed"},"children":[]}}',
].join("\n");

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

function Scene({ text, running }: { text: string; running: boolean }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_gate",
        role: "assistant",
        status: running ? { type: "running" } : { type: "complete", reason: "stop" },
        content: [
          { type: "text", text, status: running ? { type: "running" } : { type: "complete" } },
        ],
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

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

afterEach(() => {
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

/** Which layer's marker is on screen - the observation, not a hope. */
function classify(container: HTMLElement): string {
  if (container.querySelector("[data-genui-surface]") !== null) return "genui-surface";
  if (container.querySelector('[data-streamdown="code-block"]') !== null) return "streamdown-code";
  if (container.querySelector("[data-genui-reasoning-code]") !== null) return "reasoning-code";
  if ((container.textContent ?? "").trim() !== "") return "plain-text";
  return "nothing";
}

async function mount(
  text: string,
  running: boolean,
): Promise<{ container: HTMLElement; root: Root }> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Scene text={text} running={running} />);
  });
  mounted.push({ root, container });
  return { container, root };
}

const SETTLED_FENCE = [
  "```spec",
  '{"op":"add","path":"/root","value":"c1"}',
  '{"op":"add","path":"/elements/c1","value":{"type":"Card","props":{"title":"Settled"},"children":[]}}',
  "```",
].join("\n");

/** A settled GenUI message beside a still-streaming plain-text message. */
function Scene2({ streamText }: { streamText: string }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_settled",
        role: "assistant",
        status: { type: "complete", reason: "stop" },
        content: [{ type: "text", text: SETTLED_FENCE }],
      },
      {
        id: "assistant_streaming",
        role: "assistant",
        status: { type: "running" },
        content: [{ type: "text", text: streamText, status: { type: "running" } }],
      },
    ],
    isRunning: true,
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

describe("code-mode streaming gate", () => {
  it("layer 1: plain MarkdownText with an incomplete spec fence", async () => {
    const { container } = await mount(OPEN_FENCE, true);
    await waitFor(() => classify(container) !== "nothing");
    const observed = classify(container);
    console.log("[gate][layer1]", observed);
    // PINNED: the renderer IS invoked for an incomplete fence on the plain
    // path - the surface marker is present (no incompleteness gate here).
    expect(observed).toBe("genui-surface");
  }, 60000);
});

describe("per-token isolation (parity plan Phase 1 item 4)", () => {
  it("streaming a sibling message does not remount a settled fence", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mounted.push({ root, container });
    const renderStream = async (streamText: string): Promise<void> => {
      await act(async () => {
        root.render(<Scene2 streamText={streamText} />);
      });
    };
    await renderStream("tok");

    // The settled fence mounts its surface; switch it to Raw (local view
    // state a remount would reset).
    expect(await waitFor(() => container.querySelector("[data-genui-surface]") !== null)).toBe(
      true,
    );
    const surface = container.querySelector("[data-genui-surface]");
    const rawButton = [...(surface?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent === "Raw",
    );
    expect(rawButton).toBeDefined();
    await act(async () => {
      rawButton?.click();
    });
    expect(await waitFor(() => container.querySelector("[data-genui-raw]") !== null)).toBe(true);
    const rawNode = container.querySelector("[data-genui-raw]");

    // Tokens arrive on the streaming sibling only.
    await renderStream("tok tok");
    await renderStream("tok tok tok");
    expect(await waitFor(() => (container.textContent ?? "").includes("tok tok tok"))).toBe(true);

    // The settled fence kept its Raw view AND its DOM node: no remount, no
    // re-render of the settled message driven by the sibling's tokens. (The
    // surface wrapper always renders - Raw lives inside it - so exactly one
    // surface, the settled fence's, is the right expectation.)
    expect(container.querySelector("[data-genui-raw]")).toBe(rawNode);
    expect(container.querySelectorAll("[data-genui-surface]")).toHaveLength(1);
  }, 60000);
});
