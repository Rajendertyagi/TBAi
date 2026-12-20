/**
 * The sandboxed Artifact harness builder (P4a-3).
 *
 * What is proven here is what a string builder can prove: which kinds are
 * sandboxed at all, that a plain HTML/SVG artifact is never wrapped in extra
 * runtime clutter, that the ONLY insertion is the bridge, and that the bridge
 * carries the per-render token and the error/console listeners. Whether a real
 * WebView2 executes the artifact script under the packaged CSP is the open
 * packaged gate - not something a unit test can claim.
 */
import { describe, expect, it } from "bun:test";
import {
  ARTIFACT_SANDBOX,
  buildArtifactBridgeScript,
  buildArtifactHarness,
  buildPreviewImportMap,
  createArtifactBridgeToken,
  embedJsonString,
  isTsxArtifactKind,
  pickMountExport,
  tailwindBearingHtml,
} from "@web/features/right-panel/artifact/artifactHarness";
import type { PreviewLibsManifest } from "@web/features/right-panel/artifact/previewRuntime";

const TOKEN = "token-123";
const BRIDGE = buildArtifactBridgeScript(TOKEN);

/** Assert a document adds no runtime beyond the bridge. */
function expectNoRuntimeClutter(srcdoc: string): void {
  expect(srcdoc.toLowerCase()).not.toContain("importmap");
  expect(srcdoc.toLowerCase()).not.toContain("tailwind");
}

describe("sandbox contract", () => {
  it("declares exactly the plan's sandbox tokens", () => {
    expect(ARTIFACT_SANDBOX.split(/\s+/)).toEqual([
      "allow-scripts",
      "allow-forms",
      "allow-downloads",
      "allow-popups",
      "allow-modals",
    ]);
    // The two that would undo the isolation are never present.
    expect(ARTIFACT_SANDBOX).not.toContain("allow-same-origin");
    expect(ARTIFACT_SANDBOX).not.toContain("allow-top-navigation");
  });
});

describe("buildArtifactHarness", () => {
  it("returns null for kinds that keep their existing renderers", () => {
    for (const kind of ["markdown", "json", "mermaid", "code"] as const) {
      expect(buildArtifactHarness({ kind, source: "# x", token: TOKEN })).toBeNull();
    }
  });

  it("keeps a self-contained HTML document byte for byte, inserting only the bridge", () => {
    const source =
      "<!doctype html><html><head><title>t</title></head><body><h1>hi</h1><script>window.__ran = true;</script></body></html>";
    const result = buildArtifactHarness({ kind: "html", source, token: TOKEN })!;
    expect(result.token).toBe(TOKEN);
    expect(result.srcdoc.replace(BRIDGE, "")).toBe(source);
    expect(result.srcdoc.split(BRIDGE)).toHaveLength(2);
    // The bridge runs before the artifact's own script.
    expect(result.srcdoc.indexOf(BRIDGE)).toBeLessThan(
      result.srcdoc.indexOf("window.__ran = true;"),
    );
    expectNoRuntimeClutter(result.srcdoc);
  });

  it("prepends the bridge to an HTML fragment without wrapping it", () => {
    const source = '<div id="app"></div><script>document.title = "x";</script>';
    const result = buildArtifactHarness({ kind: "html", source, token: TOKEN })!;
    expect(result.srcdoc).toBe(BRIDGE + source);
    expectNoRuntimeClutter(result.srcdoc);
  });

  it("inserts the bridge after <html> when there is no head", () => {
    const source = "<html><body><p>x</p></body></html>";
    const result = buildArtifactHarness({ kind: "html", source, token: TOKEN })!;
    expect(result.srcdoc.replace(BRIDGE, "")).toBe(source);
    expect(result.srcdoc.startsWith(`<html>${BRIDGE}`)).toBe(true);
  });

  it("inserts the bridge after a doctype with no html or head", () => {
    const source = "<!doctype html><p>bare</p>";
    const result = buildArtifactHarness({ kind: "html", source, token: TOKEN })!;
    expect(result.srcdoc.replace(BRIDGE, "")).toBe(source);
    expect(result.srcdoc.startsWith(`<!doctype html>${BRIDGE}`)).toBe(true);
  });

  it("never mistakes a tag name inside a script or comment for structure", () => {
    const inScript = '<script>const template = "<head>";</script><p>x</p>';
    expect(buildArtifactHarness({ kind: "html", source: inScript, token: TOKEN })!.srcdoc).toBe(
      BRIDGE + inScript,
    );
    const inComment = "<!-- note <html> --><!doctype html><p>x</p>";
    const result = buildArtifactHarness({ kind: "html", source: inComment, token: TOKEN })!;
    expect(result.srcdoc.replace(BRIDGE, "")).toBe(inComment);
    expect(result.srcdoc.startsWith(`<!-- note <html> --><!doctype html>${BRIDGE}`)).toBe(true);
  });

  it("wraps SVG in a minimal document holding it verbatim", () => {
    const source = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4" /></svg>';
    const result = buildArtifactHarness({ kind: "svg", source, token: TOKEN })!;
    expect(result.srcdoc).toContain(`<body>${source}</body>`);
    expect(result.srcdoc.split(BRIDGE)).toHaveLength(2);
    // The bridge is the only script the harness adds.
    expect(result.srcdoc.split("<script>")).toHaveLength(2);
    expectNoRuntimeClutter(result.srcdoc);
  });

  it("embeds the given token and changes the document when it changes", () => {
    const source = "<p>x</p>";
    const a = buildArtifactHarness({ kind: "html", source, token: "token-a" })!;
    const b = buildArtifactHarness({ kind: "html", source, token: "token-b" })!;
    expect(a.srcdoc).toContain('"token-a"');
    expect(b.srcdoc).toContain('"token-b"');
    expect(a.srcdoc).not.toBe(b.srcdoc);
  });
});

