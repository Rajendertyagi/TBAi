/**
 * Multi-diagram regression proof for the mermaid renderer
 * (`streamdownMermaid.tsx`): one assistant message carrying THREE mermaid
 * fences must render every diagram — in-viewport, after scrolling into
 * view, and through the real MarkdownText/Streamdown path. Observed bug:
 * exactly one SVG rendered; the others stayed in the loading skeleton
 * (raw source) forever with no error/fallback element.
 *
 * The plugin loader is injected (`loadPlugin` seam) for the inner-renderer
 * cases — no real mermaid. The MarkdownText case fakes `@streamdown/mermaid`
 * (recording render sources); everything else is real.
 */
import { afterEach, describe, expect, it, mock } from "bun:test";
import { act, type FC } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { clearMermaidSvgCache, MermaidRendererInner } from "@web/components/assistant-ui/elements/streamdownMermaid.tsx";

const renders: string[] = [];

mock.module("@streamdown/mermaid", () => ({
  mermaid: {
    name: "mermaid",
    type: "diagram",
    language: "mermaid",
    getMermaid: () => ({
      initialize: () => {},
      render: async (_id: string, source: string) => {
        renders.push(source);
        return { svg: `<svg data-src="${source}"/>` };
      },
    }),
  },
}));

import { MarkdownText } from "@web/components/assistant-ui/elements/markdown-text.tsx";

const PlainPre: FC<Record<string, unknown>> = (props) => <pre {...props} />;
const PlainCode: FC<Record<string, unknown>> = (props) => <code {...props} />;

