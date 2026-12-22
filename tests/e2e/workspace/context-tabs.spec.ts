/**
 * R2a: the top workspace-context strip (project names + one Chats entry).
 *
 * Real app on the hermetic E2E server: registered project folders, project and
 * standalone conversations, shared-tab membership. Asserts the intermediate
 * R2a behavior: clicking a project selects its context and activates its most
 * recent OPEN chat (or the new-chat surface when none is open); Chats selects
 * standalone and its active chat; no interactive control carries a Tauri drag
 * region; the strip survives a collapsed sidebar. Captures wide/1280/narrow
 * screenshots as evidence.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { seedConversation } from "../helpers/seedConversation.ts";

const SPEC_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SPEC_DIR, "..", "..", "..");
const E2E_WORKSPACE = path.join(REPO_ROOT, "tests", ".artifacts", "e2e-workspace");
const EVIDENCE_DIR = "D:\\Coding\\OpenCode\\user\\tmp\\opencode\\r2a-context-tabs";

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
    for (let attempt = 0; attempt < 5; attempt++) {
      const prefsRes = await request.get("/api/preferences");
      expect(prefsRes.ok()).toBe(true);
      const prefs = (await prefsRes.json()) as { revision: number };
      const res = await request.post("/api/preferences/tabs/open", {
        data: { baseRevision: prefs.revision, conversationId: id, kind: "chat" },
      });
      if (res.status() === 409) continue;
      expect(res.ok()).toBe(true);
      break;
    }
  }
}

async function openChat(page: Page, id: string): Promise<void> {
  await page.goto(`/#/chat/${id}`);
  await expect(
    page.locator(`[data-testid="dockview-direct-panel"][data-conversation-id="${id}"]`),
  ).toBeVisible({ timeout: 20000 });
}

test("top context strip selects project/standalone contexts without duplicate navigation", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

  const alpha = await createProject(request, "Alpha");
  await createProject(request, "Beta");
  const alphaChat = await createProjectChat(request, alpha, "Alpha open chat");
  const standalone = await seedConversation(request, { title: "Standalone open" });
  await addToSharedTabs(request, [alphaChat, standalone.id]);

  await openChat(page, standalone.id);
  const strip = page.getByTestId("context-tabs");
  await expect(strip).toBeVisible({ timeout: 20000 });
  await expect(strip.getByRole("tab", { name: "Chats" })).toHaveAttribute("aria-selected", "true");
  await expect(strip.getByRole("tab", { name: "Alpha" })).toBeVisible();
  await expect(strip.getByRole("tab", { name: "Beta" })).toBeVisible();
  // Interactive controls never carry the Tauri drag region.
  expect(await strip.locator("[data-tauri-drag-region]").count()).toBe(0);

  // Project with an open chat: selects the context and activates that chat.
  await strip.getByRole("tab", { name: "Alpha" }).click();
  await expect(strip.getByRole("tab", { name: "Alpha" })).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(new RegExp(`#/chat/${alphaChat}$`));

  // Project with zero chats: selects the context and lands on new chat.
  await strip.getByRole("tab", { name: "Beta" }).click();
  await expect(strip.getByRole("tab", { name: "Beta" })).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/#\/chat\/new$/);

  // Chats: selects standalone and returns to the active standalone chat.
  await strip.getByRole("tab", { name: "Chats" }).click();
  await expect(strip.getByRole("tab", { name: "Chats" })).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(new RegExp(`#/chat/${standalone.id}$`));

  // Collapsed-sidebar guardrail: the toggle and the strip stay usable.
  const toggle = page.locator("button[aria-pressed]").first();
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(toggle).toBeVisible();
  await expect(strip).toBeVisible();
  await toggle.click();

  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(250);
    await page.screenshot({
      path: path.join(EVIDENCE_DIR, `context-tabs-${width}x${height}.png`),
    });
  }
});
