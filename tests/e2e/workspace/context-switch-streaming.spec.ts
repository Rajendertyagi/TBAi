/**
 * R2b proof: a live Direct stream survives a PROJECT-CONTEXT switch.
 *
 * Real app, real runtime/transport, real Dockview contexts, stub model output
 * only. While a reply is still arriving, the window switches from project A to
 * project B (whose context owns its own layout and draft). The assertions are
 * the two correctness invariants, not a logging trail:
 *
 *   - zero lost tokens: the parked A host renders the COMPLETE reply text;
 *   - no host remount: a marker attribute set on the live host DOM node is
 *     still there afterwards (a remount would recreate the node without it)
 *     and the panel still reports the same immutable panel id.
 *
 * The reply is deliberately short enough to fit one viewport, so the
 * virtualized transcript keeps every row mounted and textContent is a complete
 * witness.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { resetStubStreamShape, setStubStreamShape } from "../helpers/stubProvider.ts";

const SPEC_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SPEC_DIR, "..", "..", "..");
const E2E_WORKSPACE = path.join(REPO_ROOT, "tests", ".artifacts", "e2e-workspace");

async function createProject(request: APIRequestContext, name: string): Promise<string> {
  const projectPath = path.join(E2E_WORKSPACE, "r2b", name.toLowerCase());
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

const strip = (page: Page) => page.getByTestId("context-tabs");

test("a live Direct stream completes across a project-context switch with no lost tokens or remount", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const alpha = await createProject(request, "Stream Alpha");
  await createProject(request, "Stream Beta");
  const alphaChat = await createProjectChat(request, alpha, "Streaming chat");
  await addToSharedTabs(request, [alphaChat]);

  // Distinct numbered words: a lost delta leaves a visible hole in the sequence.
  const words = Array.from({ length: 18 }, (_, index) => `token${String(index).padStart(2, "0")}`);
  const reply = `${words.join(" ")} complete`;
  await setStubStreamShape(request, { text: reply, chunkChars: 1, chunkDelayMs: 160 });
  try {
    await page.goto(`/#/chat/${alphaChat}`);
    const alphaHost = page.locator(
      `[data-testid="dockview-direct-panel"][data-conversation-id="${alphaChat}"]`,
    );
    await expect(alphaHost).toBeVisible({ timeout: 20000 });

    // A marker only this live DOM node carries: a remount cannot inherit it.
    await alphaHost.evaluate((element) => element.setAttribute("data-r2b-marker", "same-host"));
    const composer = alphaHost.locator("textarea").first();
    await composer.fill("stream across a context switch");
    await composer.press("Enter");

    // Wait until the reply is genuinely arriving (first token rendered)...
    await expect(alphaHost.getByText("token00", { exact: false })).toBeVisible({
      timeout: 30000,
    });
    // ...then switch the whole workspace context while the stream is in flight.
    await strip(page).getByRole("tab", { name: "Stream Beta" }).click();
    await expect(page).toHaveURL(/#\/chat\/new$/, { timeout: 20000 });
    await expect(strip(page).getByRole("tab", { name: "Stream Beta" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // The parked A host keeps streaming to completion. textContent because the
    // context is visibility:hidden, not absent.
    await expect
      .poll(async () => (await alphaHost.textContent())?.includes(reply) ?? false, {
        timeout: 60000,
      })
      .toBe(true);

    // Same host node (marker survived) and no duplicated host for the chat.
    await expect(alphaHost).toHaveCount(1);
    expect(await alphaHost.getAttribute("data-r2b-marker")).toBe("same-host");
    expect(await alphaHost.getAttribute("data-panel-id")).toBe(`chat:${alphaChat}`);

    // And switching back shows it, still one host.
    await strip(page).getByRole("tab", { name: "Stream Alpha" }).click();
    await expect(page).toHaveURL(new RegExp(`#/chat/${alphaChat}$`));
    await expect(alphaHost).toBeVisible();
    await expect(alphaHost.getByText(reply, { exact: false })).toBeVisible({ timeout: 20000 });
  } finally {
    await resetStubStreamShape(request);
  }
});
