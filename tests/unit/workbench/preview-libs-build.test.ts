/**
 * The preview-libs pre-build: pinned module set, content-hashed output, and the
 * single-React-instance guard.
 *
 * The build is EXECUTED for real into a temp directory (Bun.build is what runs
 * in production), and the guard is also fed a synthetic duplicate so the test
 * proves it can fail - a guard that only ever sees a good input is a comment.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertSharedReactChunk,
  assertSingleReactInstance,
  buildPreviewLibs,
  countReactDefinitions,
  importClosure,
  PREVIEW_LIB_MODULES,
  PREVIEW_TAILWIND_SPECIFIER,
  type PreviewLibsBuildResult,
  relativeImportTargets,
  resolveTailwindBrowserEntry,
  scanExportedNames,
} from "../../../scripts/build-preview-libs.ts";
import { REPO_ROOT } from "../../helpers/repo-root";

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

let outDir: string;
let result: PreviewLibsBuildResult;

/**
 * Names a real artifact imports from each genuine ESM package. If Bun ever
 * stops statically analysing `export *`, these are the first to disappear.
 */
const ESM_PROBES: Readonly<Record<string, readonly string[]>> = {
  "lucide-react": ["CheckCircle2"],
  recharts: ["Bar", "BarChart", "CartesianGrid", "XAxis", "YAxis"],
  clsx: ["clsx"],
  "tailwind-merge": ["twMerge"],
};

/**
 * Names the artifact harness and the offline render gate import directly,
 * pinned independently of the module config so narrowing the config cannot
 * silently narrow this test too.
 */
const HARNESS_IMPORTS: Readonly<Record<string, readonly string[]>> = {
  react: ["Component", "createElement", "useState", "useEffect"],
  "react-dom/client": ["createRoot"],
  "react/jsx-runtime": ["jsx", "jsxs", "Fragment"],
};

/** Source of one manifest entry, read from the real build output. */
function entrySource(specifier: string): string {
  const file = result.manifest.modules[specifier];
  if (file === undefined) throw new Error(`no manifest entry for ${specifier}`);
  return fs.readFileSync(path.join(outDir, file), "utf8");
}

beforeAll(async () => {
  outDir = tempDir("tbai-preview-libs-build-");
  // A fixture stands in for @tailwindcss/browser so the copy branch is
  // exercised even when the preview-only package is not installed.
  const tailwindFixture = path.join(tempDir("tbai-preview-libs-tailwind-"), "index.global.js");
  fs.writeFileSync(tailwindFixture, "globalThis.tailwind = { fixture: true };\n");
  result = await buildPreviewLibs({ outDir, tailwindBrowserEntry: tailwindFixture, log: () => {} });
});

