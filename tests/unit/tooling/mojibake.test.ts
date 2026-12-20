import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { REPO_ROOT } from "../../helpers/repo-root";

/**
 * The double-encoded UTF-8 guard.
 *
 * Double-encoded UTF-8 (an em dash or a section sign read through cp1252)
 * has been reintroduced three times by tooling that rewrote files through a
 * non-UTF-8 codepage. Fixing the text is not enough - this check makes the
 * next recurrence fail the suite instead of shipping. Tracked text files
 * only: untracked scratch docs and binaries are out of scope, and the
 * lockfile is excluded by extension. The patterns below use unicode escapes
 * so this file never matches itself.
 */
const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".css",
  ".html",
  ".yml",
  ".yaml",
  ".toml",
]);

/**
 * A cp1252-encoded lead byte followed by a continuation byte, the euro-sign
 * run, or a doubled A-circumflex. Written with unicode escapes so this file's
 * own source contains no literal mojibake (it would otherwise flag itself).
 * No `\b`: the lead char is not an ASCII word character, so a word boundary
 * would never match it.
 */
const MOJIBAKE = /\u00C3[\x80-\xBF]|\u00E2\u20AC|\u00C3\u201A|\u00C2[\x80-\xBF]/;

function trackedTextFiles(): string[] {
  const result = Bun.spawnSync(["git", "ls-files"], { cwd: REPO_ROOT });
  if (result.exitCode !== 0) throw new Error("git ls-files failed");
  return result.stdout
    .toString()
    .split("\n")
    .filter((file) => file !== "" && TEXT_EXTENSIONS.has(path.extname(file).toLowerCase()));
}

/**
 * How many files are read at once.
 *
 * The scan is I/O-bound: ~1.8k files, two filesystem round trips each
 * (`exists` then `text`). Read strictly sequentially it pays one round trip's
 * latency at a time, which took the test from ~0.3 s standalone to a 30 s
 * timeout under `test:parallel` when the other worker ran a heavy suite. A
 * bounded pool overlaps that latency while keeping memory flat; the same file
 * set, the same skip rule and the same matcher are used either way.
 */
const READ_CONCURRENCY = 32;

/**
 * Scans repository-relative text files for mojibake under `root`, returning
 * the offenders in the order `files` gave them. A tracked path can be absent
 * from the working tree (an uncommitted deletion): it has no bytes to scan and
 * is skipped, while every file that does exist is still checked.
 */
async function findMojibakeOffenders(files: string[], root: string): Promise<string[]> {
  const offenders: Array<string | undefined> = new Array(files.length);
  let next = 0;

  async function worker(): Promise<void> {
    while (next < files.length) {
      const index = next++;
      const file = files[index];
      const source = Bun.file(path.join(root, file));
      if (!(await source.exists())) continue;
      if (MOJIBAKE.test(await source.text())) offenders[index] = file;
    }
  }

  const workers = Array.from({ length: Math.min(READ_CONCURRENCY, files.length) }, worker);
  await Promise.all(workers);
  return offenders.filter((file): file is string => file !== undefined);
}

describe("no double-encoded utf-8", () => {
  it("finds no mojibake in tracked text files", async () => {
    expect(await findMojibakeOffenders(trackedTextFiles(), REPO_ROOT)).toEqual([]);
  });

  it("flags a double-encoded sample and tolerates a tracked path deleted from disk", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "tbai-mojibake-"));
    try {
      writeFileSync(path.join(root, "clean.ts"), 'const dash = "\u2014";\n');
      writeFileSync(path.join(root, "mojibake.ts"), 'const dash = "\u00E2\u20AC\u201D";\n');
      // "deleted.ts" stands for a tracked file with an uncommitted deletion.
      const offenders = await findMojibakeOffenders(
        ["clean.ts", "deleted.ts", "mojibake.ts"],
        root,
      );
      expect(offenders).toEqual(["mojibake.ts"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
