/**
 * R2a: the top workspace-context strip (project names + one Chats entry).
 *
 * Real app on the hermetic E2E server: registered project folders, project and
 * standalone conversations, shared-tab membership. Asserts the window-local
 * navigation model: selection follows the active conversation, project clicks
 * activate an OPEN chat (or the new-chat surface), a click in one window never
 * moves another window or writes shared preferences, project tab close is a
 * window-local dismissal (not a folder close) with a reopen path, and unsent
 * drafts survive context switches. Captures wide/1280/narrow screenshots.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { seedConversation } from "../helpers/seedConversation.ts";

const SPEC_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SPEC_DIR, "..", "..", "..");
const E2E_WORKSPACE = path.join(REPO_ROOT, "tests", ".artifacts", "e2e-workspace");

async function createProject(request: APIRequestContext, name: string): Promise<string> {
  const projectPath = path.join(E2E_WORKSPACE, "r2a", name.toLowerCase());
  fs.mkdirSync(projectPath, { recursive: true });
  const res = await request.post("/api/folders", { data: { path: projectPath, name } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

async function createProjectChat(
  request: APIRequestContext,
  folderId: string,
  title: string,
): Promise<string> {
  const res = await request.post("/api/conversations", {
    data: { title, engine: "direct", workspaceMode: "project", workspaceFolderId: folderId },
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

async function addToSharedTabs(request: APIRequestContext, ids: string[]): Promise<void> {
  for (const id of ids) {
    let opened = false;
    for (let attempt = 0; attempt < 5 && !opened; attempt++) {
      const prefsRes = await request.get("/api/preferences");
      expect(prefsRes.ok()).toBe(true);
      const prefs = (await prefsRes.json()) as { revision: number };
      const res = await request.post("/api/preferences/tabs/open", {
        data: { baseRevision: prefs.revision, conversationId: id, kind: "chat" },
      });
      if (res.status() === 409) continue;
      expect(res.ok()).toBe(true);
      opened = true;
    }
    if (!opened) throw new Error(`could not add ${id} to shared tabs after retries`);
  }
}

async function openChat(page: Page, id: string): Promise<void> {
  await page.goto(`/#/chat/${id}`);
  await expect(
    page.locator(`[data-testid="dockview-direct-panel"][data-conversation-id="${id}"]`),
  ).toBeVisible({ timeout: 20000 });
}

const strip = (page: Page) => page.getByTestId("context-tabs");

test("top context strip selects contexts, keeps drafts and survives a collapsed sidebar", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(180_000);

  const alpha = await createProject(request, "Alpha");
  const beta = await createProject(request, "Beta");
  const alphaChat = await createProjectChat(request, alpha, "Alpha open chat");
  const standalone = await seedConversation(request, { title: "Standalone open" });
  await addToSharedTabs(request, [alphaChat, standalone.id]);

  await openChat(page, standalone.id);
  await page.goto("/#/chat/new");
  await expect(strip(page)).toBeVisible({ timeout: 20000 });
  // Selection is derived from the active conversation (standalone -> Chats).
  await expect(strip(page).getByRole("tab", { name: "Chats" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(strip(page).getByRole("tab", { name: "Alpha" })).toBeVisible();
  await expect(strip(page).getByRole("tab", { name: "Beta" })).toBeVisible();
  expect(await strip(page).locator("[data-tauri-drag-region]").count()).toBe(0);
  // R2d: the legacy duplicate chat strip is retired. Dockview's own group tab
  // bar is the ONLY lower chat navigation surface.
  await expect(page.getByRole("tablist", { name: "Chat tabs" })).toHaveCount(0);
  await expect(page.locator(".dv-tabs-container").first()).toBeVisible();

  // Title-bar geometry: the empty middle is a window-drag region and the right
  // chrome group is flush with the viewport's right edge. WindowControls is
  // Tauri-only (WindowControls.tsx returns null in the browser), so the group
  // it sits in is what can be measured here.
  const viewport = page.viewportSize()!;
  const rightBox = (await page.getByTestId("title-bar-right").boundingBox())!;
  expect(Math.abs(rightBox.x + rightBox.width - viewport.width)).toBeLessThanOrEqual(1);
  const middle = await page.evaluate(() => {
    const strip = document.querySelector('[data-testid="context-tabs"]');
    const bar = strip?.parentElement;
    const children = [...(bar?.children ?? [])];
    const index = children.findIndex(
      (child) => child.getAttribute("data-testid") === "context-tabs",
    );
    const spacer = children[index + 1] as HTMLElement | undefined;
    if (!spacer) return null;
    return {
      drag: spacer.hasAttribute("data-tauri-drag-region"),
      width: spacer.getBoundingClientRect().width,
      // No interactive title-bar control is inside a drag region.
      interactiveInDrag: [...spacer.querySelectorAll("button, [role='tab'], a, input")].length,
    };
  });
  expect(middle?.drag).toBe(true);
  expect(middle!.width).toBeGreaterThan(0);
  expect(middle!.interactiveInDrag).toBe(0);

  // Rendered geometry (not a source-text assertion): the title strip starts at
  // the sidebar's right edge, in the top band, and never overflows the page.
  const toggle = page.getByTestId("sidebar-toggle");
  const toggleBox = (await toggle.boundingBox())!;
  const separatorBox = (await page.locator('[aria-label="Resize sidebar"]').boundingBox())!;
  const stripBox = (await strip(page).boundingBox())!;
  expect(toggleBox.x).toBeGreaterThanOrEqual(separatorBox.x + separatorBox.width - 1);
  expect(stripBox.x).toBeGreaterThan(toggleBox.x);
  expect(stripBox.y).toBeLessThanOrEqual(40);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(5);

  // An unsent draft belongs to its context: fill the Chats draft, switch to a
  // project (which opens ITS OWN draft) and back, and the original text is
  // still there. The panel never remounts because its context stays parked.
  const chatsDraft = page.locator(
    '[data-testid="workspace-context-chats"] [data-testid="dockview-direct-panel"][data-conversation-id="new"]',
  );
  const draftText = "unsent draft survives context switches";
  await chatsDraft.locator("textarea").first().fill(draftText);

  // Project with an open chat: selects the context and activates that chat.
  await strip(page).getByRole("tab", { name: "Alpha" }).click();
  await expect(strip(page).getByRole("tab", { name: "Alpha" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page).toHaveURL(new RegExp(`#/chat/${alphaChat}$`));

  // Project with zero chats: selects the context and lands on ITS draft.
  await strip(page).getByRole("tab", { name: "Beta" }).click();
  await expect(strip(page).getByRole("tab", { name: "Beta" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page).toHaveURL(/#\/chat\/new$/);
  // Beta owns its own context and its own draft runtime: the Chats draft text
  // did not move into it.
  const betaContext = page.locator(`[data-testid="workspace-context-project:${beta}"]`);
  await expect(betaContext).toHaveCount(1);
  await expect(betaContext.locator("textarea").first()).toHaveValue("");

  // Chats: selects standalone and returns to the active standalone chat.
  await strip(page).getByRole("tab", { name: "Chats" }).click();
  await expect(strip(page).getByRole("tab", { name: "Chats" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page).toHaveURL(new RegExp(`#/chat/${standalone.id}$`));
  // The originating draft panel, its runtime and its TEXT survived.
  await expect(chatsDraft).toHaveCount(1);
  await expect(chatsDraft.locator("textarea").first()).toHaveValue(draftText);

  // Collapsed-sidebar guardrail: the toggle and the strip stay usable.
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(toggle).toBeVisible();
  await expect(strip(page)).toBeVisible();
  await toggle.click();

  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(250);
    await page.screenshot({
      path: testInfo.outputPath(`context-tabs-${width}x${height}.png`),
    });
  }
});

test("history/deep-link navigation reconciles the top tab", async ({ page, request }) => {
  test.setTimeout(180_000);
  const alpha = await createProject(request, "Alpha");
  const alphaChat = await createProjectChat(request, alpha, "Alpha history chat");
  const standalone = await seedConversation(request, { title: "Standalone history" });
  await addToSharedTabs(request, [alphaChat, standalone.id]);

  await openChat(page, standalone.id);
  await expect(strip(page).getByRole("tab", { name: "Chats" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // Deep link/history path: no strip click, yet the project tab must follow.
  await openChat(page, alphaChat);
  await expect(strip(page).getByRole("tab", { name: "Alpha" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("two windows keep independent context selection and never write shared preferences", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const alpha = await createProject(request, "Alpha");
  const alphaChat = await createProjectChat(request, alpha, "Alpha multi-window");
  await addToSharedTabs(request, [alphaChat]);

  const before = (await (await request.get("/api/preferences")).json()) as {
    navigation?: { selectedFolderId?: string | null };
  };

  const second = await page.context().newPage();
  try {
    await second.goto("/#/chat/new");
    await expect(strip(second)).toBeVisible({ timeout: 20000 });
    await expect(strip(second).getByRole("tab", { name: "Chats" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await page.goto("/#/chat/new");
    await expect(strip(page)).toBeVisible({ timeout: 20000 });
    await strip(page).getByRole("tab", { name: "Alpha" }).click();
    await expect(strip(page).getByRole("tab", { name: "Alpha" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // The other window did not move.
    await expect(strip(second).getByRole("tab", { name: "Chats" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // And the shared preference was not written by the strip.
    const after = (await (await request.get("/api/preferences")).json()) as {
      navigation?: { selectedFolderId?: string | null };
    };
    expect(after.navigation?.selectedFolderId ?? null).toBe(
      before.navigation?.selectedFolderId ?? null,
    );
  } finally {
    await second.close();
  }
});

test("project tab close is a window-local dismissal, not a folder close, and reopens", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const alpha = await createProject(request, "Alpha");
  const alphaChat = await createProjectChat(request, alpha, "Alpha close/reopen");
  const standalone = await seedConversation(request, { title: "Standalone close target" });
  await addToSharedTabs(request, [alphaChat, standalone.id]);
  // Visit the standalone first so it is the remembered Chats chat.
  await openChat(page, standalone.id);
  await openChat(page, alphaChat);
  await expect(strip(page).getByRole("tab", { name: "Alpha" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  await page.getByRole("button", { name: "Hide Alpha tab" }).click();
  await expect(strip(page).getByRole("tab", { name: "Alpha" })).toHaveCount(0);
  // Closing the ACTIVE project tab switches the workspace context: the window
  // leaves the project conversation for the Chats context (its remembered
  // standalone chat here) instead of showing a Chats-selected strip over a
  // still-active project chat.
  await expect(page).toHaveURL(new RegExp(`#/chat/${standalone.id}$`));
  await expect(strip(page).getByRole("tab", { name: "Chats" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // The registered folder and its conversation are untouched.
  const folders = (await (await request.get("/api/folders")).json()) as Array<{
    id: string;
    isOpen: boolean;
  }>;
  expect(folders.find((folder) => folder.id === alpha)?.isOpen).toBe(true);
  const conversation = await request.get(`/api/conversations/${alphaChat}`);
  expect(conversation.ok()).toBe(true);

  await strip(page).getByRole("button", { name: "Reopen project tab" }).click();
  await page.getByRole("menuitem", { name: "Alpha" }).click();
  await expect(strip(page).getByRole("tab", { name: "Alpha" })).toBeVisible();

  // Reopening a dismissed project from history (deep link, no strip click)
  // restores its tab too - a dismissed tab never becomes a phantom context.
  await page.getByRole("button", { name: "Hide Alpha tab" }).click();
  await expect(strip(page).getByRole("tab", { name: "Alpha" })).toHaveCount(0);
  await page.goto(`/#/chat/${alphaChat}`);
  await expect(strip(page).getByRole("tab", { name: "Alpha" })).toBeVisible({ timeout: 20000 });
  await expect(strip(page).getByRole("tab", { name: "Alpha" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});
