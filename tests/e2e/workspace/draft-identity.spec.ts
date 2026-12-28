/**
 * R2b draft identity lifecycle: first send, legacy-strip close, reload, reopen.
 *
 * Each draft owns a unique immutable panel id (`draft:<draftId>`). On first
 * send, official `api.updateParameters()` attaches the permanent conversation
 * reference (`chat:<id>`) to that SAME panel without unmounting its runtime;
 * the mount registry must agree on ONE host at every step. Shared membership
 * closes the canonical conversation directly and knows nothing about drafts,
 * so the draft host and its record must be reconciled away from authoritative
 * membership - BEFORE a reload could resurrect them.
 *
 * `/api/chat` is answered by the suite's stub provider (a real runtime, no
 * credentials), so the transcript is a trustworthy witness.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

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
function draftRecords(
  page: Page,
): Promise<Record<string, { draftId: string; materializedKey: string | null }>> {
  return page.evaluate(() => {
    const raw = sessionStorage.getItem("tbai:context-tabs:v2");
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as {
        draftsByContext?: Record<string, { draftId: string; materializedKey: string | null }>;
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
    const draftPanelId = `draft:${(await draftRecords(page))[`project:${folderId}`]?.draftId}`;
    expect(draftPanelId).toMatch(/^draft:[^u]/);

    const box = page.getByRole("textbox", { name: /Send a message/ }).first();
    await box.fill(marker);
    await box.press("Enter");

    // ── first send: one host, parameters updated in place ─────────────────
    await expect(page).toHaveURL(/#\/chat\/(?!new)/, { timeout: 30000 });
    const conversationId = page.url().match(/#\/chat\/([^/]+)/)![1]!;
    await expect(contextHost(page, folderId)).toHaveCount(1);
    await expect
      .poll(() => tabPanelIds(page, folderId), { timeout: 20000 })
      .toEqual([draftPanelId]);
    await expect(
      contextHost(page, folderId).locator(
        `[data-tab-panel-id="${draftPanelId}"] [data-testid="dockview-dv-default-tab"]`,
      ),
    ).toHaveCount(1);
    // The single draft panel now carries the canonical conversation id in its
    // parameters — one host, never a second panel for the same conversation.
    await expect(
      page.locator(
        `[data-testid="dockview-direct-panel"][data-conversation-id="${conversationId}"]`,
      ),
    ).toHaveCount(1);
    await expect(contextHost(page, folderId).getByTestId("dockview-direct-panel")).toHaveCount(1);
    await expect(
      contextHost(page, folderId).locator(
        `[data-testid="dockview-direct-panel"][data-tab-key="chat:${conversationId}"]`,
      ),
    ).toHaveCount(1);
    // The host really serves the conversation: its prompt is in the transcript.
    await expect
      .poll(async () => (await contextHost(page, folderId).textContent()) ?? "", {
        timeout: 20000,
      })
      .toContain(marker);

    // ── close through authoritative membership while the context is parked ──
    // The legacy strip is retired; the remaining cross-surface close is shared
    // membership itself (another window, or the preferences API). The draft
    // host must be reconciled away from that authority, not from its own tab.
    await page.getByTestId("context-tabs").getByRole("tab", { name: "Chats" }).click();
    const prefs = (await (await request.get("/api/preferences")).json()) as { revision: number };
    const closed = await request.post("/api/preferences/tabs/close", {
      data: { baseRevision: prefs.revision, conversationId },
    });
    expect(closed.ok()).toBe(true);

    // The record is disposed from authoritative membership - BEFORE a reload
    // could resurrect the host.
    await expect
      .poll(
        async () =>
          Object.values(await draftRecords(page)).some(
            (draft) => draft.materializedKey === conversationId,
          ),
        { timeout: 30000 },
      )
      .toBe(false);

    // ── reload: nothing resurrected ───────────────────────────────────────
    await page.reload();
    await expect(page.getByTestId("context-tabs")).toBeVisible({ timeout: 20000 });
    await expect
      .poll(
        () => contextHost(page, folderId).locator('.dv-tab[data-tab-panel-id^="draft:"]').count(),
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
