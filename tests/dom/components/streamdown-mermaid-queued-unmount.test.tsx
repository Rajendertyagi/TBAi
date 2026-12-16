/**
 * Regression: a queued mermaid render whose owner unmounted must be SKIPPED.
 *
 * Renders are serialized on one shared queue. A virtualized transcript can
 * unmount a diagram while its render still waits in that queue; without the
 * guard the engine call ran anyway - its result was dropped, but the (slow)
 * render held the queue and left every later diagram pending indefinitely
 * (observed in the real app: one SVG, the rest stuck in the loading state).
 */
import { afterEach, describe, expect, it } from "bun:test";
import { act, type FC } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  clearMermaidSvgCache,
  MermaidRendererInner,
  scrollAncestorOf,
} from "@web/components/assistant-ui/elements/streamdownMermaid.tsx";

const PlainPre: FC<Record<string, unknown>> = (props) => <pre {...props} />;
const PlainCode: FC<Record<string, unknown>> = (props) => <code {...props} />;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** The fake of the running test, drained by afterEach (queue is global). */
let currentFake: ReturnType<typeof fakeMermaidPlugin> | null = null;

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
  const fake = { plugin, calls, pending };
  currentFake = fake;
  return fake;
}

/** Polls a predicate while flushing microtasks and effects. */
async function waitFor(predicate: () => boolean, budgetMs = 10000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await flush();
  }
  return predicate();
}

const SOURCES = [
  "mindmap\n  root((root))\n    A\n    B",
  "flowchart TD\n  A-->B\n  B-->C",
  "gantt\n  title Plan\n  section S\n  Task :a1, 2026-01-01, 1d",
] as const;

interface Mounted {
  readonly root: Root;
  readonly container: HTMLElement;
}

const mounted: Mounted[] = [];

afterEach(async () => {
  // The SVG cache and the render queue are module state that outlives a
  // test: unmount first (queued tasks then skip at the alive guard), settle
  // whatever is in flight, and drop the cache.
  clearMermaidSvgCache();
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  if (currentFake !== null) {
    // Settling one task can start the next, which creates a NEW deferred:
    // loop until the queue is quiescent.
    for (let round = 0; round < 10 && currentFake.pending.size > 0; round += 1) {
      for (const [source, pending] of currentFake.pending) {
        pending.resolve({ svg: `<svg data-src="${source}"/>` });
      }
      currentFake.pending.clear();
      await flush();
    }
    currentFake = null;
  }
});

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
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

