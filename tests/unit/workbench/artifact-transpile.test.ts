/**
 * Artifact transpile service (`src/services/workbench/artifactTranspile.ts`).
 *
 * Proven here:
 * - real Bun compilation: TSX -> browser ESM importing `react/jsx-runtime`,
 *   with the preview import map external;
 * - the scanner metadata is exact: non-type exports and imports only;
 * - the unexported-component rescue: the LAST top-level PascalCase declaration
 *   becomes `export default`, and only when nothing mountable is exported;
 * - the POSITIVE specifier rule: every non-allowlisted specifier (relative,
 *   absolute, URL schemes, node/bun built-ins, CSS) is a structured
 *   `unsupported-import` error and is rejected BEFORE any build;
 * - a real host file is never read - neither through a scanned static import
 *   (refused before the build) nor through `require()` (which `scan()` does not
 *   report, so the builder plugin has to refuse it);
 * - the source cap, the content-hash LRU cache (hit identity + eviction), and
 *   caller-scoped cancellation (an aborted compile is discarded and never
 *   cached, and one request never supersedes another);
 * - the backend cap mirrors the frontend's `ARTIFACT_SRCDOC_MAX_CHARS`.
 */
import { afterAll, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ARTIFACT_TRANSPILE_MAX_SOURCE_CHARS } from "@/lib/validation.ts";
import {
  ARTIFACT_TRANSPILE_CACHE_ENTRIES,
  type ArtifactCompileInput,
  type ArtifactTranspileOutcome,
  createArtifactTranspiler,
  findLastTopLevelComponent,
  PREVIEW_MODULE_SPECIFIERS,
  withAutoExport,
} from "@/services/workbench/artifactTranspile.ts";
import { repoPath } from "../../helpers/repo-root";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tbai-artifact-transpile-"));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function expectOk(outcome: ArtifactTranspileOutcome) {
  if (outcome.status !== "ok") throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
  return outcome.result;
}

function expectError(outcome: ArtifactTranspileOutcome) {
  if (outcome.status !== "error") throw new Error(`expected error, got ${JSON.stringify(outcome)}`);
  return outcome.error;
}

/** A temp host file whose content must never appear in an answer. */
function hostFile(name: string): string {
  const file = path.join(tempDir(), name);
  fs.writeFileSync(file, 'export const HOST_SECRET_MARKER = "HOST_SECRET_MARKER";\n');
  return file;
}

describe("real compilation", () => {
  it("compiles TSX to ESM with the automatic React JSX runtime", async () => {
    const result = expectOk(
      await createArtifactTranspiler().transpile({
        code: `export function App() { return <div className="x">hi</div>; }`,
      }),
    );
    expect(result.code).toContain('from "react/jsx-runtime"');
    expect(result.code).not.toContain("React.createElement");
    expect(result.exports).toContain("App");
  });

  it("keeps every import-map module external", async () => {
    const code = [
      'import { useState } from "react";',
      'import { createRoot } from "react-dom/client";',
      'import { clsx } from "clsx";',
      "export const App = () => <div className={clsx('a')}>{useState(0)[0]}</div>;",
      "export const mount = () => createRoot(document.body);",
    ].join("\n");
    const result = expectOk(await createArtifactTranspiler().transpile({ code }));
    for (const specifier of ["react", "react-dom/client", "clsx"]) {
      expect(result.code).toContain(`from "${specifier}"`);
    }
  });

  it("reports exact non-type exports and imports from the scanner", async () => {
    const code = [
      'import { useState } from "react";',
      'import { clsx } from "clsx";',
      'import type { ReactNode } from "react";',
      "export function helper(): ReactNode { return <div />; }",
      'export const Widget = () => { const [n] = useState(0); return <div className={clsx("a", n)} />; };',
      "export const count = 1;",
    ].join("\n");
    const result = expectOk(await createArtifactTranspiler().transpile({ code }));
    expect(result.imports).toEqual([
      { kind: "import-statement", path: "react" },
      { kind: "import-statement", path: "clsx" },
    ]);
    expect([...result.exports].sort()).toEqual(["Widget", "count", "helper"]);
  });
});

describe("unexported components", () => {
  it("auto-exports the LAST top-level PascalCase component when nothing is exported", async () => {
    const code = `function First() {\n  return <div>first</div>;\n}\n\nconst Second = () => <First />;`;
    const result = expectOk(await createArtifactTranspiler().transpile({ code }));
    expect(result.exports).toContain("default");
    // Tree-shaking kept the component because it is now reachable.
    expect(result.code).toContain("Second");
    expect(result.code).toContain("as default");
  });

  it("leaves a source with a PascalCase export alone", async () => {
    const code = `export const App = () => <div/>;\nfunction Later() { return <span/>; }`;
    const result = expectOk(await createArtifactTranspiler().transpile({ code }));
    expect(result.exports).toEqual(["App"]);
    expect(result.exports).not.toContain("default");
  });

  it("leaves a source with a default export alone", () => {
    expect(withAutoExport("const App = () => null;", ["default"])).toBe("const App = () => null;");
  });

  it("finds only column-0 declarations and ignores block comments", () => {
    const source = [
      "function Outer() {",
      "  const Inner = () => null;",
      "}",
      "/* const Commented = 1; */",
      "const Last = () => null;",
    ].join("\n");
    expect(findLastTopLevelComponent(source)).toBe("Last");
    expect(findLastTopLevelComponent("const lower = 1;")).toBeNull();
  });
});

