/**
 * Thread-level subscription scope.
 *
 * `AssistantPart` used to subscribe to `thread.isRunning`/`thread.extras` for
 * every mounted part, only to decide whether the synthetic indicator part
 * shows. Those subscriptions now live in the indicator's own gate
 * (`ThreadThinkingIndicator`), so ordinary text/tool parts must not re-render
 * when thread-level state changes.
 *
 * The counters are the proof: the text and tool stand-ins below are plain
 * (un-memoized) components, so any re-render of their parent part is counted.
 * On the old code both counts grew on each thread-state change (measured:
 * +1 each per change); with the fix they do not.
 *
 * The indicator gate is asserted separately: the virtualized row selector
 * never emits the synthetic indicator part, so there is no `ChatRow`
 * composition in which to observe it.
 */
import { afterEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";

let textPartRenders = 0;
let toolPartRenders = 0;

// ── unrelated heavy children, so this suite stays about subscription scope ───
mock.module("@web/components/ScrollPill.tsx", () => ({ ScrollPill: () => null }));
mock.module("@web/features/chat/history/DirectViewportBridge.tsx", () => ({
  DirectViewportBridge: () => null,
}));
mock.module("@web/components/assistant-ui/elements/thread-boot-skeleton.tsx", () => ({
  ThreadBootSkeleton: () => null,
}));
mock.module("@web/components/Composer.tsx", () => ({ Composer: () => null }));
mock.module("@web/features/chat/components/WelcomeScreen.tsx", () => ({
  WelcomeScreen: () => null,
}));
mock.module("@web/features/chat/components/WelcomeScopePicker.tsx", () => ({
  WelcomeScopePicker: () => null,
}));
mock.module("@web/features/opencode/v2RuntimeExtras.ts", () => ({
  useOptionalV2RuntimeExtras: () => null,
}));

// ── the counted parts: plain components, so a parent re-render shows up ─────
mock.module("@web/components/assistant-ui/elements/markdown-text", () => ({
  MarkdownText: () => {
    textPartRenders += 1;
    return <div data-testid="counted-text" />;
  },
}));
mock.module("@web/components/assistant-ui/elements/tool-fallback", () => ({
  ToolFallback: () => {
    toolPartRenders += 1;
    return <div data-testid="counted-tool" />;
  },
}));

// ── the real composition, imported AFTER the mocks are registered ────────────
const { ChatRow, ThreadThinkingIndicator } = await import("@web/components/ChatWindow.tsx");
const { selectTranscriptRows } = await import("@web/components/VirtualizedTranscript.tsx");

/** A settled answer with a text and a tool part. */
const SETTLED_MESSAGE: ThreadMessageLike = {
  id: "assistant_scope",
  role: "assistant",
  status: { type: "complete", reason: "stop" },
  content: [
    { type: "text", text: "settled", status: { type: "complete" } },
    { type: "tool-call", toolCallId: "call_1", toolName: "shell", args: {}, argsText: "{}" },
  ],
};

/**
 * A trailing user turn keeps the assistant message from being the LAST one, so
 * toggling `isRunning` does not rewrite its status or its turn-end row - the
 * row list stays identical and a part re-render can only come from the
 * subscription under test.
 */
const TRAILING_USER: ThreadMessageLike = {
  id: "user_after",
  role: "user",
  content: [{ type: "text", text: "next" }],
};

const ACTIVE_EXTRAS = {
  kind: "tbai-opencode-v2",
  projection: { hasActiveSessionWork: true },
};
const INACTIVE_EXTRAS = {
  kind: "tbai-opencode-v2",
  projection: { hasActiveSessionWork: false },
};

/**
 * Module-scope row renderer: `ThreadPrimitive.Row` is memoized on the row and
 * this function, so a re-render of the list does not re-render every row.
 */
const renderRow: NonNullable<React.ComponentProps<typeof ThreadPrimitive.Row>["children"]> = (
  info,
) => <ChatRow info={info} mode="chat" />;

function Rows() {
  const rows = useAuiState(selectTranscriptRows);
  return (
    <>
      {rows.map((row) => (
        <div key={row.key} data-row-key={row.key}>
          <ThreadPrimitive.Row row={row}>{renderRow}</ThreadPrimitive.Row>
        </div>
      ))}
    </>
  );
}

interface SceneProps {
  readonly isRunning: boolean;
  readonly extras: unknown;
}

function Scene({ isRunning, extras }: SceneProps) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [SETTLED_MESSAGE, TRAILING_USER],
    isRunning,
    extras,
    convertMessage: (message) => message,
    onNew: async () => {},
    onReload: async () => {},
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root>
        <Rows />
        <ThreadThinkingIndicator />
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}

