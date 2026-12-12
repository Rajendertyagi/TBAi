import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

/**
 * Mermaid parity evaluation (custom renderer vs native Streamdown mermaid).
 *
 * The page renders the SAME source through both and exposes deterministic
 * controls. Every assertion here is a measured DOM fact; the evaluation
 * document records them with verdicts and distinguishes them from source-only
 * observations.
 */

const SPEC_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SPEC_DIR, "..", "..");
const ENTRY = path.join(SPEC_DIR, "mermaid-parity", "entry.tsx");
const OUT_DIR = path.join(REPO_ROOT, "tests", ".artifacts", "mermaid-parity");

test.beforeAll(() => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const result = spawnSync(
    process.execPath,
    [
      "build",
      ENTRY,
      "--target=browser",
      "--outdir",
      OUT_DIR,
      "--minify",
      // Vite compile-time constants the web sources read (logger, devtools).
      "--define",
      "import.meta.env.DEV=false",
      "--define",
      "import.meta.env.PROD=true",
    ],
    // cwd = web, so the renderer's `@/` aliases resolve against web/tsconfig.
    { cwd: path.join(REPO_ROOT, "web"), encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(
      `bun build of the parity page failed (exit ${result.status}):\n${result.stdout}\n${result.stderr}`,
    );
  }
});

const HTML_SHELL = [
  "<!doctype html>",
  '<html><head><meta charset="utf-8"><title>mermaid parity</title>',
  '<link rel="stylesheet" href="/mermaid-parity/entry.css"></head>',
  '<body><div id="root"></div>',
  '<script type="module" src="/mermaid-parity/entry.js"></script>',
  "</body></html>",
].join("\n");

async function openParityPage(page: Page): Promise<void> {
  await page.route("**/mermaid-parity/**", async (route) => {
    const url = new URL(route.request().url());
    const base = path.basename(url.pathname);
    if (base === "" || base === "mermaid-parity") {
      await route.fulfill({ contentType: "text/html", body: HTML_SHELL });
      return;
    }
    const filePath = path.join(OUT_DIR, base);
    if (!fs.existsSync(filePath)) {
      await route.fulfill({ status: 404, body: `missing parity asset: ${base}` });
      return;
    }
    await route.fulfill({
      contentType: base.endsWith(".js") ? "text/javascript" : "text/css",
      body: fs.readFileSync(filePath),
    });
  });
  await page.goto("/mermaid-parity/");
}

/** The inline diagram SVG of each renderer (never the toolbar icons). */
const customSvg = (page: Page) =>
  page.locator('[data-testid="custom-host"] [data-slot="mermaid-diagram"] svg');
const nativeSvg = (page: Page) =>
  page.locator('[data-testid="native-host"] [data-streamdown="mermaid"] [role="img"] svg');

test("both renderers draw the same source", async ({ page }) => {
  test.setTimeout(180_000);
  await openParityPage(page);
  await expect(customSvg(page)).toHaveCount(1, { timeout: 90_000 });
  await expect(nativeSvg(page)).toHaveCount(1, { timeout: 90_000 });
});

test("zoom mechanism: native scales with transform, custom scales by width", async ({ page }) => {
  test.setTimeout(180_000);
  await openParityPage(page);
  await expect(customSvg(page)).toHaveCount(1, { timeout: 90_000 });
  await expect(nativeSvg(page)).toHaveCount(1, { timeout: 90_000 });

  // Custom: the scale container's WIDTH changes; no transform is applied.
  const scale = page.locator('[data-testid="custom-host"] [data-slot="mermaid-diagram-scale"]');
  expect(await scale.evaluate((el) => (el as HTMLElement).style.width)).toBe("100%");
  await page.locator('[data-testid="custom-host"] button[aria-label="Zoom in"]').first().click();
  expect(await scale.evaluate((el) => (el as HTMLElement).style.width)).toBe("125%");
  expect(await scale.evaluate((el) => (el as HTMLElement).style.transform)).toBe("");

  // Native: the pan/zoom application container's TRANSFORM carries scale().
  const nativeApp = page.locator('[data-testid="native-host"] [role="application"]');
  const before = await nativeApp.evaluate((el) => (el as HTMLElement).style.transform);
  expect(before).toContain("scale(");
  await page.locator('[data-testid="native-host"] button[aria-label="Zoom in"]').first().click();
  const after = await nativeApp.evaluate((el) => (el as HTMLElement).style.transform);
  expect(after).toContain("scale(");
  expect(after).not.toBe(before);
});

