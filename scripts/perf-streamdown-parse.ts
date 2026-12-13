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
function corpus(sections: number, label = ""): string {
  const parts: string[] = [];
  for (let i = 0; i < sections; i += 1) {
    parts.push(
      `## Section ${label}${i}`,
      "",
      `The quick brown fox jumps over the lazy dog while **bold ${label}${i}** and \`inline\` text stream in.`,
      "",
      `- item one for ${label}${i}`,
      `- item two for ${label}${i}`,
      "",
      "```ts",
      `const value${i}: number = ${i};`,
      "```",
      "",
      i % 5 === 0
        ? "| A | B |\n| --- | --- |\n| a | b |"
        : `A closing paragraph for section ${label}${i} with a [link](https://example.com/${i}).`,
      "",
    );
  }
  return parts.join("\n");
}

/**
 * Splits `text` into EXACTLY `count` chunks.
 *
 * Boundaries are computed from the index (`i * length / count`), not by
 * accumulating a ceil-sized step - a step that does not divide the text can
 * yield fewer chunks than requested and silently change the number of parse
 * calls between scenarios.
 */
function chunksOf(text: string, count: number): string[] {
  const chunks: string[] = [];
  for (let index = 0; index < count; index += 1) {
    chunks.push(
      text.slice(
        Math.floor((index * text.length) / count),
        Math.floor(((index + 1) * text.length) / count),
      ),
    );
  }
  return chunks;
}

/**
 * Feeds each stream's chunks in order, alternating between streams.
 *
 * Returns the elapsed time AND the number of parse calls, so a caller can
 * refuse to compare scenarios that did different amounts of work.
 */
function timeInterleaved(streams: readonly (readonly string[])[]): {
  elapsedMs: number;
  parseCalls: number;
} {
  const state = streams.map(() => "");
  const longest = Math.max(...streams.map((stream) => stream.length));
  let parseCalls = 0;
  const start = performance.now();
  for (let index = 0; index < longest; index += 1) {
    for (let stream = 0; stream < streams.length; stream += 1) {
      const chunk = streams[stream][index];
      if (chunk === undefined) continue;
      state[stream] += chunk;
      parseMarkdownIntoBlocks(state[stream]);
      parseCalls += 1;
    }
  }
  return { elapsedMs: performance.now() - start, parseCalls };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Two COMPLETE, similarly sized documents. Both scenarios parse the same two
// documents the same number of times - only the order differs.
const documentA = corpus(150, "A");
const documentB = corpus(150, "B");
const sequentialStreams = [
  [...chunksOf(documentA, DELTAS / 2), ...chunksOf(documentB, DELTAS / 2)],
];
const interleavedStreams = [chunksOf(documentA, DELTAS / 2), chunksOf(documentB, DELTAS / 2)];

/** Refuses to compare scenarios that did different amounts of work. */
function assertFairCalls(label: string, measured: { parseCalls: number }, expected: number): void {
  if (measured.parseCalls !== expected) {
    throw new Error(
      `${label}: expected ${expected} parse calls, measured ${measured.parseCalls} - the comparison would be unfair`,
    );
  }
}

// Warm up both code paths (JIT + Shiki-adjacent module init) before timing.
timeInterleaved([chunksOf(corpus(20), 20)]);
timeInterleaved([chunksOf(corpus(10), 10), chunksOf(corpus(10), 10)]);

const sequentialRuns: number[] = [];
const interleavedRuns: number[] = [];
for (let run = 0; run < RUNS; run += 1) {
  const sequential = timeInterleaved(sequentialStreams);
  assertFairCalls("sequential", sequential, DELTAS);
  sequentialRuns.push(sequential.elapsedMs);
  const interleaved = timeInterleaved(interleavedStreams);
  assertFairCalls("interleaved", interleaved, DELTAS);
  interleavedRuns.push(interleaved.elapsedMs);
}

const sequentialMs = median(sequentialRuns);
const interleavedMs = median(interleavedRuns);
const ratio = interleavedMs / sequentialMs;
const result = {
  corpusChars: documentA.length + documentB.length,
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
