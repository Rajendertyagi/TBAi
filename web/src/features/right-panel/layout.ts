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

/**
 * Which pane the user last acted on while the workbench floats at a narrow
 * width. It only records intent for the current session: it is never persisted
 * with the layout preferences.
 */
export type NarrowPriority = "workbench" | "sidebar";

/** Everything the dock-vs-float decision depends on (all px except the flags). */
export interface RightPanelFitInput {
  /** Current window width. */
  windowWidth: number;
  sidebarVisible: boolean;
  sidebarWidth: number;
  rightPanelWidth: number;
  /**
   * Last user action among the two panes - opening the workbench or opening
   * the navigator. TRANSIENT: kept in the desktop layout store for this
   * session only, never written to persisted preferences. Omitted means
   * "workbench", so a fresh launch favours the workbench.
   */
  narrowPriority?: NarrowPriority;
}

/**
 * What the workbench should do for one window width. Every field is derived
 * from `RightPanelFitInput`; nothing here writes state, so the sidebar
 * directives are transient by construction.
 */
export interface RightPanelLayout {
  /** The workbench overlays the chat instead of taking a flex column. */
  floating: boolean;
  /**
   * The navigator's column is not available to the workbench this frame: the
   * float width was computed as if the sidebar were collapsed. TRANSIENT - the
   * caller must never write it back to the persisted sidebar preference.
   */
  collapseSidebar: boolean;
  /**
   * The workbench renders nothing this frame because the navigator is open and
   * the two cannot coexist at this width. It reappears when the sidebar closes.
   */
  suppressWorkbench: boolean;
  /** Effective workbench width for this frame, in px. */
  width: number;
}

/** Clamp a requested workbench width into the persisted token bounds. */
export function clampRightPanelWidth(width: number): number {
  return clamp(width, RIGHT_PANEL_MIN_WIDTH, RIGHT_PANEL_MAX_WIDTH);
}

/** Width the navigator actually occupies (0 while hidden). */
function navigatorWidth(input: RightPanelFitInput): number {
  return input.sidebarVisible ? input.sidebarWidth : 0;
}

/**
 * Width the chat column keeps when the navigator and the workbench are both
 * docked. The ActivityBar is always present, so it is always subtracted.
 */
export function chatWidthBesideWorkbench(input: RightPanelFitInput): number {
  return input.windowWidth - ACTIVITY_BAR_WIDTH - navigatorWidth(input) - input.rightPanelWidth;
}

/**
 * True when docking would push the chat below its floor. The workbench then
 * floats over the chat instead of squeezing it - the chat never renders
 * narrower than `CHAT_FLOOR_WIDTH` because of the workbench.
 */
export function shouldFloatRightPanel(input: RightPanelFitInput): boolean {
  return chatWidthBesideWorkbench(input) < CHAT_FLOOR_WIDTH;
}

/**
 * Resolve the workbench's width and transient visibility for one window.
 *
 * Precedence, in order:
 * 1. Docked while the chat keeps its floor: the stored width is used as-is and
 *    no transient flag is set.
 * 2. Floating with room beside the navigator: the width shrinks to the space
 *    left of the window, but never below the navigator/ActivityBar.
 * 3. Floating too narrow for `ActivityBar + navigator + RIGHT_PANEL_MIN_WIDTH`:
 *    the two panes cannot share the window, so the LAST user action wins
 *    (`narrowPriority`). Opening the workbench gives it the window - the
 *    navigator's column is transiently unavailable and the width is bounded by
 *    the ActivityBar. Opening the navigator keeps its column and suppresses
 *    the floating workbench instead.
 *
 * Pure: the stored width, the persisted sidebar preference and the transient
 * priority are only read, never written. Returns the full layout decision for
 * the caller.
 */
export function resolveRightPanelLayout(input: RightPanelFitInput): RightPanelLayout {
  if (!shouldFloatRightPanel(input)) {
    return {
      floating: false,
      collapseSidebar: false,
      suppressWorkbench: false,
      width: input.rightPanelWidth,
    };
  }

  const roomBesideNavigator = input.windowWidth - ACTIVITY_BAR_WIDTH - navigatorWidth(input);
  if (roomBesideNavigator >= RIGHT_PANEL_MIN_WIDTH) {
    return {
      floating: true,
      collapseSidebar: false,
      suppressWorkbench: false,
      width: Math.min(input.rightPanelWidth, roomBesideNavigator),
    };
  }

  // Last action wins: the navigator just took the priority, so it keeps its
  // column and the workbench yields. The width is bounded to the navigator's
  // remainder for honesty, though a suppressed pane renders nothing.
  if ((input.narrowPriority ?? "workbench") === "sidebar" && input.sidebarVisible) {
    return {
      floating: true,
      collapseSidebar: false,
      suppressWorkbench: true,
      width: Math.max(0, Math.min(input.rightPanelWidth, roomBesideNavigator)),
    };
  }

  // The workbench has the priority: the navigator gives up its column
  // transiently (its persisted preference is untouched) and the float is
  // bounded by the ActivityBar. Below the minimum the ActivityBar boundary
  // wins over the width token, so a tiny window may render narrower than
  // RIGHT_PANEL_MIN_WIDTH - but never over the ActivityBar.
  return {
    floating: true,
    collapseSidebar: true,
    suppressWorkbench: false,
    width: Math.max(0, Math.min(input.rightPanelWidth, input.windowWidth - ACTIVITY_BAR_WIDTH)),
  };
}
