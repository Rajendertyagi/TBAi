/**
 * Phase 2 carry-over polish proofs:
 *  - warmup listeners are shared module-wide (refcounted): two mounted
 *    consumers install ONE pointerdown listener; removing one consumer
 *    keeps it; removing the last removes it;
 *  - mermaid engine-access recovery at the behavior level (see the
 *    describe block for honest scope: bun's mock.module cannot simulate
 *    fail-then-succeed dynamic imports, so promise-cache clearing has
 *    no automated proof here).
 *
 * `@streamdown/mermaid` is mocked before the loader import. Warmup runs
 * first in this file so the idle timer cannot fire before the refcount
 * assertions.
 */
import { afterEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

let mermaidAccesses = 0;

const fakeMermaidPlugin = {
  name: "mermaid" as const,
  type: "diagram" as const,
  language: "mermaid",
  getMermaid: () => {
    mermaidAccesses += 1;
    if (mermaidAccesses === 1) throw new Error("mermaid engine boom");
    return {
      initialize: () => {},
      render: async () => ({ svg: "<svg/>" }),
    };
  },
};

const mermaidFactory = () => ({ mermaid: fakeMermaidPlugin });

// Single bare-specifier registration: dual registration made bun
// snapshot/cache namespaces inconsistently across the retry.
mock.module("@streamdown/mermaid", mermaidFactory);

// Imported AFTER the mocks are registered.
const { loadMermaidPlugin, useEngineWarmup } = await import(
  "@web/components/assistant-ui/elements/streamdownEngines.ts"
);

function WarmupProbe() {
  useEngineWarmup();
  return null;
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

describe("warmup listener sharing (refcounted)", () => {
  it("installs one shared listener set; removes it only after the last unmount", async () => {
    const originalAdd = window.addEventListener.bind(window);
    const originalRemove = window.removeEventListener.bind(window);
    let adds = 0;
    let removes = 0;
    const isWarmupListener = (listener: unknown) =>
      typeof listener === "function" && listener.name === "warmCodeEngine";
    window.addEventListener = ((type: string, listener: unknown, options?: unknown) => {
      if (type === "pointerdown" && isWarmupListener(listener)) adds += 1;
      return originalAdd(type, listener as EventListener, options as AddEventListenerOptions);
    }) as typeof window.addEventListener;
    window.removeEventListener = ((type: string, listener: unknown, options?: unknown) => {
      if (type === "pointerdown" && isWarmupListener(listener)) removes += 1;
      return originalRemove(type, listener as EventListener, options as EventListenerOptions);
    }) as typeof window.removeEventListener;

    try {
      const first = await mount(<WarmupProbe />);
      const second = await mount(<WarmupProbe />);
      // Two consumers, one shared installation.
      expect(adds).toBe(1);
      expect(removes).toBe(0);

      act(() => first.root.unmount());
      first.container.remove();
      mounted.splice(mounted.indexOf(first), 1);
      expect(removes).toBe(0);

      act(() => second.root.unmount());
      second.container.remove();
      mounted.splice(mounted.indexOf(second), 1);
      expect(removes).toBe(1);
    } finally {
      window.addEventListener = originalAdd;
      window.removeEventListener = originalRemove;
    }
  });
});

describe("mermaid engine-access recovery (behavior level)", () => {
  // HONEST SCOPE: this proves a failing first `getMermaid()` access
  // surfaces as an error and the NEXT attempt succeeds — it does NOT
  // prove the `loadMermaidPlugin` promise-cache clearing line. Bun's
  // mock.module cannot simulate a fail-then-succeed dynamic import
  // (failed factories cache an empty namespace; throwing getters escape
  // synchronously during linking — both verified empirically), so true
  // import-rejection recovery has no automated proof here; the clearing
  // line is covered by inspection and the renderer's Retry path
  // (streamdown-mermaid.test.tsx) exercises recovery end-to-end.
  it("does not replay a failure: next engine access succeeds", async () => {
    const plugin = await loadMermaidPlugin();
    expect(plugin).toBe(fakeMermaidPlugin);

    let firstError: unknown = null;
    try {
      plugin.getMermaid();
    } catch (cause) {
      firstError = cause;
    }
    expect(firstError).toBeInstanceOf(Error);
    expect((firstError as Error).message).toBe("mermaid engine boom");

    const again = await loadMermaidPlugin();
    const instance = again.getMermaid();
    const rendered = await instance.render("recovery-1", "graph TD;");
    expect(rendered.svg).toBe("<svg/>");
    expect(mermaidAccesses).toBe(2);
  });
});
