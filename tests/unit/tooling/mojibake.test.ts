import { describe, expect, it } from "bun:test";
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

describe("no double-encoded utf-8", () => {
  it("finds no mojibake in tracked text files", async () => {
    const offenders: string[] = [];
    for (const file of trackedTextFiles()) {
      const text = await Bun.file(path.join(REPO_ROOT, file)).text();
      if (MOJIBAKE.test(text)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});

