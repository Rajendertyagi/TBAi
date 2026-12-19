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
  createArtifactBridgeToken,
} from "@web/features/right-panel/artifact/artifactHarness";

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
