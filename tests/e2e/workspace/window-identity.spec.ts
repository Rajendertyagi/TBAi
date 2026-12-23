/**
 * Window identity exclusivity (real Web Locks).
 *
 * The layout records are scoped by window identity, so two windows must never
 * hold the same one. Ownership is an exclusive Web Lock in the browser (the
 * native window label in Tauri), not a heartbeat: closing a window releases its
 * slot and the next window re-claims it - that reuse is what makes layouts
 * durable across a restart.
 */
import { expect, test, type Page } from "@playwright/test";

function windowId(page: Page): Promise<string | null> {
  return page.evaluate(() => sessionStorage.getItem("tbai:window-id"));
}

test("simultaneous windows, duplicated tabs and a closed window's slot", async ({ context }) => {
  test.setTimeout(180_000);

  // Two windows opened together get distinct slots.
  const first = await context.newPage();
  await first.goto("/#/chat/new");
  await expect.poll(() => windowId(first), { timeout: 20000 }).toMatch(/^window-\d+$/);
  const firstId = (await windowId(first))!;

  const second = await context.newPage();
  await second.goto("/#/chat/new");
  await expect.poll(() => windowId(second), { timeout: 20000 }).toMatch(/^window-\d+$/);
  const secondId = (await windowId(second))!;
  expect(secondId).not.toBe(firstId);

  // A duplicated tab copies sessionStorage: it prefers the same slot but the
  // lock already belongs to the original, so it must take another one.
  const duplicate = await context.newPage();
  await duplicate.addInitScript((id: string) => {
    sessionStorage.setItem("tbai:window-id", id);
  }, firstId);
  await duplicate.goto("/#/chat/new");
  // The seeded session value is not the answer: wait until the claim replaced it.
  await expect.poll(() => windowId(duplicate), { timeout: 20000 }).not.toBe(firstId);
  const duplicateId = (await windowId(duplicate))!;
  expect(duplicateId).toMatch(/^window-\d+$/);

  // Close a window: its exclusive slot is released, so the next window (a
  // restart) re-claims it and can restore that window's saved layout.
  await second.close();
  const restarted = await context.newPage();
  await restarted.goto("/#/chat/new");
  await expect.poll(() => windowId(restarted), { timeout: 20000 }).toBe(secondId);

  await duplicate.close();
  await restarted.close();
  await first.close();
});
