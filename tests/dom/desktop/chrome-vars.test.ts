import { describe, expect, it, beforeEach } from "bun:test";
import { readFileSync } from "node:fs";
import { CHAT_WIDTH_ORDER, chatColumnWidth } from "@web/config/chat";
import { syncChromeVars } from "@web/lib/chrome-vars";
import {
  CAPTION_BUTTON_WIDTH,
  RIGHT_CHROME_CLUSTER,
  RIGHT_PANEL_DEFAULT_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
  rightChromeReserve,
} from "@web/lib/window-chrome";
import { repoPath } from "../../helpers/repo-root";

/**
 * `syncChromeVars` is the ONLY module that turns geometry tokens into CSS
 * variables. The chat column joined that set with the chat-width setting, and
 * this suite holds both halves of the contract: the column variable is written
 * for every setting, and adding it did not displace the variables that were
 * already there.
 *
 * Run under `bun run test:dom` — `syncChromeVars` writes to the real
 * `documentElement.style`, which happy-dom supplies in this preload.
 */
describe("syncChromeVars publishes the chat column width", () => {
  beforeEach(() => {
    document.documentElement.removeAttribute("style");
  });

  function read(name: string): string {
    return document.documentElement.style.getPropertyValue(name);
  }

  for (const chatWidth of CHAT_WIDTH_ORDER) {
    it(`writes ${chatWidth} as ${chatColumnWidth(chatWidth)}px`, () => {
      syncChromeVars({
        sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
        rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
        chatColumnWidth: chatColumnWidth(chatWidth),
        searchOpen: false,
        captionStrip: false,
      });
      expect(read("--chat-column-width")).toBe(`${chatColumnWidth(chatWidth)}px`);
    });
  }

  it("still writes every variable that existed before the setting", () => {
    // A regression here would be silent: the column would work and the chrome
    // would collapse to zero-width geometry.
    syncChromeVars({
      sidebarWidth: 304,
      rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
      chatColumnWidth: 640,
      searchOpen: true,
      captionStrip: true,
    });
    expect(read("--sidebar-width")).toBe("304px");
    expect(read("--right-panel-width")).toBe(`${RIGHT_PANEL_DEFAULT_WIDTH}px`);
    expect(read("--left-chrome-width")).not.toBe("");
    expect(read("--right-chrome-reserve")).not.toBe("");
    expect(read("--title-bar-height")).not.toBe("");
    expect(read("--activity-bar-width")).not.toBe("");
    expect(read("--caption-button-width")).not.toBe("");
  });

  it("overwrites a previous value instead of appending", () => {
    syncChromeVars({
      sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
      rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
      chatColumnWidth: chatColumnWidth("wide"),
      searchOpen: false,
      captionStrip: false,
    });
    syncChromeVars({
      sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
      rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
      chatColumnWidth: chatColumnWidth("narrow"),
      searchOpen: false,
      captionStrip: false,
    });
    expect(read("--chat-column-width")).toBe("640px");
  });
});

/**
 * The right reserve is the width of the top bar's `[RightEdgeChrome]
 * [WindowControls]` group. It must be the ACTUAL two-button cluster (the
 * arithmetic lives in `window-chrome.ts`), plus the caption strip only when
 * the Tauri desktop renders one - an off-by-a-few reserve would overlap the
 * workbench toggle with the Windows caption buttons.
 */
describe("the right chrome reserve", () => {
  beforeEach(() => {
    document.documentElement.removeAttribute("style");
  });

  it("is the measured two-button cluster", () => {
    // 2 buttons × (16 px icon + 2 × 4 px p-1) + 4 px gap-1 + 12 px pr-3.
    expect(RIGHT_CHROME_CLUSTER).toBe(2 * (16 + 2 * 4) + 4 + 12);
  });

  it("reserves exactly the cluster in the browser", () => {
    expect(rightChromeReserve(false)).toBe(RIGHT_CHROME_CLUSTER);
  });

  it("adds the three caption buttons only for the Tauri strip", () => {
    expect(rightChromeReserve(true)).toBe(RIGHT_CHROME_CLUSTER + CAPTION_BUTTON_WIDTH * 3);
  });

  it("publishes the reserve as a CSS variable", () => {
    syncChromeVars({
      sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
      rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
      chatColumnWidth: chatColumnWidth(CHAT_WIDTH_ORDER[0]),
      searchOpen: false,
      captionStrip: false,
    });
    expect(document.documentElement.style.getPropertyValue("--right-chrome-reserve")).toBe(
      `${RIGHT_CHROME_CLUSTER}px`,
    );
  });
});

/**
 * AppShell is the owner of the window chrome. The shell used to render the tab
 * strip INSIDE <main> and float the corner clusters as absolute overlays over
 * it - which is how the RightPanel header could collide with the toggles. The
 * invariant now: one in-flow top bar above the column row holds every cluster,
 * and nothing in <main> reserves right-edge space.
 */
describe("the top window bar owns the chrome", () => {
  const shell = readFileSync(repoPath("web", "src", "app", "layout", "AppShell.tsx"), "utf8");
  const columnRow = shell.indexOf("<ActivityBar />");

  it("renders every chrome cluster in the title bar beside the full-height left column", () => {
    expect(columnRow).toBeGreaterThan(-1);
    // R2a (owner-approved 2026-12-21): the sidebar column runs full height and
    // the title strip starts at its right edge, so the bar is NOT above the
    // columns anymore - it follows the left column in source order.
    const titleBar = shell.indexOf("--title-bar-height");
    expect(titleBar).toBeGreaterThan(-1);
    expect(columnRow).toBeLessThan(titleBar);
    for (const cluster of [
      "<LeftEdgeChrome />",
      "<ContextTabs />",
      "<TabStrip />",
      "<RightEdgeChrome />",
      "<WindowControls />",
    ]) {
      const at = shell.indexOf(cluster);
      expect(at, `${cluster} must be rendered`).toBeGreaterThan(-1);
      expect(at, `${cluster} must live in the title bar`).toBeGreaterThan(titleBar);
    }
  });

  it("has no absolute corner overlays left", () => {
    expect(shell).not.toContain("absolute top-0");
  });

  it("keeps the right-edge reserve out of <main>", () => {
    const mainStart = shell.indexOf("<main className=");
    expect(mainStart).toBeGreaterThan(-1);
    const main = shell.slice(mainStart, shell.indexOf("</main>"));
    expect(main).not.toContain("--right-chrome-reserve");
    expect(main).not.toContain("--title-bar-height");
  });
});
