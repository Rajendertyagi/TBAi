import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

/**
 * Phase 0 browser spike (fix round): proves in real Chromium what happy-dom
 * cannot — the custom mermaid renderer produces an `<svg>` for a
 * `graph TD;` fence, and the D6 spike `a` contract holds with a stubbed
 * `window.open`. The page is a standalone bundle built from
 * `tests/e2e/streamdown-spike/entry.tsx` and served via route interception;
 * the app under test (`web/src`) is untouched. The Tauri-webview runtime
 * row is Phase 1 acceptance (plan amendment) — not attempted here.
 */

const SPEC_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SPEC_DIR, "..", "..");
const ENTRY = path.join(SPEC_DIR, "streamdown-spike", "entry.tsx");
const OUT_DIR = path.join(REPO_ROOT, "tests", ".artifacts", "streamdown-spike");

test.beforeAll(() => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const result = spawnSync(
    process.execPath,
    ["build", ENTRY, "--target=browser", "--outdir", OUT_DIR, "--minify"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(
      `bun build of spike entry failed (exit ${result.status}):\n${result.stdout}\n${result.stderr}`,
    );
  }
  const entryJs = path.join(OUT_DIR, "entry.js");
  if (!fs.existsSync(entryJs)) {
    throw new Error(`spike bundle missing at ${entryJs}; build output:\n${result.stdout}`);
  }
});

const HTML_SHELL = [
  "<!doctype html>",
  '<html><head><meta charset="utf-8"><title>streamdown spike</title>',
  '<link rel="stylesheet" href="/streamdown-spike/entry.css"></head>',
  '<body><div id="root"></div>',
  '<script type="module" src="/streamdown-spike/entry.js"></script>',
  "</body></html>",
].join("\n");

async function openSpikePage(page: import("@playwright/test").Page): Promise<void> {
  await page.route("**/streamdown-spike/**", async (route) => {
    const url = new URL(route.request().url());
    const base = path.basename(url.pathname);
    if (base === "" || base === "streamdown-spike") {
      await route.fulfill({ contentType: "text/html", body: HTML_SHELL });
      return;
    }
    const filePath = path.join(OUT_DIR, base);
    if (!fs.existsSync(filePath)) {
      await route.fulfill({ status: 404, body: `missing spike asset: ${base}` });
      return;
    }
    await route.fulfill({
      contentType: base.endsWith(".js")
        ? "text/javascript"
        : base.endsWith(".css")
          ? "text/css"
          : "application/octet-stream",
      body: fs.readFileSync(filePath),
    });
  });

  await page.addInitScript(() => {
    const w = window as unknown as { __openCalls: string[] };
    w.__openCalls = [];
    window.open = ((url: string | URL) => {
      w.__openCalls.push(String(url));
      return null;
    }) as typeof window.open;
  });

  await page.goto("/streamdown-spike/");
}

async function openCalls(page: import("@playwright/test").Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __openCalls: string[] }).__openCalls);
}

test("mermaid graph TD fence renders an SVG via the custom renderer", async ({ page }) => {
  test.setTimeout(120_000);
  await openSpikePage(page);

  const svg = page.locator('[data-testid="spike-mermaid"] svg');
  await expect(svg).toBeVisible({ timeout: 60_000 });

  const error = page.locator('[data-testid="spike-mermaid-error"]');
  await expect(error).toHaveCount(0);
});

