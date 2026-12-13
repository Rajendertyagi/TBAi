/**
 * Concurrent-stream block-parse benchmark (non-gating).
 *
 * Streamdown keeps ONE module-global parse cache entry, so with two messages
 * streaming alternately each call's input does not extend the other's and the
 * prefix verifier misses - the whole markdown re-parses per delta. This script
 * measures that cost with the same corpus and the same number of parse calls,
 * once as one stream and once as two interleaved streams.
 *
 * Usage: bun scripts/perf-streamdown-parse.ts [--json]
 *
 * Decision rule (docs/2026-12-13-streamdown-audit-remediation-plan.md):
 * interleaved total within 2x of sequential -> document and accept;
 * above -> report upstream instead of re-implementing the parser.
 *
 * The ratio is a MACHINE-DEPENDENT, PARSE-ONLY figure (no rendering, no
 * network, one corpus on one machine). It is evidence for a regression check
 * and for the upstream report - it must NEVER become a pass/fail gate.
 */
import { parseMarkdownIntoBlocks } from "streamdown";

const DELTAS = 400;
const RUNS = 3;

/** A realistic assistant reply: headings, prose, lists, fences, a table. */
function corpus(sections: number): string {
  const parts: string[] = [];
  for (let i = 0; i < sections; i += 1) {
    parts.push(
      `## Section ${i}`,
      "",
      `The quick brown fox jumps over the lazy dog while **bold ${i}** and \`inline\` text stream in.`,
      "",
      `- item one for ${i}`,
      `- item two for ${i}`,
      "",
      "```ts",
      `const value${i}: number = ${i};`,
      "```",
      "",
      i % 5 === 0
        ? "| A | B |\n| --- | --- |\n| a | b |"
        : `A closing paragraph for section ${i} with a [link](https://example.com/${i}).`,
      "",
    );
  }
  return parts.join("\n");
}

function chunksOf(text: string, count: number): string[] {
  const size = Math.ceil(text.length / count);
  const chunks: string[] = [];
  for (let start = 0; start < text.length; start += size)
    chunks.push(text.slice(start, start + size));
  return chunks;
}

/** Feeds each stream's chunks in order, alternating between streams. */
function timeInterleaved(streams: readonly (readonly string[])[]): number {
  const state = streams.map(() => "");
  const longest = Math.max(...streams.map((stream) => stream.length));
  const start = performance.now();
  for (let index = 0; index < longest; index += 1) {
    for (let stream = 0; stream < streams.length; stream += 1) {
      const chunk = streams[stream][index];
      if (chunk === undefined) continue;
      state[stream] += chunk;
      parseMarkdownIntoBlocks(state[stream]);
    }
  }
  return performance.now() - start;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const text = corpus(300);
const half = Math.floor(text.length / 2);
const sequentialStreams = [chunksOf(text, DELTAS)];
const interleavedStreams = [
  chunksOf(text.slice(0, half), DELTAS / 2),
  chunksOf(text.slice(half), DELTAS / 2),
];

// Warm up both code paths (JIT + Shiki-adjacent module init) before timing.
timeInterleaved([chunksOf(corpus(20), 20)]);
timeInterleaved([chunksOf(corpus(10), 10), chunksOf(corpus(10), 10)]);

const sequentialRuns: number[] = [];
const interleavedRuns: number[] = [];
for (let run = 0; run < RUNS; run += 1) {
  sequentialRuns.push(timeInterleaved(sequentialStreams));
  interleavedRuns.push(timeInterleaved(interleavedStreams));
}

const sequentialMs = median(sequentialRuns);
const interleavedMs = median(interleavedRuns);
const ratio = interleavedMs / sequentialMs;
const result = {
  corpusChars: text.length,
  parseCallsPerScenario: DELTAS,
  sequentialMs: Number(sequentialMs.toFixed(1)),
  interleavedMs: Number(interleavedMs.toFixed(1)),
  ratio: Number(ratio.toFixed(2)),
  decisionRule: "<= 2x accept, above report upstream",
  accepted: ratio <= 2,
};

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(result));
} else {
  console.log(
    `corpus: ${result.corpusChars.toLocaleString()} chars, ${result.parseCallsPerScenario} parse calls per scenario`,
  );
  console.log(`sequential : ${result.sequentialMs} ms (median of ${RUNS})`);
  console.log(`interleaved: ${result.interleavedMs} ms (median of ${RUNS})`);
  console.log(
    `ratio      : ${result.ratio}x -> ${result.accepted ? "ACCEPT (documented)" : "REPORT UPSTREAM"}`,
  );
}
