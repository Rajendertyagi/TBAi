import { expect, test } from "@playwright/test";

/**
 * The GenUI gallery in a REAL browser: theme, layout and narrow-pane behavior
 * that happy-dom cannot evaluate (container queries, computed grid tracks,
 * scroll geometry). The message is seeded through the API and rendered by the
 * real app, so the app's own Tailwind output and theme tokens are in play.
 */

const FENCE = "```";

const SPEC_LINES = [
  '{"op":"add","path":"/root","value":"main"}',
  '{"op":"add","path":"/elements/main","value":{"type":"Stack","props":{},"children":["card"]}}',
  '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"Gallery"},"children":["grid","progress","table"]}}',
  '{"op":"add","path":"/elements/grid","value":{"type":"Grid","props":{"columns":2,"gap":"md"},"children":["left","right"]}}',
  '{"op":"add","path":"/elements/left","value":{"type":"Text","props":{"text":"left"},"children":[]}}',
  '{"op":"add","path":"/elements/right","value":{"type":"Text","props":{"text":"right"},"children":[]}}',
  '{"op":"add","path":"/elements/progress","value":{"type":"Progress","props":{"value":40},"children":[]}}',
  '{"op":"add","path":"/elements/table","value":{"type":"Table","props":{"columns":["Column A","Column B","Column C","Column D","Column E"],"rows":[["xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx2","xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx3","xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx4","xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx5"]]},"children":[]}}',
];

const SPEC_FENCE = [`${FENCE}spec`, ...SPEC_LINES, FENCE].join("\n");

async function seedConversation(
  request: import("@playwright/test").APIRequestContext,
  label: string,
): Promise<string> {
  const created = await request.post("/api/conversations", {
    data: { title: label, workspaceMode: "simple", engine: "direct" },
  });
  expect(created.ok()).toBe(true);
  const conversation = (await created.json()) as { id: string };
  const user = await request.post(`/api/conversations/${conversation.id}/messages`, {
    data: {
      message: {
        id: `seed-user-${conversation.id}`,
        parent_id: null,
        format: "ai-sdk/v6",
        content: { role: "user", parts: [{ type: "text", text: "draw the gallery" }] },
      },
    },
  });
  expect(user.ok()).toBe(true);
  const reply = await request.post(`/api/conversations/${conversation.id}/messages`, {
    data: {
      message: {
        id: `seed-assistant-${conversation.id}`,
        parent_id: `seed-user-${conversation.id}`,
        format: "ai-sdk/v6",
        content: { role: "assistant", parts: [{ type: "text", text: SPEC_FENCE }] },
      },
    },
  });
  expect(reply.ok()).toBe(true);
  return conversation.id;
}

async function openGallery(page: import("@playwright/test").Page, conversationId: string) {
  await page.goto(`/#/chat/${conversationId}`);
  await expect(page.getByRole("textbox", { name: /Send a message/i }).first()).toBeVisible({
    timeout: 30000,
  });
  await expect(page.locator("[data-genui-surface]").first()).toBeVisible({ timeout: 30000 });
  await expect(page.locator(".genui-surface .grid").first()).toBeVisible({ timeout: 30000 });
}

