import { describe, expect, it } from "bun:test";
import {
  resolveRightPanelLayout,
  type NarrowPriority,
  type RightPanelFitInput,
  type RightPanelLayout,
} from "@web/features/right-panel/layout";
import {
  ACTIVITY_BAR_WIDTH,
  CHAT_FLOOR_WIDTH,
  RIGHT_PANEL_DEFAULT_WIDTH,
  RIGHT_PANEL_MAX_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
} from "@web/lib/window-chrome";

/**
 * Bounds of the floating workbench: it never covers the ActivityBar or the
 * left navigator. When the window cannot hold both panes, the LAST user action
 * decides the winner (`narrowPriority`): opening the workbench collapses the
 * navigator column transiently; opening the navigator suppresses the
 * workbench. All numbers are explicit px: the function is pure, so the tests
 * are the whole contract.
 */

const NAVIGATOR = SIDEBAR_DEFAULT_WIDTH; // 224
const PRIORITIES: NarrowPriority[] = ["workbench", "sidebar"];

function fit(overrides: Partial<RightPanelFitInput> = {}): RightPanelFitInput {
  return {
    windowWidth: 1280,
    sidebarVisible: true,
    sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
    rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
    narrowPriority: "workbench",
    ...overrides,
  };
}

function resolve(overrides: Partial<RightPanelFitInput> = {}): RightPanelLayout {
  return resolveRightPanelLayout(fit(overrides));
}

describe("docked mode is unchanged", () => {
  it("keeps the stored width and sets no transient flag while the chat keeps its floor", () => {
    expect(resolve()).toEqual({
      floating: false,
      collapseSidebar: false,
      suppressWorkbench: false,
      width: RIGHT_PANEL_DEFAULT_WIDTH,
    });
  });

  it("docks exactly at the chat floor and floats one pixel past it", () => {
    const atFloor = 1280 - ACTIVITY_BAR_WIDTH - NAVIGATOR - CHAT_FLOOR_WIDTH;
    expect(resolve({ rightPanelWidth: atFloor }).floating).toBe(false);
    expect(resolve({ rightPanelWidth: atFloor }).width).toBe(atFloor);
    expect(resolve({ rightPanelWidth: atFloor + 1 }).floating).toBe(true);
  });

  it("never lets a docked panel be narrower than its stored width", () => {
    const input = fit({ windowWidth: 1600 });
    expect(resolve(input).width).toBe(input.rightPanelWidth);
  });

  it("ignores the narrow priority while both panes fit", () => {
    for (const narrowPriority of PRIORITIES) {
      expect(resolve({ narrowPriority })).toEqual({
        floating: false,
        collapseSidebar: false,
        suppressWorkbench: false,
        width: RIGHT_PANEL_DEFAULT_WIDTH,
      });
    }
  });
});

describe("floating with room beside the navigator", () => {
  it("shrinks a wide stored panel to the space left of the navigator", () => {
    const result = resolve({ rightPanelWidth: RIGHT_PANEL_MAX_WIDTH });
    expect(result).toEqual({
      floating: true,
      collapseSidebar: false,
      suppressWorkbench: false,
      width: 1280 - ACTIVITY_BAR_WIDTH - NAVIGATOR, // 1008
    });
  });

  it("gives the navigator's space back when the sidebar is hidden", () => {
    const result = resolve({
      windowWidth: 480,
      sidebarVisible: false,
      rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
    });
    expect(result).toEqual({
      floating: true,
      collapseSidebar: false,
      suppressWorkbench: false,
      width: RIGHT_PANEL_DEFAULT_WIDTH,
    });
    expect(resolve({ windowWidth: 480, sidebarVisible: false, rightPanelWidth: 1100 }).width).toBe(
      480 - ACTIVITY_BAR_WIDTH,
    );
  });

  it("treats the exact ActivityBar + minimum boundary as still fitting", () => {
    const windowWidth = ACTIVITY_BAR_WIDTH + RIGHT_PANEL_MIN_WIDTH; // 388, sidebar hidden
    const result = resolve({ windowWidth, sidebarVisible: false });
    expect(result.collapseSidebar).toBe(false);
    expect(result.suppressWorkbench).toBe(false);
    expect(result.width).toBe(RIGHT_PANEL_MIN_WIDTH);
  });

  it("keeps both panes when the navigator leaves enough room, whatever the priority", () => {
    for (const narrowPriority of PRIORITIES) {
      const result = resolve({
        windowWidth: 900,
        rightPanelWidth: RIGHT_PANEL_MAX_WIDTH,
        narrowPriority,
      });
      expect(result.floating).toBe(true);
      expect(result.collapseSidebar).toBe(false);
      expect(result.suppressWorkbench).toBe(false);
      expect(result.width).toBe(900 - ACTIVITY_BAR_WIDTH - NAVIGATOR);
    }
  });
});

