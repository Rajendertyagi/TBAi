/**
 * Overlay lifecycle under virtualized rows.
 *
 * A GenUI overlay (Dialog) lives in a portal on document.body, while its
 * trigger row can be unmounted by the virtualizer. The row is unmounted INSIDE
 * the same provider/runtime (the real virtualization shape), so the per-block
 * store keeps the same state key: an overlay whose state says open must
 * reopen, with the user's edits - not the spec seed - restored.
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
import { GenUIHostProvider } from "@web/features/genui/hostIdentity.ts";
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

/** The provider stays mounted; only the row subtree toggles. */
function Scene({ text, rowVisible }: { text: string; rowVisible: boolean }) {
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
      {/* One host id per provider instance: OUTSIDE the row toggle, so a row
          remount keeps the same state key (the product mounts it in ChatWindow). */}
      <GenUIHostProvider>
        {rowVisible ? (
          <ThreadPrimitive.Root>
            <ThreadPrimitive.Messages components={{ Message }} />
          </ThreadPrimitive.Root>
        ) : null}
      </GenUIHostProvider>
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

const DIALOG_SPEC = [
  "```spec",
  '{"op":"add","path":"/root","value":"main"}',
  '{"op":"add","path":"/elements/main","value":{"type":"Stack","props":{},"children":["dialog"]}}',
  '{"op":"add","path":"/elements/dialog","value":{"type":"Dialog","props":{"title":"Overlay title","description":"Overlay body","openPath":"/dialogOpen"},"children":["note"]}}',
  '{"op":"add","path":"/elements/note","value":{"type":"Input","props":{"label":"Note","name":"overlay-note","value":{"$bindState":"/note"}},"children":[]}}',
  '{"op":"add","path":"/state","value":{"dialogOpen":true,"note":"seed"}}',
  "```",
].join("\n");

const openDialog = (): HTMLElement | null =>
  document.body.querySelector<HTMLElement>('[role="dialog"]');
const noteInput = (): HTMLInputElement | null =>
  document.body.querySelector<HTMLInputElement>("input[name='overlay-note']");

function typeNote(value: string): void {
  const input = noteInput();
  if (!input) throw new Error("note input not rendered");
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("GenUI overlay lifecycle under virtualized rows", () => {
  it("unmounts the overlay with its row and restores edited state on a same-provider remount", async () => {
    const errors: unknown[][] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
    try {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      mounted.push({ root, container });
      const render = (rowVisible: boolean) =>
        act(() => {
          root.render(<Scene text={DIALOG_SPEC} rowVisible={rowVisible} />);
        });

      render(true);
      expect(await waitFor(() => openDialog() !== null)).toBe(true);
      expect(openDialog()?.textContent).toContain("Overlay title");
      expect(await waitFor(() => noteInput() !== null)).toBe(true);

      // The user edits the form inside the overlay.
      await act(async () => {
        typeNote("edited");
      });
      expect(noteInput()?.value).toBe("edited");

      // The virtualizer unmounts ONLY the row: the provider/runtime stays.
      render(false);
      // The portal went with the row: no orphaned overlay on body.
      expect(openDialog()).toBeNull();
      expect(errors).toEqual([]);

      // Scroll back: same host, same block identity -> same store.
      render(true);
      expect(await waitFor(() => openDialog() !== null)).toBe(true);
      // The EDITED value is restored, not the spec seed - the state key is
      // the same across the remount.
      expect(await waitFor(() => noteInput()?.value === "edited")).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      console.error = originalError;
    }
  }, 180000);
});