test("theme, layout and narrow panes", async ({ page, request }) => {
  test.setTimeout(180_000);
  const conversationId = await seedConversation(request, `genui gallery ${Date.now()}`);
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openGallery(page, conversationId);

    // â”€â”€ Theme: the surface follows TBAi tokens â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const surfaceColor = () =>
      page.evaluate(() => {
        const el = document.querySelector(".genui-surface");
        return el ? getComputedStyle(el).color : "";
      });
    const lightColor = await surfaceColor();
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await page.waitForTimeout(100);
    const darkColor = await surfaceColor();
    expect(darkColor).not.toBe(lightColor);
    await page.evaluate(() => document.documentElement.classList.remove("dark"));

    // A custom palette needs a generated theme attribute that exists; not
    // attempted here (recorded in the evidence doc instead of guessed).

    // â”€â”€ Wide: the Grid has multiple columns â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const tracksAt = () =>
      page.evaluate(() => {
        // The Card header is also a `.grid`: select ours by its content.
        const grid = [...document.querySelectorAll<HTMLElement>(".genui-surface .grid")].find(
          (candidate) => candidate.textContent?.includes("left"),
        );
        if (!grid) return 0;
        return getComputedStyle(grid)
          .gridTemplateColumns.split(" ")
          .filter((track) => track.trim() !== "").length;
      });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(150);
    const wideTracks = await tracksAt();
    expect(wideTracks).toBeGreaterThan(1);

    // â”€â”€ Narrow: one column, progress full width, table scrolls, no overflow â”€
    await page.setViewportSize({ width: 420, height: 800 });
    await page.waitForTimeout(150);
    const narrow = await page.evaluate(() => {
      const grid = [...document.querySelectorAll<HTMLElement>(".genui-surface .grid")].find(
        (candidate) => candidate.textContent?.includes("left"),
      );
      const progress = document.querySelector<HTMLElement>('.genui-surface [role="progressbar"]');
      const surface = document.querySelector<HTMLElement>(".genui-surface");
      const scrollable = [...(surface?.querySelectorAll<HTMLElement>("*") ?? [])].find(
        (el) =>
          el.scrollWidth > el.clientWidth && /auto|scroll/.test(getComputedStyle(el).overflowX),
      );
      return {
        gridTracks: grid
          ? getComputedStyle(grid)
              .gridTemplateColumns.split(" ")
              .filter((t) => t.trim() !== "").length
          : 0,
        progressWidth: progress?.getBoundingClientRect().width ?? 0,
        progressParentWidth: progress?.parentElement?.getBoundingClientRect().width ?? 0,
        surfaceWidth: surface?.getBoundingClientRect().width ?? 0,
        tableScrolls: scrollable !== undefined,
        pageOverflows: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    expect(narrow.gridTracks).toBe(1);
    expect(narrow.progressWidth).toBeGreaterThan(0);
    // The progress bar fills its own container (the card body), not the page.
    expect(narrow.progressWidth).toBeGreaterThanOrEqual(narrow.progressParentWidth * 0.9);
    expect(narrow.tableScrolls).toBe(true);
    expect(narrow.pageOverflows).toBe(false);

    console.log(
      `[genui-gallery] tracks wide=${wideTracks} narrow=${narrow.gridTracks} ` +
        `progress=${narrow.progressWidth.toFixed(0)}/${narrow.progressParentWidth.toFixed(0)} ` +
        `surface=${narrow.surfaceWidth.toFixed(0)} tableScrolls=${narrow.tableScrolls} ` +
        `pageOverflows=${narrow.pageOverflows} themeChanged=${darkColor !== lightColor}`,
    );
  } finally {
    await request.delete(`/api/conversations/${conversationId}`).catch(() => {});
  }
});

test("a spec fence survives a page reload (append + load + render)", async ({ page, request }) => {
  test.setTimeout(180_000);
  const conversationId = await seedConversation(request, `genui reload ${Date.now()}`);
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/#/chat/${conversationId}`);
    await expect(page.getByRole("textbox", { name: /Send a message/i }).first()).toBeVisible({
      timeout: 30000,
    });
    await expect(page.locator("[data-genui-surface]").first()).toBeVisible({ timeout: 30000 });
    await expect(page.getByText("Gallery", { exact: true }).first()).toBeVisible({
      timeout: 30000,
    });

    // Reload: the fence is ordinary persisted Markdown, re-read through the
    // history load path and re-rendered by the same registry.
    await page.reload();
    await expect(page.getByRole("textbox", { name: /Send a message/i }).first()).toBeVisible({
      timeout: 30000,
    });
    await expect(page.locator("[data-genui-surface]").first()).toBeVisible({ timeout: 30000 });
    await expect(page.getByText("Gallery", { exact: true }).first()).toBeVisible({
      timeout: 30000,
    });
  } finally {
    await request.delete(`/api/conversations/${conversationId}`).catch(() => {});
  }
});

test("a custom palette restyles the GenUI surface", async ({ page, request }) => {
  test.setTimeout(180_000);
  const conversationId = await seedConversation(request, `genui palette ${Date.now()}`);
  // Captured before any change so cleanup RESTORES it, never guesses.
  let previousTheme: string | null = null;
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openGallery(page, conversationId);
    const read = () =>
      page.evaluate(() => {
        const surface = document.querySelector(".genui-surface");
        const root = getComputedStyle(document.documentElement);
        return {
          color: surface ? getComputedStyle(surface).color : "",
          background: surface ? getComputedStyle(surface).backgroundColor : "",
          token: root.getPropertyValue("--background").trim(),
        };
      });
    previousTheme = await page.evaluate(() =>
      document.documentElement.getAttribute("data-tbai-theme"),
    );
    const light = await read();
    // The real mechanism: html[data-tbai-theme="<id>"] (THEME_ATTRIBUTE).
    await page.evaluate(() => document.documentElement.setAttribute("data-tbai-theme", "caffeine"));
    await page.waitForTimeout(200);
    const custom = await read();
    expect(custom.token).not.toBe(light.token);
    expect(custom.color).not.toBe(light.color);
    console.log(
      `[genui-gallery][palette] default=${JSON.stringify(light)} caffeine=${JSON.stringify(custom)}`,
    );
  } finally {
    await page
      .evaluate((previous) => {
        if (previous === null) document.documentElement.removeAttribute("data-tbai-theme");
        else document.documentElement.setAttribute("data-tbai-theme", previous);
      }, previousTheme)
      .catch(() => {});
    await request.delete(`/api/conversations/${conversationId}`).catch(() => {});
  }
});