const SOURCES = [
  "mindmap\n  root((root))\n    A\n    B",
  "flowchart TD\n  A-->B\n  B-->C",
  "gantt\n  title Plan\n  section S\n  Task :a1, 2026-01-01, 1d",
] as const;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (cause: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Fake mermaid plugin: records render sources, hands out deferreds. */
function fakeMermaidPlugin() {
  const calls: string[] = [];
  const pending = new Map<string, Deferred<{ svg: string }>>();
  const plugin = {
    name: "mermaid" as const,
    type: "diagram" as const,
    language: "mermaid",
    getMermaid: () => ({
      initialize: () => {},
      render: (_id: string, source: string) => {
        calls.push(source);
        const d = deferred<{ svg: string }>();
        pending.set(source, d);
        return d.promise;
      },
    }),
  };
  return { plugin, calls, pending };
}

interface Mounted {
  readonly root: Root;
  readonly container: HTMLElement;
}

const mounted: Mounted[] = [];

afterEach(() => {
  // Module SVG cache shared across tests in this file (cleared like the others).
  clearMermaidSvgCache();
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

async function waitFor(predicate: () => boolean, budgetMs = 10000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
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

type LoadMermaidPlugin = NonNullable<
  React.ComponentProps<typeof MermaidRendererInner>["loadPlugin"]
>;

function diagramCount(container: HTMLElement): number {
  return container.querySelectorAll('[data-slot="mermaid-diagram"]').length;
}

function loadingCount(container: HTMLElement): number {
  return container.querySelectorAll('[data-testid="streamdown-mermaid-loading"]').length;
}

describe("mermaid multi-diagram message", () => {
  it("renders all three diagrams mounted together in-viewport (shared queue)", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin: LoadMermaidPlugin = async () => fake.plugin;
    const { container } = await mount(
      <>
        {SOURCES.map((code) => (
          <MermaidRendererInner
            key={code}
            code={code}
            components={{ Pre: PlainPre, Code: PlainCode }}
            isIncomplete={false}
            loadPlugin={loadPlugin}
            viewportNear={true}
          />
        ))}
      </>,
    );
    await flush();

    // Serialized queue: the engine sees the diagrams one at a time, in
    // mount order. Resolve each as it appears until all three are done.
    for (const source of SOURCES) {
      expect(await waitFor(() => fake.calls.includes(source))).toBe(true);
      fake.pending.get(source)?.resolve({ svg: `<svg data-src="${source}"/>` });
      await flush();
    }

    expect(await waitFor(() => diagramCount(container) === 3)).toBe(true);
    expect(loadingCount(container)).toBe(0);
    expect(container.querySelector(".aui-mermaid-error")).toBeNull();
  }, 30000);

  it("renders all three diagrams after scrolling into view (IO-driven)", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin: LoadMermaidPlugin = async () => fake.plugin;
    const originalIO = globalThis.IntersectionObserver;
    const callbacks: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
    class FakeIO {
      constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
        callbacks.push(cb);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.IntersectionObserver = FakeIO as unknown as typeof IntersectionObserver;
    try {
      const { container } = await mount(
        <>
          {SOURCES.map((code) => (
            <MermaidRendererInner
              key={code}
              code={code}
              components={{ Pre: PlainPre, Code: PlainCode }}
              isIncomplete={false}
              loadPlugin={loadPlugin}
            />
          ))}
        </>,
      );
      await flush();
      // Out of viewport: nothing enqueued, all three in the skeleton.
      expect(fake.calls).toEqual([]);
      expect(loadingCount(container)).toBe(3);
      expect(callbacks.length).toBeGreaterThanOrEqual(3);

      // Scrolled into view: every observer fires.
      await act(async () => {
        for (const cb of callbacks) cb([{ isIntersecting: true }]);
      });
      await flush();

      for (const source of SOURCES) {
        expect(await waitFor(() => fake.calls.includes(source))).toBe(true);
        fake.pending.get(source)?.resolve({ svg: `<svg data-src="${source}"/>` });
        await flush();
      }

      expect(await waitFor(() => diagramCount(container) === 3)).toBe(true);
      expect(loadingCount(container)).toBe(0);
    } finally {
      globalThis.IntersectionObserver = originalIO;
    }
  }, 30000);
});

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

function Scene({ text, running = false }: { text: string; running?: boolean }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: [
      {
        id: "assistant_mermaid_multi",
        role: "assistant",
        status: running ? { type: "running" } : { type: "complete", reason: "stop" },
        content: [{ type: "text", text }],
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

describe("mermaid multi-diagram streaming arrival", () => {
  it("renders every fence when fences complete one by one behind a busy queue", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin: LoadMermaidPlugin = async () => fake.plugin;
    const fence = (code: string, isIncomplete: boolean) => (
      <MermaidRendererInner
        code={code}
        components={{ Pre: PlainPre, Code: PlainCode }}
        isIncomplete={isIncomplete}
        loadPlugin={loadPlugin}
        viewportNear={true}
      />
    );
    const [mindmap, flowchart, gantt] = SOURCES;

    // Fence 1 streaming (incomplete): nothing enqueued.
    const { root, container } = await mount(<>{fence("mindmap\n  root((r))", true)}</>);
    await flush();
    expect(fake.calls).toEqual([]);

    // Fence 1 closes; fence 2 starts streaming. Fence 1 enqueues and its
    // (slow, real-engine-like) render stays in flight.
    await act(async () => {
      root.render(
        <>
          {fence(mindmap, false)}
          {fence("flowchart TD\n  A--", true)}
        </>,
      );
    });
    await flush();
    expect(fake.calls).toEqual([mindmap]);

    // Fence 2 closes; fence 3 starts. Fence 2 enqueues BEHIND fence 1.
    await act(async () => {
      root.render(
        <>
          {fence(mindmap, false)}
          {fence(flowchart, false)}
          {fence("gantt\n  title Plan", true)}
        </>,
      );
    });
    await flush();
    expect(fake.calls).toEqual([mindmap]);

    // Fence 3 closes. Still queued behind fence 1.
    await act(async () => {
      root.render(
        <>
          {fence(mindmap, false)}
          {fence(flowchart, false)}
          {fence(gantt, false)}
        </>,
      );
    });
    await flush();
    expect(fake.calls).toEqual([mindmap]);
    expect(diagramCount(container)).toBe(0);

    // Drain the queue in order; every diagram must land.
    fake.pending.get(mindmap)?.resolve({ svg: `<svg data-src="${mindmap}"/>` });
    await flush();
    expect(fake.calls).toEqual([mindmap, flowchart]);

    fake.pending.get(flowchart)?.resolve({ svg: `<svg data-src="${flowchart}"/>` });
    await flush();
    expect(fake.calls).toEqual([mindmap, flowchart, gantt]);

    fake.pending.get(gantt)?.resolve({ svg: `<svg data-src="${gantt}"/>` });
    await flush();
    expect(await waitFor(() => diagramCount(container) === 3)).toBe(true);
    expect(loadingCount(container)).toBe(0);
    expect(container.querySelector(".aui-mermaid-error")).toBeNull();
  }, 30000);

  it("renders the latest source when queued diagrams change source while waiting", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin: LoadMermaidPlugin = async () => fake.plugin;
    const fence = (code: string) => (
      <MermaidRendererInner
        code={code}
        components={{ Pre: PlainPre, Code: PlainCode }}
        isIncomplete={false}
        loadPlugin={loadPlugin}
        viewportNear={true}
      />
    );
    const [mindmap, flowchart, gantt] = SOURCES;
    const flowchartV2 = `${flowchart}\n  C-->D`;
    const ganttV2 = `${gantt}\n  More :a2, 2026-01-02, 1d`;

    const { root, container } = await mount(
      <>
        {fence(mindmap)}
        {fence(flowchart)}
        {fence(gantt)}
      </>,
    );
    await flush();
    expect(fake.calls).toEqual([mindmap]);

    // Sources 2 and 3 change while their renders are still queued.
    await act(async () => {
      root.render(
        <>
          {fence(mindmap)}
          {fence(flowchartV2)}
          {fence(ganttV2)}
        </>,
      );
    });
    await flush();
    expect(fake.calls).toEqual([mindmap]);

    fake.pending.get(mindmap)?.resolve({ svg: `<svg data-src="${mindmap}"/>` });
    await flush();
    // The superseded flowchart source must never reach the engine.
    expect(fake.calls).toEqual([mindmap, flowchartV2]);

    fake.pending.get(flowchartV2)?.resolve({ svg: `<svg data-src="${flowchartV2}"/>` });
    await flush();
    expect(fake.calls).toEqual([mindmap, flowchartV2, ganttV2]);

    fake.pending.get(ganttV2)?.resolve({ svg: `<svg data-src="${ganttV2}"/>` });
    await flush();
    expect(await waitFor(() => diagramCount(container) === 3)).toBe(true);
    expect(loadingCount(container)).toBe(0);
  }, 30000);
});

describe("mermaid multi-diagram message through MarkdownText", () => {
  it("renders every fence in one message (in-viewport IO)", async () => {
    const originalIO = globalThis.IntersectionObserver;
    class ImmediateIO {
      constructor(
        private readonly callback: (entries: Array<{ isIntersecting: boolean }>) => void,
      ) {}
      observe(): void {
        this.callback([{ isIntersecting: true }]);
      }
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.IntersectionObserver = ImmediateIO as unknown as typeof IntersectionObserver;
    renders.length = 0;
    const text = SOURCES.map((source) => `\`\`\`mermaid\n${source}\n\`\`\``).join("\n\n");
    try {
      const { container } = await mount(<Scene text={text} />);
      expect(await waitFor(() => diagramCount(container) === 3)).toBe(true);
      expect(loadingCount(container)).toBe(0);
      expect(renders).toHaveLength(3);
    } finally {
      globalThis.IntersectionObserver = originalIO;
    }
  }, 30000);

  it("renders every fence when the message streams in fence by fence", async () => {
    const originalIO = globalThis.IntersectionObserver;
    class ImmediateIO {
      constructor(
        private readonly callback: (entries: Array<{ isIntersecting: boolean }>) => void,
      ) {}
      observe(): void {
        this.callback([{ isIntersecting: true }]);
      }
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.IntersectionObserver = ImmediateIO as unknown as typeof IntersectionObserver;
    renders.length = 0;
    const [mindmap, flowchart, gantt] = SOURCES;
    const fence = (source: string) => `\`\`\`mermaid\n${source}\n\`\`\``;
    try {
      const { root, container } = await mount(
        <Scene text={"```mermaid\nmindmap\n  root((r))"} running />,
      );
      await flush();
      expect(renders).toEqual([]);

      await act(async () => {
        root.render(
          <Scene text={`${fence(mindmap)}\n\n\`\`\`mermaid\nflowchart TD\n  A--`} running />,
        );
      });
      await flush();

      await act(async () => {
        root.render(
          <Scene
            text={`${fence(mindmap)}\n\n${fence(flowchart)}\n\n\`\`\`mermaid\ngantt`}
            running
          />,
        );
      });
      await flush();

      await act(async () => {
        root.render(<Scene text={`${fence(mindmap)}\n\n${fence(flowchart)}\n\n${fence(gantt)}`} />);
      });
      expect(await waitFor(() => diagramCount(container) === 3)).toBe(true);
      expect(loadingCount(container)).toBe(0);
      expect(renders).toHaveLength(3);
    } finally {
      globalThis.IntersectionObserver = originalIO;
    }
  }, 30000);
});

describe("mermaid near-viewport observer root", () => {
  interface CapturedObserver {
    readonly options: { root?: unknown; rootMargin?: string };
  }

  function capturingIO(captured: CapturedObserver[]) {
    return class CapturingIO {
      constructor(
        _callback: (entries: Array<{ isIntersecting: boolean }>) => void,
        options: { root?: unknown; rootMargin?: string },
      ) {
        captured.push({ options });
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
  }

  it("roots every diagram observer at the scroll container, not the viewport", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin: LoadMermaidPlugin = async () => fake.plugin;
    const originalIO = globalThis.IntersectionObserver;
    const captured: CapturedObserver[] = [];
    globalThis.IntersectionObserver = capturingIO(
      captured,
    ) as unknown as typeof IntersectionObserver;
    try {
      const { container } = await mount(
        <div data-testid="scroller" style={{ overflowY: "auto" }}>
          {SOURCES.map((code) => (
            <MermaidRendererInner
              key={code}
              code={code}
              components={{ Pre: PlainPre, Code: PlainCode }}
              isIncomplete={false}
              loadPlugin={loadPlugin}
            />
          ))}
        </div>,
      );
      await flush();
      const scroller = container.querySelector('[data-testid="scroller"]');
      expect(scroller).not.toBeNull();
      expect(captured.length).toBeGreaterThanOrEqual(3);
      for (const entry of captured) {
        // Rooted at the scroller: rootMargin then applies inside the
        // transcript, where ancestor clipping would otherwise empty the
        // intersection for diagrams scrolled out of the visible box.
        expect(entry.options.root).toBe(scroller);
        expect(entry.options.rootMargin).toBe("600px");
      }
      // Nothing rendered yet: no observer fired.
      expect(fake.calls).toEqual([]);
    } finally {
      globalThis.IntersectionObserver = originalIO;
    }
  }, 30000);

  it("falls back to the viewport root when there is no scroll ancestor", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin: LoadMermaidPlugin = async () => fake.plugin;
    const originalIO = globalThis.IntersectionObserver;
    const captured: CapturedObserver[] = [];
    globalThis.IntersectionObserver = capturingIO(
      captured,
    ) as unknown as typeof IntersectionObserver;
    try {
      await mount(
        <MermaidRendererInner
          code={SOURCES[0]!}
          components={{ Pre: PlainPre, Code: PlainCode }}
          isIncomplete={false}
          loadPlugin={loadPlugin}
        />,
      );
      await flush();
      expect(captured.length).toBeGreaterThanOrEqual(1);
      for (const entry of captured) {
        expect(entry.options.root).toBeNull();
        expect(entry.options.rootMargin).toBe("600px");
      }
    } finally {
      globalThis.IntersectionObserver = originalIO;
    }
  }, 30000);
});
