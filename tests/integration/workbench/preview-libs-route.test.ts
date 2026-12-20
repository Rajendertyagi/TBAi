/**
 * `GET /api/workbench/preview-libs/*`: the offline module endpoint.
 *
 * The real pre-build runs once into a temp directory and the route serves it,
 * so "every manifest module resolves" is proven against actual emitted files,
 * not fixtures. The negative cases are the boundary: only allowlisted flat
 * names, typed errors when the build is absent, and never a path outside the
 * directory.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import {
  buildPreviewLibs,
  type PreviewLibsBuildResult,
} from "../../../scripts/build-preview-libs.ts";
import { createWorkbenchApp, previewLibsCors } from "@/routes/workbench.ts";
import { PREVIEW_LIBS_MANIFEST_NAME } from "@/config/preview-libs.ts";

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * Mirrors the production composition: the listener mounts `previewLibsCors`
 * for this path BEFORE the global CORS policy (`src/routes/index.ts`), so the
 * isolated app under test composes the same exception.
 */
function appFor(previewLibsDir: string): Hono {
  const app = new Hono();
  app.use("/api/workbench/preview-libs/*", previewLibsCors);
  app.route("/api/workbench", createWorkbenchApp({ previewLibsDir }));
  return app;
}

async function fetchFrom(app: Hono, routePath: string, init: RequestInit = {}) {
  const response = await app.request(routePath, init);
  const text = await response.text();
  return { response, text, json: () => JSON.parse(text) as Record<string, unknown> };
}

let outDir: string;
let result: PreviewLibsBuildResult;
let app: Hono;

beforeAll(async () => {
  outDir = tempDir("tbai-preview-libs-route-");
  result = await buildPreviewLibs({ outDir, tailwindBrowserEntry: null, log: () => {} });
  app = appFor(outDir);
});