describe("narrow float: the last user action wins", () => {
  it("workbench priority collapses the navigator and renders the workbench at 480 px", () => {
    const result = resolve({
      windowWidth: 480,
      rightPanelWidth: RIGHT_PANEL_MAX_WIDTH,
      narrowPriority: "workbench",
    });
    expect(result).toEqual({
      floating: true,
      collapseSidebar: true,
      suppressWorkbench: false,
      width: 480 - ACTIVITY_BAR_WIDTH, // 432
    });
  });

  it("sidebar priority keeps the navigator and suppresses the workbench at 480 px", () => {
    const result = resolve({
      windowWidth: 480,
      rightPanelWidth: RIGHT_PANEL_MAX_WIDTH,
      narrowPriority: "sidebar",
    });
    expect(result).toEqual({
      floating: true,
      collapseSidebar: false,
      suppressWorkbench: true,
      width: 480 - ACTIVITY_BAR_WIDTH - NAVIGATOR, // 208
    });
  });

  it("defaults to workbench priority when the signal is omitted", () => {
    const withoutSignal = resolve({ windowWidth: 480 });
    const explicit = resolve({ windowWidth: 480, narrowPriority: "workbench" });
    expect(withoutSignal).toEqual(explicit);
    expect(withoutSignal.collapseSidebar).toBe(true);
    expect(withoutSignal.suppressWorkbench).toBe(false);
  });

  it("always leaves exactly one pane standing when the two compete", () => {
    for (const narrowPriority of PRIORITIES) {
      const result = resolve({ windowWidth: 480, narrowPriority });
      expect(result.collapseSidebar || result.suppressWorkbench).toBe(true);
      expect(result.collapseSidebar && result.suppressWorkbench).toBe(false);
    }
  });

  it("keeps the stored width when it already fits beside the ActivityBar", () => {
    const result = resolve({ windowWidth: 480, rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH });
    expect(result.width).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
    expect(result.collapseSidebar).toBe(true);
    expect(result.suppressWorkbench).toBe(false);
  });

  it("transitions exactly at ActivityBar + navigator + minimum (612 px)", () => {
    const boundary = ACTIVITY_BAR_WIDTH + NAVIGATOR + RIGHT_PANEL_MIN_WIDTH;
    const atBoundary = resolve({ windowWidth: boundary });
    expect(atBoundary.collapseSidebar).toBe(false);
    expect(atBoundary.suppressWorkbench).toBe(false);
    expect(atBoundary.width).toBe(RIGHT_PANEL_MIN_WIDTH);

    const oneBelow = resolve({ windowWidth: boundary - 1 });
    expect(oneBelow.collapseSidebar).toBe(true);
    expect(oneBelow.suppressWorkbench).toBe(false);
    expect(oneBelow.width).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
  });

  it("does not suppress the workbench when the sidebar is already hidden", () => {
    for (const narrowPriority of PRIORITIES) {
      // 480 - 48 = 432 px beside the ActivityBar: the minimum still fits.
      const result = resolve({ windowWidth: 480, sidebarVisible: false, narrowPriority });
      expect(result.floating).toBe(true);
      expect(result.collapseSidebar).toBe(false);
      expect(result.suppressWorkbench).toBe(false);
      expect(result.width).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
    }
  });

  it("still bounds the float to the ActivityBar when hidden and very narrow", () => {
    const result = resolve({ windowWidth: 300, sidebarVisible: false });
    expect(result.collapseSidebar).toBe(true);
    expect(result.suppressWorkbench).toBe(false);
    expect(result.width).toBe(300 - ACTIVITY_BAR_WIDTH);
  });

  it("may go below the minimum width rather than cover the ActivityBar on a tiny window", () => {
    const result = resolve({ windowWidth: 300 });
    expect(result.width).toBe(300 - ACTIVITY_BAR_WIDTH); // 252 < 340
    expect(result.width).toBeLessThan(RIGHT_PANEL_MIN_WIDTH);
  });

  it("reports zero width when the window is narrower than the ActivityBar", () => {
    for (const narrowPriority of PRIORITIES) {
      expect(resolve({ windowWidth: 40, narrowPriority }).width).toBe(0);
      expect(resolve({ windowWidth: 0, narrowPriority }).width).toBe(0);
    }
  });
});

