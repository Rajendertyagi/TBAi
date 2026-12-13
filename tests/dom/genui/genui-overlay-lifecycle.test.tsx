/**
 * Overlay lifecycle under virtualized rows.
 *
 * A GenUI overlay (Dialog) lives in a portal on document.body, while its
 * trigger row can be unmounted by the virtualizer. If the row unmounts while
 * the overlay is OPEN, the overlay must go with it (React unmounts the portal)
 * - never linger orphaned - and a remount must be able to open it again.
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
        id: "assistant_overlay",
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

async function mountText(text: string): Promise<{ root: Root; container: HTMLElement }> {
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

/** A Dialog whose open state is the spec state path, opened on mount. */
const DIALOG_SPEC = [
  "```spec",
  '{"op":"add","path":"/root","value":"main"}',
  '{"op":"add","path":"/elements/main","value":{"type":"Stack","props":{},"children":["dialog"]}}',
  '{"op":"add","path":"/elements/dialog","value":{"type":"Dialog","props":{"title":"Overlay title","description":"Overlay body","openPath":"/dialogOpen"},"children":[]}}',
  '{"op":"add","path":"/state","value":{"dialogOpen":true}}',
  "```",
].join("\n");

const openDialog = (): HTMLElement | null =>
  document.body.querySelector<HTMLElement>('[role="dialog"]');

describe("GenUI overlay lifecycle under virtualized rows", () => {
  it("removes an open overlay with its row and can open it again after remount", async () => {
    const entry = await mountText(DIALOG_SPEC);
    expect(await waitFor(() => openDialog() !== null)).toBe(true);
    expect(openDialog()?.textContent).toContain("Overlay title");

    // The virtualizer unmounts the row while the overlay is open.
    act(() => entry.root.unmount());
    mounted.splice(mounted.indexOf(entry), 1);
    entry.container.remove();
    // The portal went with the row: no orphaned overlay is left on body.
    expect(openDialog()).toBeNull();

    // A remount can open it again (state comes back from the block store).
    const remounted = await mountText(DIALOG_SPEC);
    expect(await waitFor(() => openDialog() !== null)).toBe(true);
    expect(openDialog()?.textContent).toContain("Overlay title");
    act(() => remounted.root.unmount());
    expect(openDialog()).toBeNull();
  }, 180000);
});