interface Mounted {
  readonly root: Root;
  readonly container: HTMLElement;
}

const mounted: Mounted[] = [];

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

async function mount(props: SceneProps): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Scene {...props} />);
  });
  await settle();
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

async function rerender(entry: Mounted, props: SceneProps): Promise<void> {
  await act(async () => {
    entry.root.render(<Scene {...props} />);
  });
  await settle();
}

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

const INDICATOR = '[data-slot="assistant-indicator"]';
const indicatorCount = (container: HTMLElement): number =>
  container.querySelectorAll(INDICATOR).length;

describe("thread-level subscriptions are scoped to the indicator", () => {
  it("does not re-render text or tool parts when thread state changes", async () => {
    const entry = await mount({ isRunning: true, extras: ACTIVE_EXTRAS });
    const textBefore = textPartRenders;
    const toolBefore = toolPartRenders;
    expect(textBefore).toBeGreaterThan(0);
    expect(toolBefore).toBeGreaterThan(0);

    // isRunning changes.
    await rerender(entry, { isRunning: false, extras: ACTIVE_EXTRAS });
    expect(textPartRenders).toBe(textBefore);
    expect(toolPartRenders).toBe(toolBefore);

    // extras change (OpenCode work ends) while isRunning flips back.
    await rerender(entry, { isRunning: true, extras: INACTIVE_EXTRAS });
    expect(textPartRenders).toBe(textBefore);
    expect(toolPartRenders).toBe(toolBefore);
  }, 30000);

  it("keeps the indicator gated on real thread work", async () => {
    const entry = await mount({ isRunning: true, extras: ACTIVE_EXTRAS });
    expect(indicatorCount(entry.container)).toBe(1);

    // OpenCode work is its own signal: extras decides it, not isRunning.
    await rerender(entry, { isRunning: true, extras: INACTIVE_EXTRAS });
    expect(indicatorCount(entry.container)).toBe(0);

    await rerender(entry, { isRunning: false, extras: undefined });
    expect(indicatorCount(entry.container)).toBe(0);

    // Direct fallback: no extras at all, the thread running decides it.
    await rerender(entry, { isRunning: true, extras: undefined });
    expect(indicatorCount(entry.container)).toBe(1);

    await rerender(entry, { isRunning: true, extras: ACTIVE_EXTRAS });
    expect(indicatorCount(entry.container)).toBe(1);
  }, 30000);

  it("pins the row-layout gap: rows render no indicator while the gate does", async () => {
    const entry = await mount({ isRunning: true, extras: ACTIVE_EXTRAS });

    // The gate (outside the rows) does render it...
    expect(indicatorCount(entry.container)).toBe(1);
    // ...but no ROW does: the row selector never emits the synthetic
    // indicator part. This is the recorded gap, not a passing feature.
    expect(
      entry.container.querySelectorAll('[data-row-key] [data-slot="assistant-indicator"]').length,
    ).toBe(0);
    // Companion: the rows really rendered part content, so the absence above
    // cannot pass because AssistantPart stopped being used at all.
    expect(entry.container.querySelector('[data-testid="counted-text"]')).not.toBeNull();
    expect(entry.container.querySelector('[data-testid="counted-tool"]')).not.toBeNull();
  }, 30000);
});
