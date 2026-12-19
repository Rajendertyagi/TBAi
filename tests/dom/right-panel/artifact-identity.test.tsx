/**
 * DOM proof for the artifact identity contract (P4a-0).
 *
 * Through the real `MarkdownText` + assistant-ui runtime surface:
 *  - several fences in one text part get distinct, ordered part ids;
 *  - a second text part starts its own fence namespace (part index);
 *  - two messages never share a message id;
 *  - a re-render and a streaming append renumber deterministically;
 *  - outside the identity provider the code renderer exposes no part id,
 *    so a renderer degrades to offering no artifact action.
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
import { Streamdown } from "streamdown";
import { MarkdownText } from "@web/components/assistant-ui/elements/markdown-text.tsx";
import { StreamdownCode } from "@web/components/assistant-ui/elements/streamdownCode.tsx";

/** One text part as the runtime receives it. */
interface ScenePart {
  text: string;
}

interface SceneMessage {
  id: string;
  /** Each entry becomes one text part of the message. */
  parts: ScenePart[];
}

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

function Scene({
  messages,
  status = "complete",
}: {
  messages: SceneMessage[];
  status?: "running" | "complete";
}) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: messages.map((message) => ({
      id: message.id,
      role: "assistant",
      status: status === "running" ? { type: "running" } : { type: "complete", reason: "stop" },
      content: message.parts.map((part) => ({ type: "text", text: part.text })),
    })),
    isRunning: status === "running",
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

async function mount(
  node: React.ReactNode,
): Promise<Mounted & { render(next: React.ReactNode): Promise<void> }> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
  });
  const entry = {
    root,
    container,
    async render(next: React.ReactNode) {
      await act(async () => {
        root.render(next);
      });
    },
  };
  mounted.push(entry);
  return entry;
}

interface FenceIdentity {
  messageId: string | null;
  partId: string | null;
}

/** Every exposed fence identity, in DOM order. */
function fenceIdentities(container: HTMLElement): FenceIdentity[] {
  return [...container.querySelectorAll("[data-artifact-part-id]")].map((element) => ({
    messageId: element.getAttribute("data-artifact-message-id"),
    partId: element.getAttribute("data-artifact-part-id"),
  }));
}

const THREE_FENCES = [
  "Intro prose.",
  "",
  "```ts",
  "const a = 1;",
  "```",
  "",
  "```json",
  '{"b":2}',
  "```",
  "",
  "```html",
  "<p>c</p>",
  "```",
].join("\n");

describe("artifact identity through the markdown surface", () => {
  it("numbers three fences in one part 0,1,2 and keeps them across a re-render", async () => {
    const scene = <Scene messages={[{ id: "msg-a", parts: [{ text: THREE_FENCES }] }]} />;
    const entry = await mount(scene);

    expect(await waitFor(() => fenceIdentities(entry.container).length === 3)).toBe(true);
    const first = fenceIdentities(entry.container);
    expect(first).toEqual([
      { messageId: "msg-a", partId: "0:0" },
      { messageId: "msg-a", partId: "0:1" },
      { messageId: "msg-a", partId: "0:2" },
    ]);

    // A real second render pass (status change) must not shift any ordinal.
    await entry.render(
      <Scene messages={[{ id: "msg-a", parts: [{ text: THREE_FENCES }] }]} status="running" />,
    );
    expect(await waitFor(() => fenceIdentities(entry.container).length === 3)).toBe(true);
    expect(fenceIdentities(entry.container)).toEqual(first);
  }, 60000);

  it("renumbers deterministically when a fence is appended while streaming", async () => {
    const twoFences = "```ts\nconst a = 1;\n```\n\n```json\n{}\n```";
    const entry = await mount(
      <Scene messages={[{ id: "msg-a", parts: [{ text: twoFences }] }]} status="running" />,
    );
    expect(await waitFor(() => fenceIdentities(entry.container).length === 2)).toBe(true);
    expect(fenceIdentities(entry.container).map((entry) => entry.partId)).toEqual(["0:0", "0:1"]);

    const threeFences = `${twoFences}\n\n\`\`\`html\n<p>c</p>\n\`\`\``;
    await entry.render(
      <Scene messages={[{ id: "msg-a", parts: [{ text: threeFences }] }]} status="running" />,
    );
    expect(await waitFor(() => fenceIdentities(entry.container).length === 3)).toBe(true);
    expect(fenceIdentities(entry.container).map((entry) => entry.partId)).toEqual([
      "0:0",
      "0:1",
      "0:2",
    ]);
  }, 60000);

  it("starts a second text part at its own part index", async () => {
    const entry = await mount(
      <Scene
        messages={[
          {
            id: "msg-a",
            parts: [{ text: "No fence here." }, { text: "```ts\nconst a = 1;\n```" }],
          },
        ]}
      />,
    );
    expect(await waitFor(() => fenceIdentities(entry.container).length === 1)).toBe(true);
    expect(fenceIdentities(entry.container)).toEqual([{ messageId: "msg-a", partId: "1:0" }]);
  }, 60000);

  it("keeps two messages apart by message id", async () => {
    const entry = await mount(
      <Scene
        messages={[
          { id: "msg-a", parts: [{ text: "```ts\nconst a = 1;\n```" }] },
          { id: "msg-b", parts: [{ text: "```ts\nconst b = 2;\n```" }] },
        ]}
      />,
    );
    expect(await waitFor(() => fenceIdentities(entry.container).length === 2)).toBe(true);
    const identities = fenceIdentities(entry.container);
    // Each message restarts its fence ledger; the message id is what differs.
    expect(identities.map((entry) => entry.partId)).toEqual(["0:0", "0:0"]);
    expect(new Set(identities.map((entry) => entry.messageId))).toEqual(
      new Set(["msg-a", "msg-b"]),
    );
  }, 60000);

  it("exposes identity for a renderer-owned non-mermaid fence (diff)", async () => {
    const diffFence = [
      "```diff",
      "--- a/example.ts",
      "+++ b/example.ts",
      "@@ -1 +1 @@",
      "-const value = 1;",
      "+const value = 2;",
      "```",
    ].join("\n");
    const entry = await mount(<Scene messages={[{ id: "msg-a", parts: [{ text: diffFence }] }]} />);
    expect(await waitFor(() => fenceIdentities(entry.container).length === 1)).toBe(true);
    expect(fenceIdentities(entry.container)).toEqual([{ messageId: "msg-a", partId: "0:0" }]);
    // The attrs sit on the dispatcher's wrapper, so the renderer's own output
    // (which does not apply them itself) is still a descendant of a fence with
    // a usable artifact identity.
    const diff = entry.container.querySelector(
      '[data-slot="code-diff-list"], [data-slot="code-diff-empty"]',
    );
    expect(diff).not.toBeNull();
    expect(diff!.closest("[data-artifact-part-id]")).not.toBeNull();
  }, 60000);

  it("exposes no part id outside the identity provider", async () => {
    const entry = await mount(
      <Streamdown components={{ code: StreamdownCode }}>{"```ts\nconst a = 1;\n```"}</Streamdown>,
    );
    // The code pipeline still renders...
    expect(
      await waitFor(() => entry.container.querySelector('[data-streamdown="code-block"]') !== null),
    ).toBe(true);
    // ...but there is no fence identity to offer an artifact action with.
    expect(fenceIdentities(entry.container)).toEqual([]);
  }, 60000);
});
