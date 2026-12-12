/**
 * Math delimiter rewrite as a remark transformer (Phase 3).
 *
 * remark-math is a parse-time micromark extension, so a transformer that
 * only rewrites text values can never produce math nodes. This plugin
 * therefore CONSTRUCTS `inlineMath`/`math` nodes directly, with the exact
 * shapes `mdast-util-math`'s from-markdown produces (copied from the
 * installed source): display `math` carries `hName: "pre"` with the inner
 * `code` element (`language-math math-display`) in `hChildren` and
 * `meta: null`; `inlineMath` carries `hName: "code"` + `hProperties` +
 * `hChildren`. Values are trimmed of leading/trailing line endings.
 *
 * Escaped dollars are invisible in node values (`\$` parses to `$`), so
 * detection runs in SOURCE space (`file.value` sliced by
 * `node.position` offsets) with a lockstep source↔value walk: a source
 * `\` + escapable punctuation consumes two source chars for one value
 * char; an entity `&...;` consumes N source chars for one value char;
 * everything else maps 1:1. A `$` is a delimiter only when it starts a
 * walk unit (escaped `\$` is consumed inside an escape unit, which also
 * implements the odd-backslash-run parity rule). The walk is
 * all-or-nothing per node: any entity decoding to other than one
 * character, or any length mismatch, skips the node entirely.
 * Entity-encoded dollars (`&#36;`) are a recorded limitation.
 *
 * Idempotent by construction: existing math is already
 * `math`/`inlineMath` nodes, not text.
 */

interface MdastPosition {
  start: { offset: number };
  end: { offset: number };
}

/** Node shape the rewrite walks; exported because the unit suite builds trees with it. */
export interface MdastNode {
  type: string;
  value?: string;
  children?: MdastNode[];
  position?: MdastPosition;
  [key: string]: unknown;
}

interface Unit {
  /** Source index where this unit starts. */
  sourceStart: number;
  /** Value index of the single character this unit produces. */
  valueStart: number;
}

interface Construct {
  kind: "inline" | "display";
  /** Value-space start of the opener. */
  valueStart: number;
  /** Value-space end (just past the closer). */
  valueEnd: number;
  inner: string;
}

const EXCLUDED_PARENTS = new Set(["code", "inlineCode", "html"]);
const PHRASING_PARENTS = new Set([
  "paragraph",
  "heading",
  "tableCell",
  "emphasis",
  "strong",
  "link",
  "linkReference",
  "delete",
]);