describe("mermaid queued render after unmount", () => {
  it("skips queued renders of diagrams that unmounted before their turn", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin = async () => fake.plugin;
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
    const { root } = await mount(
      <>
        {fence(mindmap)}
        {fence(flowchart)}
        {fence(gantt)}
      </>,
    );
    await flush();
    // The first render is in flight; the other two wait in the queue.
    expect(fake.calls).toEqual([mindmap]);

    // A virtualized transcript unmounts the waiting diagrams (the root now
    // holds only the first fence, so the other two reconcile away).
    await act(async () => {
      root.render(fence(mindmap));
    });
    fake.pending.get(mindmap)?.resolve({ svg: `<svg data-src="${mindmap}"/>` });
    await flush();

    // Their results would be dropped anyway - the engine must not run them
    // (each real render would otherwise hold the shared queue for seconds).
    expect(fake.calls).toEqual([mindmap]);
  }, 30000);

  it("skips a queued render when its owner unmounts during the plugin load", async () => {
    const fake = fakeMermaidPlugin();
    const pluginLoad = deferred<typeof fake.plugin>();
    const loadPlugin = () => pluginLoad.promise;
    const fence = (code: string) => (
      <MermaidRendererInner
        code={code}
        components={{ Pre: PlainPre, Code: PlainCode }}
        isIncomplete={false}
        loadPlugin={loadPlugin}
        viewportNear={true}
      />
    );
    const [first, second] = SOURCES;
    const { root } = await mount(
      <>
        {fence(first)}
        {fence(second)}
      </>,
    );
    await flush();
    // The first task is awaiting the plugin; the second waits in the queue.
    expect(fake.calls).toEqual([]);
    await act(async () => {
      root.render(fence(first));
    });
    await act(async () => {
      pluginLoad.resolve(fake.plugin);
    });
    await flush();
    // Only the first diagram reached the engine - the unmounted one was
    // skipped at the guard after the plugin await.
    expect(fake.calls).toEqual([first]);
  }, 30000);

  it("invalidates a queued render when the theme changes", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin = async () => fake.plugin;
    const fence = (code: string) => (
      <MermaidRendererInner
        code={code}
        components={{ Pre: PlainPre, Code: PlainCode }}
        isIncomplete={false}
        loadPlugin={loadPlugin}
        viewportNear={true}
      />
    );
    const [source] = SOURCES;
    await mount(fence(source));
    await flush();
    expect(fake.calls).toEqual([source]);
    // Theme flips while the render is in flight: the old task is invalidated
    // (alive=false) and a new one is enqueued with the new config.
    await act(async () => {
      document.documentElement.classList.add("dark");
    });
    fake.pending.get(source)?.resolve({ svg: `<svg data-src="${source}"/>` });
    await flush();
    // The stale task was skipped; the re-enqueued one rendered once more.
    expect(fake.calls).toEqual([source, source]);
    fake.pending.get(source)?.resolve({ svg: `<svg data-src="${source}-dark"/>` });
    await flush();
    await act(async () => {
      document.documentElement.classList.remove("dark");
    });
  }, 30000);

  it("renders the next queued diagram after an in-flight unmount settles", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin = async () => fake.plugin;
    const fence = (code: string) => (
      <MermaidRendererInner
        code={code}
        components={{ Pre: PlainPre, Code: PlainCode }}
        isIncomplete={false}
        loadPlugin={loadPlugin}
        viewportNear={true}
      />
    );
    const [first, second, third] = SOURCES;
    const { root, container } = await mount(
      <>
        {fence(first)}
        {fence(second)}
        {fence(third)}
      </>,
    );
    await flush();
    expect(fake.calls).toEqual([first]);
    // The first diagram unmounts WHILE its render is in flight: the engine
    // call cannot be aborted (documented residual), but the queue must move.
    await act(async () => {
      root.render(
        <>
          {fence(second)}
          {fence(third)}
        </>,
      );
    });
    fake.pending.get(first)?.resolve({ svg: `<svg data-src="${first}"/>` });
    await flush();
    expect(fake.calls).toEqual([first, second]);
    fake.pending.get(second)?.resolve({ svg: `<svg data-src="${second}"/>` });
    await flush();
    expect(await waitFor(() => container.querySelectorAll("svg").length >= 1)).toBe(true);
  }, 30000);

  it("times out a hung render into the error state and unblocks the queue", async () => {
    const calls: string[] = [];
    const plugin = {
      name: "mermaid" as const,
      type: "diagram" as const,
      language: "mermaid",
      getMermaid: () => ({
        initialize: () => {},
        render: (_id: string, source: string) => {
          calls.push(source);
          // The first diagram hangs forever; later ones resolve at once.
          if (calls.length === 1) return new Promise<{ svg: string }>(() => {});
          return Promise.resolve({ svg: `<svg data-src="${source}"/>` });
        },
      }),
    };
    const loadPlugin = async () => plugin;
    const fence = (code: string) => (
      <MermaidRendererInner
        code={code}
        components={{ Pre: PlainPre, Code: PlainCode }}
        isIncomplete={false}
        loadPlugin={loadPlugin}
        viewportNear={true}
        renderTimeoutMs={50}
      />
    );
    const [first, second] = SOURCES;
    const { container } = await mount(
      <>
        {fence(first)}
        {fence(second)}
      </>,
    );
    // The hung render times out into the error + Retry state...
    expect(
      await waitFor(() => container.querySelector('[data-slot="mermaid-fallback"]') !== null),
    ).toBe(true);
    expect(container.textContent).toContain("Diagram render timed out");
    expect(container.textContent).toContain("Retry");
    // ...and the next queued diagram still renders.
    expect(await waitFor(() => container.querySelector("svg") !== null)).toBe(true);
    expect(calls).toEqual([first, second]);
  }, 30000);

  it("paints a remounted diagram from the SVG cache without re-rendering", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin = async () => fake.plugin;
    const fence = (code: string) => (
      <MermaidRendererInner
        code={code}
        components={{ Pre: PlainPre, Code: PlainCode }}
        isIncomplete={false}
        loadPlugin={loadPlugin}
        viewportNear={true}
      />
    );
    const [source] = SOURCES;
    const first = await mount(fence(source));
    await flush();
    fake.pending.get(source)?.resolve({ svg: `<svg data-src="${source}"/>` });
    await flush();
    expect(first.container.querySelector("svg")).not.toBeNull();

    // Scroll away and back: the same theme + source is a cache hit.
    await act(async () => {
      first.root.unmount();
    });
    mounted.splice(mounted.indexOf(first), 1);
    first.container.remove();
    const second = await mount(fence(source));
    expect(second.container.querySelector("svg")).not.toBeNull();
    expect(fake.calls).toEqual([source]);

    // A theme change is a different key: it re-renders.
    await act(async () => {
      document.documentElement.classList.add("dark");
    });
    expect(await waitFor(() => fake.calls.length === 2)).toBe(true);
    await act(async () => {
      document.documentElement.classList.remove("dark");
    });
  }, 30000);

  it("stops the scroll-ancestor walk before body and html", () => {
    const host = document.createElement("div");
    const scroller = document.createElement("div");
    scroller.style.overflowY = "auto";
    scroller.append(host);
    document.body.append(scroller);
    try {
      expect(scrollAncestorOf(host)).toBe(scroller);
      // Even if the body itself scrolls, it is not a valid IO root.
      document.body.style.overflowY = "auto";
      scroller.style.overflowY = "visible";
      expect(scrollAncestorOf(host)).toBeNull();
    } finally {
      document.body.style.overflowY = "";
      scroller.remove();
    }
  });
});
