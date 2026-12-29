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
import { resetStubStreamShape, setStubStreamShape } from "../helpers/stubProvider.ts";

const SPEC_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SPEC_DIR, "..", "..", "..");
const E2E_WORKSPACE = path.join(REPO_ROOT, "tests", ".artifacts", "e2e-workspace");

async function cleanupMarkerConversations(
  request: APIRequestContext,
  marker: string,
): Promise<void> {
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
    await cleanupMarkerConversations(request, marker);
  }
});

/**
 * Package 1 acceptance: a live Direct draft stream must keep its exact runtime
 * and panel identity while the user clicks "+ New Chat" WITHIN THE SAME PROJECT
 * mid-stream (the original failure scenario). The DOM marker on the live host
 * node cannot survive a remount, and the numbered tokens prove zero lost deltas.
 */
test("a live Direct draft stream survives + New Chat in the same project with no lost tokens or remount", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const folderA = await createProject(request, "Stream Alpha");
  const marker = `draft-stream-${Date.now()}`;
  const words = Array.from({ length: 18 }, (_, index) => `token${String(index).padStart(2, "0")}`);
  const reply = `${words.join(" ")} complete`;
  await setStubStreamShape(request, { text: reply, chunkChars: 1, chunkDelayMs: 160 });

  try {
    await page.goto("/#/chat/new");
    await expect(page.getByRole("group", { name: "Engine" })).toBeVisible({ timeout: 30000 });
    const strip = page.getByTestId("context-tabs");
    await strip.getByRole("tab", { name: "Stream Alpha" }).click();
    await expect(page).toHaveURL(/#\/chat\/new$/, { timeout: 20000 });
    const alphaDraftId = (await draftRecords(page))[`project:${folderA}`]?.draftId;
    expect(alphaDraftId).toBeTruthy();
    const alphaPanelId = `draft:${alphaDraftId}`;
    const alphaHost = page.locator(
      `[data-testid="draft-chat-host"][data-draft-id="${alphaDraftId}"]`,
    );
    await expect(alphaHost).toBeVisible({ timeout: 20000 });

    const box = alphaHost.getByRole("textbox", { name: /Send a message/ }).first();
    await box.fill(marker);
    await box.press("Enter");
    await expect(page).toHaveURL(/#\/chat\/(?!new)/, { timeout: 30000 });
    const conversationId = page.url().match(/#\/chat\/([^/]+)/)![1]!;
    // Marker only this live DOM node carries: a remount cannot inherit it.
    await alphaHost.evaluate((element) => element.setAttribute("data-r2b-marker", "same-host"));
    await expect
      .poll(async () => (await alphaHost.textContent()) ?? "", { timeout: 20000 })
      .toContain("token00");

    // Click "+ New Chat" WITHIN THE SAME PROJECT while Alpha's stream is in flight.
    await page.getByTestId("dockview-workspace").getByRole("button", { name: "New Chat" }).click();
    await expect(page).toHaveURL(/#\/chat\/new$/, { timeout: 20000 });
    const freshDraftId = (await draftRecords(page))[`project:${folderA}`]?.draftId;
    expect(freshDraftId).toBeTruthy();
    expect(freshDraftId).not.toBe(alphaDraftId);
    await expect(
      contextHost(page, folderA).locator(`.dv-tab[data-tab-panel-id="draft:${freshDraftId}"]`),
    ).toHaveCount(1);
    await page
      .getByRole("textbox", { name: /Send a message/ })
      .first()
      .fill("same-project unsent draft");

    // Return to Alpha's materialized panel: same host node, complete reply, real id.
    await contextHost(page, folderA)
      .locator(`.dv-tab[data-tab-panel-id="${alphaPanelId}"]`)
      .click();
    await expect(page).toHaveURL(new RegExp(`#/chat/${conversationId}$`), { timeout: 20000 });
    await expect
      .poll(async () => (await alphaHost.textContent()) ?? "", { timeout: 30000 })
      .toContain(reply);
    expect(await alphaHost.getAttribute("data-r2b-marker")).toBe("same-host");
    await expect(alphaHost).toHaveAttribute("data-thread-id", conversationId);
    await expect(alphaHost).toHaveAttribute("data-is-draft", "false");
    await expect(page.locator(`.dv-tab[data-tab-panel-id="${alphaPanelId}"]`)).toHaveCount(1);
  } finally {
    await resetStubStreamShape(request);
    await cleanupMarkerConversations(request, marker);
  }
});
