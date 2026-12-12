import { expect, test } from "@playwright/test";

/**
 * Visual pass for the native Streamdown block elements after the HTML/table
 * override strip (plan Phase 1 acceptance: headings, lists, tables,
 * blockquotes).
 *
 * Programmatic, not eyeballed: a markdown fixture is seeded as a real
 * assistant reply, rendered through the real `MarkdownText`, and every
 * element is asserted structurally AND by computed style. A screenshot is
 * attached to the report when an assertion fails.
 */

const FENCE = "```";

const FIXTURE = [
  "# Heading one",
  "",
  "## Heading two",
  "",
  "### Heading three",
  "",
  "#### Heading four",
  "",
  "##### Heading five",
  "",
  "###### Heading six",
  "",
  "A paragraph with **bold text** and *italic text*.",
  "",
  "- bullet one",
  "- bullet two",
  "",
  "1. first item",
  "2. second item",
  "",
  "> quoted paragraph",
  "",
  "| Column A | Column B |",
  "| --- | --- |",
  "| a1 | b1 |",
  "| a2 | b2 |",
  "",
  "---",
  "",
  `${FENCE}ts`,
  "const sample: number = 1;",
  FENCE,
].join("\n");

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
        content: { role: "user", parts: [{ type: "text", text: "render the fixture" }] },
      },
    },
  });
  expect(user.ok()).toBe(true);
  return conversation.id;
}

async function seedAssistantReply(
  request: import("@playwright/test").APIRequestContext,
  conversationId: string,
  text: string,
): Promise<void> {
  const reply = await request.post(`/api/conversations/${conversationId}/messages`, {
    data: {
      message: {
        id: `seed-assistant-${conversationId}`,
        parent_id: `seed-user-${conversationId}`,
        format: "ai-sdk/v6",
        content: { role: "assistant", parts: [{ type: "text", text }] },
      },
    },
  });
  expect(reply.ok()).toBe(true);
}

test("native block elements render with their structure and styling", async ({ page, request }) => {
  test.setTimeout(120_000);
  const conversationId = await seedConversation(request, `markdown visual ${Date.now()}`);
  try {
    await seedAssistantReply(request, conversationId, FIXTURE);
    await page.goto(`/#/chat/${conversationId}`);
    await expect(page.getByRole("textbox", { name: /Send a message/i }).first()).toBeVisible({
      timeout: 30000,
    });
    const md = page.locator(".aui-md").first();
    await expect(md).toBeVisible({ timeout: 30000 });

    try {
      // Headings h1-h6, each with its own text and a descending size.
      const headingSizes: number[] = [];
      for (let level = 1; level <= 6; level += 1) {
        const heading = md.locator(`h${level}`).first();
        await expect(heading).toHaveText(
          new RegExp(`Heading ${"one two three four five six".split(" ")[level - 1]}`, "i"),
        );
        headingSizes.push(
          Number.parseFloat(await heading.evaluate((el) => getComputedStyle(el).fontSize)),
        );
      }
      expect(headingSizes[0]).toBeGreaterThan(headingSizes[5]);
      expect(headingSizes[0]).toBeGreaterThan(16);

      // Paragraph spacing: a non-zero bottom margin separates prose blocks.
      const paragraph = md.locator("p").first();
      expect(
        Number.parseFloat(await paragraph.evaluate((el) => getComputedStyle(el).marginBottom)),
      ).toBeGreaterThan(0);

      // Inline emphasis. Streamdown's strong is a styled span, not <strong>.
      await expect(md.locator('[data-streamdown="strong"]').first()).toHaveText("bold text");
      await expect(md.locator("em").first()).toHaveText("italic text");

      // Lists: real list items with their native markers.
      await expect(md.locator("ul > li")).toHaveCount(2);
      await expect(md.locator("ol > li")).toHaveCount(2);
      expect(
        await md
          .locator("ul > li")
          .first()
          .evaluate((el) => getComputedStyle(el).listStyleType),
      ).not.toBe("none");
      expect(
        await md
          .locator("ol > li")
          .first()
          .evaluate((el) => getComputedStyle(el).listStyleType),
      ).toBe("decimal");

      // Blockquote: the left rule is the visual contract.
      const quote = md.locator("blockquote").first();
      await expect(quote).toHaveText("quoted paragraph");
      expect(
        await quote.evaluate((el) => {
          const style = getComputedStyle(el);
          return Number.parseFloat(style.borderInlineStartWidth || style.borderLeftWidth);
        }),
      ).toBeGreaterThan(0);

      // Table: header and body cells with a grid.
      await expect(md.locator("table")).toHaveCount(1);
      await expect(md.locator("table thead th")).toHaveCount(2);
      await expect(md.locator("table tbody td")).toHaveCount(4);
      await expect(md.locator("table th").first()).toHaveText("Column A");
      expect(
        await md
          .locator("table th")
          .first()
          .evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingLeft)),
      ).toBeGreaterThan(0);

      // Rule and code block survive the strip.
      await expect(md.locator("hr")).toHaveCount(1);
      await expect(md.locator('[data-streamdown="code-block"]')).toHaveCount(1);
    } catch (error) {
      const screenshot = await page.screenshot({ fullPage: true });
      await test.info().attach("markdown-visual-pass.png", {
        body: screenshot,
        contentType: "image/png",
      });
      throw error;
    }
  } finally {
    await request.delete(`/api/conversations/${conversationId}`).catch(() => {});
  }
});