afterAll(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("preview-libs pre-build", () => {
  it("emits every pinned import-map module", () => {
    expect(Object.keys(result.manifest.modules).sort()).toEqual(
      PREVIEW_LIB_MODULES.map((module) => module.specifier).sort(),
    );
    for (const file of Object.values(result.manifest.modules)) {
      expect(fs.existsSync(path.join(outDir, file))).toBe(true);
      expect(fs.statSync(path.join(outDir, file)).size).toBeGreaterThan(0);
    }
  });

  it("content-hashes every module file, and the names are distinct", () => {
    const names = Object.values(result.manifest.modules);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z0-9-]+-[a-z0-9]+\.js$/);
  });

  it("splits shared chunks out of the entries", () => {
    // Splitting is what makes ONE React chunk possible; without it every
    // entry would carry its own copy.
    expect(result.manifest.files.length).toBeGreaterThan(PREVIEW_LIB_MODULES.length);
    expect(result.manifest.files.some((file) => file.startsWith("chunk-"))).toBe(true);
  });

  it("defines React exactly once across ALL emitted files", () => {
    const sources = new Map(
      result.manifest.files.map((file) => [file, fs.readFileSync(path.join(outDir, file), "utf8")]),
    );
    const counts = countReactDefinitions(sources);
    expect([...counts.keys()]).toEqual([result.reactDefinitionFile]);
    expect([...counts.values()]).toEqual([1]);
  });

  it("lets every entry that touches React reach the one React chunk", () => {
    const sources = new Map(
      result.manifest.files.map((file) => [file, fs.readFileSync(path.join(outDir, file), "utf8")]),
    );
    // Executed for the real manifest: this is the same assertion the build
    // runs, so a React consumer with a private copy fails here too.
    expect(assertSharedReactChunk(result.manifest.modules, sources)).toBe(
      result.reactDefinitionFile,
    );
  });

  it("copies a tailwind global under a content-hashed name when one exists", () => {
    const global = result.manifest.globals[PREVIEW_TAILWIND_SPECIFIER] ?? "";
    expect(global).not.toBe("");
    expect(global).toMatch(/^tailwindcss-browser-[a-z0-9]+\.js$/);
    expect(fs.readFileSync(path.join(outDir, global), "utf8")).toContain("fixture: true");
    expect(result.manifest.files).toContain(global);
  });

  it("exposes the expected named exports from every manifest module", () => {
    for (const module of PREVIEW_LIB_MODULES) {
      const { names } = scanExportedNames(entrySource(module.specifier));
      for (const name of module.namedExports ?? []) {
        expect({ module: module.specifier, name, exported: names.has(name) }).toEqual({
          module: module.specifier,
          name,
          exported: true,
        });
      }
      if (module.withDefault) {
        expect({ module: module.specifier, hasDefault: names.has("default") }).toEqual({
          module: module.specifier,
          hasDefault: true,
        });
      }
      // Genuine ESM packages keep `export *`; its result must still be real names.
      for (const probe of ESM_PROBES[module.specifier] ?? []) {
        expect({ module: module.specifier, probe, exported: names.has(probe) }).toEqual({
          module: module.specifier,
          probe,
          exported: true,
        });
      }
    }
  });

  it("exposes the names the artifact harness imports", () => {
    for (const [specifier, expected] of Object.entries(HARNESS_IMPORTS)) {
      const { names } = scanExportedNames(entrySource(specifier));
      for (const name of expected) {
        expect({ specifier, name, exported: names.has(name) }).toEqual({
          specifier,
          name,
          exported: true,
        });
      }
    }
  });

  it("never reduces a CJS-backed module to a default-only entry", () => {
    const cjsModules = PREVIEW_LIB_MODULES.filter((module) => module.namedExports !== null);
    expect(cjsModules.length).toBeGreaterThan(0);
    for (const module of cjsModules) {
      const { names } = scanExportedNames(entrySource(module.specifier));
      expect({ module: module.specifier, defaultOnly: [...names] }).not.toEqual({
        module: module.specifier,
        defaultOnly: ["default"],
      });
    }
  });
});

describe("export name scan", () => {
  it("reads export lists, direct declarations, default and wildcard forms", () => {
    const source = [
      'export * from "./wild.js";',
      "export const a = 1;",
      "export function b() {}",
      "export default 1;",
      "export { c, d as e };",
    ].join("\n");
    const { names, hasWildcard } = scanExportedNames(source);
    expect([...names].sort()).toEqual(["a", "b", "c", "default", "e"]);
    expect(hasWildcard).toBe(true);
  });

  it("reports nothing for a module with no exports", () => {
    const { names, hasWildcard } = scanExportedNames("const internal = 1;\n");
    expect(names.size).toBe(0);
    expect(hasWildcard).toBe(false);
  });
});

describe("the single-React guard can fail", () => {
  it("rejects two React copies, even in separate files", () => {
    const sources = new Map([
      ["a.js", "var ReactSharedInternals = { H: null };\nexport {};\n"],
      ["b.js", "var ReactSharedInternals = { H: null };\nexport {};\n"],
    ]);
    expect(countReactDefinitions(sources).size).toBe(2);
    expect(() => assertSingleReactInstance(sources)).toThrow(/found 2/);
  });

  it("rejects two React copies inside ONE file", () => {
    const sources = new Map([
      [
        "both.js",
        "var ReactSharedInternals = { H: null };\nvar ReactSharedInternals = { H: null };\n",
      ],
    ]);
    expect(() => assertSingleReactInstance(sources)).toThrow(/found 2/);
  });

  it("rejects a build with no React at all", () => {
    expect(() => assertSingleReactInstance(new Map([["a.js", "export {};\n"]]))).toThrow(/found 0/);
  });
});

describe("import graph helpers", () => {
  it("reads relative static and dynamic imports, never bare specifiers", () => {
    const source = [
      'import { a } from "./chunk-a.js";',
      'import "./chunk-b.js";',
      'import { c } from "./chunk-a.js";',
      'import external from "react";',
      'const lazy = import("./chunk-c.js");',
    ].join("\n");
    expect(relativeImportTargets(source).sort()).toEqual([
      "chunk-a.js",
      "chunk-b.js",
      "chunk-c.js",
    ]);
  });

  it("walks the closure transitively and terminates on a cycle", () => {
    const sources = new Map([
      ["entry.js", 'import { a } from "./a.js";'],
      ["a.js", 'import { b } from "./b.js";'],
      ["b.js", 'import { a } from "./a.js";'],
    ]);
    expect([...importClosure("entry.js", sources)].sort()).toEqual(["a.js", "b.js", "entry.js"]);
  });
});

