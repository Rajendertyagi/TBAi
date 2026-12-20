/**
 * The `:parallel` scripts are opt-in parallel forms of the sequential suites.
 * `bun run verify` runs the bounded coordinator (scripts/run-verify.ts), which
 * invokes the parallel forms; the sequential scripts remain the fallback
 * (`verify:serial`).
 *
 * Each pair MUST scope the same suite - same roots, same exclusions, same
 * preload, same timeout. If a sequential script gains an exclusion or a root
 * and its parallel form does not, a green parallel run silently stops meaning
 * what a green sequential run means: both exit 0, and the difference is
 * invisible in the output.
 *
 * This guard compares the scoping options rather than pinning one command
 * string, so editing both scripts together stays allowed. It also pins the
 * worker count explicitly: the measured `--parallel=2` results do not
 * transfer to Bun's automatic worker count.
 */
import { describe, expect, it } from "bun:test";
import path from "node:path";
import { REPO_ROOT } from "../../helpers/repo-root";

interface PackageJson {
  scripts: Record<string, string>;
}

const PACKAGE_JSON = "package.json";

/** Sequential script and the opt-in parallel form that must mirror it. */
const PARALLEL_PAIRS = [
  { sequential: "test", parallel: "test:parallel" },
  { sequential: "test:dom", parallel: "test:dom:parallel" },
] as const;

const TIMEOUT_FLAG = "--timeout=30000";

async function readPackageJson(): Promise<PackageJson> {
  return (await Bun.file(path.join(REPO_ROOT, PACKAGE_JSON)).json()) as PackageJson;
}

/** argv tokens of one script, with the quotes around glob patterns removed. */
function argv(script: string): string[] {
  return script
    .split(/\s+/)
    .map((token) => token.replace(/^"(.*)"$/, "$1"))
    .filter((token) => token.length > 0);
}

/** Every token except the one flag that distinguishes the two commands. */
function scopedArgs(script: string, distinguishing: string): string[] {
  return argv(script)
    .filter((token) => token !== distinguishing)
    .sort();
}

describe("every :parallel script is the opt-in parallel form of its suite", () => {
  for (const { sequential, parallel } of PARALLEL_PAIRS) {
    it(`${parallel} mirrors ${sequential} and pins 2 workers`, async () => {
      const pkg = await readPackageJson();
      const sequentialArgs = argv(pkg.scripts[sequential] ?? "");
      const parallelArgs = argv(pkg.scripts[parallel] ?? "");

      expect(sequentialArgs.slice(0, 2)).toEqual(["bun", "test"]);
      expect(parallelArgs.slice(0, 2)).toEqual(["bun", "test"]);
      expect(sequentialArgs).toContain("--isolate");
      // Explicit count only: bare `--parallel` means "automatic", which is
      // not what was measured.
      expect(parallelArgs).toContain("--parallel=2");
      expect(parallelArgs).not.toContain("--parallel");
      expect(scopedArgs(pkg.scripts[parallel] ?? "", "--parallel=2")).toEqual(
        scopedArgs(pkg.scripts[sequential] ?? "", "--isolate"),
      );
    });
  }

  it("keeps the main suite's timeout on both forms", async () => {
    const pkg = await readPackageJson();
    expect(argv(pkg.scripts.test ?? "")).toContain(TIMEOUT_FLAG);
    expect(argv(pkg.scripts["test:parallel"] ?? "")).toContain(TIMEOUT_FLAG);
  });
});