describe("the bridge script", () => {
  it("captures error, rejection and console error/warn", () => {
    expect(BRIDGE).toContain('window.addEventListener("error"');
    expect(BRIDGE).toContain('window.addEventListener("unhandledrejection"');
    expect(BRIDGE).toContain('["error", "warn"]');
    expect(BRIDGE).toContain("console[level]");
    expect(BRIDGE).toContain("window.parent.postMessage");
  });

  it("mints distinct tokens", () => {
    expect(createArtifactBridgeToken()).not.toBe(createArtifactBridgeToken());
  });
});

/* ── the parameterized React harness (P4b-2) ─────────────────────────────── */

const API = "http://127.0.0.1:4321";

const MANIFEST: PreviewLibsManifest = {
  version: 1,
  modules: {
    react: "react-abc.js",
    "react-dom/client": "react-dom-client-def.js",
    "react/jsx-runtime": "react-jsx-runtime-ghi.js",
  },
  globals: { "@tailwindcss/browser": "tailwindcss-browser-jkl.js" },
  files: [
    "react-abc.js",
    "react-dom-client-def.js",
    "react-jsx-runtime-ghi.js",
    "tailwindcss-browser-jkl.js",
  ],
};

const MANIFEST_WITHOUT_TAILWIND: PreviewLibsManifest = { ...MANIFEST, globals: {} };

/** A compiled module whose code would close a naive inline script. */
const COMPILED = {
  code: 'const label = "hi";\nconst App = () => <p>{label}</p>; // </script><div>\nexport default App;',
  exports: ["default"],
};

const TAILWIND_TAG = `<script src="${API}/api/workbench/preview-libs/tailwindcss-browser-jkl.js" crossorigin="anonymous"></script>`;

/** The React harness for the fixtures, with per-test overrides. */
function reactHarness(overrides: Partial<Parameters<typeof buildArtifactHarness>[0]> = {}): string {
  const result = buildArtifactHarness({
    kind: "tsx",
    source: COMPILED.code,
    token: TOKEN,
    compiled: COMPILED,
    manifest: MANIFEST,
    apiBaseUrl: API,
    ...overrides,
  });
  if (!result) throw new Error("expected a React harness");
  return result.srcdoc;
}

/** Body of the first script whose opening tag is `openTag`. */
function scriptBody(srcdoc: string, openTag: string): string {
  const start = srcdoc.indexOf(openTag);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = srcdoc.indexOf("</script>", start);
  return srcdoc.slice(start + openTag.length, end);
}

/** The JSON string literal assigned to CODE in the bootstrap. */
function embeddedCodeLiteral(srcdoc: string): string {
  const line = srcdoc.split("\n").find((entry) => entry.startsWith("var CODE = "));
  if (!line) throw new Error("missing embedded CODE");
  return line.slice("var CODE = ".length, line.lastIndexOf(";"));
}

