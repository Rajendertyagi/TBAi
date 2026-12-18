import {
  ACTIVITY_BAR_WIDTH,
  CAPTION_BUTTON_WIDTH,
  TITLE_BAR_HEIGHT,
  leftChromeWidth,
  rightChromeReserve,
} from "./window-chrome";

/**
 * Writes chrome geometry CSS variables from the token layer
 * (`window-chrome.ts`, `config/chat.ts`). Components size themselves with
 * `w-[var(--…)]` / `h-[var(--…)]` / `right-[var(--…)]` classes — this module
 * is the only place that turns token numbers into styles, so no inline
 * `style=` props or hardcoded widths leak into components.
 *
 * Variables owned here:
 * - `--sidebar-width` — resizable conversation sidebar.
 * - `--right-panel-width` — resizable right workbench pane.
 * - `--left-chrome-width` — left top-bar cluster (sidebar toggle + search,
 *   widening while the search input is open).
 * - `--right-chrome-reserve` — right top-bar cluster + caption buttons, the
 *   width of the bar's `[RightEdgeChrome][WindowControls]` group.
 * - `--title-bar-height` — h-10 band shared by the top bar, the sidebar
 *   header and the right-panel header.
 * - `--activity-bar-width` — left icon rail.
 * - `--caption-button-width` — one caption button (3 × = controls strip).
 * - `--chat-column-width` — the centred chat column shared by the transcript,
 *   the composer dock and the welcome screen.
 */
export interface ChromeVars {
  sidebarWidth: number;
  rightPanelWidth: number;
  chatColumnWidth: number;
  searchOpen: boolean;
  /** Frameless Windows caption-button strip (Tauri only). */
  captionStrip: boolean;
}

export function syncChromeVars(vars: ChromeVars): void {
  const root = document.documentElement.style;
  root.setProperty("--sidebar-width", `${vars.sidebarWidth}px`);
  root.setProperty("--right-panel-width", `${vars.rightPanelWidth}px`);
  root.setProperty("--chat-column-width", `${vars.chatColumnWidth}px`);
  root.setProperty("--left-chrome-width", `${leftChromeWidth(vars.searchOpen)}px`);
  root.setProperty("--right-chrome-reserve", `${rightChromeReserve(vars.captionStrip)}px`);
  root.setProperty("--title-bar-height", `${TITLE_BAR_HEIGHT}px`);
  root.setProperty("--activity-bar-width", `${ACTIVITY_BAR_WIDTH}px`);
  root.setProperty("--caption-button-width", `${CAPTION_BUTTON_WIDTH}px`);
}
