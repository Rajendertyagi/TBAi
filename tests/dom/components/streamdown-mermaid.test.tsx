/**
 * Phase 1 fix-round DOM proof for the mermaid renderer
 * (`streamdownMermaid.tsx`): incomplete fences never enqueue a render,
 * superseded queued tasks are dropped by the lineage guard before calling
 * the engine, failures surface the error card, and Retry re-renders.
 * The plugin loader is injected (`loadPlugin` seam) — no real mermaid.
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

type LoadMermaidPlugin = NonNullable<
  React.ComponentProps<typeof MermaidRendererInner>["loadPlugin"]
>;

function renderer(code: string, isIncomplete: boolean, loadPlugin: LoadMermaidPlugin) {
  return (
    <MermaidRendererInner
      code={code}
      language="mermaid"
      components={{ Pre: PlainPre, Code: PlainCode }}
      isIncomplete={isIncomplete}
      loadPlugin={loadPlugin}
    />
  );
}

describe("mermaid renderer streaming guards", () => {
  it("never enqueues a render while the fence is incomplete", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin = async () => fake.plugin;
    const { container } = await mount(renderer("graph TD; A-->B;", true, loadPlugin));
    await flush();

    expect(fake.calls).toEqual([]);
    expect(container.querySelector('[data-testid="streamdown-mermaid-loading"]')).not.toBeNull();
    expect(container.textContent).toContain("graph TD");
  });

  it("drops superseded queued tasks before calling the engine", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin = async () => fake.plugin;
    const { root, container } = await mount(renderer("graph A", false, loadPlugin));
    await flush();
    expect(fake.calls).toEqual(["graph A"]);

    // B then C arrive while A is still rendering: B is superseded by C
    // before its queued task runs, so the engine must never see B.
    await act(async () => {
      root.render(renderer("graph B", false, loadPlugin));
    });
    await act(async () => {
      root.render(renderer("graph C", false, loadPlugin));
    });
    await flush();
    expect(fake.calls).toEqual(["graph A"]);

    fake.pending.get("graph A")?.resolve({ svg: "<svg>A</svg>" });
    await flush();
    expect(fake.calls).toEqual(["graph A", "graph C"]);

    fake.pending.get("graph C")?.resolve({ svg: "<svg>C</svg>" });
    await flush();
    expect(container.querySelector('[data-testid="streamdown-mermaid"]')?.innerHTML).toContain(
      "<svg>C</svg>",
    );
  }, 30000);

  it("surfaces failures on the error card and Retry re-renders", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin = async () => fake.plugin;
    const { container } = await mount(renderer("graph BAD", false, loadPlugin));
    await flush();
    expect(fake.calls).toEqual(["graph BAD"]);

    fake.pending.get("graph BAD")?.reject(new Error("parse failed"));
    await flush();

    const card = container.querySelector(".aui-mermaid-error");
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("parse failed");
    expect(card?.textContent).toContain("graph BAD");

    const retry = Array.from(container.querySelectorAll("button")).find(
      (el) => el.textContent === "Retry",
    );
    expect(retry).toBeDefined();
    await act(async () => {
      retry!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
    expect(fake.calls).toEqual(["graph BAD", "graph BAD"]);

    fake.pending.get("graph BAD")?.resolve({ svg: "<svg>ok</svg>" });
    await flush();
    expect(container.querySelector('[data-testid="streamdown-mermaid"]')).not.toBeNull();
  }, 30000);
});