test("pan: native drags the scaled container, custom drags the overlay content", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openParityPage(page);
  await expect(customSvg(page)).toHaveCount(1, { timeout: 90_000 });
  await expect(nativeSvg(page)).toHaveCount(1, { timeout: 90_000 });

  const nativeApp = page.locator('[data-testid="native-host"] [role="application"]');
  // The block may sit below the fold: mouse coordinates are viewport-relative.
  await nativeApp.scrollIntoViewIfNeeded();
  const nativeBox = (await nativeApp.boundingBox())!;
  const nativeBefore = await nativeApp.evaluate((el) => (el as HTMLElement).style.transform);
  await page.mouse.move(nativeBox.x + nativeBox.width / 2, nativeBox.y + nativeBox.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(100);
  await page.mouse.move(
    nativeBox.x + nativeBox.width / 2 - 40,
    nativeBox.y + nativeBox.height / 2 - 40,
    { steps: 8 },
  );
  await page.mouse.up();
  const nativeAfter = await nativeApp.evaluate((el) => (el as HTMLElement).style.transform);
  expect(nativeAfter).not.toBe(nativeBefore);
  expect(nativeAfter).toContain("translate(");

  // Custom pan lives in the fullscreen overlay, and is clamped to the content:
  // zoom in first so there is something to pan.
  await page.locator('[data-testid="custom-host"] button[aria-label="Expand diagram"]').click();
  const overlay = page.locator('[data-slot="mermaid-zoom-overlay"]');
  await expect(overlay).toBeVisible();
  for (let index = 0; index < 3; index += 1) {
    await overlay.locator('button[aria-label="Zoom in"]').click();
  }
  const viewport = overlay.locator(".aui-mermaid-zoom-viewport");
  const box = (await viewport.boundingBox())!;
  const beforePan = await overlay
    .locator('[data-slot="mermaid-zoom-content"]')
    .evaluate((el) => (el.parentElement as HTMLElement).style.transform);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 50, box.y + box.height / 2 - 50);
  await page.mouse.up();
  const afterPan = await overlay
    .locator('[data-slot="mermaid-zoom-content"]')
    .evaluate((el) => (el.parentElement as HTMLElement).style.transform);
  expect(afterPan).not.toBe(beforePan);
  expect(afterPan).toContain("translate(");
});

test("fullscreen: both open their own overlay", async ({ page }) => {
  test.setTimeout(180_000);
  await openParityPage(page);
  await expect(customSvg(page)).toHaveCount(1, { timeout: 90_000 });
  await expect(nativeSvg(page)).toHaveCount(1, { timeout: 90_000 });

  await page.locator('[data-testid="native-host"] button[title="View fullscreen"]').click();
  await expect(page.locator('[data-streamdown="mermaid-fullscreen"]')).toBeVisible();
  await page
    .locator('[data-streamdown="mermaid-fullscreen"] button[aria-label="Exit fullscreen"]')
    .click();
  await expect(page.locator('[data-streamdown="mermaid-fullscreen"]')).toHaveCount(0);

  await page.locator('[data-testid="custom-host"] button[aria-label="Expand diagram"]').click();
  await expect(page.locator('[data-slot="mermaid-zoom-overlay"]')).toBeVisible();
});

