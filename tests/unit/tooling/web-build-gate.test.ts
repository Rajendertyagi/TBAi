/**
 * The shared freshness gate both E2E drivers (G3, G2) run before serving
 * `dist/web`.
 *
 * The defect this locks down: the gate called the async `buildWebAndStamp` and
 * tested the returned Promise for falsiness, so the failure branch was
 * unreachable AND freshness was assessed BEFORE the build had written its
 * stamp. On a clean checkout that refuses the bundle the build was about to
 * produce, which is exactly what happened to the G3 and G2 jobs.
 *
 * The build is injected here so the ordering is proven by EXECUTING the gate,
 * not by reading its source: a test that matches text would pass unchanged
 * with the defect present.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ensureFreshWebBuild } from "../../../scripts/lib/web-build.ts";
import { hashWebSource, writeBuildStamp } from "../../../scripts/web-build-provenance.ts";

const SKIP_BUILD_ENV = "TBAI_E2E_SKIP_BUILD";
const tempDirs: string[] = [];
let savedSkipBuild: string | undefined;

beforeEach(() => {
  savedSkipBuild = process.env[SKIP_BUILD_ENV];
  delete process.env[SKIP_BUILD_ENV];
});

afterEach(() => {
  if (savedSkipBuild === undefined) delete process.env[SKIP_BUILD_ENV];
  else process.env[SKIP_BUILD_ENV] = savedSkipBuild;
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A throwaway directory shaped like `web/`, with a small real source tree. */
function makeWebRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-gate-webroot-"));
  tempDirs.push(root);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "main.ts"), "export const main = 1;\n");
  fs.writeFileSync(path.join(root, "index.html"), "<!doctype html>\n");
  return root;
}

/** A throwaway `dist/web`-shaped directory with no artifact yet. */
function makeDist(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-gate-dist-"));
  tempDirs.push(root);
  const dir = path.join(root, "web");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

describe("ensureFreshWebBuild — freshness is judged after the async build", () => {
  it("reports ok only after the build has written the stamp", async () => {
    const webRoot = makeWebRoot();
    const webDist = makeDist();
    const observed: string[] = [];
    const buildAndStamp = async (): Promise<boolean> => {
      observed.push("build started");
      // Yield first: a synchronous freshness check would run before this
      // resumes, which is precisely the defect.
      await Promise.resolve();
      fs.writeFileSync(path.join(webDist, "index.html"), "<!doctype html>");
      writeBuildStamp(webDist, hashWebSource(webRoot), "test");
      observed.push("stamp written");
      return true;
    };

    const result = await ensureFreshWebBuild("test", { webRoot, webDist, buildAndStamp });

    expect(result).toEqual({ ok: true, error: null });
    expect(observed).toEqual(["build started", "stamp written"]);
  });

  it("refuses a failed build even when a previous artifact is still current", async () => {
    const webRoot = makeWebRoot();
    const webDist = makeDist();
    fs.writeFileSync(path.join(webDist, "index.html"), "<!doctype html>");
    writeBuildStamp(webDist, hashWebSource(webRoot), "test: previous build");

    const result = await ensureFreshWebBuild("test", {
      webRoot,
      webDist,
      buildAndStamp: async () => false,
    });

    expect(result).toEqual({
      ok: false,
      error: "the web build failed and left dist/web unstamped",
    });
  });

  it("treats a rejected build as a refusal, not as a crash", async () => {
    const webRoot = makeWebRoot();
    const webDist = makeDist();

    const result = await ensureFreshWebBuild("test", {
      webRoot,
      webDist,
      buildAndStamp: async () => {
        throw new Error("tsc exited with diagnostics");
      },
    });

    expect(result).toEqual({
      ok: false,
      error: "the web build failed and left dist/web unstamped",
    });
  });

  it("in skip-build mode still refuses an artifact it cannot vouch for", async () => {
    process.env[SKIP_BUILD_ENV] = "1";
    const webRoot = makeWebRoot();
    const webDist = makeDist();

    const missing = await ensureFreshWebBuild("test", { webRoot, webDist });
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain("not current");

    fs.writeFileSync(path.join(webDist, "index.html"), "<!doctype html>");
    writeBuildStamp(webDist, hashWebSource(webRoot), "test");
    expect(await ensureFreshWebBuild("test", { webRoot, webDist })).toEqual({
      ok: true,
      error: null,
    });
  });
});
