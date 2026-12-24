/**
 * LIVE verification of Slices A-C against the running application.
 *
 * Real backend + real built frontend (the `bun run test:e2e` infrastructure),
 * chromium-headless, actual UI interaction through Playwright. Every asserted
 * fact is observed from the rendered DOM or computed style - never from source
 * text - and the observed values are printed so the report carries them.
 *
 * The Tauri shell itself is NOT driven here: the packaged WebView needs
 * `msedgedriver`, which is not installed on this machine (see the slice
 * report). The browser app is the same frontend; the one desktop-only
 * controller (ChromeShortcuts) is exercised by simulating the Tauri marker so
 * real key presses reach the real handler.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { seedConversation } from "../helpers/seedConversation.ts";

const SPEC_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SPEC_DIR, "..", "..", "..");
const E2E_WORKSPACE = path.join(REPO_ROOT, "tests", ".artifacts", "e2e-workspace");

// ── app seeding ────────────────────────────────────────────────────────────

async function createProject(request: APIRequestContext, name: string): Promise<string> {
  const projectPath = path.join(E2E_WORKSPACE, "slices", name.toLowerCase());
  fs.mkdirSync(projectPath, { recursive: true });
  const res = await request.post("/api/folders", { data: { path: projectPath, name } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

async function createChat(
  request: APIRequestContext,
  input: { folderId?: string; title: string },
): Promise<string> {
  const res = await request.post("/api/conversations", {
    data: {
      title: input.title,
      engine: "direct",
      ...(input.folderId
        ? { workspaceMode: "project", workspaceFolderId: input.folderId }
        : { workspaceMode: "simple" }),
    },
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

async function addToSharedTabs(request: APIRequestContext, ids: string[]): Promise<void> {
  for (const id of ids) {
    let opened = false;
    for (let attempt = 0; attempt < 5 && !opened; attempt++) {
      const prefsRes = await request.get("/api/preferences");
      const prefs = (await prefsRes.json()) as { revision: number };
      const res = await request.post("/api/preferences/tabs/open", {
        data: { baseRevision: prefs.revision, conversationId: id, kind: "chat" },
      });
      if (res.status() === 409) continue;
      expect(res.ok()).toBe(true);
      opened = true;
    }
    if (!opened) throw new Error(`could not open ${id} in shared tabs`);
  }
}

const strip = (page: Page) => page.getByTestId("context-tabs");

// ── live health ────────────────────────────────────────────────────────────

interface Health {
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: string[];
  /** Aborts the spec itself caused (reported, not counted as a failure). */
  intentionalFailures: string[];
}

function watchHealth(page: Page, intentional: RegExp[] = []): Health {
  const health: Health = {
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    intentionalFailures: [],
  };
  page.on("console", (message) => {
    if (message.type() !== "error" && message.type() !== "warning") return;
    const location = message.location().url ?? "";
    const text = message.text();
    if (intentional.some((pattern) => pattern.test(location) || pattern.test(text))) {
      health.intentionalFailures.push(`console(${message.type()}): ${text.slice(0, 160)}`);
      return;
    }
    health.consoleErrors.push(`${message.type()}: ${text.slice(0, 300)}`);
  });
  page.on("pageerror", (error) => health.pageErrors.push(error.message));
  page.on("requestfailed", (request) => {
    const url = request.url();
    if (intentional.some((pattern) => pattern.test(url))) {
      health.intentionalFailures.push(url);
      return;
    }
    health.failedRequests.push(`${request.method()} ${url} ${request.failure()?.errorText ?? ""}`);
  });
  return health;
}

function expectHealthy(health: Health): void {
  console.log("LIVE_HEALTH", JSON.stringify(health));
  expect(health.pageErrors, "uncaught exceptions").toEqual([]);
  expect(health.consoleErrors, "console errors/warnings").toEqual([]);
  expect(health.failedRequests, "failed API requests").toEqual([]);
}

// ── 1. title bar / drag spacer / active close ─────────────────────────────