describe("the positive specifier rule", () => {
  const disallowed = [
    "./sibling.tsx",
    "../outside.tsx",
    "/abs/evil.tsx",
    "file:///C:/Windows/win.ini",
    "data:text/javascript,alert(1)",
    "node:fs",
    "bun:ffi",
    "./styles.css",
    "@tailwindcss/browser",
    "react-dom/server",
  ];

  it("rejects every specifier outside the import map BEFORE any build", async () => {
    const builds: ArtifactCompileInput[] = [];
    const transpiler = createArtifactTranspiler({
      compile: async (input) => {
        builds.push(input);
        return "// must not run";
      },
    });
    for (const specifier of disallowed) {
      const outcome = await transpiler.transpile({
        code: `import thing from ${JSON.stringify(specifier)};\nexport const App = () => <div/>;`,
      });
      const error = expectError(outcome);
      expect(error.kind).toBe("unsupported-import");
      expect(error.specifier).toBe(specifier);
    }
    expect(builds).toHaveLength(0);
  });

  it("allows exactly the import-map module set", () => {
    expect([...PREVIEW_MODULE_SPECIFIERS]).toEqual([
      "react",
      "react-dom",
      "react-dom/client",
      "react/jsx-runtime",
      "react/jsx-dev-runtime",
      "lucide-react",
      "recharts",
      "clsx",
      "tailwind-merge",
    ]);
  });

  it("rejects a require.resolve of an allowed module (kind, not specifier)", async () => {
    const error = expectError(
      await createArtifactTranspiler().transpile({
        code: `const resolved = require.resolve("react");\nexport const App = () => <div/>;`,
      }),
    );
    expect(error.kind).toBe("unsupported-import");
    expect(error.specifier).toBe("react");
  });

  it("allows a dynamic import only for an allowed module", async () => {
    const allowed = await createArtifactTranspiler().transpile({
      code: `const later = () => import("recharts");\nexport const App = () => { later(); return <div/>; };`,
    });
    expect(allowed.status).toBe("ok");

    const error = expectError(
      await createArtifactTranspiler().transpile({
        code: `const later = () => import("./other.ts");\nexport const App = () => <div/>;`,
      }),
    );
    expect(error.kind).toBe("unsupported-import");
    expect(error.specifier).toBe("./other.ts");
  });
});

describe("host files can never be read", () => {
  it("rejects a static import of a real temp file before the build", async () => {
    const file = hostFile("host-static.ts");
    const builds: ArtifactCompileInput[] = [];
    const transpiler = createArtifactTranspiler({
      compile: async (input) => {
        builds.push(input);
        return "// must not run";
      },
    });
    const error = expectError(
      await transpiler.transpile({
        code: `import secret from ${JSON.stringify(file)};\nexport const App = () => <div/>;`,
      }),
    );
    expect(error.kind).toBe("unsupported-import");
    expect(error.specifier).toBe(file);
    expect(builds).toHaveLength(0);
    expect(JSON.stringify(error)).not.toContain("HOST_SECRET_MARKER");
  });

  it("rejects require() of a real temp file, which scan() does not report", async () => {
    const file = hostFile("host-require.ts");
    const outcome = await createArtifactTranspiler().transpile({
      code: `const secret = require(${JSON.stringify(file)});\nexport const App = () => <div/>;`,
    });
    const error = expectError(outcome);
    expect(error.kind).toBe("unsupported-import");
    expect(error.specifier).toBe(file);
    // No compiled output at all - the marker could only appear in one.
    expect(JSON.stringify(outcome)).not.toContain("HOST_SECRET_MARKER");
  });
});

describe("source cap", () => {
  it("refuses one character over the cap without compiling, and accepts the cap", async () => {
    const builds: ArtifactCompileInput[] = [];
    const transpiler = createArtifactTranspiler({
      compile: async (input) => {
        builds.push(input);
        return "// ok";
      },
    });

    const error = expectError(
      await transpiler.transpile({ code: "x".repeat(ARTIFACT_TRANSPILE_MAX_SOURCE_CHARS + 1) }),
    );
    expect(error.kind).toBe("size");
    expect(builds).toHaveLength(0);

    const atCap = await transpiler.transpile({
      code: "x".repeat(ARTIFACT_TRANSPILE_MAX_SOURCE_CHARS),
    });
    expect(atCap.status).toBe("ok");
  });

  it("mirrors the frontend artifact source cap", () => {
    const limits = fs.readFileSync(
      repoPath("web", "src", "features", "right-panel", "artifact", "limits.ts"),
      "utf8",
    );
    const match = /ARTIFACT_SRCDOC_MAX_CHARS\s*=\s*([\d_]+)/.exec(limits);
    expect(match).not.toBeNull();
    expect(Number((match?.[1] ?? "").replaceAll("_", ""))).toBe(
      ARTIFACT_TRANSPILE_MAX_SOURCE_CHARS,
    );
  });
});

