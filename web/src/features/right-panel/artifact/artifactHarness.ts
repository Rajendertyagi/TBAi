/**
 * The one parameterized harness builder for sandboxed Artifact previews.
 *
 * Sandbox contract (plan §5.7, P4a-3): the source becomes the `srcdoc` of an
 * iframe with `allow-scripts allow-forms allow-downloads allow-popups
 * allow-modals` and deliberately WITHOUT `allow-same-origin` or
 * `allow-top-navigation`. The document therefore runs in an opaque origin: it
 * cannot reach TBAi's DOM, storage, cookies or `localhost` APIs, and it always
 * renders interactively - there is no "enable scripts" step.
 *
 * One builder, not one per kind:
 *
 * - `html` keeps the authored document. The bridge script (and, for a
 *   Tailwind-bearing document, the Tailwind runtime) is the ONLY thing
 *   inserted: after `<head>` (or `<html>`, or the doctype) when the source has
 *   one, otherwise prepended to the fragment. Nothing is wrapped, styled or
 *   rewritten, so a self-contained page arrives as authored.
 * - `svg` is wrapped in a minimal HTML document holding the bridge in the head
 *   and the source verbatim in the body.
 * - `tsx`/`jsx` get the React document: bridge, import map, optional Tailwind,
 *   bootstrap module - in exactly that order. It is built from the ALREADY
 *   transpiled module (`previewRuntime.ts` compiles; this module assembles).
 * - Markdown, JSON, Mermaid and plain code are NOT sandboxed: they keep their
 *   existing TBAi renderers, so the builder returns null for them.
 *
 * ## Opaque-origin execution pins (plan P4b-2)
 *
 * A srcDoc iframe without `allow-same-origin` has an opaque origin, and its
 * module imports are CORS-enforced. Two consequences shape the React document:
 *
 * 1. The import map uses ABSOLUTE backend URLs - relative mappings are
 *    ambiguous under an opaque srcdoc base.
 * 2. The transpiled module is NEVER inlined into `<script type="module">`.
 *    It is embedded as a JSON string (`<` escaped as `\u003c`, so a
 *    `</script>` inside a TSX string cannot close the script), and the
 *    iframe's own bootstrap creates the Blob URL INSIDE the iframe, imports
 *    it, and revokes it. A Blob URL made in the parent window would carry the
 *    parent's origin - cross-origin to the null-origin iframe.
 *
 * The bridge reports console/error output to the parent. It is validated
 * there by `event.source` and a per-render token, never by origin: a
 * sandboxed document's origin is opaque (`"null"`), so an origin string check
 * would be meaningless.
 */

import { ARTIFACT_BRIDGE_MAX_ENTRY_CHARS, ARTIFACT_BRIDGE_MAX_STACK_CHARS } from "./limits";
import type { ArtifactKind } from "../state/artifactSource";
import { PREVIEW_LIBS_PATH, type PreviewLibsManifest } from "./previewRuntime";

/**
 * The iframe `sandbox` tokens, in the plan's order.
 *
 * `allow-same-origin` is the one token that would undo the isolation (it lets
 * the document keep TBAi's origin), and `allow-top-navigation` would let it
 * navigate the app away. Neither is here, and a test pins the exact set.
 */
export const ARTIFACT_SANDBOX =
  "allow-scripts allow-forms allow-downloads allow-popups allow-modals";

/** Kinds this harness can execute in the sandboxed iframe. */
export type SandboxedArtifactKind = "html" | "svg" | "tsx" | "jsx";

/** Kinds rendered in the sandboxed iframe; the rest keep their renderers. */
export function isSandboxedArtifactKind(kind: ArtifactKind): kind is SandboxedArtifactKind {
  return kind === "html" || kind === "svg" || kind === "tsx" || kind === "jsx";
}

/** Kinds transpiled and mounted as a React module. */
export function isTsxArtifactKind(kind: ArtifactKind): kind is "tsx" | "jsx" {
  return kind === "tsx" || kind === "jsx";
}