afterAll(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/workbench/preview-libs/*", () => {
  it("serves every manifest module offline, with immutable caching", async () => {
    for (const [specifier, file] of Object.entries(result.manifest.modules)) {
      const { response, text } = await fetchFrom(app, `/api/workbench/preview-libs/${file}`);

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type") ?? "").toContain("text/javascript");
      expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(text.length).toBeGreaterThan(0);
      expect(specifier.length).toBeGreaterThan(0);
    }
  });

  it("serves shared chunks too, since entries import them by relative URL", async () => {
    const chunk = result.manifest.files.find((file) => file.startsWith("chunk-"));
    expect(chunk).toBeDefined();
    const { response } = await fetchFrom(app, `/api/workbench/preview-libs/${chunk}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  });

  it("serves the manifest itself with revalidation instead of immutable caching", async () => {
    const { response, json } = await fetchFrom(
      app,
      `/api/workbench/preview-libs/${PREVIEW_LIBS_MANIFEST_NAME}`,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type") ?? "").toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("no-cache");
    expect(Object.keys(json().modules as Record<string, string>).length).toBe(
      Object.keys(result.manifest.modules).length,
    );
  });

  it("answers OPTIONS with wildcard CORS for the sandbox's opaque origin", async () => {
    const { response } = await fetchFrom(app, "/api/workbench/preview-libs/whatever.js", {
      method: "OPTIONS",
      headers: {
        Origin: "null",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(response.headers.get("access-control-allow-methods")).toContain("GET");
    expect(response.headers.get("access-control-allow-headers")).toBe("content-type");
  });

  it("keeps the CORS exception on GET errors so the sandbox can read them", async () => {
    const { response, json } = await fetchFrom(
      app,
      "/api/workbench/preview-libs/not-in-the-manifest.js",
      { headers: { Origin: "null" } },
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(json().error).toBe("preview_lib_not_found");
  });

  it("does not apply the CORS exception to other methods", async () => {
    const { response } = await fetchFrom(app, "/api/workbench/preview-libs/whatever.js", {
      method: "POST",
      headers: { Origin: "null" },
    });
    expect(response.status).toBe(404);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("is read-only: mutations are not routed and change nothing", async () => {
    const file = Object.values(result.manifest.modules)[0] as string;
    const before = fs.readFileSync(path.join(outDir, file), "utf8");
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const { response } = await fetchFrom(app, `/api/workbench/preview-libs/${file}`, { method });
      expect(response.status).toBe(404);
    }
    expect(fs.readFileSync(path.join(outDir, file), "utf8")).toBe(before);
  });

  it("rejects traversal, nested paths and names outside the allowlist", async () => {
    const cases = [
      "%2e%2e%2fpackage.json",
      "..%2Fpackage.json",
      "..%5Cpackage.json",
      "%2e%2e/%2e%2e/package.json",
      "subdir/manifest.json",
      "manifest.json%00",
      ".",
      "..",
    ];
    for (const requested of cases) {
      const { response, text } = await fetchFrom(app, `/api/workbench/preview-libs/${requested}`);
      expect(response.status).toBe(404);
      // Never the repository's own package.json, however the name was spelled.
      expect(text).not.toContain('"name": "tbai"');
    }
  });

  it("serves nothing that exists beside the build but is not in the manifest", async () => {
    fs.writeFileSync(path.join(outDir, "stray-file.js"), "console.log('stray');\n");
    fs.mkdirSync(path.join(outDir, "nested"), { recursive: true });
    fs.writeFileSync(path.join(outDir, "nested", "evil.js"), "console.log('nested');\n");

    expect(
      (await fetchFrom(app, "/api/workbench/preview-libs/stray-file.js")).response.status,
    ).toBe(404);
    expect(
      (await fetchFrom(app, "/api/workbench/preview-libs/nested/evil.js")).response.status,
    ).toBe(404);
  });
});

describe("typed errors when the build is not usable", () => {
  it("answers preview_libs_unavailable when the directory was never built", async () => {
    const missing = appFor(path.join(tempDir("tbai-preview-libs-missing-"), "preview-libs"));
    const { response, json, text } = await fetchFrom(
      missing,
      `/api/workbench/preview-libs/${PREVIEW_LIBS_MANIFEST_NAME}`,
    );
    expect(response.status).toBe(503);
    expect(json().error).toBe("preview_libs_unavailable");
    expect(String(json().message)).toContain("bun run build:preview-libs");
    // A clear error, not a leaked host path.
    expect(text).not.toContain(missing.toString());
    expect(text).not.toMatch(/[A-Za-z]:[\\/]/);
  });

  it("answers preview_libs_unavailable for an empty directory", async () => {
    const empty = appFor(tempDir("tbai-preview-libs-empty-"));
    const { response, json } = await fetchFrom(
      empty,
      `/api/workbench/preview-libs/${PREVIEW_LIBS_MANIFEST_NAME}`,
    );
    expect(response.status).toBe(503);
    expect(json().error).toBe("preview_libs_unavailable");
  });

  it("answers preview_libs_unavailable for a corrupt manifest", async () => {
    const corrupt = tempDir("tbai-preview-libs-corrupt-");
    fs.writeFileSync(path.join(corrupt, PREVIEW_LIBS_MANIFEST_NAME), "{ not json");
    const { response, json } = await fetchFrom(
      appFor(corrupt),
      `/api/workbench/preview-libs/${PREVIEW_LIBS_MANIFEST_NAME}`,
    );
    expect(response.status).toBe(503);
    expect(json().error).toBe("preview_libs_unavailable");
  });

  it("refuses a manifest that names a file outside the directory", async () => {
    const hostile = tempDir("tbai-preview-libs-hostile-");
    fs.writeFileSync(path.join(path.dirname(hostile), "outside-secret.js"), "SECRET\n");
    fs.writeFileSync(
      path.join(hostile, PREVIEW_LIBS_MANIFEST_NAME),
      JSON.stringify({
        version: 1,
        modules: { react: "../outside-secret.js" },
        globals: {},
        files: ["../outside-secret.js"],
      }),
    );
    const { response, text } = await fetchFrom(
      appFor(hostile),
      "/api/workbench/preview-libs/outside-secret.js",
    );
    expect(response.status).toBe(503);
    expect(text).not.toContain("SECRET");
  });
});
