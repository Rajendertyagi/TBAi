/**
 * DOM proof for the mermaid renderer (`streamdownMermaid.tsx`):
 * Phase 1 guards (incomplete fences never enqueue; superseded tasks
 * dropped; error card + Retry) and Phase 4 behavior (theme subscription
 * re-render, near-viewport gating, stale-SVG retention).
 * The plugin loader is injected (`loadPlugin` seam) — no real mermaid.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { act, type FC } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  buildMermaidConfig,
  clearMermaidSvgCache,
  mermaidErrorHint,
  MermaidRendererInner,
} from "@web/components/assistant-ui/elements/streamdownMermaid.tsx";
import { MERMAID_MAX_CHARS, MERMAID_MAX_EDGES } from "@web/config/markdown.ts";

const PlainPre: FC<Record<string, unknown>> = (props) => <pre {...props} />;
const PlainCode: FC<Record<string, unknown>> = (props) => <code {...props} />;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (cause: unknown) => void;
}

/** Every deferred ever created here, so afterEach can drain the queue. */
const liveDeferreds: Array<Deferred<unknown>> = [];

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const entry = { promise, resolve, reject };
  liveDeferreds.push(entry as Deferred<unknown>);
  return entry;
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

afterEach(async () => {
  // The SVG cache and the render queue are module state shared across tests
  // (and across files in one bun process): unmount, then settle every
  // deferred so no in-flight render keeps the queue blocked for the next
  // file, and drop the cache.
  clearMermaidSvgCache();
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  for (const entry of liveDeferreds.splice(0)) {
    entry.resolve(undefined);
  }
  await flush();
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
      components={{ Pre: PlainPre, Code: PlainCode }}
      isIncomplete={isIncomplete}
      loadPlugin={loadPlugin}
      viewportNear={true}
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
    expect(container.querySelector('[data-slot="mermaid-diagram"]')?.innerHTML).toContain(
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
    expect(container.querySelector('[data-slot="mermaid-diagram"]')).not.toBeNull();
  }, 30000);

  it("refuses an oversized diagram before the engine and shows the source", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin = async () => fake.plugin;
    const oversized = `graph TD;\n${"A-->B;\n".repeat(9000)}`;
    expect(oversized.length).toBeGreaterThan(MERMAID_MAX_CHARS);
    const { container } = await mount(renderer(oversized, false, loadPlugin));
    await flush();

    // The engine was never asked: no parse, no render.
    expect(fake.calls).toEqual([]);
    const notice = container.querySelector('[data-slot="mermaid-too-large"]');
    expect(notice).not.toBeNull();
    expect(notice?.textContent).toContain("too large");
    expect(notice?.textContent).toContain("A-->B");
    // No Retry: retrying cannot change the size.
    expect(
      Array.from(container.querySelectorAll("button")).map((b) => b.textContent),
    ).not.toContain("Retry");
  }, 30000);

  it("renders a diagram exactly at the limit", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin = async () => fake.plugin;
    const atLimit = `graph TD;\n${"A-->B;\n".repeat(9000)}`.slice(0, MERMAID_MAX_CHARS);
    expect(atLimit.length).toBe(MERMAID_MAX_CHARS);
    await mount(renderer(atLimit, false, loadPlugin));
    await flush();
    expect(fake.calls).toEqual([atLimit]);
    fake.pending.get(atLimit)?.resolve({ svg: "<svg>ok</svg>" });
    await flush();
  }, 30000);

  it("prefers the size notice over the skeleton while still incomplete", async () => {
    // Deliberate precedence: an oversized fence can never become renderable,
    // no matter how the stream ends, so telling the reader now beats a skeleton
    // that would wait for a close that changes nothing.
    const fake = fakeMermaidPlugin();
    const loadPlugin = async () => fake.plugin;
    const oversized = `graph TD;\n${"A-->B;\n".repeat(9000)}`;
    const { container } = await mount(renderer(oversized, true, loadPlugin));
    await flush();
    expect(fake.calls).toEqual([]);
    expect(container.querySelector('[data-slot="mermaid-too-large"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="streamdown-mermaid-loading"]')).toBeNull();
  }, 30000);
});