test("Slice A live: drag spacer, flush-right chrome, active close at three widths", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(180_000);
  const alpha = await createProject(request, "Alpha");
  await createProject(request, "Beta");
  const alphaChat = await createChat(request, { folderId: alpha, title: "Alpha live chat" });
  await addToSharedTabs(request, [alphaChat]);
  const health = watchHealth(page);

  await page.goto(`/#/chat/${alphaChat}`);
  await expect(strip(page)).toBeVisible({ timeout: 20000 });
  await strip(page).getByRole("tab", { name: "Alpha" }).click();
  await expect(strip(page).getByRole("tab", { name: "Alpha" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  const alphaClose = page.getByRole("button", { name: "Hide Alpha tab" });
  const betaClose = page.getByRole("button", { name: "Hide Beta tab" });

  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(250);
    await page.screenshot({ path: testInfo.outputPath(`slice-a-${width}x${height}.png`) });

    const viewport = page.viewportSize()!;
    const right = (await page.getByTestId("title-bar-right").boundingBox())!;
    const observed = {
      width,
      height,
      titleBarRight: Math.round((right.x + right.width) * 10) / 10,
      viewportWidth: viewport.width,
    };
    console.log("SLICE_A_GEOMETRY", JSON.stringify(observed));
    // Browser mode renders no WindowControls (Tauri-only), so the right chrome
    // group is the measured edge; it must sit exactly on the viewport edge.
    expect(Math.abs(right.x + right.width - viewport.width)).toBeLessThanOrEqual(1);

    const middle = await page.evaluate(() => {
      const tabs = document.querySelector('[data-testid="context-tabs"]');
      const bar = tabs?.parentElement;
      const children = [...(bar?.children ?? [])];
      const index = children.findIndex(
        (child) => child.getAttribute("data-testid") === "context-tabs",
      );
      const spacer = children[index + 1] as HTMLElement | undefined;
      return spacer
        ? {
            drag: spacer.hasAttribute("data-tauri-drag-region"),
            width: Math.round(spacer.getBoundingClientRect().width),
            interactive: spacer.querySelectorAll("button, [role='tab'], a, input, textarea").length,
          }
        : null;
    });
    console.log("SLICE_A_SPACER", JSON.stringify({ width, ...middle }));
    expect(middle?.drag).toBe(true);
    expect(middle!.width).toBeGreaterThan(0);
    expect(middle!.interactive).toBe(0);

    const appRegions = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("*")]
        .filter((element) => {
          const style = getComputedStyle(element);
          const value =
            style.getPropertyValue("-webkit-app-region") || style.getPropertyValue("app-region");
          return value === "drag";
        })
        .map((element) => element.tagName),
    );
    console.log("SLICE_A_APP_REGIONS", JSON.stringify(appRegions));
    expect(appRegions).toEqual([]);

    const interactiveInDrag = await page.evaluate(
      () =>
        [...document.querySelectorAll("button, [role='tab'], a, input, textarea, select")].filter(
          (element) => element.closest("[data-tauri-drag-region]") !== null,
        ).length,
    );
    console.log("SLICE_A_INTERACTIVE_IN_DRAG", interactiveInDrag);
    expect(interactiveInDrag).toBe(0);

    // Active close visible without hover; inactive hidden until hover.
    const alphaOpacity = await alphaClose.evaluate((el) => getComputedStyle(el).opacity);
    const betaBefore = await betaClose.evaluate((el) => getComputedStyle(el).opacity);
    await strip(page).getByRole("tab", { name: "Beta" }).hover();
    await expect.poll(() => betaClose.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    await page.mouse.move(5, Math.round(height / 2));
    console.log("SLICE_A_CLOSE", JSON.stringify({ width, alphaOpacity, betaBefore }));
    expect(alphaOpacity).toBe("1");
    expect(betaBefore).toBe("0");
  }
  expectHealthy(health);
});

// ── 2. live keyboard shortcuts ───────────────────────────────────────────

