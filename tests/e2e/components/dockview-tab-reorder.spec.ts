/**
 * Dockview tab REORDER - the lower chat surface's own drag, in a real browser.
 *
 * The legacy "Chat tabs" strip is retired; Dockview's group tab bar is the only
 * lower chat navigation, so reorder coverage is re-expressed against it. This
 * asserts the seam a unit test cannot: a real pointer drag across a neighbour
 * produces a new tab order, and a drag that ends where it started changes
 * nothing.
 *
 * Documented capability changes after the retirement:
 *  - reorder is WINDOW-LOCAL layout state (persisted in this window/context's
 *    layout record); the shared cross-window tab order is no longer rewritten
 *    by dragging. The shared order stays server-authoritative (`requestSharedReorder`
 *    remains API-callable but has no strip UI).
 *  - keyboard reorder (Space/ArrowLeft) existed only in the legacy dnd-kit strip;
 *    the free Dockview 8.9.1 build has no keyboard docking, so that capability is
 *    lost rather than silently dropped (recorded in the slice report).
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/** The displayed context's Dockview tab bar (the only lower chat surface). */
function activeTabs(page: Page) {
  return page.locator(
    '[data-testid^="workspace-context-"][data-active="true"] .dv-tab[data-tab-panel-id]',
  );
}

/** Panel ids in tab order. */
async function tabOrder(page: Page): Promise<string[]> {
  return activeTabs(page).evaluateAll((elements) =>
    elements.map((element) => element.getAttribute("data-tab-panel-id") ?? ""),
  );
}

async function createConversation(request: APIRequestContext, marker: string): Promise<string> {
  const res = await request.post("/api/conversations", {
    data: { title: marker, workspaceMode: "simple" },
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

async function deleteConversation(request: APIRequestContext, id: string): Promise<void> {
  await request.delete(`/api/conversations/${id}`).catch(() => {});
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

async function openChats(page: Page, ids: string[]): Promise<void> {
  for (const id of ids) {
    await page.goto(`/#/chat/${id}`);
    await expect(page.locator(`.dv-tab[data-tab-panel-id="chat:${id}"]`)).toBeVisible({
      timeout: 20000,
    });
  }
}

/** A real pointer drag from one tab to the middle of another. */
async function dragTab(page: Page, fromId: string, toId: string): Promise<void> {
  const from = await page.locator(`.dv-tab[data-tab-panel-id="${fromId}"]`).boundingBox();
  const to = await page.locator(`.dv-tab[data-tab-panel-id="${toId}"]`).boundingBox();
  if (!from || !to) throw new Error(`tab not laid out: ${fromId} -> ${toId}`);

  const startX = from.x + from.width / 2;
  const startY = from.y + from.height / 2;
  const endX = to.x + to.width / 4;
  const endY = to.y + to.height / 2;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 8, startY, { steps: 3 });
  await page.mouse.move(endX, endY, { steps: 12 });
  await page.mouse.up();
}

test("a pointer drag reorders Dockview chat tabs", async ({ page }) => {
  // The desktop shortcut controller is gated on the Tauri marker by design.
  // Simulate it (same pattern as slice-abc-real-app.spec.ts) so real key
  // presses reach the real handler and exercise the live
  // DockviewWorkspace.orderedTabKeys() -> WorkspaceContexts -> ChromeShortcuts
  // seam end-to-end.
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
  const a = await createConversation(page.request, "dv-drag-a");
  const b = await createConversation(page.request, "dv-drag-b");
  const c = await createConversation(page.request, "dv-drag-c");
  try {
    await addToSharedTabs(page.request, [a, b, c]);
    await openChats(page, [a, b, c]);

    await expect
      .poll(() => tabOrder(page), { timeout: 20000 })
      .toEqual([`chat:${a}`, `chat:${b}`, `chat:${c}`]);

    await dragTab(page, `chat:${c}`, `chat:${a}`);

    await expect
      .poll(() => tabOrder(page), { timeout: 20000 })
      .toEqual([`chat:${c}`, `chat:${a}`, `chat:${b}`]);

    // Keyboard cycling follows the NEW visual order, not membership order:
    // activate the middle tab (a), then Ctrl+1 jumps to the first visual tab
    // (c) and Ctrl+Tab advances to the next visual tab (a).
    await page.locator(`.dv-tab[data-tab-panel-id="chat:${a}"]`).click();
    await expect.poll(() => new URL(page.url()).hash).toContain(`/chat/${a}`);

    await page.keyboard.press("Control+1");
    await expect.poll(() => new URL(page.url()).hash).toContain(`/chat/${c}`);

    await page.keyboard.press("Control+Tab");
    await expect.poll(() => new URL(page.url()).hash).toContain(`/chat/${a}`);

    await page.keyboard.press("Control+3");
    await expect.poll(() => new URL(page.url()).hash).toContain(`/chat/${b}`);
  } finally {
    for (const id of [a, b, c]) await deleteConversation(page.request, id);
  }
});

test("a drag that ends where it started leaves the order untouched", async ({ page }) => {
  const a = await createConversation(page.request, "dv-noop-a");
  const b = await createConversation(page.request, "dv-noop-b");
  try {
    await addToSharedTabs(page.request, [a, b]);
    await openChats(page, [a, b]);
    const before = await tabOrder(page);
    expect(before).toEqual([`chat:${a}`, `chat:${b}`]);

    const box = await page.locator(`.dv-tab[data-tab-panel-id="chat:${b}"]`).boundingBox();
    if (!box) throw new Error("tab not laid out");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 8, y, { steps: 3 });
    await page.mouse.move(x, y, { steps: 6 });
    await page.mouse.up();

    expect(await tabOrder(page)).toEqual(before);
  } finally {
    for (const id of [a, b]) await deleteConversation(page.request, id);
  }
});
