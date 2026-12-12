/**
 * Phase 6 streaming-behavior proofs through the production surfaces:
 *  - settled replies never grow remend artifacts (repair disabled on
 *    complete status; incomplete constructs render literally);
 *  - stable-prefix DOM identity: settled blocks keep node identity,
 *    `<details open>` and scrollTop survive append + settlement;
 *  - caret suppression inside an incomplete fence at the tail (with a
 *    plain-streaming control proving the caret marker is detectable);
 *  - gesture escape cancels in-flight virtualizer scrolls
 *    (`cancelScroll` on wheel-up / touchmove), downward wheel does not.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { MarkdownText } from "@web/components/assistant-ui/elements/markdown-text.tsx";
import {
  VirtualizedTranscript,
  useTranscriptVirtualizer,
} from "@web/components/VirtualizedTranscript.tsx";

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
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  }
  return predicate();
}

async function mount(node: React.ReactNode): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
  });
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

function Scene({ text, running = false }: { text: string; running?: boolean }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_streaming",
        role: "assistant",
        status: running ? { type: "running" } : { type: "complete", reason: "stop" },
        content: [
          running
            ? { type: "text", text, status: { type: "running" as const } }
            : { type: "text", text },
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

describe("settled remend artifacts", () => {
  it("renders incomplete constructs literally on complete status (no stray closers)", async () => {
    const { container } = await mount(<Scene text={"**bold\n\n[link](https://example.com"} />);
    expect(await waitFor(() => (container.textContent ?? "").includes("bold"))).toBe(true);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    // No repair artifacts: no synthesized closers, no incomplete-link href.
    expect(container.textContent).toContain("**bold");
    expect(container.querySelector("strong")).toBeNull();
    const hrefs = Array.from(container.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect(hrefs.some((h) => (h ?? "").includes("incomplete"))).toBe(false);
    expect(container.textContent).not.toContain("streamdown:incomplete");
  }, 30000);
});

describe("stable-prefix DOM identity", () => {
  it("keeps settled block nodes identical across append + settlement", async () => {
    let setText: (text: string) => void = () => {};
    let setRunning: (running: boolean) => void = () => {};
    function StatefulScene() {
      const [text, setTextState] = useState(
        "First settled paragraph.\n\n<details open><summary>More</summary>Hidden body</details>\n\nSecond block here.",
      );
      const [running, setRunningState] = useState(true);
      setText = setTextState;
      setRunning = setRunningState;
      return <Scene text={text} running={running} />;
    }

    const { container } = await mount(
      <div data-testid="stable-scroller" style={{ height: "120px", overflowY: "auto" }}>
        <StatefulScene />
      </div>,
    );
    expect(await waitFor(() => (container.textContent ?? "").includes("First settled"))).toBe(true);

    const firstPara = Array.from(container.querySelectorAll("p")).find((p) =>
      (p.textContent ?? "").includes("First settled"),
    );
    expect(firstPara).toBeDefined();
    const firstChild = firstPara!.firstChild;
    expect(firstChild).not.toBeNull();

    // Real scrollable ancestor (the test's own scroller, not thread-root
    // chrome): position must survive append + settlement.
    const scroller = container.querySelector<HTMLElement>('[data-testid="stable-scroller"]');
    expect(scroller).not.toBeNull();
    scroller!.scrollTop = 42;

    // Selection anchored in the settled block survives the append.
    const selection = document.getSelection();
    const range = document.createRange();
    range.selectNodeContents(firstPara!);
    selection?.removeAllRanges();
    selection?.addRange(range);

    const details = container.querySelector("details");
    expect(details).not.toBeNull();
    expect(details!.hasAttribute("open")).toBe(true);

    await act(async () => {
      setText(
        "First settled paragraph.\n\n<details open><summary>More</summary>Hidden body</details>\n\nSecond block here.\n\nAppended tail block.",
      );
    });
    expect(await waitFor(() => (container.textContent ?? "").includes("Appended tail"))).toBe(true);

    // While still streaming, the settled block AND its child are untouched.
    const firstParaStreaming = Array.from(container.querySelectorAll("p")).find((p) =>
      (p.textContent ?? "").includes("First settled"),
    );
    expect(firstParaStreaming).toBe(firstPara);
    expect(firstParaStreaming!.firstChild).toBe(firstChild);

    await act(async () => {
      setRunning(false);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    const firstParaAfter = Array.from(container.querySelectorAll("p")).find((p) =>
      (p.textContent ?? "").includes("First settled"),
    );
    // Block element identity survives settlement...
    expect(firstParaAfter).toBe(firstPara);
    // ...but its animated child span is replaced once at settlement
    // (animatePlugin presence flip): the measured settle repaint.
    expect(firstParaAfter!.firstChild).not.toBe(firstChild);
    expect(firstParaAfter!.textContent).toContain("First settled");
    expect(scroller!.scrollTop).toBe(42);
    // Selection anchored in the settled block is still connected, and the
    // open <details> stayed open across append + settlement.
    expect(selection?.anchorNode).not.toBeNull();
    expect(firstPara!.contains(selection!.anchorNode)).toBe(true);
    const detailsAfter = container.querySelector("details");
    expect(detailsAfter).toBe(details);
    expect(detailsAfter!.hasAttribute("open")).toBe(true);
  }, 30000);
});

function caretElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>("*")).filter(
    (el) =>
      el.textContent === "▋" ||
      (el.getAttribute("style") ?? "").includes("--streamdown-caret") ||
      el.hasAttribute("data-streamdown-caret"),
  );
}

describe("caret suppression in incomplete fences", () => {
  // Caret mechanism (verified in DOM): the container carries
  // `[&>*:last-child:not([data-sd-caret-hidden])]:after:content-[var(--streamdown-caret)]`
  // utilities, so the caret is a ::after on the container's LAST CHILD —
  // suppressed iff that child carries `data-sd-caret-hidden`. The
  // container-level `--streamdown-caret` style alone proves nothing
  // (present whenever animating), so assertions target the marker.
  it("leaves the caret eligible on plain streaming text (control)", async () => {
    const { container } = await mount(<Scene text="Streaming plain words here." running />);
    expect(
      await waitFor(() => {
        const md = container.querySelector(".aui-md");
        const last = md?.lastElementChild;
        return last !== null && last !== undefined && !last.hasAttribute("data-sd-caret-hidden");
      }),
    ).toBe(true);
  }, 30000);

  it("suppresses the caret on an incomplete fence at the tail", async () => {
    const { container } = await mount(<Scene text={"Intro.\n\n```ts\nconst x = 1;"} running />);
    expect(await waitFor(() => container.querySelector("pre") !== null)).toBe(true);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    const pre = container.querySelector("pre");
    expect(pre).not.toBeNull();
    // Some ancestor of the fence carries the suppression marker, so the
    // ::after caret cannot land inside it.
    const hidden = Array.from(container.querySelectorAll("[data-sd-caret-hidden]")).find(
      (el) => pre !== null && el.contains(pre),
    );
    expect(hidden).not.toBeUndefined();
    const insidePre = caretElements(container).filter((el) => pre?.contains(el));
    expect(insidePre).toHaveLength(0);
  }, 30000);
});

describe("gesture escape cancels virtualizer scrolls", () => {
  it("calls cancelScroll on wheel-up and touchmove, not on wheel-down", async () => {
    let virtualizer: ReturnType<typeof useTranscriptVirtualizer> | null = null;
    function Probe() {
      virtualizer = useTranscriptVirtualizer();
      return null;
    }
    function GestureScene() {
      const runtime = useExternalStoreRuntime<ThreadMessageLike>({
        messages: [
          {
            id: "assistant_gesture",
            role: "assistant",
            status: { type: "complete", reason: "stop" },
            content: [{ type: "text", text: "hello" }],
          },
        ],
        isRunning: false,
        convertMessage: (message) => message,
        onNew: async () => {},
      });
      return (
        <AssistantRuntimeProvider runtime={runtime}>
          <ThreadPrimitive.Root>
            <VirtualizedTranscript renderRow={() => <div>row</div>} overlay={<Probe />} />
          </ThreadPrimitive.Root>
        </AssistantRuntimeProvider>
      );
    }

    const { container } = await mount(<GestureScene />);
    expect(virtualizer).not.toBeNull();
    const v = virtualizer!;
    let cancels = 0;
    const original = v.cancelScroll.bind(v);
    v.cancelScroll = () => {
      cancels += 1;
      original();
    };

    try {
      const scroller = container.querySelector('[data-testid="virtual-transcript-scroller"]');
      expect(scroller).not.toBeNull();

      await act(async () => {
        scroller!.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
      });
      expect(cancels).toBe(1);

      await act(async () => {
        scroller!.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, bubbles: true }));
      });
      expect(cancels).toBe(1);

      await act(async () => {
        scroller!.dispatchEvent(new Event("touchmove", { bubbles: true }));
      });
      expect(cancels).toBe(2);
    } finally {
      v.cancelScroll = original;
    }
  }, 30000);
});
