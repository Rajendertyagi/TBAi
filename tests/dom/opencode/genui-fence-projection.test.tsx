/**
 * Phase 6: a spec fence in an OpenCode assistant message renders GenUI.
 *
 * The OpenCode v2 assistant content union is text | reasoning | tool - there is
 * no structured GenUI payload - so the supported path is the ordinary Markdown
 * fence through the shared MarkdownText surface. This drives the REAL
 * projection and then the real text renderer; no OpenCode runtime file changes.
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
import { createInitialV2ThreadState } from "@web/features/opencode/v2Events.ts";
import { projectV2RepositoryItems } from "@web/features/opencode/v2MessageProjection.ts";
import { MarkdownText } from "@web/components/assistant-ui/elements/markdown-text.tsx";

const SPEC_TEXT = [
  "```spec",
  '{"op":"add","path":"/root","value":"main"}',
  '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{"title":"From OpenCode"},"children":["text"]}}',
  '{"op":"add","path":"/elements/text","value":{"type":"Text","props":{"text":"projected body"},"children":[]}}',
  "```",
].join("\n");

/** One OpenCode assistant message whose text part contains the fence. */
function projectedMessages(text: string = SPEC_TEXT): ThreadMessageLike[] {
  const state = {
    ...createInitialV2ThreadState("ses_genui_phase6"),
    messages: {
      msg_assistant_genui: {
        id: "msg_assistant_genui",
        parentId: "msg_user_1",
        role: "assistant" as const,
        createdAt: 10,
        parts: [
          {
            kind: "text" as const,
            id: "text:msg_assistant_genui:0",
            order: 0,
            value: text,
            status: "complete" as const,
          },
        ],
        source: null,
      },
    },
    messageOrder: ["msg_assistant_genui"],
  };
  return projectV2RepositoryItems(state as never).map((item) => item.message);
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

function Scene({ messages }: { messages: ThreadMessageLike[] }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages,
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

describe("OpenCode GenUI fence (Phase 6)", () => {
  it("keeps the fence verbatim through the real projection", () => {
    const messages = projectedMessages();
    const text = messages
      .flatMap((message) =>
        typeof message.content === "string"
          ? [message.content]
          : message.content.filter((part) => part.type === "text").map((part) => part.text),
      )
      .join("");
    expect(text).toContain("```spec");
    expect(text).toContain("/elements/main");
  }, 30000);

  it("renders the projected fence as generated UI through MarkdownText", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mounted.push({ root, container });
    await act(async () => {
      root.render(<Scene messages={projectedMessages()} />);
    });

    expect(await waitFor(() => container.querySelector("[data-genui-surface]") !== null)).toBe(
      true,
    );
    expect(await waitFor(() => (container.textContent ?? "").includes("projected body"))).toBe(
      true,
    );
    expect(container.textContent).toContain("From OpenCode");
  }, 180000);
});

it("projection vs direct streaming fence", async () => {
  const open = [
    "```spec",
    '{"op":"add","path":"/root","value":"main"}',
    '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{"title":"Streamed"},"children":[]}}',
  ].join("\n");
  const classify = (element: HTMLElement): string => {
    if (element.querySelector("[data-genui-surface]") !== null) return "genui-surface";
    if (element.querySelector('[data-streamdown="code-block"]') !== null) return "streamdown-code";
    return (element.textContent ?? "").trim() === "" ? "nothing" : "plain-text";
  };
  const render = async (messages: ThreadMessageLike[]): Promise<string> => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<Scene messages={messages} />);
    });
    mounted.push({ root, container });
    await waitFor(() => classify(container) !== "nothing");
    return classify(container);
  };

  // Layer 1 control: the same text with no projection.
  const direct = await render([
    {
      id: "control",
      role: "assistant",
      status: { type: "complete", reason: "stop" },
      content: [{ type: "text", text: open }],
    },
  ]);
  // Layer 2: the real v2 projection of the same unclosed fence.
  const projected = await render(projectedMessages(open));
  // Running variant: message and text part status running.
  const running = projectedMessages(open).map((message) => ({
    ...message,
    status: { type: "running" as const },
    content: Array.isArray(message.content)
      ? message.content.map((part) =>
          part.type === "text" ? { ...part, status: { type: "running" as const } } : part,
        )
      : message.content,
  }));
  const runningClass = await render(running);
  console.log(
    "[gate][direct]",
    direct,
    "[gate][projection]",
    projected,
    "[gate][running]",
    runningClass,
  );
  expect(direct).toBe("genui-surface");
  expect(projected).toBe("genui-surface");
  // The running path renders too: the earlier emptiness was the harness, not
  // a mid-stream gap in the projection.
  expect(runningClass).toBe("genui-surface");
}, 180000);