describe("the React harness", () => {
  it("orders the head exactly: bridge, import map, Tailwind, bootstrap", () => {
    const srcdoc = reactHarness();
    const bridgeAt = srcdoc.indexOf("<script>");
    const importMapAt = srcdoc.indexOf('<script type="importmap">');
    const tailwindAt = srcdoc.indexOf(TAILWIND_TAG);
    const bootstrapAt = srcdoc.indexOf('<script type="module">');
    expect(bridgeAt).toBeGreaterThanOrEqual(0);
    expect(importMapAt).toBeGreaterThan(bridgeAt);
    expect(tailwindAt).toBeGreaterThan(importMapAt);
    expect(bootstrapAt).toBeGreaterThan(tailwindAt);
    // The bridge is the FIRST script in the document, and the bootstrap last.
    expect(srcdoc.lastIndexOf("<script")).toBe(bootstrapAt);
  });

  it("builds the import map from the manifest with absolute URLs and no attributes", () => {
    const srcdoc = reactHarness();
    const tag = /<script type="importmap">([\s\S]*?)<\/script>/.exec(srcdoc);
    expect(tag).not.toBeNull();
    expect(JSON.parse(tag![1]!)).toEqual({
      imports: {
        react: `${API}/api/workbench/preview-libs/react-abc.js`,
        "react-dom/client": `${API}/api/workbench/preview-libs/react-dom-client-def.js`,
        "react/jsx-runtime": `${API}/api/workbench/preview-libs/react-jsx-runtime-ghi.js`,
      },
    });
    // Exactly the bare opening tag: no src/async/defer on an import map.
    expect(srcdoc).toContain('<script type="importmap">');
  });

  it("adds the Tailwind global only when the manifest has it and the artifact needs it", () => {
    // TSX/JSX: yes, when the manifest exposes the global.
    expect(reactHarness()).toContain(TAILWIND_TAG);
    expect(reactHarness({ kind: "jsx" })).toContain(TAILWIND_TAG);
    // TSX/JSX: no when the build did not copy it.
    expect(reactHarness({ manifest: MANIFEST_WITHOUT_TAILWIND })).not.toContain("tailwindcss");
    // Plain HTML: never cluttered, even with the global available.
    const plain = buildArtifactHarness({
      kind: "html",
      source: "<p>plain</p>",
      token: TOKEN,
      manifest: MANIFEST,
      apiBaseUrl: API,
    })!;
    expect(plain.srcdoc).not.toContain("tailwindcss");
    expect(plain.srcdoc).not.toContain("importmap");
    // Tailwind-bearing HTML: the runtime is injected, after the bridge.
    const tailwind = buildArtifactHarness({
      kind: "html",
      source: '<div class="flex items-center gap-2 p-4">x</div>',
      token: TOKEN,
      manifest: MANIFEST,
      apiBaseUrl: API,
    })!;
    expect(tailwind.srcdoc).toContain(TAILWIND_TAG);
    expect(tailwind.srcdoc.indexOf(BRIDGE)).toBeLessThan(tailwind.srcdoc.indexOf(TAILWIND_TAG));
    // SVG is never an HTML document: no Tailwind even with Tailwind-ish text.
    const svg = buildArtifactHarness({
      kind: "svg",
      source: '<svg class="flex"><circle r="4" /></svg>',
      token: TOKEN,
      manifest: MANIFEST,
      apiBaseUrl: API,
    })!;
    expect(svg.srcdoc).not.toContain("tailwindcss");
  });

  it("embeds the transpiled module as data: `<` escaped, script never closed", () => {
    const srcdoc = reactHarness();
    const literal = embeddedCodeLiteral(srcdoc);
    // The literal is a JSON string with no raw `<`...
    expect(literal.startsWith('"')).toBe(true);
    expect(literal).not.toContain("<");
    // ...that still decodes to the exact compiled module.
    expect(JSON.parse(literal)).toBe(COMPILED.code);
    // The hostile `</script>` inside the artifact cannot terminate a script:
    // one closing tag per authored script element.
    const scriptOpens = srcdoc.match(/<script(?:\s|>)/g)?.length ?? 0;
    const scriptCloses = srcdoc.split("</script>").length - 1;
    expect(scriptCloses).toBe(scriptOpens);
    expect(scriptCloses).toBe(4);
    // And the code is never a module script body of its own.
    const bootstrap = scriptBody(srcdoc, '<script type="module">');
    expect(bootstrap).toContain("var CODE = ");
    expect(bootstrap).not.toContain(COMPILED.code);
  });

  it("embeds $ replacement patterns byte-identically (no String.replace expansion)", () => {
    // `$&`, `$$`, `$'` and `` $` `` are special only inside a STRING
    // replacement; the artifact's code must arrive exactly as compiled.
    const code = [
      "const price = '$$100';",
      "const matched = 'x'.replace(/x/, '$&');",
      "const before = '$`';",
      'const after = "$\'";',
    ].join("\n");
    for (const pattern of ["$$", "$&", "$`", "$'"]) expect(code).toContain(pattern);
    const srcdoc = reactHarness({ compiled: { code, exports: ["default"] } });
    expect(JSON.parse(embeddedCodeLiteral(srcdoc))).toBe(code);
    // The placeholder was replaced exactly once and is entirely gone.
    expect(srcdoc).not.toContain("__ARTIFACT_CODE__");
    expect(srcdoc.split("var CODE = ")).toHaveLength(2);
  });

  it("creates and revokes the Blob URL inside the iframe's bootstrap", () => {
    const srcdoc = reactHarness();
    const bootstrap = scriptBody(srcdoc, '<script type="module">');
    // The iframe's own module does it...
    expect(bootstrap).toContain("URL.createObjectURL(");
    expect(bootstrap).toContain("URL.revokeObjectURL(url)");
    expect(bootstrap).toContain("await import(url)");
    // ...in try/catch/finally, so a failed import still revokes.
    expect(bootstrap).toContain("} catch (error) {");
    expect(bootstrap).toContain("} finally {");
    // ...and it is the ONLY place in the document that does.
    expect(srcdoc.split("URL.createObjectURL").length - 1).toBe(1);
    expect(srcdoc.indexOf("URL.createObjectURL")).toBeGreaterThan(
      srcdoc.indexOf('<script type="module">'),
    );
  });

  it("reports a caught render error from the ErrorBoundary explicitly", () => {
    const bootstrap = scriptBody(reactHarness(), '<script type="module">');
    // React 19 production does not bubble a caught error to window.onerror,
    // so componentDidCatch must post it (with the component stack) itself.
    expect(bootstrap).toContain("componentDidCatch(error, info)");
    expect(bootstrap).toContain("info.componentStack");
    expect(bootstrap).toContain("bridge.send(");
    expect(bootstrap).toContain("ErrorBoundary");
  });

  it("embeds the tested auto-mount resolver in the bootstrap", () => {
    const bootstrap = scriptBody(reactHarness(), '<script type="module">');
    // One source of truth: the bootstrap runs the exact tested function.
    expect(bootstrap).toContain(pickMountExport.toString());
  });

  it("fails closed for a React artifact without its compiled module or manifest", () => {
    const base = { kind: "tsx" as const, source: "x", token: TOKEN };
    expect(buildArtifactHarness(base)).toBeNull();
    expect(buildArtifactHarness({ ...base, manifest: MANIFEST })).toBeNull();
    expect(buildArtifactHarness({ ...base, compiled: COMPILED })).toBeNull();
    expect(buildArtifactHarness({ ...base, compiled: COMPILED, manifest: MANIFEST })).toBeNull();
  });
});