test("Slice B live: shortcuts stay in the displayed project and toggle chrome", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  // The desktop shortcut controller is gated on the Tauri marker by design.
  // The marker is simulated (with harmless window IPC) so real key presses reach
  // the real handler; the Tauri webview itself cannot be driven here.
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" } },
      invoke: async (cmd: string) => {
        if (String(cmd).includes("listen")) return () => {};
        if (String(cmd).includes("is_maximized")) return false;
        return null;
      },
    };
  });
  const alpha = await createProject(request, "Alpha");
  const beta = await createProject(request, "Beta");
  const alpha1 = await createChat(request, { folderId: alpha, title: "Alpha one" });
  const alpha2 = await createChat(request, { folderId: alpha, title: "Alpha two" });
  const beta1 = await createChat(request, { folderId: beta, title: "Beta one" });
  const standalone = await seedConversation(request, { title: "Standalone one" });
  await addToSharedTabs(request, [alpha1, alpha2, beta1, standalone.id]);
  const health = watchHealth(page);

  await page.goto(`/#/chat/${alpha1}`);
  await expect(strip(page)).toBeVisible({ timeout: 20000 });
  await strip(page).getByRole("tab", { name: "Alpha" }).click();
  await expect(strip(page).getByRole("tab", { name: "Alpha" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  const forbidden = [beta1, standalone.id];
  const observed: string[] = [];
  for (const key of ["1", "2", "3", "4"]) {
    await page.keyboard.press(`Control+${key}`);
    const hash = new URL(page.url()).hash;
    observed.push(`Ctrl+${key} -> ${hash}`);
    for (const id of forbidden) expect(hash).not.toContain(id);
  }
  for (let press = 0; press < 3; press++) {
    await page.keyboard.press("Control+Tab");
    const hash = new URL(page.url()).hash;
    observed.push(`Ctrl+Tab -> ${hash}`);
    for (const id of forbidden) expect(hash).not.toContain(id);
  }
  console.log("SLICE_B_TAB_KEYS", JSON.stringify(observed));

  // Ctrl+E toggles the workbench; the retired Ctrl+Shift+B does nothing.
  const rightToggle = page.getByRole("button", { name: "Toggle workbench" });
  expect(await rightToggle.getAttribute("aria-keyshortcuts")).toBe("Control+E Meta+E");
  const rightPanel = () => page.getByTestId("right-panel").count();
  const beforeE = await rightPanel();
  await page.keyboard.press("Control+e");
  const afterE = await rightPanel();
  await page.keyboard.press("Control+Shift+B");
  const afterOldChord = await rightPanel();
  console.log(
    "SLICE_B_RIGHT_PANEL",
    JSON.stringify({
      beforeE,
      afterE,
      afterOldChord,
      title: await rightToggle.getAttribute("title"),
    }),
  );
  expect(afterE).not.toBe(beforeE);
  expect(afterOldChord).toBe(afterE);

  // Ctrl+B toggles the sidebar.
  const sidebarToggle = page.getByTestId("sidebar-toggle");
  const beforeB = await sidebarToggle.getAttribute("aria-pressed");
  await page.keyboard.press("Control+b");
  const afterB = await sidebarToggle.getAttribute("aria-pressed");
  console.log("SLICE_B_SIDEBAR", JSON.stringify({ beforeB, afterB }));
  expect(afterB).not.toBe(beforeB);

  expectHealthy(health);
});

// ── 3. close isolation, pending click, reconciliation ────────────────────

test("Slice C live: close stays in project, pending click, no duplicate panels", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const alpha = await createProject(request, "Alpha");
  const beta = await createProject(request, "Beta");
  const alpha1 = await createChat(request, { folderId: alpha, title: "Alpha first" });
  const alpha2 = await createChat(request, { folderId: alpha, title: "Alpha second" });
  const beta1 = await createChat(request, { folderId: beta, title: "Beta first" });
  // This file shares one database across its tests: start from an empty shared
  // tab set so the scenario never depends on earlier tests' open chats.
  const prefs = (await (await request.get("/api/preferences")).json()) as { revision: number };
  const cleared = await request.post("/api/preferences/tabs/close-batch", {
    data: { baseRevision: prefs.revision, mode: "all" },
  });
  expect(cleared.ok()).toBe(true);
  await addToSharedTabs(request, [alpha1, alpha2, beta1]);
  // The one deliberately unavailable conversation (aborted metadata route).
  const health = watchHealth(page, [new RegExp(beta1)]);

  await page.goto(`/#/chat/${alpha1}`);
  await expect(strip(page)).toBeVisible({ timeout: 20000 });
  // The workbench is closed by default; open it so the scope pill is live.
  await page.getByRole("button", { name: "Toggle workbench" }).click();
  await expect(page.getByTestId("right-panel-scope")).toBeVisible({ timeout: 20000 });

  // Type in the live composer, then switch tabs and resize: one panel per chat.
  const composer = page.getByRole("textbox", { name: /Send a message/ }).first();
  await composer.fill("live typing");
  await expect(composer).toHaveValue("live typing");
  await strip(page).getByRole("tab", { name: "Alpha" }).click();
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.setViewportSize({ width: 1280, height: 720 });
  for (const id of [alpha1, alpha2]) {
    const count = await page.locator(`.dv-tab[data-tab-panel-id="chat:${id}"]`).count();
    console.log("SLICE_C_PANEL_COUNT", JSON.stringify({ id, count }));
    expect(count).toBe(1);
  }

  // ── pending metadata click ──────────────────────────────────────────────
  // A fresh load is required: the metadata cache from the probes above would
  // otherwise answer instantly and hide the pending path. `reload()` (not a
  // hash navigation, which keeps the document and its in-memory cache).
  await page.route(`**/api/conversations/${beta1}`, (route) => route.abort("failed"));
  await page.reload();
  await expect(strip(page)).toBeVisible({ timeout: 20000 });
  await strip(page).getByRole("tab", { name: "Beta" }).click();
  const betaTab = strip(page).getByRole("tab", { name: "Beta" });
  // No split-brain: the PREVIOUS context stays selected while Beta is busy;
  // selection and navigation move together only once the target resolves.
  await expect(betaTab).toHaveAttribute("aria-selected", "false");
  await expect(betaTab).toHaveAttribute("aria-busy", "true");
  await expect(strip(page).getByRole("tab", { name: "Alpha" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page).not.toHaveURL(new RegExp(`#/chat/${beta1}$`));
  console.log(
    "SLICE_C_PENDING",
    JSON.stringify({ url: page.url(), busy: await betaTab.getAttribute("aria-busy") }),
  );

  await page.unroute(`**/api/conversations/${beta1}`);
  const retry = page.getByRole("button", { name: "Retry chat metadata" });
  console.log(
    "SLICE_C_PENDING_UI",
    JSON.stringify({
      strip: await strip(page).textContent(),
      retryButtons: await retry.count(),
    }),
  );
  await expect(retry).toBeVisible({ timeout: 20000 });
  await retry.click();
  await expect(page).toHaveURL(new RegExp(`#/chat/${beta1}$`), { timeout: 30000 });
  await expect(betaTab).toHaveAttribute("aria-selected", "true");
  await expect(betaTab).not.toHaveAttribute("aria-busy", "true");

  // ── close the last Beta chat: stay in Beta on a draft ───────────────────
  await page.locator(`.dv-tab[data-tab-panel-id="chat:${beta1}"] .dv-default-tab-action`).click();
  await expect(page).toHaveURL(/#\/chat\/new$/, { timeout: 20000 });
  await expect(strip(page).getByRole("tab", { name: "Beta" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // Right-panel scope follows the selected project even with only a draft.
  await expect(page.getByTestId("right-panel-scope")).toContainText("Beta", { timeout: 20000 });

  // ── Dockview context menu: opens with the supported close operations ───
  await strip(page).getByRole("tab", { name: "Alpha" }).click();
  await expect(page).toHaveURL(new RegExp(`#/chat/${alpha1}$`), { timeout: 20000 });
  await page.locator(`.dv-tab[data-tab-panel-id="chat:${alpha2}"]`).click({ button: "right" });
  await page.waitForTimeout(300);
  const menu = {
    menus: await page.locator(".dv-context-menu").count(),
    items: await page.locator(".dv-context-menu-item").allTextContents(),
  };
  const itemBox = (await page
    .locator(".dv-context-menu-item", { hasText: "Close Others" })
    .boundingBox())!;
  const hit = await page.evaluate(
    ({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      return el ? `${el.tagName}.${String(el.className).slice(0, 120)}` : "none";
    },
    { x: itemBox.x + itemBox.width / 2, y: itemBox.y + itemBox.height / 2 },
  );
  console.log("SLICE_C_MENU", JSON.stringify({ ...menu, hitAtItemCenter: hit }));
  expect(menu.menus).toBe(1);
  expect(menu.items).toEqual([
    "Close",
    "Close Others",
    "Close to the Left",
    "Close to the Right",
    "Close All",
  ]);
  await page.keyboard.press("Escape");

  // ── close Alpha's chats through their Dockview tab close buttons ──────
  await page.locator(`.dv-tab[data-tab-panel-id="chat:${alpha1}"] .dv-default-tab-action`).click();
  await expect(page).toHaveURL(new RegExp(`#/chat/${alpha2}$`), { timeout: 20000 });
  await page.locator(`.dv-tab[data-tab-panel-id="chat:${alpha2}"] .dv-default-tab-action`).click();
  await expect(page).toHaveURL(/#\/chat\/new$/, { timeout: 20000 });
  await expect(strip(page).getByRole("tab", { name: "Alpha" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByTestId("right-panel-scope")).toContainText("Alpha", { timeout: 20000 });
  console.log("SLICE_C_CLOSE_ALL", JSON.stringify({ url: page.url() }));

  expectHealthy(health);
});
