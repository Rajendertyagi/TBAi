/**
 * Restoration under metadata UNCERTAINTY.
 *
 * A failed conversation-metadata probe is not evidence that a chat is gone: if
 * the workspace restored against that partial allowlist it would prune the
 * saved panels and their geometry. The start gate therefore stays closed on
 * `unknown`, the saved record is untouched, and the strip's explicit metadata
 * retry is what recovers - after which the saved layout (including its split)
 * restores.
 *
 * The window is restarted for real (the page is closed and a new one opened) so
 * no session-scoped placement hides the uncertainty.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { seedConversation } from "../helpers/seedConversation.ts";

const MARKER = "restore-uncertainty";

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

/** Number of panels in this window's saved Chats layout, read from the page. */
function savedPanelCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const windowId = sessionStorage.getItem("tbai:window-id");
    if (!windowId) return -1;
    const raw = localStorage.getItem(`tbai:dockview-layout:v2:${windowId}:chats`);
    if (!raw) return -1;
    try {
      return Object.keys((JSON.parse(raw) as { layout?: { panels?: object } }).layout?.panels ?? {})
        .length;
    } catch {
      return -2;
    }
  });
}

/**
 * Rewrite the saved record into a two-group split, so a restore that happens
 * AFTER the retry (instead of from the saved layout) is distinguishable: it
 * would rebuild both chats in one group.
 */
function seedTwoGroupLayout(page: Page): Promise<number> {
  return page.evaluate(() => {
    const windowId = sessionStorage.getItem("tbai:window-id");
    if (!windowId) return -1;
    const key = `tbai:dockview-layout:v2:${windowId}:chats`;
    const raw = localStorage.getItem(key);
    if (!raw) return -1;
    const record = JSON.parse(raw) as {
      layout: {
        grid: { root: unknown; orientation?: string };
        panels: Record<string, unknown>;
        activeGroup?: string;
      };
    };
    const panelIds = Object.keys(record.layout.panels);
    if (panelIds.length !== 2) return -2;
    record.layout.grid.root = {
      type: "branch",
      data: [
        {
          type: "leaf",
          data: { id: "seeded-group-a", views: [panelIds[0]], activeView: panelIds[0] },
          size: 500,
        },
        {
          type: "leaf",
          data: { id: "seeded-group-b", views: [panelIds[1]], activeView: panelIds[1] },
          size: 500,
        },
      ],
      size: 1000,
    };
    record.layout.activeGroup = "seeded-group-a";
    localStorage.setItem(key, JSON.stringify(record));
    return 2;
  });
}

test("a failed metadata probe never prunes the saved layout; retry restores it", async ({
  page,
  request,
  context,
}) => {
  test.setTimeout(180_000);
  const a = await seedConversation(request, { title: `${MARKER}-a` });
  const b = await seedConversation(request, { title: `${MARKER}-b` });
  await addToSharedTabs(request, [a.id, b.id]);

  await page.goto(`/#/chat/${a.id}`);
  await expect(page.getByTestId("dockview-direct-panel")).toHaveCount(2, { timeout: 20000 });
  await expect.poll(() => savedPanelCount(page), { timeout: 20000 }).toBe(2);
  expect(await seedTwoGroupLayout(page)).toBe(2);
  const url = page.url();

  // ── restart with every metadata read failing ────────────────────────────
  await page.close();
  const restarted = await context.newPage();
  await restarted.route("**/api/conversations/*", (route) => route.abort("failed"));
  await restarted.goto(url);

  // Let the probes settle to `unknown` first: the pending state must REMAIN,
  // not merely appear for one render before the probes resolve.
  await restarted.waitForTimeout(2000);
  await expect(restarted.getByTestId("workspace-keys-pending").first()).toBeVisible({
    timeout: 30000,
  });
  // The saved geometry (two groups) is not pruned or overwritten.
  await restarted.waitForTimeout(2000);
  expect(await savedPanelCount(restarted)).toBe(2);

  // ── retry the metadata, then the saved split restores ───────────────────
  await restarted.unroute("**/api/conversations/*");
  await restarted.getByRole("button", { name: "Retry chat metadata" }).click();
  await expect(restarted.getByTestId("dockview-direct-panel")).toHaveCount(2, {
    timeout: 30000,
  });
  // The geometry came from the saved record - not from re-adding the chats.
  await expect(restarted.locator(".dv-groupview")).toHaveCount(2, { timeout: 30000 });
});