describe("auto-mount preference", () => {
  it("follows default -> App/Component -> first PascalCase", () => {
    expect(pickMountExport(["default", "App", "Component", "Chart", "Zeta"])).toBe("default");
    expect(pickMountExport(["App", "Component", "Chart"])).toBe("App");
    expect(pickMountExport(["Component", "Chart", "Zeta"])).toBe("Component");
    expect(pickMountExport(["Chart", "Zeta"])).toBe("Chart");
  });

  it("returns null when nothing is mountable", () => {
    // The backend's appended `export default` covers the last top-level
    // PascalCase component, so a namespace without one has no mount candidate.
    expect(pickMountExport([])).toBeNull();
    expect(pickMountExport(["chart", "utils", "useThing"])).toBeNull();
  });
});

describe("Tailwind-bearing HTML", () => {
  it("reads class attributes only", () => {
    expect(tailwindBearingHtml('<div class="hero">x</div>')).toBe(false);
    expect(tailwindBearingHtml("<p>flex items-center is prose, not a class</p>")).toBe(false);
    expect(tailwindBearingHtml('<div class="flex items-center gap-2 p-4">x</div>')).toBe(true);
    expect(tailwindBearingHtml('<div className="hover:bg-blue-500 md:grid">x</div>')).toBe(true);
    expect(tailwindBearingHtml("<div class='rounded-lg shadow'>x</div>")).toBe(true);
  });
});

describe("embedding helpers", () => {
  it("escapes every `<` in a JSON string", () => {
    const literal = embedJsonString("</script><div>");
    expect(literal).not.toContain("<");
    expect(JSON.parse(literal)).toBe("</script><div>");
  });

  it("maps every manifest module to an absolute preview-lib URL", () => {
    expect(buildPreviewImportMap({ react: "react-abc.js" }, "http://127.0.0.1:9/")).toEqual({
      react: "http://127.0.0.1:9/api/workbench/preview-libs/react-abc.js",
    });
  });

  it("classifies the JSX dialect only", () => {
    expect(isTsxArtifactKind("tsx")).toBe(true);
    expect(isTsxArtifactKind("jsx")).toBe(true);
    expect(isTsxArtifactKind("code")).toBe(false);
    expect(isTsxArtifactKind("html")).toBe(false);
  });
});