/** A fresh per-render bridge token. Never reused across srcdoc rebuilds. */
export function createArtifactBridgeToken(): string {
  return crypto.randomUUID();
}

/**
 * The bridge script embedded in every sandboxed document.
 *
 * Runs before the artifact's own scripts (it is the first child of the head /
 * the first node of a fragment) and only ever posts plain serializable
 * payloads to `parent`. A bridge failure is swallowed on purpose: diagnostics
 * must never break the artifact it is observing.
 *
 * It also publishes `window.__tbaiArtifactBridge` so the React bootstrap (and
 * an ErrorBoundary) reports through the SAME token and sender instead of
 * embedding a second copy.
 */
export function buildArtifactBridgeScript(token: string): string {
  return [
    "<script>",
    "(function () {",
    '  "use strict";',
    `  var TOKEN = ${JSON.stringify(token)};`,
    `  var MAX = ${ARTIFACT_BRIDGE_MAX_ENTRY_CHARS};`,
    "  var send = function (type, payload) {",
    "    try {",
    '      window.parent.postMessage({ token: TOKEN, type: type, payload: payload }, "*");',
    "    } catch (error) {",
    "      /* diagnostics must never break the artifact */",
    "    }",
    "  };",
    "  var describe = function (value) {",
    '    if (typeof value === "string") return value;',
    '    if (value instanceof Error) return value.name + ": " + value.message;',
    "    try {",
    "      var json = JSON.stringify(value);",
    "      return json === undefined ? String(value) : json;",
    "    } catch (error) {",
    "      return String(value);",
    "    }",
    "  };",
    "  var textOf = function (args) {",
    '    return Array.prototype.map.call(args, describe).join(" ").slice(0, MAX);',
    "  };",
    '  window.addEventListener("error", function (event) {',
    "    /* resource load errors have an element target; only script errors here */",
    "    if (event.target && event.target !== window) return;",
    '    send("error", {',
    '      text: String(event.message || "Script error"),',
    '      stack: event.error && event.error.stack ? String(event.error.stack).slice(0, MAX) : "",',
    "      line: event.lineno || 0,",
    "      column: event.colno || 0",
    "    });",
    "  });",
    '  window.addEventListener("unhandledrejection", function (event) {',
    "    var reason = event.reason;",
    '    send("error", {',
    '      text: "Unhandled rejection: " + describe(reason),',
    '      stack: reason && reason.stack ? String(reason.stack).slice(0, MAX) : ""',
    "    });",
    "  });",
    '  ["error", "warn"].forEach(function (level) {',
    "    var original = console[level];",
    "    console[level] = function () {",
    '      send("console", { level: level, text: textOf(arguments) });',
    "      return original.apply(this, arguments);",
    "    };",
    "  });",
    "  try {",
    "    window.__tbaiArtifactBridge = { token: TOKEN, send: send };",
    "  } catch (error) {",
    "    /* the artifact itself does not depend on the bridge */",
    "  }",
    "})();",
    "</script>",
  ].join("\n");
}

/**
 * The auto-mount preference order for a React artifact's export names.
 *
 * `names` are the module namespace keys that hold a function. Order:
 * `default`, then `App`, then `Component`, then the first PascalCase name.
 * The plan's last fallback - the last top-level PascalCase component - is the
 * BACKEND's: it appends `export default <name>` when a source exports no
 * mountable name, so that component arrives here as `default`.
 *
 * The bootstrap embeds this exact function through `Function#toString`, so the
 * tested resolver and the one running inside the sandbox cannot drift.
 */
export function pickMountExport(names: readonly string[]): string | null {
  if (names.includes("default")) return "default";
  if (names.includes("App")) return "App";
  if (names.includes("Component")) return "Component";
  const pascal = names.filter((name) => /^[A-Z][A-Za-z0-9_$]*$/.test(name));
  return pascal.length > 0 ? pascal[0]! : null;
}

/* ── embedding ──────────────────────────────────────────────────────────── */

