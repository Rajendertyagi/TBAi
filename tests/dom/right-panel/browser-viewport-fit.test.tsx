/**
 * Fit-to-panel wiring (P3b slice 3): the panel area is measured on open and on
 * tab switch, ResizeObserver reports are debounced to the latest size, a
 * preset posts immediately and stops Fit from following the panel, and every
 * request is clamped. The hook is real; only its size source, its sender, the
 * observer and the clock are test doubles.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { FIT_DEBOUNCE_MS, useViewportFit } from "@web/features/right-panel/browser/useViewportFit";
import type { BrowserViewportSize } from "@web/features/right-panel/browser/viewportFit";

/** Controllable ResizeObserver: the test decides when and with what. */
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly targets: Element[] = [];
  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.targets.push(target);
  }

  unobserve(): void {}

  disconnect(): void {}

  fire(target: Element, width: number, height: number): void {
    this.callback(
      [{ target, contentRect: { width, height } } as ResizeObserverEntry],
      this as unknown as ResizeObserver,
    );
  }
}

const projectA = { kind: "project", folderId: "folder-a" } as const;

let calls: Array<{ tabId: string; size: BrowserViewportSize }> = [];
let hostSize: BrowserViewportSize = { width: 800, height: 600 };

function Harness({ tabId }: { tabId: string }) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const view = useViewportFit({
    live: true,
    tabId,
    scopeRef: projectA,
    viewportRef,
    measure: () => hostSize,
    send: (_scope, size) => {
      calls.push({ tabId, size });
    },
    debounceMs: FIT_DEBOUNCE_MS,
  });
  return (
    <div>
      <div ref={viewportRef} data-testid="fit-host" />
      <span data-testid="fit-mode">{view.mode}</span>
      <button type="button" data-testid="preset-fit" onClick={() => view.selectPreset("fit")}>
        fit
      </button>
      <button
        type="button"
        data-testid="preset-desktop"
        onClick={() => view.selectPreset("desktop")}
      >
        desktop
      </button>
    </div>
  );
}

let container: HTMLElement;
let root: Root;

function mount(tabId = "tab-1"): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(<Harness tabId={tabId} />);
  });
}

function switchTab(tabId: string): void {
  act(() => root.render(<Harness tabId={tabId} />));
}

function advance(ms: number): void {
  act(() => {
    jest.advanceTimersByTime(ms);
  });
}

function clickPreset(testId: "preset-fit" | "preset-desktop"): void {
  act(() =>
    container
      .querySelector<HTMLElement>(`[data-testid="${testId}"]`)!
      .dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
}

function fireResize(width: number, height: number): void {
  const observer = FakeResizeObserver.instances.at(-1)!;
  const target = observer.targets.at(-1)!;
  act(() => observer.fire(target, width, height));
}

const originalResizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");

beforeEach(() => {
  jest.useFakeTimers();
  FakeResizeObserver.instances = [];
  calls = [];
  hostSize = { width: 800, height: 600 };
  Object.defineProperty(globalThis, "ResizeObserver", {
    value: FakeResizeObserver,
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
  jest.useRealTimers();
  if (originalResizeObserver) {
    Object.defineProperty(globalThis, "ResizeObserver", originalResizeObserver);
  }
});

describe("fit on open", () => {
  it("posts the measured panel size only after the debounce", () => {
    mount();
    advance(FIT_DEBOUNCE_MS - 1);
    expect(calls).toHaveLength(0);
    advance(1);
    expect(calls).toEqual([{ tabId: "tab-1", size: { width: 800, height: 600 } }]);
  });

  it("never re-posts the same size, and clamps a huge panel", () => {
    hostSize = { width: 5000, height: 3000 };
    mount();
    advance(FIT_DEBOUNCE_MS);
    advance(1000);
    expect(calls).toEqual([{ tabId: "tab-1", size: { width: 1440, height: 900 } }]);
  });
});

describe("tab switch", () => {
  it("re-applies fit for the newly shown tab", () => {
    mount("tab-1");
    advance(FIT_DEBOUNCE_MS);
    switchTab("tab-2");
    advance(FIT_DEBOUNCE_MS);
    expect(calls.map((call) => call.tabId)).toEqual(["tab-1", "tab-2"]);
  });
});

describe("panel resize", () => {
  it("debounces to the latest observed size", () => {
    mount();
    advance(FIT_DEBOUNCE_MS);
    calls = [];

    fireResize(700, 500);
    advance(100);
    fireResize(720, 520);
    advance(FIT_DEBOUNCE_MS - 1);
    expect(calls).toHaveLength(0);
    advance(1);
    expect(calls).toEqual([{ tabId: "tab-1", size: { width: 720, height: 520 } }]);
  });
});

describe("presets", () => {
  it("posts a preset immediately and stops Fit from following the panel", () => {
    mount();
    advance(FIT_DEBOUNCE_MS);
    calls = [];

    clickPreset("preset-desktop");
    expect(calls).toEqual([{ tabId: "tab-1", size: { width: 1280, height: 800 } }]);
    expect(container.querySelector('[data-testid="fit-mode"]')?.textContent).toBe("desktop");

    fireResize(700, 500);
    advance(FIT_DEBOUNCE_MS * 2);
    expect(calls).toHaveLength(1);

    clickPreset("preset-fit");
    expect(calls.map((call) => call.size)).toEqual([
      { width: 1280, height: 800 },
      { width: 800, height: 600 },
    ]);
    expect(container.querySelector('[data-testid="fit-mode"]')?.textContent).toBe("fit");
  });
});