describe("invariants", () => {
  const widths = [0, 40, 300, 388, 480, 612, 800, 960, 1024, 1280, 1440, 1920, 2560];

  it("never exceeds the ActivityBar boundary and never goes negative", () => {
    for (const windowWidth of widths) {
      for (const sidebarVisible of [false, true]) {
        for (const narrowPriority of PRIORITIES) {
          const result = resolve({ windowWidth, sidebarVisible, narrowPriority });
          expect(result.width).toBeGreaterThanOrEqual(0);
          expect(result.width).toBeLessThanOrEqual(Math.max(0, windowWidth - ACTIVITY_BAR_WIDTH));
        }
      }
    }
  });

  it("never asks the sidebar to collapse and suppresses the workbench at the same time", () => {
    for (const windowWidth of widths) {
      for (const narrowPriority of PRIORITIES) {
        const result = resolve({ windowWidth, narrowPriority });
        expect(result.collapseSidebar && result.suppressWorkbench).toBe(false);
      }
    }
  });

  it("never covers the navigator while it is kept open", () => {
    for (const windowWidth of widths) {
      for (const narrowPriority of PRIORITIES) {
        const result = resolve({ windowWidth, sidebarVisible: true, narrowPriority });
        if (result.floating && !result.collapseSidebar && !result.suppressWorkbench) {
          expect(result.width).toBeLessThanOrEqual(windowWidth - ACTIVITY_BAR_WIDTH - NAVIGATOR);
        }
      }
    }
  });

  it("suppresses the workbench only for sidebar priority with the navigator visible", () => {
    for (const windowWidth of widths) {
      expect(
        resolve({ windowWidth, sidebarVisible: false, narrowPriority: "sidebar" })
          .suppressWorkbench,
      ).toBe(false);
      expect(
        resolve({ windowWidth, sidebarVisible: true, narrowPriority: "workbench" })
          .suppressWorkbench,
      ).toBe(false);
    }
    // At 480 the navigator is open and cannot share the window: only the
    // priority decides which pane survives.
    expect(resolve({ windowWidth: 480, narrowPriority: "workbench" }).suppressWorkbench).toBe(
      false,
    );
    expect(resolve({ windowWidth: 480, narrowPriority: "sidebar" }).suppressWorkbench).toBe(true);
  });

  it("never mutates its input and preserves the stored width across dock <-> float", () => {
    const input = fit({ windowWidth: 900, rightPanelWidth: 700 });
    const snapshot = { ...input };
    const floated = resolveRightPanelLayout(input);
    expect(input).toEqual(snapshot);
    // 900: chat = 900-48-224-700 < 0 -> float; room = 628 -> display shrinks.
    expect(floated.floating).toBe(true);
    expect(floated.width).toBe(900 - ACTIVITY_BAR_WIDTH - NAVIGATOR);

    // Back at a wide window the stored width is what renders again.
    const docked = resolveRightPanelLayout({ ...input, windowWidth: 1400 });
    expect(docked.floating).toBe(false);
    expect(docked.width).toBe(700);
  });
});
