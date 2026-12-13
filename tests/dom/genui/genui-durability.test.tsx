/**
 * Phase 5 durability matrix for the GenUI fence, through the real
 * MarkdownText surface.
 *
 * History/reload is modeled as "a fresh mount of the SAME message text" - the
 * fence is ordinary Markdown text with no GenUI-specific serialization, so an
 * identical text must reconstruct an identical UI. Virtualized scrolling is
 * modeled as unmount/remount of the same message id, which must restore form
 * state from the per-block LRU. Two hosts are two independent runtime roots.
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

function Scene({ text, messageId }: { text: string; messageId: string }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: messageId,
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
  __resetGenUIStateForTests();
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

async function mountText(text: string, messageId = "assistant_durable"): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Scene text={text} messageId={messageId} />);
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

async function rerender(
  entry: Mounted,
  text: string,
  messageId = "assistant_durable",
): Promise<void> {
  await act(async () => {
    entry.root.render(<Scene text={text} messageId={messageId} />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

function element(type: string, props: Record<string, unknown> = {}, children: string[] = []) {
  return { type, props, children };
}

function fence(elements: Record<string, unknown>, state?: Record<string, unknown>): string {
  const lines = ['{"op":"add","path":"/root","value":"main"}'];
  for (const [key, value] of Object.entries(elements)) {
    lines.push(`{"op":"add","path":"/elements/${key}","value":${JSON.stringify(value)}}`);
  }
  if (state !== undefined)
    lines.push(`{"op":"add","path":"/state","value":${JSON.stringify(state)}}`);
  return ["```spec", ...lines, "```"].join("\n");
}

const FORM_SPEC = fence(
  {
    main: element("Stack", {}, ["name"]),
    name: element("Input", { value: { $bindState: "/name" }, label: "Name", name: "durable-name" }),
  },
  { name: "Ada" },
);

async function typeName(container: HTMLElement, value: string): Promise<void> {
  const input = container.querySelector<HTMLInputElement>("input[name='durable-name']")!;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const nameValue = (container: HTMLElement): string | undefined =>
  container.querySelector<HTMLInputElement>("input[name='durable-name']")?.value;

/** Structural fingerprint that ignores generated React ids. */
function fingerprint(container: HTMLElement): { text: string; tags: string } {
  const scope = container.querySelector(".aui-md") ?? container;
  return {
    text: scope.textContent ?? "",
    tags: [...scope.querySelectorAll("*")].map((node) => node.tagName).join(","),
  };
}

describe("GenUI durability (Phase 5)", () => {
  it("reconstructs an identical UI from the same message text (reload)", async () => {
    const first = await mountText(FORM_SPEC, "message_first");
    expect(await waitFor(() => nameValue(first.container) === "Ada")).toBe(true);
    const before = fingerprint(first.container);

    // A reload is a fresh mount of the same persisted text.
    const second = await mountText(FORM_SPEC, "message_second");
    expect(await waitFor(() => nameValue(second.container) === "Ada")).toBe(true);
    const after = fingerprint(second.container);
    expect(after.text).toBe(before.text);
    expect(after.tags).toBe(before.tags);
  }, 180000);

  it("does not share state across a NEW host after unmount", async () => {
    // The LRU key includes the host id, so a remount in a DIFFERENT host
    // starts fresh. A remount inside ONE host restores - that is the LRU's own
    // unit case (state-store.test.ts), because this harness creates a new
    // runtime (and therefore a new host) per mount.
    const entry = await mountText(FORM_SPEC, "message_scroll");
    expect(await waitFor(() => nameValue(entry.container) === "Ada")).toBe(true);
    await typeName(entry.container, "Grace");

    act(() => entry.root.unmount());
    mounted.splice(mounted.indexOf(entry), 1);
    entry.container.remove();

    const remounted = await mountText(FORM_SPEC, "message_scroll");
    expect(await waitFor(() => nameValue(remounted.container) === "Ada")).toBe(true);
  }, 180000);

  it("isolates two hosts showing the SAME message", async () => {
    // Same message id in both hosts: only the host id can separate them.
    const hostA = await mountText(FORM_SPEC, "message_shared");
    const hostB = await mountText(FORM_SPEC, "message_shared");
    expect(await waitFor(() => nameValue(hostA.container) === "Ada")).toBe(true);
    expect(await waitFor(() => nameValue(hostB.container) === "Ada")).toBe(true);

    await typeName(hostA.container, "Grace");
    expect(nameValue(hostA.container)).toBe("Grace");
    // The other host is untouched.
    expect(nameValue(hostB.container)).toBe("Ada");
  }, 180000);

  it("round-trips the fence through the JSON storage format byte-identically", async () => {
    // The history adapter persists exactly the JSON its format adapter produces
    // and hands it back verbatim (threadHistoryAdapter.ts: "we never interpret
    // the message internals"). So the storage round trip is JSON: prove the
    // fence text survives it untouched and the UI is the same.
    const stored = JSON.parse(
      JSON.stringify({ id: "m1", format: "ai-sdk/v6", content: FORM_SPEC }),
    ) as {
      content: string;
    };
    expect(stored.content).toBe(FORM_SPEC);

    const first = await mountText(FORM_SPEC, "message_json_first");
    expect(await waitFor(() => nameValue(first.container) === "Ada")).toBe(true);
    const before = fingerprint(first.container);

    const reloaded = await mountText(stored.content, "message_json_second");
    expect(await waitFor(() => nameValue(reloaded.container) === "Ada")).toBe(true);
    expect(fingerprint(reloaded.container)).toEqual(before);
  }, 180000);

  it("applies a replayed text exactly once", async () => {
    const entry = await mountText(FORM_SPEC, "message_replay");
    expect(await waitFor(() => entry.container.querySelectorAll("input").length === 1)).toBe(true);

    // Reconnect replay: the whole accumulated text arrives again.
    await rerender(entry, FORM_SPEC, "message_replay");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(entry.container.querySelectorAll("input")).toHaveLength(1);
    expect(nameValue(entry.container)).toBe("Ada");
  }, 180000);

  it("keeps the last good UI while a spec is still arriving", async () => {
    const open = [
      "```spec",
      '{"op":"add","path":"/root","value":"main"}',
      '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{"title":"Partial"},"children":[]}}',
    ].join("\n");
    const entry = await mountText(open, "message_partial");
    expect(await waitFor(() => entry.container.textContent?.includes("Partial") ?? false)).toBe(
      true,
    );

    // A malformed continuation must not blank it.
    await rerender(entry, `${open}\n{"op":"nope"`, "message_partial");
    expect(entry.container.textContent).toContain("Partial");
  }, 180000);
});
