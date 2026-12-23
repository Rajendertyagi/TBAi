/**
 * R2b draft identity lifecycle: first send, reload, close, reopen.
 *
 * The draft panel id is immutable (`chat:new`) while the conversation it hosts
 * becomes `chat:<id>`; the Dockview alias and the mount registry must agree on
 * ONE host at every step. This spec drives the real app and asserts, inside the
 * owning project context, that exactly one host exists and it is the expected
 * one - never a duplicate and never a missing host.
 *
 * `/api/chat` is answered by the suite's stub provider (a real runtime, no
 * credentials): the turn completes so the transcript is a trustworthy witness.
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

test("a materialized draft keeps exactly one host through send, reload, close and reopen", async ({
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

    // ── first send ────────────────────────────────────────────────────────
    await expect(page).toHaveURL(/#\/chat\/(?!new)/, { timeout: 30000 });
    const conversationId = page.url().match(/#\/chat\/([^/]+)/)![1]!;
    await expect(contextHost(page, folderId)).toHaveCount(1);
    // Exactly one tab, and it is the aliased draft host - never a second panel.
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

    // ── reload ────────────────────────────────────────────────────────────
    // A reload starts fresh runtimes, so the finished draft record is dropped:
    // the conversation comes back as its canonical panel, never as a draft
    // host pretending to serve it.
    await page.reload();
    await expect(page.getByTestId(`workspace-context-project:${folderId}`)).toHaveCount(1, {
      timeout: 20000,
    });
    await expect
      .poll(() => tabPanelIds(page, folderId), { timeout: 30000 })
      .toEqual([`chat:${conversationId}`]);
    await expect(contextHost(page, folderId).getByTestId("dockview-direct-panel")).toHaveCount(1);
    await expect(contextHost(page, folderId).getByText(marker).first()).toBeVisible({
      timeout: 20000,
    });

    // ── close ─────────────────────────────────────────────────────────────
    // Closing the last chat is the existing product behavior: the window falls
    // back to a fresh empty draft. The CONVERSATION must be gone from the
    // layout and from shared membership; the new draft is a different identity.
    await contextHost(page, folderId)
      .locator(`.dv-tab[data-tab-panel-id="chat:${conversationId}"] .dv-default-tab-action`)
      .click();
    await expect
      .poll(async () => (await tabPanelIds(page, folderId)).includes(`chat:${conversationId}`), {
        timeout: 20000,
      })
      .toBe(false);
    await expect(
      page.locator(
        `[data-testid="dockview-direct-panel"][data-conversation-id="${conversationId}"]`,
      ),
    ).toHaveCount(0);
    // The close reached the shared membership, not just the local panel.
    await expect
      .poll(
        async () => {
          const res = await request.get("/api/preferences");
          const body = (await res.json()) as { sharedTabs?: Array<{ ref: string }> };
          return (body.sharedTabs ?? []).some((tab) => tab.ref === conversationId);
        },
        { timeout: 20000 },
      )
      .toBe(false);

    // ── reopen from history ───────────────────────────────────────────────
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
    // The conversation has exactly one host - never also the draft panel.
    await expect(
      page.locator(
        `[data-testid="dockview-direct-panel"][data-conversation-id="${conversationId}"]`,
      ),
    ).toHaveCount(1);
    await expect(contextHost(page, folderId).getByText(marker).first()).toBeVisible({
      timeout: 20000,
    });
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
