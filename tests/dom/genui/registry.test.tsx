/**
 * Phase 1 registry contract, hardened by the audit:
 *  - every catalog component has an implementation;
 *  - a fixture spec renders through the real provider + renderer;
 *  - URL-bearing wrappers block type-confused props (an array `src` would be
 *    coerced by the DOM and beacon), keep the upstream placeholder for
 *    null/absent values, and route allowed links externally;
 *  - a link opens exactly ONCE per middle-click (click + auxclick), through the
 *    same normalized target the guard accepted.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSONUIProvider, Renderer } from "@json-render/react";
import { genUiComponentDefinitions } from "@backend/shared/genui/catalog.ts";
import { GENUI_MAX_SNIPPET_CHARS } from "@web/config/markdown.ts";

const logged: Array<{ scope: string; event: string }> = [];
const toasts: string[] = [];

mock.module("@web/lib/logger.ts", () => ({
  logger: {
    error: (scope: string, event: string) => logged.push({ scope, event }),
    warn: () => {},
    info: () => {},
    debug: () => {},
  },
}));
mock.module("sonner", () => ({
  toast: {
    error: (message: string) => toasts.push(message),
    success: () => {},
    info: () => {},
  },
}));

const { GenUIFallback, registry } = await import("@web/features/genui/registry.tsx");

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

function renderSpec(spec: unknown): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <JSONUIProvider registry={registry}>
        <Renderer registry={registry} fallback={GenUIFallback} spec={spec as never} />
      </JSONUIProvider>,
    ),
  );
  mounted.push({ root, container });
  return container;
}

/** One-element spec with the given component type and props. */
function one(type: string, props: Record<string, unknown>): unknown {
  return { root: "main", elements: { main: { type, props, children: [] } } };
}

let openCalls: string[] = [];
const originalOpen = window.open;

beforeEach(() => {
  openCalls = [];
  logged.length = 0;
  toasts.length = 0;
  window.open = ((url: string) => {
    openCalls.push(String(url));
    return { opener: null } as unknown as Window;
  }) as typeof window.open;
});

