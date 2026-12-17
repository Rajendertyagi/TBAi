import { describe, expect, it } from "bun:test";
import {
  chatWidthBesideWorkbench,
  clampRightPanelWidth,
  shouldFloatRightPanel,
  type RightPanelFitInput,
} from "@web/features/right-panel/layout";
import {
  ACTIVITY_BAR_WIDTH,
  CHAT_FLOOR_WIDTH,
  RIGHT_PANEL_MAX_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
} from "@web/lib/window-chrome";

/**
 * Pure geometry of the hoisted workbench: width clamping, the chat floor and
 * the dock-vs-float decision. No DOM is needed - the shell feeds these helpers
 * live numbers, so explicit numbers are the whole contract.
 */

function fit(overrides: Partial<RightPanelFitInput> = {}): RightPanelFitInput {
  return {
    windowWidth: 1280,
    sidebarVisible: true,
    sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
    rightPanelWidth: 420,
    ...overrides,
  };
}

describe("clampRightPanelWidth", () => {
  it("keeps values inside the bounds and clamps the edges", () => {
    expect(clampRightPanelWidth(500)).toBe(500);
    expect(clampRightPanelWidth(RIGHT_PANEL_MIN_WIDTH)).toBe(RIGHT_PANEL_MIN_WIDTH);
    expect(clampRightPanelWidth(RIGHT_PANEL_MAX_WIDTH)).toBe(RIGHT_PANEL_MAX_WIDTH);
    expect(clampRightPanelWidth(1)).toBe(RIGHT_PANEL_MIN_WIDTH);
    expect(clampRightPanelWidth(99_999)).toBe(RIGHT_PANEL_MAX_WIDTH);
  });
});

describe("chat width beside the workbench", () => {
  it("subtracts the activity bar, the visible navigator and the workbench", () => {
    expect(chatWidthBesideWorkbench(fit())).toBe(
      1280 - ACTIVITY_BAR_WIDTH - SIDEBAR_DEFAULT_WIDTH - 420,
    );
  });

  it("gives the chat the navigator's width back when the sidebar is hidden", () => {
    expect(chatWidthBesideWorkbench(fit({ sidebarVisible: false }))).toBe(
      1280 - ACTIVITY_BAR_WIDTH - 420,
    );
  });
});

describe("the >= 400 px chat floor decides dock vs float", () => {
  it("docks while the chat stays at or above the floor", () => {
    const exactlyAtFloor = fit({
      rightPanelWidth: 1280 - ACTIVITY_BAR_WIDTH - SIDEBAR_DEFAULT_WIDTH - CHAT_FLOOR_WIDTH,
    });
    expect(chatWidthBesideWorkbench(exactlyAtFloor)).toBe(CHAT_FLOOR_WIDTH);
    expect(shouldFloatRightPanel(exactlyAtFloor)).toBe(false);
    expect(shouldFloatRightPanel(fit())).toBe(false);
  });

  it("floats one pixel below the floor", () => {
    const oneBelow = fit({
      rightPanelWidth: 1280 - ACTIVITY_BAR_WIDTH - SIDEBAR_DEFAULT_WIDTH - CHAT_FLOOR_WIDTH + 1,
    });
    expect(chatWidthBesideWorkbench(oneBelow)).toBe(CHAT_FLOOR_WIDTH - 1);
    expect(shouldFloatRightPanel(oneBelow)).toBe(true);
  });

  it("floats on a narrow window even with a modest panel", () => {
    expect(shouldFloatRightPanel(fit({ windowWidth: 800 }))).toBe(true);
    // 960: 960-48-224-420 = 268 -> float; hiding the 224px navigator gives
    // 492 -> dock again.
    expect(shouldFloatRightPanel(fit({ windowWidth: 960 }))).toBe(true);
    expect(shouldFloatRightPanel(fit({ windowWidth: 960, sidebarVisible: false }))).toBe(false);
  });

  it("never decides to float because of a panel narrower than the minimum", () => {
    expect(shouldFloatRightPanel(fit({ rightPanelWidth: RIGHT_PANEL_MIN_WIDTH }))).toBe(false);
  });
});