test("TS fence token spans + dark computed color resolves --shiki-dark", async ({ page }) => {
  test.setTimeout(120_000);
  await openSpikePage(page);

  // Native Shiki token spans carry the dual-theme custom properties inline
  // (the custom highlighter that wrote plain `color:` styles is gone).
  await page.waitForSelector('span[style*="--shiki-dark"]', { timeout: 30_000 });

  const info = await page.evaluate(() => {
    const spans = Array.from(document.querySelectorAll<HTMLElement>("span[style]"));
    const el = spans.find(
      (s) => s.textContent === "const" && s.getAttribute("style")?.includes("--shiki-dark"),
    );
    if (!el) return null;
    const style = el.getAttribute("style") ?? "";
    const darkVar = /--shiki-dark:\s*(#[0-9a-f]{6})/i.exec(style)?.[1] ?? "";
    const before = getComputedStyle(el).color;
    document.documentElement.classList.add("dark");
    const after = getComputedStyle(el).color;
    return { darkVar, before, after };
  });

  expect(info).not.toBeNull();
  expect(info!.darkVar).toMatch(/^#[0-9a-f]{6}$/i);
  const hex = info!.darkVar;
  const n = parseInt(hex.slice(1), 16);
  const expectedRgb = `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
  // Under .dark the native dark:text-[var(--shiki-dark, ...)] rule wins over
  // the light custom property: computed color equals the --shiki-dark value.
  expect(info!.after).toBe(expectedRgb);
  expect(info!.before).not.toBe(info!.after);
});

test("animated span computes a non-none animation-name while streaming", async ({ page }) => {
  test.setTimeout(120_000);
  await openSpikePage(page);

  await page.waitForSelector("[data-sd-animate]", { timeout: 30_000 });
  const name = await page.evaluate(() => {
    const el = document.querySelector("[data-sd-animate]");
    return el ? getComputedStyle(el).animationName : "";
  });
  expect(name).not.toBe("");
  expect(name).not.toBe("none");
});

test("constructed math renders KaTeX in a real browser", async ({ page }) => {
  test.setTimeout(120_000);
  await openSpikePage(page);

  await page.waitForSelector(".katex", { timeout: 30_000 });
  const count = await page.locator(".katex").count();
  expect(count).toBeGreaterThanOrEqual(2);
  await expect(page.locator(".katex-display").first()).toBeAttached();
});

test("D6 link contract: https/mailto open, http/relative blocked, # unprevented, blob harden-blocked", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openSpikePage(page);

  // Anchors render (blob: is replaced by harden with a blocked span).
  await page.waitForSelector('a[href="https://example.com/page"]', { timeout: 30_000 });
  await expect(page.locator('a[href^="blob:"]')).toHaveCount(0);
  await expect(page.locator("text=[blocked]").first()).toBeAttached();

  // No target/rel rendered by the spike override.
  const httpsAttrs = await page
    .locator('a[href="https://example.com/page"]')
    .evaluate((el) => ({ target: el.getAttribute("target"), rel: el.getAttribute("rel") }));
  expect(httpsAttrs.target).toBeNull();
  expect(httpsAttrs.rel).toBeNull();

  await page.click('a[href="https://example.com/page"]');
  await expect.poll(() => openCalls(page)).toEqual(["https://example.com/page"]);

  await page.click('a[href="mailto:a@b.com"]');
  await expect.poll(() => openCalls(page)).toEqual(["https://example.com/page", "mailto:a@b.com"]);

  // http (normalized with trailing slash) and relative: prevented, no open.
  await page.click('a[href="http://example.com/"]');
  await page.click('a[href="/local/path"]');
  expect(await openCalls(page)).toEqual(["https://example.com/page", "mailto:a@b.com"]);

  // Fragment: not prevented — browser hash navigation happens, no open.
  await page.click('a[href="#section"]');
  await expect.poll(() => page.url()).toContain("#section");
  expect(await openCalls(page)).toEqual(["https://example.com/page", "mailto:a@b.com"]);

  // Middle-click (auxclick): https opens via the same path; http blocked.
  await page.click('a[href="https://example.com/page"]', { button: "middle" });
  await expect
    .poll(() => openCalls(page))
    .toEqual(["https://example.com/page", "mailto:a@b.com", "https://example.com/page"]);
  await page.click('a[href="http://example.com/"]', { button: "middle" });
  expect(await openCalls(page)).toEqual([
    "https://example.com/page",
    "mailto:a@b.com",
    "https://example.com/page",
  ]);
});