afterEach(() => {
  window.open = originalOpen;
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

describe("GenUI registry", () => {
  it("registers an implementation for every catalog component", () => {
    const catalogNames = Object.keys(genUiComponentDefinitions).sort();
    const registryNames = Object.keys(registry).sort();
    expect(registryNames).toEqual(catalogNames);
    // 36 standard shadcn definitions + TBAi-owned components (Metric, CodeSnippet).
    expect(registryNames).toHaveLength(43);
  });

  it("renders a fixture spec through the real provider and renderer", () => {
    const container = renderSpec({
      root: "main",
      elements: {
        main: {
          type: "Card",
          props: { title: "Fixture card", description: "rendered" },
          children: ["text", "badge"],
        },
        text: { type: "Text", props: { text: "Hello from the registry" } },
        badge: { type: "Badge", props: { text: "ok" } },
      },
    });
    expect(container.textContent).toContain("Fixture card");
    expect(container.textContent).toContain("Hello from the registry");
    expect(container.textContent).toContain("ok");
  });

  it("renders the TBAi Metric tile with its label, value, delta and caption", () => {
    const container = renderSpec(
      one("Metric", {
        label: "Monthly active users",
        value: "12,480",
        delta: "+8.2%",
        trend: "up",
        caption: "from last month",
      }),
    );
    expect(container.querySelector("[data-genui-metric]")).not.toBeNull();
    expect(container.textContent).toContain("Monthly active users");
    expect(container.textContent).toContain("12,480");
    expect(container.textContent).toContain("+8.2%");
    expect(container.textContent).toContain("from last month");
  });

  it("renders the TBAi CodeSnippet: header, copy and the truncation note", async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writes: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (value: string) => void writes.push(value) },
    });
    try {
      const container = renderSpec(
        one("CodeSnippet", { code: "bun run verify", language: "bash", title: "Run the gates" }),
      );
      expect(container.querySelector("[data-genui-code-snippet]")).not.toBeNull();
      expect(container.textContent).toContain("Run the gates");
      expect(container.textContent).toContain("bun run verify");
      const copy = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Copy",
      );
      await act(async () => {
        copy?.click();
        await Promise.resolve();
      });
      expect(writes).toEqual(["bun run verify"]);

      const huge = "x".repeat(GENUI_MAX_SNIPPET_CHARS + 10);
      const truncated = renderSpec(
        one("CodeSnippet", { code: huge, language: "text", title: null }),
      );
      expect(truncated.textContent).toContain("Snippet truncated for display");
      // Display is truncated, but Copy still delivers the FULL source.
      const copyHuge = [...truncated.querySelectorAll("button")].find(
        (button) => button.textContent === "Copy",
      );
      await act(async () => {
        copyHuge?.click();
        await Promise.resolve();
      });
      expect(writes.at(-1)).toBe(huge);
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("deduplicates ChoiceCard options by value (first wins)", async () => {
    const container = renderSpec(
      one("ChoiceCard", {
        title: "Pick one",
        options: ["A", "A", "B"],
        multiple: false,
        allowNote: false,
        value: null,
        note: null,
      }),
    );
    const card = container.querySelector("[data-genui-choice-card]");
    const buttons = [...(card?.querySelectorAll("button") ?? [])];
    expect(buttons).toHaveLength(2);
    await act(async () => {
      buttons[0]?.click();
    });
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(buttons[1]?.getAttribute("aria-pressed")).toBe("false");
  });

  it("renders the TBAi ChoiceCard and toggles options without a binding", async () => {
    const container = renderSpec(
      one("ChoiceCard", {
        title: "Which environment?",
        options: ["Staging", "Production"],
        multiple: false,
        allowNote: true,
        value: null,
        note: null,
      }),
    );
    expect(container.querySelector("[data-genui-choice-card]")).not.toBeNull();
    expect(container.textContent).toContain("Which environment?");
    const staging = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Staging"),
    );
    await act(async () => staging?.click());
    expect(staging?.getAttribute("aria-pressed")).toBe("true");
    // Single-select: the other option is not selected.
    const production = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Production"),
    );
    await act(async () => production?.click());
    expect(production?.getAttribute("aria-pressed")).toBe("true");
    expect(staging?.getAttribute("aria-pressed")).toBe("false");
  });

  it("writes a ChoiceCard selection through $bindState", async () => {
    const container = renderSpec({
      root: "main",
      state: { choice: null },
      elements: {
        main: {
          type: "ChoiceCard",
          props: {
            title: "Pick one",
            options: ["A", "B"],
            value: { $bindState: "/choice" },
          },
          children: [],
        },
      },
    });
    const optionB = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("B"),
    );
    await act(async () => optionB?.click());
    expect(optionB?.getAttribute("aria-pressed")).toBe("true");
  });

  it("isolates a malformed $format in one element", () => {
    const container = renderSpec({
      root: "main",
      elements: {
        main: { type: "Card", props: { title: "Kept card" }, children: ["bad", "good"] },
        bad: {
          type: "Text",
          props: { text: { $format: 10, style: "currency", currency: "NOT_A_CURRENCY" } },
        },
        good: { type: "Text", props: { text: "still here" } },
      },
    });
    // The bad element's RangeError stays inside its own boundary.
    expect(container.textContent).toContain("Kept card");
    expect(container.textContent).toContain("still here");
  });

  /** Polls for a selector while the nested lazy chunk resolves. */
  async function waitForSelector(target: HTMLElement, selector: string): Promise<Element | null> {
    const deadline = Date.now() + 20000;
    let found: Element | null = null;
    while (Date.now() < deadline && found === null) {
      found = target.querySelector(selector);
      if (found === null) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 25));
        });
      }
    }
    return found;
  }

  it("stretches a vertical Stack with no align by default", () => {
    const stackOf = (props: Record<string, unknown>): string => {
      const container = renderSpec({
        root: "main",
        elements: {
          main: { type: "Stack", props, children: ["label"] },
          label: { type: "Text", props: { text: "stretched" } },
        },
      });
      const stack = [...container.querySelectorAll("div")].find((element) =>
        element.className.includes("flex-col"),
      );
      return stack?.className ?? "";
    };
    // Explicit vertical, absent direction, and null align all mean "no align
    // was chosen", so the upstream items-start default must not shrink them.
    for (const props of [
      { direction: "vertical" },
      {},
      { direction: "vertical", align: null },
    ] as Array<Record<string, unknown>>) {
      const className = stackOf(props);
      expect(className).toContain("items-stretch");
      expect(className).not.toContain("items-start");
    }
  });

  it("keeps an explicit align on a vertical Stack", () => {
    const container = renderSpec({
      root: "main",
      elements: {
        main: {
          type: "Stack",
          props: { direction: "vertical", align: "start" },
          children: ["label"],
        },
        label: { type: "Text", props: { text: "aligned start" } },
      },
    });
    const stack = [...container.querySelectorAll("div")].find((element) =>
      element.className.includes("flex-col"),
    );
    expect(stack?.className).toContain("items-start");
    expect(stack?.className).not.toContain("items-stretch");
  });

  it("leaves a horizontal Stack unchanged", () => {
    const container = renderSpec({
      root: "main",
      elements: {
        main: { type: "Stack", props: { direction: "horizontal" }, children: ["label"] },
        label: { type: "Text", props: { text: "row" } },
      },
    });
    const stack = [...container.querySelectorAll("div")].find((element) =>
      element.className.includes("flex-row"),
    );
    expect(stack?.className).toContain("flex-row");
    expect(stack?.className).toContain("items-start");
    expect(stack?.className).not.toContain("items-stretch");
  });

  const chartData = [
    { label: "A", value: 1 },
    { label: "B", value: 2 },
  ];
  for (const kind of ["BarChart", "LineChart", "AreaChart", "PieChart"] as const) {
    it(`resolves a ${kind} chart through the nested lazy boundary`, async () => {
      const container = renderSpec(one(kind, { data: chartData }));
      const chart = await waitForSelector(container, `[data-genui-chart="${kind}"]`);
      expect(chart).not.toBeNull();
      expect(chart?.className).toContain("w-full");
      expect(chart?.className).toContain("min-w-0");
      // Fallback contract: happy-dom has no layout, so a CSS-sized
      // (responsive) chart cannot be exercised geometrically here - its
      // ResizeObserver reports 0. What can be asserted is the style Recharts
      // forwards from `responsive` + `style={{ width: "100%", height: h }}`
      // onto its .recharts-wrapper div (default height 220).
      const wrapper = chart?.querySelector(".recharts-wrapper");
      expect(wrapper).toBeInstanceOf(HTMLElement);
      expect((wrapper as HTMLElement).style.width).toBe("100%");
      expect((wrapper as HTMLElement).style.height).toBe("220px");
    }, 30000);
  }

  it("colors Pie sectors and legend icons per data entry, in PALETTE order", async () => {
    const container = renderSpec(one("PieChart", { data: chartData }));
    await waitForSelector(container, '[data-genui-chart="PieChart"]');
    // Recharts animates sectors in, so poll until every sector exists.
    // happy-dom does render them (unlike a CSS-layout-only surface): the
    // exact fill attributes are observable and are the contract asserted.
    const deadline = Date.now() + 20000;
    let sectorPaths: Element[] = [];
    while (Date.now() < deadline && sectorPaths.length < chartData.length) {
      sectorPaths = [...container.querySelectorAll(".recharts-pie-sector path")];
      if (sectorPaths.length < chartData.length) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 25));
        });
      }
    }
    // ChartKit's PALETTE, in order: a data-level `fill` per entry is the only
    // source that colors both the sectors and the legend icons (the
    // deprecated Cell path colors sectors but not through the entry).
    const PALETTE = [
      "var(--primary)",
      "var(--success)",
      "var(--warning)",
      "var(--destructive)",
      "var(--link)",
      "var(--muted-foreground)",
    ];
    const expected = chartData.map((_, index) => PALETTE[index]);
    expect(sectorPaths.map((path) => path.getAttribute("fill"))).toEqual(expected);
    const legendIcons = [...container.querySelectorAll(".recharts-legend-icon")];
    expect(legendIcons.map((icon) => icon.getAttribute("fill"))).toEqual(expected);
  }, 30000);

  it("keeps the Pie legend in data order (no alphabetical item sort)", async () => {
    // Labels deliberately anti-alphabetical (with one duplicate): the default
    // Legend itemSorter:'value' reorders by label while <Pie> keeps data
    // order, so legend icons would stop matching their own sectors.
    const data = [
      { label: "Zeta", value: 3 },
      { label: "Alpha", value: 2 },
      { label: "Zeta", value: 1 },
    ];
    const container = renderSpec(one("PieChart", { data }));
    await waitForSelector(container, '[data-genui-chart="PieChart"]');
    const deadline = Date.now() + 20000;
    let sectors: Element[] = [];
    let legendIcons: Element[] = [];
    while (
      Date.now() < deadline &&
      (sectors.length < data.length || legendIcons.length < data.length)
    ) {
      sectors = [...container.querySelectorAll(".recharts-pie-sector path")];
      legendIcons = [...container.querySelectorAll(".recharts-legend-icon")];
      if (sectors.length < data.length || legendIcons.length < data.length) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 25));
        });
      }
    }
    const sectorFills = sectors.map((path) => path.getAttribute("fill"));
    expect(sectorFills).toEqual(["var(--primary)", "var(--success)", "var(--warning)"]);
    expect(legendIcons.map((icon) => icon.getAttribute("fill"))).toEqual(sectorFills);
  }, 30000);

  it("notes truncated chart data", async () => {
    const many = Array.from({ length: 205 }, (_, index) => ({
      label: `p${index}`,
      value: index,
    }));
    const container = renderSpec(one("BarChart", { data: many }));
    expect(await waitForSelector(container, '[data-genui-chart="BarChart"]')).not.toBeNull();
    expect(container.textContent).toContain("Some points were dropped");
  }, 30000);

  it("falls back to the series key when its label is empty", async () => {
    const container = renderSpec(
      one("BarChart", { data: chartData, series: [{ key: "messages", label: "" }] }),
    );
    expect(await waitForSelector(container, '[data-genui-chart="BarChart"]')).not.toBeNull();
    expect(container.textContent).toContain("messages");
  }, 30000);

  it("renders a readable message for invalid chart data", () => {
    const container = renderSpec(
      one("BarChart", { data: [{ label: "A", value: "not-a-number" }] }),
    );
    expect(container.textContent).toContain("Chart data is empty or invalid");
  });

  it("renders the readable fallback for an unknown component type", () => {
    const container = renderSpec(one("NotARealComponent", { title: "Mystery" }));
    expect(container.querySelector('[data-genui-fallback="NotARealComponent"]')).not.toBeNull();
    expect(container.textContent).toContain("Mystery");
  });

  it("blocks a type-confused image src instead of coercing it", () => {
    const container = renderSpec(one("Image", { src: ["https://evil.example/x.png"], alt: "x" }));
    expect(container.querySelector('[data-genui-blocked-url="image"]')).not.toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });

  it("blocks a type-confused avatar src", () => {
    const container = renderSpec(one("Avatar", { src: 42, name: "Ada Lovelace" }));
    expect(container.querySelector('[data-genui-blocked-url="image"]')).not.toBeNull();
  });

  it("blocks a type-confused link href", () => {
    const container = renderSpec(
      one("Link", { label: "go", href: { url: "https://example.com" } }),
    );
    expect(container.querySelector('[data-genui-blocked-url="link"]')).not.toBeNull();
    expect(container.querySelector("a")).toBeNull();
  });

  it("keeps the upstream placeholder for an absent image src", () => {
    const container = renderSpec(one("Image", { src: null, alt: "placeholder alt" }));
    // The library's own empty state: no img, the alt text shown.
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("placeholder alt");
  });

  it("keeps the dead anchor for an absent link href", () => {
    const container = renderSpec(one("Link", { label: "nowhere", href: null }));
    const anchor = container.querySelector("a");
    expect(anchor).not.toBeNull();
    expect(anchor?.getAttribute("href")).toBe("#");
    act(() => {
      anchor?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(openCalls).toEqual([]);
  });

  it("treats an empty URL string as absent for all three wrappers", () => {
    // One rule: "" (or whitespace) is "no URL" - upstream placeholder, never a
    // blocked notice.
    const image = renderSpec(one("Image", { src: "", alt: "empty image alt" }));
    expect(image.querySelector("img")).toBeNull();
    expect(image.querySelector("[data-genui-blocked-url]")).toBeNull();
    expect(image.textContent).toContain("empty image alt");

    const avatar = renderSpec(one("Avatar", { src: "", name: "Ada Lovelace" }));
    expect(avatar.querySelector("[data-genui-blocked-url]")).toBeNull();
    expect(avatar.textContent).toContain("AL");

    const link = renderSpec(one("Link", { label: "blank", href: "" }));
    const anchor = link.querySelector("a");
    expect(link.querySelector("[data-genui-blocked-url]")).toBeNull();
    // Upstream's own empty-value behavior is kept: `"" ?? "#"` stays "" (the
    // library uses nullish coalescing), while null renders "#".
    expect(anchor?.getAttribute("href")).toBe("");
    act(() => {
      anchor?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(openCalls).toEqual([]);
  });

  it("treats a whitespace-only URL as absent (upstream sees an empty string)", () => {
    // Upstream branches on truthiness, so "   " would render an img; the
    // wrapper rewrites it to "" first.
    const image = renderSpec(one("Image", { src: "   ", alt: "whitespace alt" }));
    expect(image.querySelector("img")).toBeNull();
    expect(image.textContent).toContain("whitespace alt");

    const avatar = renderSpec(one("Avatar", { src: "   ", name: "Ada Lovelace" }));
    expect(avatar.textContent).toContain("AL");

    const link = renderSpec(one("Link", { label: "blank", href: "   " }));
    expect(link.querySelector("a")?.getAttribute("href")).toBe("");
  });

  it("does not open on a middle-button click event", () => {
    const container = renderSpec(one("Link", { label: "go", href: "https://example.com/page" }));
    const anchor = container.querySelector("a");
    expect(anchor).not.toBeNull();
    act(() => {
      anchor?.dispatchEvent(
        new MouseEvent("click", { button: 1, bubbles: true, cancelable: true }),
      );
    });
    // Middle-click is auxclick's job; the click handler must ignore it.
    expect(openCalls).toEqual([]);
  });

  it("opens exactly once on auxclick button 1 and prevents default", () => {
    const container = renderSpec(one("Link", { label: "go", href: "https://example.com/page" }));
    const anchor = container.querySelector("a");
    expect(anchor).not.toBeNull();
    const auxclick = new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true });
    act(() => {
      anchor?.dispatchEvent(auxclick);
    });
    expect(auxclick.defaultPrevented).toBe(true);
    expect(openCalls).toEqual(["https://example.com/page"]);
  });

  it("opens a normalized link the string-prefix check would have missed", () => {
    const container = renderSpec(one("Link", { label: "go", href: "HTTPS://EXAMPLE.COM" }));
    const anchor = container.querySelector("a");
    expect(anchor).not.toBeNull();
    act(() => {
      anchor?.dispatchEvent(
        new MouseEvent("click", { button: 0, bubbles: true, cancelable: true }),
      );
    });
    expect(openCalls).toEqual(["https://example.com/"]);
  });

  it("reports a blocked popup through the logger and a toast", async () => {
    window.open = (() => null) as typeof window.open;
    const container = renderSpec(one("Link", { label: "go", href: "https://example.com" }));
    act(() => {
      container
        .querySelector("a")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    // The open failure settles in a microtask.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(logged.some((entry) => entry.event === "genui_link_open_failed")).toBe(true);
    expect(toasts).toContain("Could not open link.");
  });
});
