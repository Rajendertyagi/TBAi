/**
 * DOM proof for the mermaid renderer (`streamdownMermaid.tsx`):
 * Phase 1 guards (incomplete fences never enqueue; superseded tasks
 * dropped; error card + Retry) and Phase 4 behavior (theme subscription
 * re-render, near-viewport gating, stale-SVG retention).
 * The plugin loader is injected (`loadPlugin` seam) — no real mermaid.
 *
 * Also pins the STRICT invalid-syntax policy (the engine sees the original
 * source exactly once; nothing rewrites it) and the error card's
 * user-initiated "Fix with AI" action (prompt content, gating, one send).
 */
import { afterEach, describe, expect, it } from "bun:test";
import { act, useLayoutEffect, type FC } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AssistantRuntimeProvider,
  ThreadPrimitive,
  useAui,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import {
  buildMermaidConfig,
  buildMermaidFixAppendInput,
  buildMermaidFixPrompt,
  clearMermaidSvgCache,
  MERMAID_GANTT_USE_WIDTH_PX,
  mermaidErrorHint,
  MermaidRendererInner,
  sizeMermaidSvgForRem,
  StreamdownMermaidRenderer,
  useMermaidFixAction,
} from "@web/components/assistant-ui/elements/streamdownMermaid.tsx";
import { useAvailabilityStore } from "@web/features/availability/availabilityStore.ts";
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

/** Error-card action seams (everything a standalone render may configure). */
interface RendererFixOptions {
  onFixWithAi?: (prompt: string) => boolean;
  fixDisabled?: boolean;
}

function renderer(
  code: string,
  isIncomplete: boolean,
  loadPlugin: LoadMermaidPlugin,
  viewportNear = true,
  fix: RendererFixOptions = {},
) {
  return (
    <MermaidRendererInner
      code={code}
      components={{ Pre: PlainPre, Code: PlainCode }}
      isIncomplete={isIncomplete}
      loadPlugin={loadPlugin}
      viewportNear={viewportNear}
      onFixWithAi={fix.onFixWithAi}
      fixDisabled={fix.fixDisabled}
    />
  );
}

/** Unmounts one mount now, so a later remount can be tested in the same test. */
async function unmount(entry: Mounted): Promise<void> {
  const index = mounted.indexOf(entry);
  if (index >= 0) mounted.splice(index, 1);
  await act(async () => entry.root.unmount());
  entry.container.remove();
}

