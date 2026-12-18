/**
 * Pre-paint chrome geometry defaults.
 *
 * `:root` in globals.css declares the chrome geometry fallbacks so the first
 * paint has the right layout before `syncChromeVars` runs. CSS cannot read a
 * TS constant, so the two halves are pinned here: this test fails the moment
 * the stylesheet and window-chrome.ts disagree.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../../helpers/repo-root";
import {
  LEFT_CHROME_CLUSTER,
  RIGHT_CHROME_CLUSTER,
  RIGHT_PANEL_DEFAULT_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
  TITLE_BAR_HEIGHT,
} from "@web/lib/window-chrome";

const STYLESHEET = path.join(REPO_ROOT, "web/src/styles/globals.css");

/** The declarations inside the stylesheet's first `:root { … }` block. */
function rootDeclarations(): string {
  const css = readFileSync(STYLESHEET, "utf8");
  const match = css.match(/:root\s*\{([\s\S]*?)\n\}/);
  expect(match, "globals.css must declare a :root block").not.toBeNull();
  return match![1];
}

/** A `--name: <n>px;` declaration's value, or null when it is not declared. */
function declaredPx(block: string, name: string): number | null {
  const match = block.match(new RegExp(`--${name}:\\s*(\\d+)px\\s*;`));
  return match ? Number(match[1]) : null;
}

describe("pre-paint chrome defaults in globals.css :root", () => {
  it("declares the column geometry fallbacks, matching window-chrome.ts", () => {
    const root = rootDeclarations();
    expect(declaredPx(root, "sidebar-width")).toBe(SIDEBAR_DEFAULT_WIDTH);
    expect(declaredPx(root, "right-panel-width")).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
  });

  it("declares the top-bar geometry fallbacks, matching window-chrome.ts", () => {
    // The bar is sized by --title-bar-height, so an undefined value collapses
    // the whole top bar (and the sidebar/right-panel/chat headers) before
    // mount; the two cluster reserves place the toggles on that first paint.
    const root = rootDeclarations();
    expect(declaredPx(root, "title-bar-height")).toBe(TITLE_BAR_HEIGHT);
    expect(declaredPx(root, "left-chrome-width")).toBe(LEFT_CHROME_CLUSTER);
    expect(declaredPx(root, "right-chrome-reserve")).toBe(RIGHT_CHROME_CLUSTER);
  });
});
