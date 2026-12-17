import {
  ACTIVITY_BAR_WIDTH,
  CHAT_FLOOR_WIDTH,
  RIGHT_PANEL_MAX_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
  clamp,
} from "../../lib/window-chrome";

/**
 * Pure geometry for the hoisted right workbench. No React, no store, no DOM:
 * the shell feeds it live numbers and the tests feed it explicit ones.
 */

/** Everything the dock-vs-float decision depends on (all px except the flag). */
export interface RightPanelFitInput {
  /** Current window width. */
  windowWidth: number;
  sidebarVisible: boolean;
  sidebarWidth: number;
  rightPanelWidth: number;
}

/** Clamp a requested workbench width into the persisted token bounds. */
export function clampRightPanelWidth(width: number): number {
  return clamp(width, RIGHT_PANEL_MIN_WIDTH, RIGHT_PANEL_MAX_WIDTH);
}

/**
 * Width the chat column keeps when the navigator and the workbench are both
 * docked. The ActivityBar is always present, so it is always subtracted.
 */
export function chatWidthBesideWorkbench(input: RightPanelFitInput): number {
  const navigatorWidth = input.sidebarVisible ? input.sidebarWidth : 0;
  return input.windowWidth - ACTIVITY_BAR_WIDTH - navigatorWidth - input.rightPanelWidth;
}

/**
 * True when docking would push the chat below its floor. The workbench then
 * floats over the chat instead of squeezing it - the chat never renders
 * narrower than `CHAT_FLOOR_WIDTH` because of the workbench.
 */
export function shouldFloatRightPanel(input: RightPanelFitInput): boolean {
  return chatWidthBesideWorkbench(input) < CHAT_FLOOR_WIDTH;
}