/** Immediate-resolve fake recording every config handed to getMermaid. */
function immediatePlugin(options: { failAfterFirst?: boolean } = {}) {
  const configs: Array<Record<string, unknown>> = [];
  let renders = 0;
  const plugin = {
    name: "mermaid" as const,
    type: "diagram" as const,
    language: "mermaid",
    getMermaid: (config?: Record<string, unknown>) => {
      configs.push(config ?? {});
      return {
        initialize: () => {},
        render: async (_id: string, source: string) => {
          renders += 1;
          if (options.failAfterFirst && renders > 1) throw new Error("theme render boom");
          return { svg: `<svg data-src="${source}"/>` };
        },
      };
    },
  };
  return { plugin, configs, renderCount: () => renders };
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

describe("buildMermaidConfig color normalization", () => {
  it("pins the mermaid resource caps as ours", () => {
    const config = buildMermaidConfig(false, () => "");
    expect(config.maxTextSize).toBe(MERMAID_MAX_CHARS);
    expect(config.maxEdges).toBe(MERMAID_MAX_EDGES);
  });
  it("never passes oklch() through to mermaid (normalized or dropped)", () => {
    const config = buildMermaidConfig(false, (name) =>
      name === "--background" ? "oklch(96.74% .0013 286.4)" : "",
    );
    const bg = config.themeVariables?.background;
    // Intended contract: Chromium normalizes oklch() to rgb() via the
    // probe (the mermaid e2e proves diagrams render with the config
    // applied - normalize-or-drop avoids the crash - but does NOT prove
    // the probe converts oklch to rgb); engines that cannot normalize
    // drop the variable instead of poisoning the render. Either way
    // mermaid never sees oklch().
    expect(bg === undefined || /^(#[0-9a-f]{6}|rgba?\()/.test(bg)).toBe(true);
  });

  it("converts opaque colors to hex and keeps translucent ones as rgba", () => {
    const opaque = buildMermaidConfig(false, (name) =>
      name === "--background" ? "rgb(255, 0, 0)" : "",
    );
    expect(opaque.themeVariables?.background).toBe("#ff0000");
    const translucent = buildMermaidConfig(false, (name) =>
      name === "--background" ? "rgba(255, 0, 0, 0.5)" : "",
    );
    // Alpha is preserved, never dropped to an opaque hex.
    expect(translucent.themeVariables?.background).toBe("rgba(255, 0, 0, 0.5)");
    const zero = buildMermaidConfig(false, (name) =>
      name === "--background" ? "rgba(255, 0, 0, 0)" : "",
    );
    // Alpha 0 stays translucent - never collapsed to opaque black.
    expect(zero.themeVariables?.background).not.toBe("#000000");
    const zeroValue = String(zero.themeVariables?.background ?? "");
    expect(zeroValue === "" || /^rgba\(/.test(zeroValue)).toBe(true);
  });

  it("uses the base theme with a BOOLEAN darkMode in both places", () => {
    const light = buildMermaidConfig(false, () => "");
    expect(light.theme).toBe("base");
    expect(light.darkMode).toBe(false);
    // Mermaid checks truthiness: the string "false" would read as dark mode.
    expect(light.themeVariables?.darkMode).toBe(false);
    const dark = buildMermaidConfig(true, () => "");
    expect(dark.theme).toBe("base");
    expect(dark.darkMode).toBe(true);
    expect(dark.themeVariables?.darkMode).toBe(true);
  });

  it("does not clamp the inline SVG width (wide Gantt must scroll)", async () => {
    const fake = immediatePlugin();
    const { container } = await mount(
      renderer("gantt\n  title Plan\n  Task :a1, 2025-01-01, 3d", false, async () => fake.plugin),
    );
    expect(
      await waitFor(() => container.querySelector('[data-slot="mermaid-diagram-scale"]') !== null),
    ).toBe(true);
    const scale = container.querySelector('[data-slot="mermaid-diagram-scale"]');
    // jsdom cannot measure overflow; what it CAN prove is that the scale
    // container no longer carries the max-width clamp that defeats
    // useMaxWidth:false. Real horizontal scrolling is checked live.
    expect(scale?.className).not.toContain("max-w-full");
  }, 30000);

  it("pins the readable gantt layout config", () => {
    const config = buildMermaidConfig(false, () => "");
    expect(config.gantt?.useMaxWidth).toBe(false);
    expect(config.gantt?.barHeight).toBe(28);
    expect(config.gantt?.barGap).toBe(6);
    expect(config.gantt?.topPadding).toBe(50);
    expect(config.gantt?.leftPadding).toBe(110);
    expect(config.gantt?.fontSize).toBe(13);
    expect(config.gantt?.sectionFontSize).toBe(13);
    expect(config.gantt?.titleTopMargin).toBe(20);
  });

  it("emits every mapped theme variable when the tokens exist", () => {
    // Distinct colors for the three state tokens, so a tint that ignored its
    // hue would collide and fail below.
    const colors: Record<string, string> = {
      "--primary": "rgb(10, 20, 30)",
      "--success": "rgb(40, 50, 60)",
      "--destructive": "rgb(70, 80, 90)",
    };
    const config = buildMermaidConfig(false, (name) => colors[name] ?? "rgb(10, 20, 30)");
    const solid = [
      "background",
      "mainBkg",
      "primaryColor",
      "secondaryColor",
      "tertiaryColor",
      "primaryTextColor",
      "textColor",
      "primaryBorderColor",
      "lineColor",
      "sectionBkgColor",
      "altSectionBkgColor",
      "sectionBkgColor2",
      "gridColor",
      "todayLineColor",
      "taskBorderColor",
      "taskTextColor",
      "taskTextOutsideColor",
      "taskTextLightColor",
      "taskTextDarkColor",
    ];
    for (const name of solid) expect(config.themeVariables?.[name]).toBe("#0a141e");
    // State borders carry each state's own hue.
    expect(config.themeVariables?.activeTaskBorderColor).toBe("#0a141e");
    expect(config.themeVariables?.doneTaskBorderColor).toBe("#28323c");
    expect(config.themeVariables?.critBorderColor).toBe("#46505a");
    // Bar fills are translucent tints of each state's own hue - never the
    // flat card color, and never identical across states.
    expect(config.themeVariables?.taskBkgColor).toBe("rgba(10, 20, 30, 0.16)");
    expect(config.themeVariables?.activeTaskBkgColor).toBe("rgba(10, 20, 30, 0.34)");
    expect(config.themeVariables?.doneTaskBkgColor).toBe("rgba(40, 50, 60, 0.34)");
    expect(config.themeVariables?.critBkgColor).toBe("rgba(70, 80, 90, 0.34)");
  });

  it("classifies the known Gantt crash but not unrelated errors", () => {
    const ganttCrash = "Cannot read properties of undefined (reading 'type')";
    expect(mermaidErrorHint(ganttCrash, "gantt\n  title x")).toContain("Gantt");
    // Same message outside a gantt source: no Gantt hint.
    expect(mermaidErrorHint(ganttCrash, "flowchart TD\n A-->B")).toBeNull();
    expect(mermaidErrorHint("Parse error on line 3", "graph TD")).toContain("invalid");
    expect(mermaidErrorHint("boom", "graph TD")).toBeNull();
  });

  it("drops unknown color values instead of passing them through", () => {
    const config = buildMermaidConfig(false, (name) =>
      name === "--background" ? "not-a-color" : "",
    );
    expect(config.themeVariables?.background).toBeUndefined();
  });
});

describe("mermaid renderer Phase 4 behavior", () => {
  it("re-renders with the dark theme when .dark is applied (subscription)", async () => {
    const fake = immediatePlugin();
    const loadPlugin = async () => fake.plugin;
    try {
      await mount(renderer("graph TD; A-->B;", false, loadPlugin));
      expect(await waitFor(() => fake.configs.length >= 1)).toBe(true);
      expect(fake.configs[0]?.theme).toBe("base");
      expect(fake.configs[0]?.darkMode).toBe(false);
      expect(fake.configs[0]?.securityLevel).toBe("strict");
      expect(fake.configs[0]?.suppressErrorRendering).toBe(true);
      expect(fake.configs[0]?.startOnLoad).toBe(false);

      await act(async () => {
        document.documentElement.classList.add("dark");
      });
      // The theme is always "base"; the dark flip shows through darkMode.
      expect(await waitFor(() => fake.configs.some((c) => c.darkMode === true))).toBe(true);
    } finally {
      document.documentElement.classList.remove("dark");
    }
  }, 30000);

  it("gates rendering on near-viewport (IntersectionObserver)", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin = async () => fake.plugin;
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
      await mount(
        <MermaidRendererInner
          code="graph TD; A-->B;"
          components={{ Pre: PlainPre, Code: PlainCode }}
          isIncomplete={false}
          loadPlugin={loadPlugin}
        />,
      );
      await flush();
      expect(fake.calls).toEqual([]);

      await act(async () => {
        for (const cb of callbacks) cb([{ isIntersecting: true }]);
      });
      await flush();
      expect(fake.calls).toEqual(["graph TD; A-->B;"]);
      // Drain the shared render queue so later tests are not blocked
      // behind this deferred (module-level queue persists across tests).
      fake.pending.get("graph TD; A-->B;")?.resolve({ svg: "<svg/>" });
      await flush();
    } finally {
      globalThis.IntersectionObserver = originalIO;
    }
  }, 30000);

  it("clears the retained SVG when the source changes", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin = async () => fake.plugin;
    const { root, container } = await mount(renderer("graph A", false, loadPlugin));
    await flush();
    fake.pending.get("graph A")?.resolve({ svg: "<svg>A</svg>" });
    await flush();
    expect(container.querySelector('[data-slot="mermaid-diagram"]')).not.toBeNull();

    await act(async () => {
      root.render(renderer("graph B", false, loadPlugin));
    });
    await flush();
    // Old diagram cleared immediately; skeleton while B renders.
    expect(container.querySelector('[data-slot="mermaid-diagram"]')).toBeNull();
    expect(container.querySelector('[data-testid="streamdown-mermaid-loading"]')).not.toBeNull();

    fake.pending.get("graph B")?.resolve({ svg: "<svg>B</svg>" });
    await flush();
    expect(container.querySelector('[data-slot="mermaid-diagram"]')?.innerHTML).toContain(
      "<svg>B</svg>",
    );
  }, 30000);

  it("retains the stale SVG when a theme-switch re-render fails", async () => {
    const fake = immediatePlugin({ failAfterFirst: true });
    const loadPlugin = async () => fake.plugin;
    try {
      const { container } = await mount(renderer("graph TD; A-->B;", false, loadPlugin));
      expect(
        await waitFor(() => container.querySelector('[data-slot="mermaid-diagram"]') !== null),
      ).toBe(true);

      await act(async () => {
        document.documentElement.classList.add("dark");
      });
      expect(await waitFor(() => fake.renderCount() >= 2)).toBe(true);
      await flush();

      // Stale diagram retained (not replaced by the error card).
      expect(container.querySelector('[data-slot="mermaid-diagram"]')).not.toBeNull();
      expect(container.querySelector(".aui-mermaid-error")).toBeNull();
      expect(container.textContent).toContain("could not be updated");
    } finally {
      document.documentElement.classList.remove("dark");
    }
  }, 30000);

  it("exposes inline zoom, reset, download and expand controls", async () => {
    const fake = immediatePlugin();
    const loadPlugin = async () => fake.plugin;
    const { container } = await mount(renderer("graph TD; A-->B;", false, loadPlugin));
    expect(
      await waitFor(() => container.querySelector('[data-slot="mermaid-diagram"]') !== null),
    ).toBe(true);

    const button = (label: string) =>
      container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    for (const label of [
      "Zoom in",
      "Zoom out",
      "Reset zoom",
      "Download SVG",
      "Copy source",
      "Expand diagram",
    ]) {
      expect(button(label)).not.toBeNull();
    }

    const percent = () =>
      container.querySelector('[data-slot="mermaid-zoom-percent"]')?.textContent;
    expect(percent()).toBe("100%");
    act(() => button("Zoom in")?.click());
    expect(percent()).toBe("125%");
    act(() => button("Zoom in")?.click());
    expect(percent()).toBe("156%");
    act(() => button("Zoom out")?.click());
    expect(percent()).toBe("125%");
    act(() => button("Reset zoom")?.click());
    expect(percent()).toBe("100%");

    // Download serializes the SVG through an object URL and clicks an anchor.
    const blobs: Blob[] = [];
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const originalClick = HTMLAnchorElement.prototype.click;
    let clicked = 0;
    URL.createObjectURL = (blob: Blob) => {
      blobs.push(blob);
      return "blob:test";
    };
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = function click() {
      clicked += 1;
    };
    try {
      act(() => button("Download SVG")?.click());
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
      HTMLAnchorElement.prototype.click = originalClick;
    }
    expect(clicked).toBe(1);
    expect(blobs).toHaveLength(1);
    expect(blobs[0]?.type).toBe("image/svg+xml;charset=utf-8");
  }, 30000);
});