describe("compile cache", () => {
  it("keeps the default capacity bounded to 64-128 entries", () => {
    expect(ARTIFACT_TRANSPILE_CACHE_ENTRIES).toBeGreaterThanOrEqual(64);
    expect(ARTIFACT_TRANSPILE_CACHE_ENTRIES).toBeLessThanOrEqual(128);
  });

  it("returns the identical result on a hit and compiles once", async () => {
    let builds = 0;
    const transpiler = createArtifactTranspiler({
      compile: async () => {
        builds += 1;
        return `// build ${builds}\nexport const App = () => null;`;
      },
    });
    const code = "export const App = () => <div/>;";
    const first = expectOk(await transpiler.transpile({ code }));
    const second = expectOk(await transpiler.transpile({ code }));
    expect(builds).toBe(1);
    expect(second).toEqual(first);
    expect(transpiler.cacheSize()).toBe(1);
  });

  it("evicts the least recently used entry at capacity", async () => {
    const compiled: string[] = [];
    const transpiler = createArtifactTranspiler({
      maxCacheEntries: 2,
      compile: async (input) => {
        compiled.push(input.source);
        return `// ${compiled.length}`;
      },
    });
    const a = "const a = 1;";
    const b = "const b = 1;";
    const c = "const c = 1;";
    await transpiler.transpile({ code: a });
    await transpiler.transpile({ code: b });
    await transpiler.transpile({ code: a }); // hit: a becomes the most recent
    await transpiler.transpile({ code: c }); // evicts b
    expect(transpiler.cacheSize()).toBe(2);
    await transpiler.transpile({ code: a }); // still cached
    expect(compiled).toHaveLength(3);
    await transpiler.transpile({ code: b }); // was evicted: compiles again
    expect(compiled).toHaveLength(4);
  });
});

describe("caller-scoped cancellation", () => {
  it("never supersedes an unrelated compile: overlapping requests both complete", async () => {
    const resolvers: Array<(code: string) => void> = [];
    const transpiler = createArtifactTranspiler({
      compile: () => new Promise<string>((resolve) => resolvers.push(resolve)),
    });

    // Two independent callers (two tabs) compile at the same time. A
    // process-global "latest" would abort the first one here.
    const firstPromise = transpiler.transpile({ code: "const first = 1;" });
    const secondPromise = transpiler.transpile({ code: "const second = 1;" });
    expect(resolvers).toHaveLength(2);

    resolvers[0]?.("// first");
    expect(expectOk(await firstPromise).code).toBe("// first");
    resolvers[1]?.("// second");
    expect(expectOk(await secondPromise).code).toBe("// second");
    expect(transpiler.cacheSize()).toBe(2);
  });

  it("discards a compile whose caller aborted", async () => {
    const resolvers: Array<(code: string) => void> = [];
    const transpiler = createArtifactTranspiler({
      compile: () => new Promise<string>((resolve) => resolvers.push(resolve)),
    });
    const controller = new AbortController();
    const promise = transpiler.transpile({ code: "const late = 1;", signal: controller.signal });
    controller.abort();
    resolvers[0]?.("// late");
    expect((await promise).status).toBe("superseded");
    expect(transpiler.cacheSize()).toBe(0);
  });

  it("keeps an aborted caller from discarding another request's result", async () => {
    const resolvers: Array<(code: string) => void> = [];
    const transpiler = createArtifactTranspiler({
      compile: () => new Promise<string>((resolve) => resolvers.push(resolve)),
    });
    const controller = new AbortController();
    const aborted = transpiler.transpile({ code: "const mine = 1;", signal: controller.signal });
    const unrelated = transpiler.transpile({ code: "const theirs = 1;" });
    controller.abort();

    resolvers[1]?.("// theirs");
    expect(expectOk(await unrelated).code).toBe("// theirs");
    resolvers[0]?.("// mine");
    expect((await aborted).status).toBe("superseded");
    // Only the completed caller is cached.
    expect(transpiler.cacheSize()).toBe(1);
    // The same source compiles again because the aborted result was dropped.
    const retried = transpiler.transpile({ code: "const mine = 1;" });
    expect(resolvers).toHaveLength(3);
    resolvers[2]?.("// mine again");
    expect(expectOk(await retried).code).toBe("// mine again");
  });
});

describe("entrypoints", () => {
  it("uses a fixed virtual entrypoint per fence language", async () => {
    const entrypoints: string[] = [];
    const transpiler = createArtifactTranspiler({
      compile: async (input) => {
        entrypoints.push(input.entrypoint);
        return "// ok";
      },
    });
    await transpiler.transpile({ code: "export const A = () => null;", language: "jsx" });
    await transpiler.transpile({ code: "export const A = () => null;" });
    expect(entrypoints).toEqual(["/virtual/artifact.jsx", "/virtual/artifact.tsx"]);
  });
});
