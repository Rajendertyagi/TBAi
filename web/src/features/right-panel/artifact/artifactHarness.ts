/**
 * The one harness builder for sandboxed Artifact previews.
 *
 * Sandbox contract (plan §5.7, P4a-3): the source becomes the `srcdoc` of an
 * iframe with `allow-scripts allow-forms allow-downloads allow-popups
 * allow-modals` and deliberately WITHOUT `allow-same-origin` or
 * `allow-top-navigation`. The document therefore runs in an opaque origin: it
 * cannot reach TBAi's DOM, storage, cookies or `localhost` APIs, and it always
 * renders interactively - there is no "enable scripts" step.
 *
 * One parameterized builder, not one per kind:
 *
 * - `html` keeps the authored document. The bridge script is the ONLY thing
 *   inserted: after `<head>` (or `<html>`, or the doctype) when the source has
 *   one, otherwise prepended to the fragment. Nothing is wrapped, styled or
 *   rewritten, so a self-contained page arrives as authored.
 * - `svg` is wrapped in a minimal HTML document (an SVG needs a document to
 *   run its scripts in) holding the bridge in the head and the source verbatim
 *   in the body.
 * - Markdown, JSON, Mermaid and plain code are NOT sandboxed: they keep their
 *   existing TBAi renderers, so the builder returns null for them. That keeps
 *   "which kinds execute" a single explicit decision instead of a caller's
 *   guess.
 *
 * The bridge reports console/error output to the parent. It is validated
 * there by `event.source` and a per-render token, never by origin: a
 * sandboxed document's origin is opaque (`"null"`), so an origin string check
 * would be meaningless.
 */

import { ARTIFACT_BRIDGE_MAX_ENTRY_CHARS } from "./limits";
import type { ArtifactKind } from "../state/artifactSource";

/**
 * The iframe `sandbox` tokens, in the plan's order.
 *
 * `allow-same-origin` is the one token that would undo the isolation (it lets
 * the document keep TBAi's origin), and `allow-top-navigation` would let it
 * navigate the app away. Neither is here, and a test pins the exact set.
 */
export const ARTIFACT_SANDBOX =
  "allow-scripts allow-forms allow-downloads allow-popups allow-modals";

/** Kinds rendered in the sandboxed iframe; the rest keep their renderers. */
export function isSandboxedArtifactKind(kind: ArtifactKind): kind is "html" | "svg" {
  return kind === "html" || kind === "svg";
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
    "})();",
    "</script>",
  ].join("\n");
}

export interface ArtifactHarnessInput {
  kind: ArtifactKind;
  /** The fence body exactly as resolved. */
  source: string;
  /** The per-render bridge token. */
  token: string;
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

/** The authored HTML with only the bridge inserted, as early as it can run. */
function buildHtmlDocument(source: string, bridge: string): string {
  const masked = maskComments(source);
  const scriptAt = masked.search(SCRIPT_OPEN);
  const head = structuralMatch(HEAD_OPEN, masked, scriptAt);
  if (head) return insertAfter(head, source, bridge);
  // No head: a script directly under <html> is placed into the implicit head
  // by the parser, so it still runs before body content.
  const html = structuralMatch(HTML_OPEN, masked, scriptAt);
  if (html) return insertAfter(html, source, bridge);
  const doctype = structuralMatch(DOCTYPE, masked, scriptAt);
  if (doctype) return insertAfter(doctype, source, bridge);
  // A fragment: prepend. The parser supplies html/head/body itself, so adding
  // our own wrapper here would only be clutter.
  return bridge + source;
}

/** A minimal document holding one authored SVG verbatim. */
function buildSvgDocument(source: string, bridge: string): string {
  return `<!doctype html><html><head>${bridge}</head><body>${source}</body></html>`;
}

/**
 * Build the sandboxed document for one resolved Artifact source.
 *
 * @returns The srcdoc and its token, or null for a kind that keeps its
 *   existing renderer (Markdown, JSON, Mermaid, plain code).
 */
export function buildArtifactHarness(input: ArtifactHarnessInput): ArtifactHarnessDocument | null {
  if (!isSandboxedArtifactKind(input.kind)) return null;
  const bridge = buildArtifactBridgeScript(input.token);
  return {
    srcdoc:
      input.kind === "svg"
        ? buildSvgDocument(input.source, bridge)
        : buildHtmlDocument(input.source, bridge),
    token: input.token,
  };
}
