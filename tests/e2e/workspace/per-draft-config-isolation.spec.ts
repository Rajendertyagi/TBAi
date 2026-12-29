/**
 * Package 1 (H6) real-app proof: per-draft generation config isolation through
 * the ACTUAL model/reasoning pickers and outgoing POST /api/conversations
 * requests — not direct store manipulation.
 *
 * Two contexts own two unsent drafts with different provider/model/reasoning
 * picks. Switching between them must preserve each draft's chips, and each
 * first send must carry ONLY that draft's configuration in its create request.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { stubProviderBase } from "../helpers/stubProvider.ts";

const SPEC_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SPEC_DIR, "..", "..", "..");
const E2E_WORKSPACE = path.join(REPO_ROOT, "tests", ".artifacts", "e2e-workspace");

async function createProject(request: APIRequestContext, name: string): Promise<string> {
  const projectPath = path.join(E2E_WORKSPACE, "r2b-config", name.toLowerCase());
  fs.mkdirSync(projectPath, { recursive: true });
  const res = await request.post("/api/folders", { data: { path: projectPath, name } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

/** Register a second stub-backed provider so the picker has two distinct models. */
async function registerSecondProvider(request: APIRequestContext): Promise<string> {
  const res = await request.post("/api/providers", {
    data: {
      name: "e2e stub two",
      type: "custom",
      endpoint: `${stubProviderBase}/v1`,
      apiKey: "e2e-stub-key",
      model: "e2e-stub-2",
      apiProtocol: "chat-completions",
    },
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

async function pickModel(page: Page, currentLabel: string, targetLabel: string): Promise<void> {
  await page.getByRole("button", { name: currentLabel, exact: true }).click();
  await page.getByRole("option", { name: targetLabel, exact: true }).click();
}

async function pickReasoning(page: Page, label: string): Promise<void> {
  await page.getByRole("button", { name: "Default", exact: true }).click();
  await page.getByRole("menuitem", { name: label, exact: true }).click();
}

async function sendAndCaptureCreate(
  page: Page,
  text: string,
): Promise<{ body: Record<string, unknown>; row: Record<string, unknown> }> {
  const createPromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/conversations",
    { timeout: 30000 },
  );
  const composer = page.getByRole("textbox", { name: /Send a message/ }).first();
  await composer.fill(text);
  await composer.press("Enter");
  const response = await createPromise;
  expect(response.ok()).toBe(true);
  const body = response.request().postDataJSON() as Record<string, unknown>;
  const row = (await response.json()) as Record<string, unknown>;
  return { body, row };
}

test("two context drafts keep independent picker configs through real sends", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const provider2Id = await registerSecondProvider(request);
  const alphaFolder = await createProject(request, "Config Alpha");
  const betaFolder = await createProject(request, "Config Beta");
  const markerA = `config-alpha-${Date.now()}`;
  const markerB = `config-beta-${Date.now()}`;
  const createdIds: string[] = [];

  try {
    await page.goto("/#/chat/new");
    await expect(page.getByRole("group", { name: "Engine" })).toBeVisible({ timeout: 30000 });
    const strip = page.getByTestId("context-tabs");

    // ── Alpha draft: stub-2 + Low ─────────────────────────────────────────
    await strip.getByRole("tab", { name: "Config Alpha" }).click();
    await expect(page).toHaveURL(/#\/chat\/new$/, { timeout: 20000 });
    await pickModel(page, "e2e-stub-1", "e2e-stub-2");
    await pickReasoning(page, "Low");
    await expect(page.getByRole("button", { name: "e2e-stub-2", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Low", exact: true })).toBeVisible();

    // ── Beta draft: stub-1 + High ─────────────────────────────────────────
    await strip.getByRole("tab", { name: "Config Beta" }).click();
    await expect(page).toHaveURL(/#\/chat\/new$/, { timeout: 20000 });
    // Explicitly pick stub-1 so the create request carries an explicit modelId.
    await pickModel(page, "e2e-stub-1", "e2e-stub-2");
    await pickModel(page, "e2e-stub-2", "e2e-stub-1");
    await pickReasoning(page, "High");
    await expect(page.getByRole("button", { name: "e2e-stub-1", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "High", exact: true })).toBeVisible();

    // Switching back to Alpha must restore Alpha's picks, not Beta's.
    await strip.getByRole("tab", { name: "Config Alpha" }).click();
    await expect(page).toHaveURL(/#\/chat\/new$/, { timeout: 20000 });
    await expect(page.getByRole("button", { name: "e2e-stub-2", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Low", exact: true })).toBeVisible();

    const alpha = await sendAndCaptureCreate(page, markerA);
    createdIds.push(String(alpha.row.id));
    // Assert the OUTGOING create request body, not just the echoed response.
    expect(alpha.body.providerId).toBe(provider2Id);
    expect(alpha.body.modelId).toBe("e2e-stub-2");
    expect(alpha.body.reasoningLevel).toBe("low");
    expect(alpha.body.workspaceFolderId).toBe(alphaFolder);

    // Beta's draft still carries its own config after Alpha materialized.
    await strip.getByRole("tab", { name: "Config Beta" }).click();
    await expect(page).toHaveURL(/#\/chat\/new$/, { timeout: 20000 });
    await expect(page.getByRole("button", { name: "e2e-stub-1", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "High", exact: true })).toBeVisible();
    const beta = await sendAndCaptureCreate(page, markerB);
    createdIds.push(String(beta.row.id));
    expect(beta.body.providerId).not.toBe(provider2Id);
    expect(beta.body.modelId).toBe("e2e-stub-1");
    expect(beta.body.reasoningLevel).toBe("high");
    expect(beta.body.workspaceFolderId).toBe(betaFolder);
  } finally {
    for (const id of createdIds) {
      await request.delete(`/api/conversations/${id}`).catch(() => undefined);
    }
  }
});