/**
 * Escape one JSON document for inline embedding inside a `<script>` element.
 *
 * `<` becomes `\u003c` (so `</script>` and `<!--` can never terminate or
 * confuse the script) and the two JS line separators are escaped for parsers
 * that predate ES2019.
 */
function escapeInlineJson(json: string): string {
  return json
    .replaceAll("<", "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * A JavaScript string literal for `value`, safe inside an inline script.
 *
 * This is the P4b-2 opaque-origin pin: the transpiled module is data here,
 * never markup.
 */
export function embedJsonString(value: string): string {
  return escapeInlineJson(JSON.stringify(value));
}

/* ── preview-lib URLs ───────────────────────────────────────────────────── */

/**
 * Absolute URL of one preview-lib file.
 *
 * A srcDoc iframe's origin is opaque, so the import map must not rely on the
 * document's base URL: every entry is absolute, built from the backend origin
 * the parent resolved.
 */
export function previewLibUrl(apiBaseUrl: string, file: string): string {
  const base = apiBaseUrl.replace(/\/+$/, "");
  return `${base}${PREVIEW_LIBS_PATH}/${file}`;
}

/** The `imports` object of the sandbox import map. */
export function buildPreviewImportMap(
  modules: Readonly<Record<string, string>>,
  apiBaseUrl: string,
): Record<string, string> {
  const imports: Record<string, string> = {};
  for (const [specifier, file] of Object.entries(modules)) {
    imports[specifier] = previewLibUrl(apiBaseUrl, file);
  }
  return imports;
}

/* ── Tailwind-bearing HTML detection ───────────────────────────────────── */

/** Exact utility names that carry no `-` suffix. */
const TAILWIND_EXACT = new Set([
  "flex",
  "grid",
  "hidden",
  "block",
  "inline",
  "inline-block",
  "inline-flex",
  "relative",
  "absolute",
  "fixed",
  "sticky",
  "static",
  "container",
  "truncate",
  "underline",
  "italic",
  "uppercase",
  "lowercase",
  "capitalize",
  "shadow",
  "rounded",
  "border",
  "outline",
  "ring",
  "transition",
  "transform",
  "prose",
  "antialiased",
  "sr-only",
  "resize",
]);

/** Utility prefixes: `p`, `text`, `bg`, ... match `p-4`, `text-sm`, `bg-white`. */
const TAILWIND_PREFIXES = [
  "p",
  "px",
  "py",
  "pt",
  "pb",
  "pl",
  "pr",
  "m",
  "mx",
  "my",
  "mt",
  "mb",
  "ml",
  "mr",
  "w",
  "h",
  "min-w",
  "min-h",
  "max-w",
  "max-h",
  "size",
  "gap",
  "space-x",
  "space-y",
  "text",
  "font",
  "bg",
  "border",
  "rounded",
  "shadow",
  "ring",
  "opacity",
  "flex",
  "grid",
  "items",
  "justify",
  "content",
  "self",
  "place",
  "col",
  "row",
  "z",
  "top",
  "right",
  "bottom",
  "left",
  "inset",
  "overflow",
  "cursor",
  "select",
  "pointer-events",
  "transition",
  "duration",
  "ease",
  "animate",
  "scale",
  "rotate",
  "translate",
  "skew",
  "origin",
  "tracking",
  "leading",
  "list",
  "align",
  "whitespace",
  "break",
  "object",
  "aspect",
  "order",
  "grow",
  "shrink",
  "basis",
  "divide",
  "from",
  "via",
  "to",
  "fill",
  "stroke",
];

/** One class token after removing variants (`hover:`, `md:`, `dark:`). */
function tailwindToken(base: string): boolean {
  if (TAILWIND_EXACT.has(base)) return true;
  return TAILWIND_PREFIXES.some((prefix) => base === prefix || base.startsWith(`${prefix}-`));
}

/** A `class`/`className` attribute value in authored HTML. */
const CLASS_ATTRIBUTE = /\bclass(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/**
 * Whether authored HTML likely uses Tailwind utilities.
 *
 * Heuristic by design, and one-directional: a false negative still renders
 * (plain CSS always works), while a false positive only loads the preview
 * Tailwind runtime that the artifact would have used anyway. Only class
 * attribute values are inspected - prose mentioning `flex` is not a class.
 */
export function tailwindBearingHtml(source: string): boolean {
  for (const match of source.matchAll(CLASS_ATTRIBUTE)) {
    const value = match[1] ?? match[2] ?? "";
    for (const token of value.split(/\s+/)) {
      if (!token) continue;
      const base = token.slice(token.lastIndexOf(":") + 1);
      if (tailwindToken(base)) return true;
    }
  }
  return false;
}

/* ── the React document ─────────────────────────────────────────────────── */

/** A transpiled artifact module: browser ESM plus its export names. */
export interface ArtifactCompiledModule {
  readonly code: string;
  readonly exports: readonly string[];
}

/** The global's specifier in the manifest (the preview runtime's name). */
export const TAILWIND_GLOBAL_SPECIFIER = "@tailwindcss/browser";

/**
 * The React bootstrap module, inlined as the fourth head script.
 *
 * The token is not repeated here: the bridge script already published
 * `window.__tbaiArtifactBridge` with it, and one owner is one place to change.
 */
function buildReactBootstrap(): string {
  return [
    'import * as React from "react";',
    'import { createRoot } from "react-dom/client";',
    `var CODE = ${embedJsonString("__ARTIFACT_CODE__")};`,
    `var MAX_TEXT = ${ARTIFACT_BRIDGE_MAX_ENTRY_CHARS};`,
    `var MAX_STACK = ${ARTIFACT_BRIDGE_MAX_STACK_CHARS};`,
    "var bridge = window.__tbaiArtifactBridge || null;",
    "function report(text, stack) {",
    "  if (!bridge) return;",
    "  try {",
    '    bridge.send("error", {',
    "      text: String(text).slice(0, MAX_TEXT),",
    '      stack: String(stack || "").slice(0, MAX_STACK)',
    "    });",
    "  } catch (error) {",
    "    /* the artifact still renders */",
    "  }",
    "}",
    "function describe(error) {",
    '  if (!error) return "Unknown error";',
    "  return error && error.message ? String(error.message) : String(error);",
    "}",
    "class ErrorBoundary extends React.Component {",
    "  constructor(props) {",
    "    super(props);",
    "    this.state = { error: null };",
    "  }",
    "  static getDerivedStateFromError(error) {",
    "    return { error: error };",
    "  }",
    "  componentDidCatch(error, info) {",
    "    // React 19 production does not bubble a caught render error to window.onerror,",
    "    // so the boundary is the only place that can report it.",
    "    report(",
    "      describe(error),",
    '      [error && error.stack ? String(error.stack) : "", info && info.componentStack ? String(info.componentStack) : ""].join("\\n"),',
    "    );",
    "  }",
    "  render() {",
    "    if (this.state.error) {",
    '      return React.createElement("pre", {',
    '        style: { padding: "12px", whiteSpace: "pre-wrap", color: "#b91c1c", fontFamily: "monospace" },',
    '      }, "Artifact render error: " + describe(this.state.error));',
    "    }",
    "    return this.props.children;",
    "  }",
    "}",
    pickMountExport.toString(),
    "async function mount() {",
    '  var root = document.getElementById("root");',
    "  if (!root) return;",
    '  var url = URL.createObjectURL(new Blob([CODE], { type: "text/javascript" }));',
    "  var module;",
    "  try {",
    "    module = await import(url);",
    "  } catch (error) {",
    "    report(describe(error), error && error.stack);",
    "    return;",
    "  } finally {",
    "    // The module graph is fetched by now; the URL has no further reader.",
    "    URL.revokeObjectURL(url);",
    "  }",
    "  var names = Object.keys(module || {}).filter(function (name) {",
    '    return typeof module[name] === "function";',
    "  });",
    "  var exportName = pickMountExport(names);",
    "  var Component = exportName ? module[exportName] : null;",
    '  if (typeof Component !== "function") {',
    '    report("No React component export was found in this artifact.", "");',
    "    return;",
    "  }",
    "  createRoot(root).render(",
    "    React.createElement(ErrorBoundary, null, React.createElement(Component)),",
    "  );",
    "}",
    "void mount();",
  ].join("\n");
}

/** Substitute the compiled module into the bootstrap's data slot. */
function fillBootstrapCode(bootstrap: string, code: string): string {
  // The placeholder is a JSON string literal, so the replacement is the
  // complete escaped literal - never raw code. A replacer function, not a
  // string: a string replacement would interpret `$&`, `$$`, `$'` and `` $` ``
  // inside the artifact's own code as replacement patterns and corrupt it.
  return bootstrap.replace(embedJsonString("__ARTIFACT_CODE__"), () => embedJsonString(code));
}

/** `<script type="importmap">` with absolute module URLs. */
function buildImportMapScript(manifest: PreviewLibsManifest, apiBaseUrl: string): string {
  const importMap = { imports: buildPreviewImportMap(manifest.modules, apiBaseUrl) };
  return `<script type="importmap">${escapeInlineJson(JSON.stringify(importMap))}</script>`;
}

/**
 * The Tailwind global script, or null.
 *
 * `@tailwindcss/browser` is a global IIFE in `manifest.globals`, never an
 * import-map module, so it is a plain `<script src>` with
 * `crossorigin="anonymous"` (the preview-libs route answers CORS `*`). Only a
 * React artifact or a Tailwind-bearing HTML document gets it: a plain SVG or
 * self-contained HTML page is never cluttered.
 */
function buildTailwindScript(
  manifest: PreviewLibsManifest | null | undefined,
  apiBaseUrl: string | undefined,
): string | null {
  const file = manifest?.globals[TAILWIND_GLOBAL_SPECIFIER];
  if (!manifest || !file || !apiBaseUrl) return null;
  return `<script src="${previewLibUrl(apiBaseUrl, file)}" crossorigin="anonymous"></script>`;
}

/** The full React document: bridge, import map, Tailwind, bootstrap. */
function buildReactDocument(input: {
  compiled: ArtifactCompiledModule;
  manifest: PreviewLibsManifest;
  apiBaseUrl: string;
  token: string;
}): string {
  const bootstrap = fillBootstrapCode(buildReactBootstrap(), input.compiled.code);
  const scripts = [
    buildArtifactBridgeScript(input.token),
    buildImportMapScript(input.manifest, input.apiBaseUrl),
    buildTailwindScript(input.manifest, input.apiBaseUrl),
    `<script type="module">\n${bootstrap}\n</script>`,
  ].filter((script): script is string => script !== null);
  return [
    "<!doctype html><html><head>",
    scripts.join("\n"),
    '</head><body><div id="root"></div></body></html>',
  ].join("");
}

/* ── HTML / SVG ────────────────────────────────────────────────────────── */

export interface ArtifactHarnessInput {
  kind: ArtifactKind;
  /** The fence body exactly as resolved (TSX/JSX: the authored source). */
  source: string;
  /** The per-render bridge token. */
  token: string;
  /** TSX/JSX only: the transpiled module. Without it the harness returns null. */
  compiled?: ArtifactCompiledModule;
  /** Absolute backend base URL (no trailing slash) for preview-lib URLs. */
  apiBaseUrl?: string;
  /** The preview-libs manifest; absent means no import map / Tailwind. */
  manifest?: PreviewLibsManifest | null;
}

export interface ArtifactHarnessDocument {
  /** The exact document to assign to the iframe's `srcdoc`. */
  srcdoc: string;
  /** The token the bridge in `srcdoc` posts with. */
  token: string;
}

/** Opening `<head ...>` tag of an authored document. */
const HEAD_OPEN = /<head(?:\s[^>]*)?>/i;
/** Opening `<html ...>` tag of an authored document. */
const HTML_OPEN = /<html(?:\s[^>]*)?>/i;
/** A leading doctype. */
const DOCTYPE = /<!doctype[^>]*>/i;
/** The first real script opening tag. */
const SCRIPT_OPEN = /<script(?:\s|>)/i;
/** A whole HTML comment (non-greedy, so two comments never merge). */
const COMMENT = /<!--[\s\S]*?-->/g;

/** Insert `text` directly after one regex match, changing nothing else. */
function insertAfter(match: RegExpExecArray, source: string, text: string): string {
  const at = match.index + match[0].length;
  return source.slice(0, at) + text + source.slice(at);
}

/**
 * The source with every comment blanked to spaces - same length, same indexes,
 * so a match on this string can be sliced out of the original.
 */
function maskComments(source: string): string {
  return source.replace(COMMENT, (comment) => " ".repeat(comment.length));
}

/**
 * The first structural match that really is markup.
 *
 * A tag name inside a comment or an earlier script's string
 * (`const t = "<head>"`) is not structure, and inserting there would corrupt
 * the artifact. Comments are masked out and anything at or after the first
 * script is ignored: in a real document the head and html tags precede every
 * script, and in a fragment it is always safe to prepend instead.
 */
function structuralMatch(
  pattern: RegExp,
  masked: string,
  scriptAt: number,
): RegExpExecArray | null {
  const match = pattern.exec(masked);
  if (!match) return null;
  return scriptAt === -1 || match.index < scriptAt ? match : null;
}

/** The authored HTML with only `injected` inserted, as early as it can run. */
function buildHtmlDocument(source: string, injected: string): string {
  const masked = maskComments(source);
  const scriptAt = masked.search(SCRIPT_OPEN);
  const head = structuralMatch(HEAD_OPEN, masked, scriptAt);
  if (head) return insertAfter(head, source, injected);
  // No head: a script directly under <html> is placed into the implicit head
  // by the parser, so it still runs before body content.
  const html = structuralMatch(HTML_OPEN, masked, scriptAt);
  if (html) return insertAfter(html, source, injected);
  const doctype = structuralMatch(DOCTYPE, masked, scriptAt);
  if (doctype) return insertAfter(doctype, source, injected);
  // A fragment: prepend. The parser supplies html/head/body itself, so adding
  // our own wrapper here would only be clutter.
  return injected + source;
}

/** A minimal document holding one authored SVG verbatim. */
function buildSvgDocument(source: string, bridge: string): string {
  return `<!doctype html><html><head>${bridge}</head><body>${source}</body></html>`;
}

/**
 * Build the sandboxed document for one resolved Artifact source.
 *
 * @returns The srcdoc and its token, or null for a kind that keeps its
 *   existing renderer (Markdown, JSON, Mermaid, plain code) - or a React
 *   artifact that has not been compiled yet (the caller compiles first).
 */
export function buildArtifactHarness(input: ArtifactHarnessInput): ArtifactHarnessDocument | null {
  if (!isSandboxedArtifactKind(input.kind)) return null;
  if (isTsxArtifactKind(input.kind)) {
    if (!input.compiled || !input.manifest || !input.apiBaseUrl) return null;
    return {
      srcdoc: buildReactDocument({
        compiled: input.compiled,
        manifest: input.manifest,
        apiBaseUrl: input.apiBaseUrl,
        token: input.token,
      }),
      token: input.token,
    };
  }

  const bridge = buildArtifactBridgeScript(input.token);
  if (input.kind === "svg") {
    return { srcdoc: buildSvgDocument(input.source, bridge), token: input.token };
  }
  // Bridge first, then Tailwind - never the other way round.
  const tailwind = tailwindBearingHtml(input.source)
    ? buildTailwindScript(input.manifest, input.apiBaseUrl)
    : null;
  return {
    srcdoc: buildHtmlDocument(input.source, bridge + (tailwind ?? "")),
    token: input.token,
  };
}
