/**
 * R2b draft identity lifecycle: first send, legacy-strip close, reload, reopen.
 *
 * The draft panel id is immutable (`chat:new`) while the conversation it hosts
 * becomes `chat:<id>`; the Dockview alias and the mount registry must agree on
 * ONE host at every step. The legacy "Chat tabs" strip closes the canonical
 * conversation directly and knows nothing about drafts, so the aliased draft
 * host and its record must be reconciled away from authoritative membership -
 * BEFORE a reload could resurrect them.
 *
 * `/api/chat` is answered by the suite's stub provider (a real runtime, no
 * credentials), so the transcript is a trustworthy witness.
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
  const projectPath = path.join(E2E_WORKSPACE, "r2b-identity", name.toLowerCase());
  fs.mkdirSync(projectPath, { recursive: true });
  const res = await request.post("/api/folders", { data: { path: projectPath, name } });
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
    if (!opened) throw new Error(`could not add ${id} to shared tabs after retries`);
  }
}

function contextHost(page: Page, folderId: string) {
  return page.locator(`[data-testid="workspace-context-project:${folderId}"]`);
}

/** Tab panel ids inside one context's Dockview header(s). */
async function tabPanelIds(page: Page, folderId: string): Promise<string[]> {
  return contextHost(page, folderId)
    .locator(".dv-tab[data-tab-panel-id]")
    .evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute("data-tab-panel-id") ?? ""));
}

/** Draft records of the window (sessionStorage), keyed by context. */
function draftRecords(page: Page): Promise<Record<string, { materializedKey: string | null }>> {
  return page.evaluate(() => {
    const raw = sessionStorage.getItem("tbai:context-tabs:v2");
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as {
        draftsByContext?: Record<string, { materializedKey: string | null }>;
      };
      return parsed.draftsByContext ?? {};
    } catch {
      return {};
    }
  });
}

test("a materialized draft keeps exactly one host through send, legacy close, reload and reopen", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const folderId = await createProject(request, "Identity");
  const marker = `identity-${Date.now()}`;

  try {
    await page.goto("/#/chat/new");
    await expect(page.getByRole("group", { name: "Engine" })).toBeVisible({ timeout: 30000 });
    await page.getByTestId("context-tabs").getByRole("tab", { name: "Identity" }).click();
    await expect(page).toHaveURL(/#\/chat\/new$/, { timeout: 20000 });

    const box = page.getByRole("textbox", { name: /Send a message/ }).first();
    await box.fill(marker);
    await box.press("Enter");

    // ── first send: one aliased host, no second panel ─────────────────────
    await expect(page).toHaveURL(/#\/chat\/(?!new)/, { timeout: 30000 });
    const conversationId = page.url().match(/#\/chat\/([^/]+)/)![1]!;
    await expect(contextHost(page, folderId)).toHaveCount(1);
    await expect.poll(() => tabPanelIds(page, folderId), { timeout: 20000 }).toEqual(["chat:new"]);
    await expect(
      page.locator(
        `[data-testid="dockview-direct-panel"][data-conversation-id="${conversationId}"]`,
      ),
    ).toHaveCount(0);
    await expect(contextHost(page, folderId).getByTestId("dockview-direct-panel")).toHaveCount(1);
    // The host really serves the conversation: its prompt is in the transcript.
    await expect
      .poll(async () => (await contextHost(page, folderId).textContent()) ?? "", {
        timeout: 20000,
      })
      .toContain(marker);

    // ── close through the LEGACY strip while the context is parked ────────
    // A standalone chat becomes displayed, so the materialized draft host is
    // inactive when the legacy strip (which never touches drafts) applies a
    // batch close to its conversation.
    const standalone = await seedConversation(request, { title: `${marker}-standalone` });
    await addToSharedTabs(request, [standalone.id]);
    await page.getByTestId("context-tabs").getByRole("tab", { name: "Chats" }).click();

    const legacyStrip = page.getByRole("tablist", { name: "Chat tabs" });
    const standaloneTab = legacyStrip.locator(`[role="tab"][title="${standalone.title}"]`);
    await expect(standaloneTab).toBeVisible({ timeout: 20000 });
    await standaloneTab.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Close Others" }).click();

    // The record is disposed from authoritative membership - BEFORE a reload
    // could resurrect the host.
    await expect
      .poll(
        async () =>
          Object.values(await draftRecords(page)).some(
            (draft) => draft.materializedKey === conversationId,
          ),
        { timeout: 20000 },
      )
      .toBe(false);

    // ── reload: nothing resurrected ───────────────────────────────────────
    await page.reload();
    await expect(page.getByTestId("context-tabs")).toBeVisible({ timeout: 20000 });
    await expect
      .poll(
        () => contextHost(page, folderId).locator('.dv-tab[data-tab-panel-id="chat:new"]').count(),
        { timeout: 30000 },
      )
      .toBe(0);

    // ── reopen from history: exactly one canonical host ───────────────────
    await page.goto(`/#/chat/${conversationId}`);
    await expect(contextHost(page, folderId)).toHaveCount(1, { timeout: 20000 });
    await expect
      .poll(
        async () =>
          (await tabPanelIds(page, folderId)).filter((id) => id === `chat:${conversationId}`)
            .length,
        { timeout: 30000 },
      )
      .toBe(1);
    await expect(
      page.locator(
        `[data-testid="dockview-direct-panel"][data-conversation-id="${conversationId}"]`,
      ),
    ).toHaveCount(1);
  } finally {
    const list = await request.get("/api/conversations?status=all&limit=100");
    const body = (await list.json()) as { threads?: Array<{ id: string }> };
    for (const thread of body.threads ?? []) {
      const messages = await request.get(`/api/conversations/${thread.id}/messages`);
      if (!messages.ok()) continue;
      if ((await messages.text()).includes(marker)) {
        await request.delete(`/api/conversations/${thread.id}`).catch(() => undefined);
      }
    }
  }
});