/** Immediate fake that resolves every render to one fixed svg document. */
function staticPlugin(svg: string) {
  const plugin = {
    name: "mermaid" as const,
    type: "diagram" as const,
    language: "mermaid",
    getMermaid: () => ({
      initialize: () => {},
      render: async () => ({ svg }),
    }),
  };
  return { plugin };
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

  it("expresses the inline SVG width in rem so Interface Size scales it", () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 160 80" style="max-width: 160px;"><g><text>Start</text></g></svg>';
    const sized = sizeMermaidSvgForRem(svg);
    const parsed = new DOMParser().parseFromString(sized, "image/svg+xml").documentElement;
    const style = parsed.getAttribute("style") ?? "";
    // viewBox width 160 at mermaid's 16px layout size.
    expect(style).toContain("width:10.0000rem");
    // The engine's px max-width would clamp the rem width back to 160px.
    expect(style).toContain("max-width:none");
    // The engine's content is untouched.
    expect(parsed.querySelector("text")?.textContent).toBe("Start");
  });

  it("leaves an SVG without a usable viewBox unchanged", () => {
    const noViewBox = '<svg xmlns="http://www.w3.org/2000/svg" width="10"></svg>';
    expect(sizeMermaidSvgForRem(noViewBox)).toBe(noViewBox);
    expect(sizeMermaidSvgForRem("not an svg")).toBe("not an svg");
  });

  it("pins the readable gantt layout config", () => {
    const config = buildMermaidConfig(false, () => "");
    expect(config.gantt?.useMaxWidth).toBe(false);
    // Pinned width: without it the gantt renderer measures the document body
    // and overflows narrow chat columns instead of scrolling.
    expect(MERMAID_GANTT_USE_WIDTH_PX).toBe(800);
    expect(config.gantt?.useWidth).toBe(MERMAID_GANTT_USE_WIDTH_PX);
    expect(config.gantt?.barHeight).toBe(28);
    expect(config.gantt?.barGap).toBe(6);
    expect(config.gantt?.topPadding).toBe(50);
    expect(config.gantt?.leftPadding).toBe(110);
    expect(config.gantt?.fontSize).toBe(13);
    expect(config.gantt?.sectionFontSize).toBe(13);
    expect(config.gantt?.titleTopMargin).toBe(20);
  });

  it("emits every mapped theme variable when the tokens exist", () => {
    // Distinct colors for the four state tokens, so a tint that ignored its
    // hue would collide and fail below.
    const colors: Record<string, string> = {
      "--primary": "rgb(10, 20, 30)",
      "--success": "rgb(40, 50, 60)",
      "--destructive": "rgb(70, 80, 90)",
      "--link": "rgb(90, 100, 110)",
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
      "taskBorderColor",
      "taskTextColor",
      "taskTextOutsideColor",
      "taskTextLightColor",
      "taskTextDarkColor",
    ];
    for (const name of solid) expect(config.themeVariables?.[name]).toBe("#0a141e");
    // --link drives the "active" Gantt hue (today line + running task) so the
    // active bar cannot collapse into the achromatic default one.
    expect(config.themeVariables?.todayLineColor).toBe("#5a646e");
    // State borders carry each state's own hue.
    expect(config.themeVariables?.activeTaskBorderColor).toBe("#5a646e");
    expect(config.themeVariables?.doneTaskBorderColor).toBe("#28323c");
    expect(config.themeVariables?.critBorderColor).toBe("#46505a");
    // Bar fills are translucent tints of each state's own hue - never the
    // flat card color, and never identical across states.
    expect(config.themeVariables?.taskBkgColor).toBe("rgba(10, 20, 30, 0.16)");
    expect(config.themeVariables?.activeTaskBkgColor).toBe("rgba(90, 100, 110, 0.34)");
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

  it("detects gantt after frontmatter or %% lines, with V8 and JSC crash wordings", () => {
    const v8Crash = "Cannot read properties of undefined (reading 'type')";
    const jscCrash = "undefined is not an object (evaluating 'startTime.type')";
    const frontmatterGantt =
      "---\ntitle: Plan\n---\ngantt\n  title Plan\n  Task :a1, 2025-01-01, 3d";
    expect(mermaidErrorHint(v8Crash, frontmatterGantt)).toContain("Gantt");
    const initGantt = '%%{init: {"theme": "base"}}%%\ngantt\n  Task :a1, 2025-01-01, 3d';
    expect(mermaidErrorHint(jscCrash, initGantt)).toContain("Gantt");
    // The same crash wording outside a gantt source stays unclassified.
    expect(mermaidErrorHint(v8Crash, "flowchart TD\n A-->B")).toBeNull();
    // A plain parse error on gantt keeps the generic hint.
    expect(mermaidErrorHint("Parse error on line 3", "gantt\n  title x")).toContain("invalid");
  });

  it("strips frontmatter by its closing delimiter line, not the first '---' substring", () => {
    const v8Crash = "Cannot read properties of undefined (reading 'type')";
    const ganttBody = "gantt\n  Task :a1, 2025-01-01, 3d";
    // A YAML value can contain '---' itself.
    expect(mermaidErrorHint(v8Crash, `---\ntitle: A --- B\n---\n${ganttBody}`)).toContain("Gantt");
    // A YAML line can START with '---' without being the closing delimiter:
    // the first-substring scan truncated here, the line-exact scan does not.
    expect(mermaidErrorHint(v8Crash, `---\ntitle: A\n--- B\n---\n${ganttBody}`)).toContain("Gantt");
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

  it("a cached remount off-screen clears the svg when the code changes", async () => {
    const fake = fakeMermaidPlugin();
    const loadPlugin = async () => fake.plugin;
    const first = await mount(renderer("graph A", false, loadPlugin));
    await flush();
    fake.pending.get("graph A")?.resolve({ svg: "<svg>A</svg>" });
    await flush();
    expect(first.container.querySelector('[data-slot="mermaid-diagram"]')).not.toBeNull();
    await unmount(first);

    // Cached remount: the first frame already shows A without a render.
    const { root, container } = await mount(renderer("graph A", false, loadPlugin, false));
    await flush();
    expect(container.querySelector('[data-slot="mermaid-diagram"]')?.innerHTML).toContain(
      "<svg>A</svg>",
    );
    expect(fake.calls).toEqual(["graph A"]);

    // Off-screen (near=false), the code change still clears A: the seeded
    // refs know what the cached first paint displays.
    await act(async () => {
      root.render(renderer("graph B", false, loadPlugin, false));
    });
    await flush();
    // The skeleton now shows B and A's svg is gone (compact assertions keep a
    // failure readable - a raw element dump serializes megabytes of fiber).
    expect(
      container.querySelector('[data-testid="streamdown-mermaid-loading"]')?.textContent,
    ).toContain("graph B");
    expect(container.querySelector('[data-slot="mermaid-diagram"]')?.innerHTML ?? "").not.toContain(
      "<svg>A</svg>",
    );
  }, 30000);

  it("a cached remount retains the diagram when the theme re-render fails", async () => {
    const fake = immediatePlugin({ failAfterFirst: true });
    const loadPlugin = async () => fake.plugin;
    try {
      const first = await mount(renderer("graph TD; A-->B;", false, loadPlugin));
      expect(
        await waitFor(
          () => first.container.querySelector('[data-slot="mermaid-diagram"]') !== null,
        ),
      ).toBe(true);
      await unmount(first);

      const { root, container } = await mount(
        renderer("graph TD; A-->B;", false, loadPlugin, false),
      );
      await flush();
      expect(container.querySelector('[data-slot="mermaid-diagram"]')).not.toBeNull();

      await act(async () => {
        document.documentElement.classList.add("dark");
        root.render(renderer("graph TD; A-->B;", false, loadPlugin, true));
      });
      expect(await waitFor(() => fake.renderCount() >= 2)).toBe(true);
      await flush();

      // The cached svg is retained (the seeded ref knows it is on screen).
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

describe("mermaid fullscreen overlay", () => {
  // Mermaid's own theme CSS selects by id, so the overlay must show the
  // ORIGINAL svg (ids intact), never a renamed copy.
  const DIAGRAM_SVG =
    '<svg id="diag1"><style>#diag1 .node{fill:red}</style><g class="node"/></svg>';

  const button = (target: ParentNode, label: string) =>
    target.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

  async function mountDiagram(): Promise<Mounted> {
    const fake = staticPlugin(DIAGRAM_SVG);
    const entry = await mount(renderer("graph TD; A-->B;", false, async () => fake.plugin));
    expect(
      await waitFor(() => entry.container.querySelector('[data-slot="mermaid-diagram"]') !== null),
    ).toBe(true);
    return entry;
  }

  it("moves the single themed svg node into the overlay and back", async () => {
    const { container } = await mountDiagram();
    const scroller = container.querySelector<HTMLElement>('[data-slot="mermaid-diagram"]');
    expect(scroller).not.toBeNull();
    // happy-dom has no layout; pin a real measurement so the height pin is
    // asserted by VALUE, not merely by attribute presence.
    Object.defineProperty(scroller, "offsetHeight", { configurable: true, value: 500 });
    act(() => button(container, "Expand diagram")?.click());

    // Exactly ONE copy of the diagram exists, in the overlay content.
    expect(document.querySelectorAll("#diag1")).toHaveLength(1);
    expect(document.querySelector('[data-slot="mermaid-zoom-content"] #diag1')).not.toBeNull();
    expect(document.querySelector("#diag1-zoom")).toBeNull();
    // The inline holder is empty while open, but its wrapper stays mounted
    // with the scroller height pinned to the pre-open measurement.
    expect(container.querySelector('[data-slot="mermaid-diagram-scale"] svg')).toBeNull();
    expect(scroller?.style.height).toBe("500px");

    act(() => button(document.body, "Close")?.click());
    // Back inline: still exactly one copy, and the pin is gone.
    expect(document.querySelectorAll("#diag1")).toHaveLength(1);
    expect(container.querySelector('[data-slot="mermaid-diagram-scale"] #diag1')).not.toBeNull();
    expect(scroller?.style.height).toBe("");
  });

  it("restores the inline scroll position on close only at scale 1", async () => {
    const { container } = await mountDiagram();
    const scroller = container.querySelector<HTMLElement>('[data-slot="mermaid-diagram"]');
    expect(scroller).not.toBeNull();
    if (!scroller) return;
    // A known viewport width makes the centering math deterministic: happy-dom
    // has no layout and reports 0, where centeredScrollLeft no-ops and hides
    // the real invariant.
    Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 100 });
    scroller.scrollLeft = 123;

    act(() => button(container, "Expand diagram")?.click());
    // An unmeasurable (0) offsetHeight is NOT a pin: the card must never be
    // collapsed to height 0px.
    expect(scroller.style.height).toBe("");
    // The inline holder unmounts while open and resets the scroll position.
    scroller.scrollLeft = 0;
    act(() => button(document.body, "Close")?.click());
    expect(scroller.scrollLeft).toBe(123);

    // Zoomed inline: the captured scale is not 1, so close must NOT restore
    // the saved position - the centering effect owns scrollLeft on the reset.
    act(() => button(container, "Zoom in")?.click());
    // Centered at 125% from 123: round((123 + 50) * 1.25 - 50).
    const zoomedPosition = scroller.scrollLeft;
    expect(zoomedPosition).toBe(166);
    act(() => button(container, "Expand diagram")?.click());
    scroller.scrollLeft = 7;
    act(() => button(document.body, "Close")?.click());
    // Centered back from 7 at 80%: round((7 + 50) * 0.8 - 50) clamps to 0.
    // Without the captured-scale gate the restore would overwrite that with
    // the pre-open position (166) measured at the old scale.
    expect(scroller.scrollLeft).not.toBe(zoomedPosition);
    expect(scroller.scrollLeft).toBe(0);
  });
});

describe("buildMermaidFixPrompt", () => {
  const SOURCE = "gantt\n  title Plan\n  Task :a1, 2025-01-01, 3d";
  const ERROR = "Cannot read properties of undefined (reading 'type')";

  it("includes the engine error, the hint and the source verbatim", () => {
    const hint = "Task names cannot contain ':'.";
    const prompt = buildMermaidFixPrompt(SOURCE, ERROR, hint);
    expect(prompt).toContain(ERROR);
    expect(prompt).toContain(`Hint: ${hint}`);
    // The source sits verbatim inside a mermaid fence - never rewritten.
    expect(prompt).toContain(`\`\`\`mermaid\n${SOURCE}\n\`\`\``);
    expect(prompt).toContain("corrected");
    expect(prompt).toContain("valid Mermaid syntax");
  });

  it("omits the hint line when there is no hint", () => {
    const prompt = buildMermaidFixPrompt(SOURCE, ERROR, null);
    expect(prompt).not.toContain("Hint:");
    expect(prompt).toContain(ERROR);
    expect(prompt).toContain(SOURCE);
  });

  it("adds no blank line inside the fence when the source ends with a newline", () => {
    const prompt = buildMermaidFixPrompt("graph TD;\n", ERROR, null);
    expect(prompt).toContain("```mermaid\ngraph TD;\n```");
  });
});

describe("mermaid error card fix action", () => {
  // A deterministic Gantt crash: the source stays untouched, the card explains.
  const GANTT_SOURCE =
    "gantt\n  title Broken\n  Task :a1, 2025-01-01, 3d\n  Task :b1, 2025-01-02, 2d, %";
  const GANTT_CRASH = "Cannot read properties of undefined (reading 'type')";

  function buttonByText(container: HTMLElement, text: string): HTMLButtonElement | undefined {
    return Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent === text,
    );
  }

  /** Mounts the card in its error state: the engine rejects with `crash`. */
  async function mountErrorCard(fix: RendererFixOptions = {}, crash = GANTT_CRASH) {
    const fake = fakeMermaidPlugin();
    const loadPlugin = async () => fake.plugin;
    const entry = await mount(renderer(GANTT_SOURCE, false, loadPlugin, true, fix));
    await flush();
    expect(fake.calls).toEqual([GANTT_SOURCE]);
    fake.pending.get(GANTT_SOURCE)?.reject(new Error(crash));
    await flush();
    expect(entry.container.querySelector(".aui-mermaid-error")).not.toBeNull();
    return { ...entry, fake };
  }

  it("renders Fix with AI only when the fix action is provided", async () => {
    const without = await mountErrorCard();
    expect(buttonByText(without.container, "Fix with AI")).toBeUndefined();
    await unmount(without);

    const sent: string[] = [];
    const withFix = await mountErrorCard({
      onFixWithAi: (prompt) => {
        sent.push(prompt);
        return true;
      },
    });
    const button = buttonByText(withFix.container, "Fix with AI");
    expect(button).toBeDefined();
    expect(button?.disabled).toBe(false);
  }, 30000);

  it("respects fixDisabled", async () => {
    const { container } = await mountErrorCard({ onFixWithAi: () => true, fixDisabled: true });
    expect(buttonByText(container, "Fix with AI")?.disabled).toBe(true);
  }, 30000);

  it("sends the exact prompt once and disables until the error changes", async () => {
    const sent: string[] = [];
    const { container, fake } = await mountErrorCard({
      onFixWithAi: (prompt) => {
        sent.push(prompt);
        return true;
      },
    });
    const expected = buildMermaidFixPrompt(
      GANTT_SOURCE,
      GANTT_CRASH,
      mermaidErrorHint(GANTT_CRASH, GANTT_SOURCE),
    );

    await act(async () => {
      buttonByText(container, "Fix with AI")?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    expect(sent).toEqual([expected]);
    expect(buttonByText(container, "Fix with AI")?.disabled).toBe(true);

    // A second click cannot double-send.
    await act(async () => {
      buttonByText(container, "Fix with AI")?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    expect(sent).toHaveLength(1);

    // Retry that fails with a DIFFERENT error re-enables the action: the
    // dispatched flag belongs to the error it was sent for.
    await act(async () => {
      buttonByText(container, "Retry")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
    fake.pending.get(GANTT_SOURCE)?.reject(new Error("second parse failure"));
    await flush();
    expect(buttonByText(container, "Fix with AI")?.disabled).toBe(false);
  }, 30000);

  it("cannot double-send two clicks dispatched in the same tick", async () => {
    const sent: string[] = [];
    const { container } = await mountErrorCard({
      onFixWithAi: (prompt) => {
        sent.push(prompt);
        return true;
      },
    });
    await act(async () => {
      // Both dispatches happen before React commits the disabled state.
      const button = buttonByText(container, "Fix with AI");
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(sent).toHaveLength(1);
  }, 30000);

  it("re-enables after a refused send (no dead end)", async () => {
    const sent: string[] = [];
    const { container } = await mountErrorCard({
      onFixWithAi: (prompt) => {
        sent.push(prompt);
        return false;
      },
    });
    await act(async () => {
      buttonByText(container, "Fix with AI")?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    // The action reported failure: the marker is cleared, so a retry is possible.
    expect(buttonByText(container, "Fix with AI")?.disabled).toBe(false);
    await act(async () => {
      buttonByText(container, "Fix with AI")?.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    expect(sent).toHaveLength(2);
  }, 30000);

  it("keeps invalid Gantt source byte-identical (STRICT, no rewriting)", async () => {
    const { container, fake } = await mountErrorCard();
    const card = container.querySelector(".aui-mermaid-error");
    expect(card?.textContent).toContain(GANTT_CRASH);
    expect(card?.textContent).toContain("Gantt");
    // The displayed source is byte-identical to what the model authored.
    expect(container.querySelector(".aui-mermaid-error details code")?.textContent).toBe(
      GANTT_SOURCE,
    );
    // The engine saw the original source exactly once: there is no retry
    // with sanitized/escaped text.
    expect(fake.calls).toEqual([GANTT_SOURCE]);
  }, 30000);
});

describe("StreamdownMermaidRenderer runtime wiring", () => {
  it("renders outside an AssistantRuntimeProvider (optional thread scope)", async () => {
    const { container } = await mount(
      <StreamdownMermaidRenderer code="graph TD; A-->B;" isIncomplete language="mermaid" />,
    );
    await flush();
    // The `optional` thread scope resolves to undefined instead of throwing,
    // so the fix action is simply omitted and the skeleton still renders.
    expect(container.querySelector('[data-testid="streamdown-mermaid-loading"]')).not.toBeNull();
  }, 30000);
});

describe("buildMermaidFixAppendInput", () => {
  it("returns the exact append payload", () => {
    const runConfig = { custom: { temperature: 0.2 } };
    expect(buildMermaidFixAppendInput("fix it", runConfig)).toEqual({
      role: "user",
      content: [{ type: "text", text: "fix it" }],
      runConfig,
      startRun: true,
    });
  });
});

describe("useMermaidFixAction", () => {
  let appended: AppendMessage[] = [];

  interface FixProbeHandle {
    action: ReturnType<typeof useMermaidFixAction> | null;
    aui: ReturnType<typeof useAui> | null;
  }

  function FixProbe({ probe }: { probe: FixProbeHandle }) {
    const action = useMermaidFixAction();
    const aui = useAui();
    useLayoutEffect(() => {
      probe.action = action;
      probe.aui = aui;
    });
    return null;
  }

  function FixScene({ probe, isRunning = false }: { probe: FixProbeHandle; isRunning?: boolean }) {
    const runtime = useExternalStoreRuntime<ThreadMessageLike>({
      messages: [],
      isRunning,
      convertMessage: (message) => message,
      onNew: async (message) => {
        appended.push(message);
      },
    });
    return (
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root>
          <FixProbe probe={probe} />
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    );
  }

  async function mountFixScene(isRunning = false) {
    const probe: FixProbeHandle = { action: null, aui: null };
    const entry = await mount(<FixScene probe={probe} isRunning={isRunning} />);
    return { ...entry, probe };
  }

  afterEach(() => {
    appended = [];
    // The probe may still be mounted when this runs (afterEach order): the
    // store update must flush inside act like any other state change.
    act(() => useAvailabilityStore.setState({ status: "unknown" }));
  });

  it("appends ONE user text message carrying startRun and the composer run config", async () => {
    const { probe } = await mountFixScene();
    const runConfig = { custom: { temperature: 0.2 } };
    act(() => probe.aui?.composer.setRunConfig(runConfig));

    let result: boolean | undefined;
    await act(async () => {
      result = probe.action?.onFixWithAi?.("fix the diagram");
    });

    expect(result).toBe(true);
    expect(appended).toHaveLength(1);
    const message = appended[0] as AppendMessage;
    expect(message.role).toBe("user");
    expect(message.content).toEqual([{ type: "text", text: "fix the diagram" }]);
    expect(message.startRun).toBe(true);
    expect(message.runConfig).toEqual(runConfig);
  }, 30000);

  it("appends nothing while the thread is running", async () => {
    const { probe } = await mountFixScene(true);
    let result: boolean | undefined;
    await act(async () => {
      result = probe.action?.onFixWithAi?.("fix");
    });
    expect(result).toBe(false);
    expect(appended).toHaveLength(0);
  }, 30000);

  it("appends nothing while offline", async () => {
    const { probe } = await mountFixScene();
    act(() => useAvailabilityStore.setState({ status: "offline" }));
    let result: boolean | undefined;
    await act(async () => {
      result = probe.action?.onFixWithAi?.("fix");
    });
    expect(result).toBe(false);
    expect(appended).toHaveLength(0);
  }, 30000);

  it("re-reads thread and availability state at click time, not render values", async () => {
    const { root, probe } = await mountFixScene();
    const staleRunning = probe.action?.onFixWithAi;
    expect(staleRunning).toBeDefined();

    // The thread starts running AFTER this handler rendered: the live read
    // must block, a render-captured value would not.
    await act(async () => {
      root.render(<FixScene probe={probe} isRunning />);
    });
    let result: boolean | undefined;
    await act(async () => {
      result = staleRunning?.("fix");
    });
    expect(result).toBe(false);
    expect(appended).toHaveLength(0);

    // Same for availability: offline after the handler rendered.
    await act(async () => {
      root.render(<FixScene probe={probe} />);
    });
    const staleOnline = probe.action?.onFixWithAi;
    act(() => useAvailabilityStore.setState({ status: "offline" }));
    await act(async () => {
      result = staleOnline?.("fix");
    });
    expect(result).toBe(false);
    expect(appended).toHaveLength(0);
  }, 30000);
});