const ASCII_PUNCT = /[!-/:-@[-`{-~]/;
const ENTITY_RE = /^&(#(?:x[0-9a-fA-F]+|\d+)|[A-Za-z][A-Za-z0-9]+);/;
const WORD_CHAR = /[A-Za-z0-9_]/;

/** Decodes a numeric entity; named entities conservatively skip the node. */
function decodeEntity(body: string): string | null {
  if (!body.startsWith("#")) return null;
  const codePoint = body[1] === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
  if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return null;
  return String.fromCodePoint(codePoint);
}

/**
 * Lockstep source↔value walk. Returns one unit per value character, or
 * `null` when the walk cannot consume the slice exactly (caller skips
 * the node — conservative fallback, text untouched).
 */
function buildUnits(source: string, value: string): Unit[] | null {
  const units: Unit[] = [];
  let si = 0;
  let vi = 0;
  while (si < source.length) {
    const sc = source[si];
    if (sc === "\\" && si + 1 < source.length && ASCII_PUNCT.test(source[si + 1])) {
      if (value[vi] !== source[si + 1]) return null;
      units.push({ sourceStart: si, valueStart: vi });
      si += 2;
      vi += 1;
    } else if (sc === "&") {
      const match = ENTITY_RE.exec(source.slice(si));
      if (match) {
        const decoded = decodeEntity(match[1]);
        if (decoded === null || decoded.length !== 1) return null;
        if (value[vi] !== decoded) return null;
        units.push({ sourceStart: si, valueStart: vi });
        si += match[0].length;
        vi += 1;
      } else {
        if (value[vi] !== sc) return null;
        units.push({ sourceStart: si, valueStart: vi });
        si += 1;
        vi += 1;
      }
    } else {
      if (value[vi] !== sc) return null;
      units.push({ sourceStart: si, valueStart: vi });
      si += 1;
      vi += 1;
    }
    if (vi > value.length) return null;
  }
  return vi === value.length ? units : null;
}

function hasTeXSignal(inner: string): boolean {
  if (!/[A-Za-z]/.test(inner)) return false;
  if (/[\^_=+<>-]/.test(inner)) return true;
  if (/[A-Za-z]\(/.test(inner)) return true;
  return /^[A-Za-z]+$/.test(inner);
}

function isTightDollar(value: string, openVi: number, closeVi: number, inner: string): boolean {
  const prev = openVi > 0 ? value[openVi - 1] : "";
  const afterOpen = value[openVi + 1] ?? "";
  const beforeClose = value[closeVi - 1] ?? "";
  const afterClose = value[closeVi + 1] ?? "";
  if (WORD_CHAR.test(prev) || prev === "$" || prev === "\\") return false;
  if (afterOpen === "$") return false;
  if (beforeClose === "$") return false;
  if (
    WORD_CHAR.test(afterClose) ||
    afterClose === "$" ||
    afterClose === "{" ||
    afterClose === "(" ||
    afterClose === "@"
  ) {
    return false;
  }
  if (inner.length === 0 || inner.includes("$") || inner.includes("\n")) return false;
  if (/^\s/.test(inner) || /\s$/.test(inner)) return false;
  return hasTeXSignal(inner);
}

/**
 * Scans source space for `\(...\)`, `\[...\]`, and tight `$...$`
 * constructs. Openers/closers must start a walk unit (escaped forms are
 * consumed inside escape units and never match).
 */
function scanConstructs(source: string, value: string, units: Unit[]): Construct[] {
  const constructs: Construct[] = [];
  let ui = 0;
  while (ui < units.length) {
    const unit = units[ui];
    const sc = source[unit.sourceStart];
    const next = source[unit.sourceStart + 1] ?? "";

    let kind: Construct["kind"] | null = null;
    let closerFirst = "";
    let closerSecond = "";
    if (sc === "\\" && next === "(") {
      kind = "inline";
      closerFirst = "\\";
      closerSecond = ")";
    } else if (sc === "\\" && next === "[") {
      kind = "display";
      closerFirst = "\\";
      closerSecond = "]";
    } else if (sc === "$") {
      kind = "inline";
      closerFirst = "$";
      closerSecond = "";
    }
    if (!kind) {
      ui += 1;
      continue;
    }

    // Find the matching closer unit.
    let closerUi = -1;
    for (let j = ui + 1; j < units.length; j += 1) {
      const cs = units[j].sourceStart;
      if (source[cs] === closerFirst && (closerSecond === "" || source[cs + 1] === closerSecond)) {
        closerUi = j;
        break;
      }
    }
    if (closerUi === -1) {
      ui += 1;
      continue;
    }

    const innerStartVi = units[ui + 1]?.valueStart ?? unit.valueStart + 1;
    const closeVi = units[closerUi].valueStart;
    const inner = value.slice(innerStartVi, closeVi);

    if (sc === "$") {
      if (!isTightDollar(value, unit.valueStart, closeVi, inner)) {
        ui += 1;
        continue;
      }
    } else {
      const trimmed = inner.replace(/^(\r?\n|\r)|(\r?\n|\r)$/g, "");
      if (trimmed.length === 0) {
        ui += 1;
        continue;
      }
      constructs.push({
        kind,
        valueStart: unit.valueStart,
        valueEnd: closeVi + 1,
        inner: trimmed,
      });
      ui = closerUi + 1;
      continue;
    }

    constructs.push({
      kind,
      valueStart: unit.valueStart,
      valueEnd: closeVi + 1,
      inner,
    });
    ui = closerUi + 1;
  }
  return constructs;
}

function inlineMathNode(value: string): MdastNode {
  return {
    type: "inlineMath",
    value,
    data: {
      hName: "code",
      hProperties: { className: ["language-math", "math-inline"] },
      hChildren: [{ type: "text", value }],
    },
  };
}

function displayMathNode(value: string): MdastNode {
  return {
    type: "math",
    meta: null,
    value,
    data: {
      hName: "pre",
      hChildren: [
        {
          type: "element",
          tagName: "code",
          properties: { className: ["language-math", "math-display"] },
          children: [{ type: "text", value }],
        },
      ],
    },
  };
}

/** Constructs for one text node, or `null` when the node must be skipped. */
function constructsForTextNode(node: MdastNode, source: string): Construct[] | null {
  const position = node.position;
  const value = node.value;
  if (!position || typeof value !== "string") return null;
  const slice = source.slice(position.start.offset, position.end.offset);
  const units = buildUnits(slice, value);
  if (!units) return null;
  return scanConstructs(slice, value, units);
}

/**
 * Sole-paragraph `\[...\]` → display math node (flow context). Returns
 * the replacement node, or `null` when the paragraph is not exactly one
 * display construct (surrounding whitespace allowed).
 */
function soleDisplayReplacement(paragraph: MdastNode, source: string): MdastNode | null {
  if (paragraph.children?.length !== 1) return null;
  const child = paragraph.children[0];
  if (child.type !== "text") return null;
  const constructs = constructsForTextNode(child, source);
  if (constructs?.length !== 1) return null;
  const construct = constructs[0];
  if (construct.kind !== "display") return null;
  const value = child.value ?? "";
  const before = value.slice(0, construct.valueStart);
  const after = value.slice(construct.valueEnd);
  if (before.trim() !== "" || after.trim() !== "") return null;
  return displayMathNode(construct.inner);
}

/** Splits one text node around its constructs. `null` = leave untouched. */
function rewriteTextNode(node: MdastNode, parent: MdastNode, source: string): MdastNode[] | null {
  const constructs = constructsForTextNode(node, source);
  if (!constructs || constructs.length === 0) return null;
  const value = node.value ?? "";
  const phrasing = PHRASING_PARENTS.has(parent.type);
  const replacement: MdastNode[] = [];
  let cursor = 0;
  for (const construct of constructs) {
    if (construct.valueStart > cursor) {
      replacement.push({ type: "text", value: value.slice(cursor, construct.valueStart) });
    }
    replacement.push(
      construct.kind === "display" && !phrasing
        ? displayMathNode(construct.inner)
        : inlineMathNode(construct.inner),
    );
    cursor = construct.valueEnd;
  }
  if (cursor < value.length) {
    replacement.push({ type: "text", value: value.slice(cursor) });
  }
  return replacement.length > 0 ? replacement : null;
}

function rewriteChildren(parent: MdastNode, source: string): void {
  if (!parent.children) return;
  for (let i = 0; i < parent.children.length; i += 1) {
    const child = parent.children[i];
    if (child.type === "paragraph") {
      const display = soleDisplayReplacement(child, source);
      if (display) {
        parent.children.splice(i, 1, display);
        continue;
      }
    }
    if (child.type === "text" && !EXCLUDED_PARENTS.has(parent.type)) {
      const replacement = rewriteTextNode(child, parent, source);
      if (replacement) {
        parent.children.splice(i, 1, ...replacement);
        i += replacement.length - 1;
        continue;
      }
    }
    rewriteChildren(child, source);
  }
}

/**
 * Rewrites math delimiters in an mdast tree in place. Exported for tests
 * (hand-built trees with synthetic positions); production goes through
 * `mathRewritePlugin`.
 */
export function rewriteMathTree(tree: MdastNode, source: string): void {
  rewriteChildren(tree, source);
}

/**
 * The remark plugin (module-scope stable identity — never created inline).
 * Registers only a transformer; the math plugin's parse extensions are
 * unaffected, so ordering against them does not matter.
 */
export function mathRewritePlugin() {
  return (tree: MdastNode, file: { value: unknown }) => {
    rewriteMathTree(tree, String(file.value ?? ""));
  };
}
