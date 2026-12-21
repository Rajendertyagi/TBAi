/**
 * Shared geometry for the Windows desktop window chrome.
 * Single source of truth so the top-bar clusters (sidebar toggle / search /
 * chat tabs / workbench + status toggles / window controls) and the column
 * reservations that clear them always agree - and so no layout magic numbers
 * live inline in components.
 *
 * The cluster sizes below are measured at the 16px base root size. Their
 * contents are styled with rem-based utilities, so they GROW with the
 * interface font size; the reserves are therefore minimums, never fixed
 * widths (at a 24px root the right cluster is 96px, not 64px).
 *
 * Windows-only: the app ships as a frameless (`decorations: false`) Windows
 * x64 window, so there are no macOS traffic lights or Linux resize grips to
 * account for. Reserves are computed from these tokens and published as CSS
 * variables by `lib/chrome-vars.ts`; components consume `var(--…)` classes.
 */

/** Height of the title / tab strip band. */
export const TITLE_BAR_HEIGHT = 40;

/** Width of the ActivityBar (the left icon rail). */
export const ACTIVITY_BAR_WIDTH = 48;

/** Width of one native-style caption button (min / max / close). */
export const CAPTION_BUTTON_WIDTH = 46;

/**
 * Caption-button strip occupying the window's top-right (Tauri only).
 *
 * Derived from the button width rather than written as a literal, because it is
 * exactly the three caption buttons side by side. An earlier revision declared
 * the same 138px twice under two names; only one was ever read.
 */
export const WINDOW_CAPTION_WIDTH = CAPTION_BUTTON_WIDTH * 3;

/** Left cluster: sidebar toggle + search (two icon buttons + padding). */
export const LEFT_CHROME_CLUSTER = 80;

/**
 * Right cluster: workbench + status-bar toggles and their padding.
 *
 * Measured from `RightEdgeChrome`'s classes: two 24 px buttons
 * (16 px icon + p-1 = 4 px per side) = 48, the gap-1 between them = 4,
 * and pr-3 = 12, so 48 + 4 + 12 = 64. The caption-button strip is NOT
 * included here - `rightChromeReserve` adds it for the Tauri desktop.
 */
export const RIGHT_CHROME_CLUSTER = 64;

/** Default / bounds for the conversation sidebar width (px). */
export const SIDEBAR_DEFAULT_WIDTH = 224;
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 480;

/** Default / bounds for the right workbench width (px). */
export const RIGHT_PANEL_DEFAULT_WIDTH = 420;
export const RIGHT_PANEL_MIN_WIDTH = 340;
export const RIGHT_PANEL_MAX_WIDTH = 1100;

/** Keyboard resize step for the workbench separator (px). */
export const RIGHT_PANEL_RESIZE_STEP = 16;

/**
 * The chat column's floor. When the window cannot fit the navigator and the
 * workbench without squeezing chat below this, the workbench floats over the
 * chat instead of shrinking it further.
 */
export const CHAT_FLOOR_WIDTH = 400;

/**
 * Expanded width of the left chrome overlay while the conversation search
 * input is open (toggle button + input + clear button + padding). Consumed
 * via the `--left-chrome-width` CSS variable — never referenced as a literal
 * in components.
 */
export const CHROME_SEARCH_EXPANDED_WIDTH = 240;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Width the window's left-edge column reserves for the left overlay
 * (toggle + search cluster).
 */
export function leftChromeReserve(): number {
  return LEFT_CHROME_CLUSTER;
}

/**
 * Full width of the left overlay: the reserved cluster, or the expanded
 * search width while the conversation search input is open (whichever is
 * wider). Single place that decides the overlay geometry; components consume
 * it through `--left-chrome-width`.
 */
export function leftChromeWidth(searchOpen: boolean): number {
  if (!searchOpen) return leftChromeReserve();
  return Math.max(LEFT_CHROME_CLUSTER, CHROME_SEARCH_EXPANDED_WIDTH);
}

/**
 * Width the window's right-edge column reserves for the right overlay.
 * `captionStrip` adds the native caption-button strip (frameless Windows
 * desktop); the browser reserves only the button cluster.
 */
export function rightChromeReserve(captionStrip: boolean): number {
  return RIGHT_CHROME_CLUSTER + (captionStrip ? WINDOW_CAPTION_WIDTH : 0);
}