test("download formats and copy controls", async ({ page }) => {
  test.setTimeout(180_000);
  await openParityPage(page);
  await expect(customSvg(page)).toHaveCount(1, { timeout: 90_000 });
  await expect(nativeSvg(page)).toHaveCount(1, { timeout: 90_000 });

  // Native: one download menu with SVG, PNG and MMD.
  await page.locator('[data-testid="native-host"] button[title="Download diagram"]').click();
  for (const format of ["SVG", "PNG", "MMD"]) {
    await expect(
      page.locator(`[data-testid="native-host"] button[title="Download diagram as ${format}"]`),
    ).toBeAttached();
  }
  // Native copy control.
  await expect(
    page.locator('[data-testid="native-host"] button[title="Copy Code"]'),
  ).toBeAttached();

  // Custom: SVG only (inline + overlay), and copy of the source.
  const custom = page.locator('[data-testid="custom-host"]');
  await expect(custom.locator('button[aria-label="Download SVG"]')).toHaveCount(1);
  await expect(custom.locator('button[aria-label="Copy source"]')).toHaveCount(1);
  await expect(custom.locator('button[aria-label="Download PNG"]')).toHaveCount(0);
  await expect(custom.locator('button[aria-label="Download MMD"]')).toHaveCount(0);
});

test("theming: native does not follow .dark; oklch config fails without an error card", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openParityPage(page);
  await expect(customSvg(page)).toHaveCount(1, { timeout: 90_000 });
  await expect(nativeSvg(page)).toHaveCount(1, { timeout: 90_000 });

  // Theme switch: native keeps its SVG (no theme subscription of its own).
  const nativeBefore = await nativeSvg(page).innerHTML();
  const customBefore = await customSvg(page).innerHTML();
  await page.locator('[data-testid="toggle-theme"]').click();
  await page.waitForTimeout(1000);
  expect(await nativeSvg(page).innerHTML()).toBe(nativeBefore);
  // The custom renderer re-renders on the theme change (its subscription).
  expect(await customSvg(page).innerHTML()).not.toBe(customBefore);
  await page.locator('[data-testid="toggle-theme"]').click();

  // oklch colors: native mermaid rejects them. The previously rendered SVG is
  // retained, and NO error is surfaced to the reader.
  await page.locator('[data-testid="native-break-config"]').click();
  await page.waitForTimeout(2000);
  await expect(nativeSvg(page)).toHaveCount(1);
  await expect(page.locator('[data-testid="native-host"]').getByText(/Mermaid Error/i)).toHaveCount(
    0,
  );
});

test("off-screen diagrams defer until scrolled near (both)", async ({ page }) => {
  test.setTimeout(180_000);
  await openParityPage(page);
  const offscreenCustom = page.locator('[data-testid="offscreen-custom"]');
  const offscreenNative = page.locator('[data-testid="offscreen-native"]');
  // The NATIVE block shell (toolbar) mounts immediately; the deferral gates the
  // diagram itself. Count the rendered diagram, not toolbar icons.
  const offscreenNativeDiagram = offscreenNative.locator(
    '[data-streamdown="mermaid"] [role="img"] svg',
  );
  const offscreenCustomDiagram = offscreenCustom.locator('[data-slot="mermaid-diagram"] svg');
  // Give the deferral hooks time to (not) run.
  await page.waitForTimeout(2000);
  expect(await offscreenCustomDiagram.count()).toBe(0);
  expect(await offscreenNativeDiagram.count()).toBe(0);

  // Layout above settles late (the custom diagram renders), so scroll to the
  // very bottom instead of to the element: it is the last thing on the page,
  // and a stale offset cannot miss it.
  await page.waitForTimeout(500);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  // The custom diagram above the native one renders on that scroll and grows
  // the page, so the native block needs a second scroll to actually enter the
  // viewport. Both are then proven to have deferred and then rendered.
  await expect(offscreenCustomDiagram).toHaveCount(1, { timeout: 60_000 });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(offscreenNativeDiagram).toHaveCount(1, { timeout: 60_000 });
  await expect(offscreenCustomDiagram).toHaveCount(1, { timeout: 60_000 });
});

test("streaming: native renders an incomplete fence, custom shows the skeleton", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openParityPage(page);
  await expect(
    page.locator(
      '[data-testid="custom-streaming-host"] [data-testid="streamdown-mermaid-loading"]',
    ),
  ).toBeVisible({ timeout: 30_000 });
  expect(await page.locator('[data-testid="custom-streaming-host"] svg').count()).toBe(0);

  await page.locator('[data-testid="native-streaming"]').click();
  await expect(nativeSvg(page)).toHaveCount(1, { timeout: 60_000 });
});