describe("tailwind browser runtime resolution", () => {
  it("prefers the package's global IIFE", () => {
    const root = tempDir("tbai-tailwind-fixture-");
    const pkg = path.join(root, "node_modules", "@tailwindcss", "browser");
    fs.mkdirSync(path.join(pkg, "dist"), { recursive: true });
    fs.writeFileSync(
      path.join(pkg, "package.json"),
      JSON.stringify({
        name: "@tailwindcss/browser",
        exports: { ".": "./index.js", "./global": "./dist/index.global.js" },
      }),
    );
    fs.writeFileSync(path.join(pkg, "index.js"), "export {};\n");
    fs.writeFileSync(path.join(pkg, "dist", "index.global.js"), "globalThis.tailwind = {};\n");

    expect(resolveTailwindBrowserEntry(root)).toBe(path.join(pkg, "dist", "index.global.js"));
  });

  it("answers null when the package is not installed", () => {
    expect(resolveTailwindBrowserEntry(tempDir("tbai-tailwind-empty-"))).toBeNull();
  });
});

describe("build wiring", () => {
  it("runs the pre-build from build:web, dev and dev:shell, and never twice in build", async () => {
    const pkg = (await Bun.file(path.join(REPO_ROOT, "package.json")).json()) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts["build:preview-libs"]).toBe("bun scripts/build-preview-libs.ts");
    expect(pkg.scripts["build:web"]).toBe("bun scripts/build-web.ts");
    // build:web now owns the preview-libs step (it has to run after the SPA
    // build, which empties dist/web), so `build` must not repeat it.
    expect(pkg.scripts.build).toBe("bun run build:backend && bun run build:web");
    expect(pkg.scripts.dev).toContain("bun run build:preview-libs");
    // The desktop dev shell serves dist/web without rebuilding its SPA half,
    // so it must at least rebuild the preview libraries it serves.
    expect(pkg.scripts["dev:shell"]).toStartWith("bun run build:preview-libs && ");
  });

  it("build:web's preview step IS the preview-libs build, ordered after the SPA build and before the stamp", async () => {
    const { buildWebAndStamp, defaultPreviewLibsBuild } = await import(
      "../../../scripts/build-web.ts"
    );
    // Identity, not a reimplementation: build:web runs exactly this build.
    expect(defaultPreviewLibsBuild).toBe(buildPreviewLibs);

    // Executed, not read: order and the stamp are observable effects.
    const root = tempDir("tbai-build-web-");
    const webRoot = tempDir("tbai-build-web-src-");
    const webDist = path.join(root, "web");
    fs.mkdirSync(webDist, { recursive: true });
    const order: string[] = [];
    const ok = await buildWebAndStamp(
      () => {
        order.push("web");
        return 0;
      },
      () => {},
      {
        webRoot,
        webDist,
        buildPreviewLibs: async () => {
          order.push("preview-libs");
        },
      },
    );
    expect(ok).toBe(true);
    expect(order).toEqual(["web", "preview-libs"]);
    expect(fs.existsSync(path.join(root, "web-build-stamp.json"))).toBe(true);
  });

  it("runs no preview step after a failed SPA build, and stamps nothing when the preview step fails", async () => {
    const { buildWebAndStamp } = await import("../../../scripts/build-web.ts");
    const root = tempDir("tbai-build-web-fail-");
    const webRoot = tempDir("tbai-build-web-fail-src-");
    const webDist = path.join(root, "web");
    fs.mkdirSync(webDist, { recursive: true });
    const stamp = path.join(root, "web-build-stamp.json");

    const ranAfterFailedWebBuild: string[] = [];
    const failedWeb = await buildWebAndStamp(
      () => 1,
      () => {},
      {
        webRoot,
        webDist,
        buildPreviewLibs: async () => {
          ranAfterFailedWebBuild.push("preview-libs");
        },
      },
    );
    expect(failedWeb).toBe(false);
    expect(ranAfterFailedWebBuild).toEqual([]);
    expect(fs.existsSync(stamp)).toBe(false);

    const failedPreview = await buildWebAndStamp(
      () => 0,
      () => {},
      {
        webRoot,
        webDist,
        buildPreviewLibs: async () => {
          throw new Error("preview bundle failed");
        },
      },
    );
    expect(failedPreview).toBe(false);
    // A bundle without its preview libraries must never look trusted.
    expect(fs.existsSync(stamp)).toBe(false);
  });
});
