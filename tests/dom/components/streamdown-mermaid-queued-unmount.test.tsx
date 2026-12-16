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
import { MermaidRendererInner } from "@web/components/assistant-ui/elements/streamdownMermaid.tsx";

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

afterEach(() => {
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
});
