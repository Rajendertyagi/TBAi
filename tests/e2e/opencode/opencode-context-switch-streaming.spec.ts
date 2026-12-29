/**
 * R2b mandatory exit gate: an OpenCode turn streams across a PROJECT-CONTEXT
 * switch with zero lost tokens and no chat-host remount.
 *
 * Runs through `scripts/run-managed-restart-e2e.ts` ("context-switch"
 * scenario): a real managed `opencode serve`, a real TBAi server, and the
 * repo's OpenCode stub provider whose reply is split into many SSE deltas with
 * a barrier after the sixth one. The barrier makes the switch deterministic -
 * the model turn genuinely cannot progress until the spec releases it -
 * instead of racing a timer.
 *
 * Asserts on the parked project-A host after switching to project B:
 *   - the reply was INCOMPLETE at the switch (the barrier held), so this is a
 *     real mid-stream switch, not a late one;
 *   - the complete expected reply text afterwards (every numbered token);
 *   - the same DOM host node (marker attribute survived) and exactly one host
 *     for the conversation (no remount, no duplicate runtime).
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { STUB_MODEL_ID, STUB_MODEL_NAME, STUB_PROVIDER_ID } from "../../harness/opencodeStubConfig";

const ROUTE_TIMEOUT_MS = 30_000;
const SERVER_TIMEOUT_MS = 120_000;

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for this acceptance test`);
  return value;
}

/** The managed runner supplies these; without it this spec skips cleanly. */
const hasManagedHarness = Boolean(
  process.env.TBAI_RESTART_EXPECTED_TEXT &&
    process.env.TBAI_RESTART_STUB_CONTROL &&
    process.env.TBAI_RESTART_TEMP_ROOT,
);

async function registerProject(
  request: APIRequestContext,
  tempRoot: string,
  name: string,
): Promise<string> {
  const projectPath = path.join(
    tempRoot,
    "context-switch",
    name.toLowerCase().replace(/\s+/g, "-"),
  );
  fs.mkdirSync(projectPath, { recursive: true });
  const response = await request.post("/api/folders", { data: { path: projectPath, name } });
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { id: string }).id;
}

const strip = (page: Page) => page.getByTestId("context-tabs");

function panel(page: Page, contextId: string, conversationId: string) {
  return page.locator(
    `[data-testid="workspace-context-project:${contextId}"] [data-testid="dockview-opencode-panel"][data-conversation-id="${conversationId}"]`,
  );
}

/** Pick OpenCode + the stub model in the displayed context's draft surface. */
async function configureOpenCode(page: Page): Promise<void> {
  const engine = page.getByRole("group", { name: "Engine" });
  await expect(engine).toBeVisible({ timeout: ROUTE_TIMEOUT_MS });
  const openCode = engine.getByRole("button", { name: "OpenCode" });
  if ((await openCode.getAttribute("aria-pressed")) !== "true") await openCode.click();
  await expect(openCode).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Model", exact: true }).click();
  const stubOption = page.getByRole("option", { name: new RegExp(STUB_MODEL_NAME) });
  await expect(stubOption).toBeVisible({ timeout: ROUTE_TIMEOUT_MS });
  await stubOption.click();
}

