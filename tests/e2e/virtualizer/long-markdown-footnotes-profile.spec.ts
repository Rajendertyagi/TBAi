import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { parseMarkdownIntoBlocks } from "streamdown";
import {
  annotateFromSources,
  formatHotFunctions,
  formatTotals,
  withCpuProfile,
} from "../helpers/cpuProfile.ts";
import { removeConversation, seedConversation } from "../helpers/seedConversation.ts";
import { resetStubStreamShape, setStubStreamShape } from "../helpers/stubProvider.ts";

/**
 * P4: long footnote/reference-link markdown under the profiler.
 *
 * The audit suspicion: a document with footnote or reference-link DEFINITIONS
 * is kept as ONE block by Streamdown's block parser, which would defeat
 * per-block memoization and re-render the whole reply per delta.
 *
 * This spec streams the same long reply twice through the real MarkdownText -
 * once plain, once with footnotes and reference links - and records block
 * counts, parse cost and a CPU profile of each. The assertions only guard that
 * the measurement is real (non-zero samples and task time); the numbers are the
 * finding and are pasted into the evidence doc.
 *
 * NOTE: no backticks in this comment - the spec transform mis-parses them.
 */

const PROFILE_ASSETS_DIR = path.join(
  process.env.WEB_DIST_DIR ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist"),
  "assets",
);

/** Characters per streamed delta (same shape as the renderer CPU spec). */
const CHUNK_CHARS = 24;
const CHUNK_DELAY_MS = 4;

const FENCE = "```";

/** Sections in each corpus (~75k chars total; the P4 50-100k target). */
const SECTIONS = 250;

/**
 * One long assistant reply: headings, prose, lists, TS fences, tables, links,
 * inline and display math. `footnotes` adds footnote + reference-link
 * definitions at the end - the only difference between the two variants.
 */
function longMarkdown(options: { footnotes: boolean }): string {
  const parts: string[] = [];
  for (let i = 0; i < SECTIONS; i++) {
    parts.push(
      `## Section ${i}`,
      "",
      `Paragraph ${i} with **bold**, *italic*, \`inline code\`, a [link](https://example.com/${i}), inline math $x_${i}^2$ and display math:`,
      "",
      `$$\\sum_{k=0}^{${i}} k = ${(i * (i + 1)) / 2}$$`,
      "",
      `- item one ${i}`,
      `- item two ${i}`,
      "",
      `${FENCE}ts`,
      `const value${i} = compute(${i});`,
      `export default value${i};`,
      FENCE,
      "",
      i % 3 === 0
        ? ["| A | B |", "| --- | --- |", `| a${i} | b${i} |`].join("\n")
        : `Closing paragraph ${i}.`,
      "",
    );
  }
  if (options.footnotes) {
    parts.push(
      "A claim needs a note[^1] and a second one[^2], plus a reference [link][ref].",
      "",
      "[^1]: The first footnote definition with *emphasis*.",
      "[^2]: The second footnote definition with a [nested link](https://example.com/fn).",
      "",
      "[ref]: https://example.com/referenced",
      "",
    );
  } else {
    parts.push("A closing paragraph with no notes.", "");
  }
  return parts.join("\n");
}

/**
 * Parse cost of a stream: 100 prefixes at 1% steps, total ms.
 *
 * Prefixes (not the same text repeatedly) are the point: repeating one text
 * would measure the parse cache hit. The annotated document re-parses fully
 * because its link definitions disqualify the prefix cache.
 */
function streamParseCost(text: string, steps = 100): number {
  const start = performance.now();
  for (let step = 1; step <= steps; step++) {
    parseMarkdownIntoBlocks(text.slice(0, Math.floor((text.length * step) / steps)));
  }
  return performance.now() - start;
}

/** Send one message and wait for the run to finish, profiling the window. */
async function sendAndProfile(page: import("@playwright/test").Page, prompt: string) {
  const box = page.getByRole("textbox", { name: /Send a message/ });
  await box.fill(prompt);
  await box.press("Enter");
  const stop = page.getByRole("button", { name: "Stop generating" });
  await expect(stop).toBeVisible({ timeout: 30000 });
  await expect(stop).toHaveCount(0, { timeout: 300000 });
}

test.describe("P4 long markdown with footnotes", () => {
  test.slow();

  test("profiles a long reply with and without footnote/reference-link definitions", async ({
    page,
    request,
  }) => {
    test.setTimeout(600_000);

    const plain = longMarkdown({ footnotes: false });
    const annotated = longMarkdown({ footnotes: true });

    // Block-split behavior: the suspicion, measured.
    const plainBlocks = parseMarkdownIntoBlocks(plain).length;
    const annotatedBlocks = parseMarkdownIntoBlocks(annotated).length;
    console.log(`\n[p4] chars plain=${plain.length} annotated=${annotated.length}`);
    console.log(`[p4] blocks plain=${plainBlocks} annotated=${annotatedBlocks}`);
    console.log(
      `[p4] stream parse cost (100 prefixes) plain=${streamParseCost(plain).toFixed(0)}ms annotated=${streamParseCost(annotated).toFixed(0)}ms`,
    );

    const label = `p4 long markdown ${Date.now()}`;
    const { id: conversationId } = await seedConversation(request, {
      title: label,
      withMessage: true,
      messageText: "profile long markdown",
    });

    try {
      await page.goto(`/#/chat/${conversationId}`);
      await expect(page.getByRole("textbox", { name: /Send a message/i }).first()).toBeVisible({
        timeout: 30000,
      });

      const run = async (name: string, text: string) => {
        await setStubStreamShape(request, {
          text,
          chunkChars: CHUNK_CHARS,
          chunkDelayMs: CHUNK_DELAY_MS,
        });
        const { cpu } = await withCpuProfile(page, () => sendAndProfile(page, name));
        console.log(`\n[p4] ${name}  ${formatTotals(cpu.totals)}`);
        console.log(formatHotFunctions(annotateFromSources(cpu.hot, PROFILE_ASSETS_DIR), 10));
        // The measurement must be real, or the numbers above are fiction.
        expect(cpu.sampleCount, `${name}: no samples`).toBeGreaterThan(0);
        expect(cpu.totals.taskMs, `${name}: no task time`).toBeGreaterThan(0);
        expect(cpu.totals.scriptMs, `${name}: no script time`).toBeGreaterThan(0);
        return cpu;
      };

      // Warm-up (engines, grammars, KaTeX) measured by nobody.
      await setStubStreamShape(request, {
        text: `Math $x^2$ and a fence:\n\n${FENCE}ts\nconst a = 1;\n${FENCE}\n`,
        chunkChars: 24,
        chunkDelayMs: 4,
      });
      await sendAndProfile(page, "warmup");

      const plainCpu = await run("plain", plain);
      const annotatedCpu = await run("footnotes", annotated);

      const ratio =
        plainCpu.totals.scriptMs > 0
          ? annotatedCpu.totals.scriptMs / plainCpu.totals.scriptMs
          : NaN;
      console.log(
        `[p4] script-time ratio footnotes/plain = ${Number.isNaN(ratio) ? "n/a" : ratio.toFixed(2)}x`,
      );
    } finally {
      await resetStubStreamShape(request);
      await removeConversation(request, conversationId);
    }
  });
});