test("an OpenCode stream completes across a project-context switch with no lost tokens or remount", async ({
  page,
  request,
}) => {
  test.skip(!hasManagedHarness, "managed context-switch harness env is not set");
  test.setTimeout(300_000);
  const expectedText = requireEnv("TBAI_RESTART_EXPECTED_TEXT");
  const stubControl = requireEnv("TBAI_RESTART_STUB_CONTROL");
  const tempRoot = requireEnv("TBAI_RESTART_TEMP_ROOT");
  const projectA = await registerProject(request, tempRoot, "Switch A");
  const projectB = await registerProject(request, tempRoot, "Switch B");
  let conversationId: string | null = null;

  try {
    // Start on the standalone draft, then move into project A: the draft and
    // its picker belong to A after the switch.
    await page.goto("/#/code");
    await expect(page).toHaveURL(/#\/chat\/new$/, { timeout: ROUTE_TIMEOUT_MS });
    await strip(page).getByRole("tab", { name: "Switch A" }).click();
    await expect(strip(page).getByRole("tab", { name: "Switch A" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page).toHaveURL(/#\/chat\/new$/, { timeout: ROUTE_TIMEOUT_MS });
    await configureOpenCode(page);

    const createResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/conversations",
      { timeout: SERVER_TIMEOUT_MS },
    );
    const promptResponsePromise = page.waitForResponse(
      (response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === "POST" &&
          /^\/api\/opencode\/(?:api\/)?session\/[^/]+\/prompt$/.test(url.pathname)
        );
      },
      { timeout: SERVER_TIMEOUT_MS },
    );

    const composer = page.getByRole("textbox", { name: /Send a message/ });
    await composer.fill("stream across a project switch");
    const send = page.getByRole("button", { name: "Send message" });
    await expect(send).toBeEnabled({ timeout: SERVER_TIMEOUT_MS });
    await send.click();

    const created = (await (await createResponsePromise).json()) as { id: string };
    conversationId = created.id;
    expect((await promptResponsePromise).ok()).toBe(true);

    const host = panel(page, projectA, conversationId);
    await expect(host).toHaveCount(1, { timeout: SERVER_TIMEOUT_MS });
    // A marker only this live host node carries: a remount cannot inherit it.
    await host.evaluate((element) => element.setAttribute("data-r2b-marker", "same-host"));

    // The stub holds after the sixth delta: partial text proves the turn is
    // genuinely mid-stream, and it cannot progress further until released.
    await expect
      .poll(async () => (await host.textContent()) ?? "", { timeout: SERVER_TIMEOUT_MS })
      .toContain("token00");

    // Switch the whole workspace context while the turn is mid-stream and open
    // a DIFFERENT context's draft (Package 1: unique draft identity per context).
    const alphaDraftId = await page.evaluate((key: string) => {
      const raw = sessionStorage.getItem("tbai:context-tabs:v2");
      if (!raw) return null;
      const parsed = JSON.parse(raw) as {
        draftsByContext?: Record<string, { draftId: string }>;
      };
      return parsed.draftsByContext?.[key]?.draftId ?? null;
    }, `project:${projectA}`);
    await strip(page).getByRole("tab", { name: "Switch B" }).click();
    await expect(strip(page).getByRole("tab", { name: "Switch B" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page).toHaveURL(/#\/chat\/new$/, { timeout: ROUTE_TIMEOUT_MS });
    const betaDraftId = await page.evaluate((key: string) => {
      const raw = sessionStorage.getItem("tbai:context-tabs:v2");
      if (!raw) return null;
      const parsed = JSON.parse(raw) as {
        draftsByContext?: Record<string, { draftId: string }>;
      };
      return parsed.draftsByContext?.[key]?.draftId ?? null;
    }, `project:${projectB}`);
    expect(betaDraftId).toBeTruthy();
    expect(betaDraftId).not.toBe(alphaDraftId);
    await expect(page.locator(`.dv-tab[data-tab-panel-id="draft:${betaDraftId}"]`)).toHaveCount(1);
    // Typing into B's unsent draft must not disturb A's parked live runtime.
    await page
      .getByRole("textbox", { name: /Send a message/ })
      .first()
      .fill("beta unsent draft");
    await expect(
      page.locator(`[data-testid="workspace-context-project:${projectA}"]`),
    ).toHaveAttribute("data-active", "false");
    // Evidence the barrier is still holding: the reply is NOT complete yet.
    expect((await host.textContent()) ?? "").not.toContain(expectedText);

    // Let the model finish while project A is parked.
    const released = await request.post(`${stubControl}/__e2e/release`);
    expect(released.ok()).toBe(true);

    await expect
      .poll(async () => (await host.textContent()) ?? "", { timeout: SERVER_TIMEOUT_MS })
      .toContain(expectedText);

    // Same host node, one host: no remount, no duplicate runtime.
    expect(await host.getAttribute("data-r2b-marker")).toBe("same-host");
    await expect(host).toHaveCount(1);
    await expect(
      page.locator(
        `[data-testid="dockview-opencode-panel"][data-conversation-id="${conversationId}"]`,
      ),
    ).toHaveCount(1);
  } finally {
    if (conversationId) {
      await page.request.delete(`/api/conversations/${conversationId}`).catch(() => undefined);
    }
  }
});

/**
 * Package 1 acceptance (original failure scenario): an OpenCode turn must keep
 * its exact runtime while the user clicks "+ New Chat" WITHIN THE SAME PROJECT
 * mid-stream. Also proves OpenCode per-draft config isolation through the real
 * engine/shield pickers and OUTGOING POST /api/conversations request bodies.
 */
test("an OpenCode stream survives + New Chat in the same project with isolated draft config", async ({
  page,
  request,
}) => {
  test.skip(!hasManagedHarness, "managed context-switch harness env is not set");
  test.setTimeout(300_000);
  const expectedText = requireEnv("TBAI_RESTART_EXPECTED_TEXT");
  const stubControl = requireEnv("TBAI_RESTART_STUB_CONTROL");
  const tempRoot = requireEnv("TBAI_RESTART_TEMP_ROOT");
  const projectA = await registerProject(request, tempRoot, "Same Project A");
  const createdIds: string[] = [];
  const readDraftId = () =>
    page.evaluate((key: string) => {
      const raw = sessionStorage.getItem("tbai:context-tabs:v2");
      if (!raw) return null;
      const parsed = JSON.parse(raw) as {
        draftsByContext?: Record<string, { draftId: string }>;
      };
      return parsed.draftsByContext?.[key]?.draftId ?? null;
    }, `project:${projectA}`);

  try {
    await page.goto("/#/code");
    await expect(page).toHaveURL(/#\/chat\/new$/, { timeout: ROUTE_TIMEOUT_MS });
    await strip(page).getByRole("tab", { name: "Same Project A" }).click();
    await expect(page).toHaveURL(/#\/chat\/new$/, { timeout: ROUTE_TIMEOUT_MS });
    await configureOpenCode(page);
    const alphaDraftId = await readDraftId();
    expect(alphaDraftId).toBeTruthy();

    const createResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/conversations",
      { timeout: SERVER_TIMEOUT_MS },
    );
    const promptResponsePromise = page
      .waitForResponse(
        (response) => {
          const url = new URL(response.url());
          return (
            response.request().method() === "POST" &&
            /^\/api\/opencode\/(?:api\/)?session\/[^/]+\/prompt$/.test(url.pathname)
          );
        },
        { timeout: SERVER_TIMEOUT_MS },
      )
      .catch(() => null);
    const composer = page.getByRole("textbox", { name: /Send a message/ });
    await composer.fill("stream across a same-project new chat");
    await page.getByRole("button", { name: "Send message" }).click();

    const createResponse = await createResponsePromise;
    expect(createResponse.ok()).toBe(true);
    const alphaBody = createResponse.request().postDataJSON() as Record<string, unknown>;
    expect(alphaBody.engine).toBe("opencode");
    expect(alphaBody.opencodeModel).toBe(`${STUB_PROVIDER_ID}/${STUB_MODEL_ID}`);
    expect(alphaBody.opencodeAutoApprove).toBe(false);
    expect(alphaBody.workspaceFolderId).toBe(projectA);
    const created = (await createResponse.json()) as { id: string };
    createdIds.push(created.id);
    expect((await promptResponsePromise).ok()).toBe(true);

    const host = panel(page, projectA, created.id);
    await expect(host).toHaveCount(1, { timeout: SERVER_TIMEOUT_MS });
    await host.evaluate((element) => element.setAttribute("data-r2b-marker", "same-host"));
    await expect
      .poll(async () => (await host.textContent()) ?? "", { timeout: SERVER_TIMEOUT_MS })
      .toContain("token00");

    // Click "+ New Chat" WITHIN THE SAME PROJECT while the turn is mid-stream.
    await page.getByTestId("dockview-workspace").getByRole("button", { name: "New Chat" }).click();
    await expect(page).toHaveURL(/#\/chat\/new$/, { timeout: ROUTE_TIMEOUT_MS });
    const freshDraftId = await readDraftId();
    expect(freshDraftId).toBeTruthy();
    expect(freshDraftId).not.toBe(alphaDraftId);
    await expect(page.locator(`.dv-tab[data-tab-panel-id="draft:${freshDraftId}"]`)).toHaveCount(1);
    // Configure the fresh draft via real pickers: OpenCode + Auto on.
    const freshHost = page.locator(
      `[data-testid="draft-chat-host"][data-draft-id="${freshDraftId}"]`,
    );
    const openCode = freshHost.getByRole("group", { name: "Engine" }).getByRole("button", {
      name: "OpenCode",
    });
    if ((await openCode.getAttribute("aria-pressed")) !== "true") await openCode.click();
    await expect(openCode).toHaveAttribute("aria-pressed", "true");
    await freshHost.getByRole("button", { name: "Auto-approve permissions: off" }).click();
    await expect(
      freshHost.getByRole("button", { name: "Auto-approve permissions: on" }),
    ).toBeVisible();
    await freshHost
      .getByRole("textbox", { name: /Send a message/ })
      .first()
      .fill("fresh unsent draft");
    expect((await host.textContent()) ?? "").not.toContain(expectedText);

    // Release the barrier and return to the original materialized panel.
    const released = await request.post(`${stubControl}/__e2e/release`);
    expect(released.ok()).toBe(true);
    await page
      .locator(`[data-testid="workspace-context-project:${projectA}"]`)
      .locator(`.dv-tab[data-tab-panel-id="draft:${alphaDraftId}"]`)
      .click();
    await expect
      .poll(async () => (await host.textContent()) ?? "", { timeout: SERVER_TIMEOUT_MS })
      .toContain(expectedText);
    expect(await host.getAttribute("data-r2b-marker")).toBe("same-host");
    await expect(host).toHaveCount(1);

    // The fresh draft's own config reaches its outgoing create request.
    await page
      .locator(`[data-testid="workspace-context-project:${projectA}"]`)
      .locator(`.dv-tab[data-tab-panel-id="draft:${freshDraftId}"]`)
      .click();
    const freshCreatePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/conversations",
      { timeout: SERVER_TIMEOUT_MS },
    );
    await freshHost
      .getByRole("textbox", { name: /Send a message/ })
      .first()
      .fill("fresh draft send");
    await freshHost.getByRole("button", { name: "Send message" }).click();
    const freshCreate = await freshCreatePromise;
    expect(freshCreate.ok()).toBe(true);
    const freshBody = freshCreate.request().postDataJSON() as Record<string, unknown>;
    expect(freshBody.engine).toBe("opencode");
    expect(freshBody.opencodeAutoApprove).toBe(true);
    expect(freshBody.workspaceFolderId).toBe(projectA);
    createdIds.push(((await freshCreate.json()) as { id: string }).id);
  } finally {
    for (const id of createdIds) {
      await request.delete(`/api/conversations/${id}`).catch(() => undefined);
    }
  }
});
