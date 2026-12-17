/**
 * Forgiving spec parser.
 *
 * Owner: `web/src/features/genui/`. The ONLY place that turns raw fence text
 * into a spec; the renderer never parses text itself.
 *
 * Accepted formats, in order: RFC 6902 JSONL patches through the official
 * SpecStream compiler, one JSON object (flat `{root, elements}`, nested tree via
 * `nestedToFlat`, or bare `{elements}` with the first key as root).
 *
 * State is the `empty | ready | invalid` union. Within one stream a failure
 * never erases the last good spec. A non-append source is a NEW stream (a prefix
 * extension - reconnect replay - is the only continuation): it resets the
 * compiler and the last-good tree, then replays from zero so patches apply
 * exactly once and an invalid edit cannot render the previous stream's elements.
 *
 * JSONL has no comment syntax (§7.5): blank lines are ignored, `//`/`#` lines
 * are not invented as comments. A bad line is silently dropped by the official
 * compiler; the ready state reports how many.
 */

import {
  createSpecStreamCompiler,
  nestedToFlat,
  type Spec,
  type SpecStreamCompiler,
  type UIElement,
} from "@json-render/core";
import { genUiComponentPropNames } from "@shared/genui/catalog";
import { normalizeBindings } from "./normalizeBindings";
import type { GenUIDiagnostic, GenUIParseCaps, GenUIParseState } from "./types";

/**
 * High-confidence prop aliases only (`wrong name -> catalog name`).
 *
 * Each entry was observed in the round-8 addendum; the map must not grow
 * without evidence (a new alias needs a real spec that used it).
 */
const PROP_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  Tabs: { items: "tabs" },
  Alert: { description: "message", variant: "type" },
  Table: { headers: "columns" },
  Button: { text: "label" },
};

/**
 * Pre-rename chart component names -> catalog names.
 *
 * Stored specs written when the charts were `Bar`/`Line`/`Area`/`Pie` must
 * keep rendering after the rename to `BarChart`/`LineChart`/`AreaChart`/
 * `PieChart`. The old names are deliberately NOT in the catalog (models
 * never see or emit them); the parser rewrites them on the way in.
 */
const TYPE_ALIASES: Readonly<Record<string, string>> = {
  Bar: "BarChart",
  Line: "LineChart",
  Area: "AreaChart",
  Pie: "PieChart",
};

/** Controls whose state must never be salvaged from an older patch. */
const FORM_TYPES = new Set([
  "Input",
  "Textarea",
  "Select",
  "Checkbox",
  "Radio",
  "Switch",
  "Slider",
  "Button",
  "ButtonGroup",
  "ToggleGroup",
  "DropdownMenu",
  // A decision card holds the user's answer: never restore a stale one.
  "ChoiceCard",
]);

type ElementMap = Record<string, UIElement>;

interface SpecParserOptions {
  readonly caps: GenUIParseCaps;
  readonly knownTypes?: ReadonlySet<string>;
}

export interface SpecParser {
  /** Feed the full accumulated fence text; returns the current state. */
  push(source: string): GenUIParseState;
  /** Drop all compiler and last-good state (block reset). */
  reset(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The RFC 6902 operations the library's applier understands. */
const PATCH_OPS = new Set(["add", "remove", "replace", "move", "copy", "test"]);

/** A complete patch line: a JSON object with `op` and `path`. */
function isPatchLine(line: string): boolean {
  try {
    const value = JSON.parse(line) as { op?: unknown; path?: unknown } | null;
    return typeof value === "object" && value !== null && "op" in value && "path" in value;
  } catch {
    return false;
  }
}

/**
 * Whether text looks like a patch stream.
 *
 * The `{"op"` PREFIX is what matters: while streaming, the first line is often
 * incomplete, so a full JSON parse would misclassify the whole block as a JSON
 * object and it would never recover.
 */
function looksLikePatchStream(trimmed: string): boolean {
  const firstLine = trimmed.split(/\r?\n/, 1)[0]?.trim() ?? "";
  return /^\{\s*"op"\s*:/.test(firstLine) || isPatchLine(firstLine);
}

/** Whether the text is one complete JSON object (a finished single-line spec). */
function isCompleteJsonObject(text: string): boolean {
  try {
    return isRecord(JSON.parse(text));
  } catch {
    return false;
  }
}

/**
 * Whether a single line could still grow into a patch line.
 *
 * Only used before the mode is latched: `{"op` is a prefix of the patch
 * header, while `{not json` is not and must be reported as invalid JSON.
 */
/** Members an RFC 6902 patch operation may carry. */
const PATCH_MEMBERS = new Set(["op", "path", "value", "from"]);

function couldBecomePatchLine(text: string): boolean {
  const compact = text.trim().replace(/\s+/g, "");
  // A patch line is a JSON object; anything else is not one yet.
  if (!compact.startsWith("{")) return false;
  // Member ORDER is not significant: `{"path":...` is a patch as much as
  // `{"op":...`. A completed member with an unknown key rules the line out.
  for (const match of compact.matchAll(/"((?:[^"\\]|\\.)*)"\s*:/g)) {
    if (!PATCH_MEMBERS.has(match[1] ?? "")) return false;
  }
  // Each member slot (after `{` or a comma) must start with a key - or a key
  // prefix - from the allowed set. This keeps `{not json` from latching.
  const segments = compact.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  for (const [index, segment] of segments.entries()) {
    const body = index === 0 ? segment.slice(1) : segment;
    if (body === "" || body === "}") continue;
    if (!body.startsWith('"')) return false;
    const quoted = /^"((?:[^"\\]|\\.)*)("?)/.exec(body);
    const name = quoted?.[1] ?? "";
    const closed = quoted?.[2] === '"';
    if (closed ? !PATCH_MEMBERS.has(name) : ![...PATCH_MEMBERS].some((m) => m.startsWith(name))) {
      return false;
    }
  }
  return true;
}

/** One raw element as a typed UI element, or null when its shape is unusable. */
function toElement(raw: unknown): UIElement | null {
  if (!isRecord(raw)) return null;
  const type = raw.type;
  if (typeof type !== "string") return null;
  const props = isRecord(raw.props) ? raw.props : raw.props === undefined ? {} : null;
  if (props === null) return null;
  const element: UIElement = { type, props };
  // Copies the optional fields (children, slots, visible, on, repeat, watch)
  // without an assertion: the static type stays UIElement.
  const { type: _type, props: _props, ...rest } = raw;
  Object.assign(element, rest);
  return element;
}

/** A flat spec from an untyped JSON object, or null when it has no usable root. */
function toSpec(
  value: Record<string, unknown>,
  options: { inferRoot?: boolean } = {},
): Spec | null {
  const rawElements = value.elements;
  const root =
    typeof value.root === "string"
      ? value.root
      : value.root === undefined && options.inferRoot && isRecord(rawElements)
        ? Object.keys(rawElements)[0]
        : undefined;
  if (root === undefined || !isRecord(rawElements)) return null;
  const elements: Record<string, UIElement> = {};
  for (const [key, raw] of Object.entries(rawElements)) {
    const element = toElement(raw);
    if (element === null) return null;
    elements[key] = element;
  }
  return { ...value, root, elements };
}

/** Elements reachable from the root through `children`. */
function reachableElements(root: string, elements: ElementMap): Set<string> {
  const reached = new Set<string>();
  const queue = [root];
  while (queue.length > 0) {
    const key = queue.pop();
    if (key === undefined || reached.has(key)) continue;
    reached.add(key);
    const element = elements[key];
    for (const child of element?.children ?? []) queue.push(child);
    // Named slots are part of the tree too (`pruneShells` already handles
    // both); following only `children` reported slotted elements as unused.
    for (const slot of Object.values(element?.slots ?? {})) {
      for (const child of slot) queue.push(child);
    }
  }
  return reached;
}

/** A display-only element may be salvaged; forms and expressions may not. */
function isSalvageable(element: UIElement): boolean {
  if (FORM_TYPES.has(element.type)) return false;
  // An element with actions or watchers is not a plain display node: restoring
  // it could re-arm an event (including a submit) the model bound earlier.
  if (element.on !== undefined || element.watch !== undefined) return false;
  // lastGoodElements is always post-normalization, so a folded props binding already appears as element.on above.
  // Conditional or repeated nodes are not static display either: their old
  // condition could show content the current state hides.
  if (element.visible !== undefined || element.repeat !== undefined) return false;
  return !Object.values(element.props).some(
    (value) =>
      (typeof value === "string" && value.includes("$")) ||
      (value !== null && typeof value === "object" && JSON.stringify(value).includes("$")),
  );
}

/**
 * Monotonic last-valid merge: new props win, already-valid keys are never
 * cleared, and a node that disappeared is salvaged only when it is a plain
 * display node.
 */
function mergeLastValid(current: ElementMap, previous: ElementMap | null): ElementMap {
  if (previous === null) return current;
  const merged: ElementMap = { ...current };
  for (const [key, element] of Object.entries(current)) {
    const before = previous[key];
    if (before === undefined) continue;
    // A changed component type is a different component: its old props mean
    // nothing (a Text's `text` must not leak into a Card).
    if (before.type !== element.type) continue;
    merged[key] = { ...element, props: { ...before.props, ...element.props } };
  }
  for (const [key, before] of Object.entries(previous)) {
    if (key in merged) continue;
    if (isSalvageable(before)) merged[key] = before;
  }
  return merged;
}

/** Applies the alias map in place and reports unknown prop names. */
function normalizeProps(elements: ElementMap): GenUIDiagnostic[] {
  const diagnostics: GenUIDiagnostic[] = [];
  for (const [key, element] of Object.entries(elements)) {
    const props: Record<string, unknown> = { ...element.props };
    const aliases = PROP_ALIASES[element.type];
    if (aliases) {
      for (const [from, to] of Object.entries(aliases)) {
        if (props[to] === undefined && props[from] !== undefined) {
          props[to] = props[from];
          delete props[from];
        }
      }
    }
    elements[key] = { ...element, type: TYPE_ALIASES[element.type] ?? element.type, props };
    const known = genUiComponentPropNames[TYPE_ALIASES[element.type] ?? element.type];
    if (!known) continue;
    for (const name of Object.keys(props)) {
      if (!known.includes(name)) {
        diagnostics.push({
          code: "unknown-prop",
          message: `Element "${key}" (${element.type}) has unknown prop "${name}"`,
        });
      }
    }
  }
  return diagnostics;
}

type SourceMode = "jsonl" | "json";

/**
 * Creates a parser for one fence block.
 *
 * The compiler is per-block and incremental: append-only text always pushes
 * only its delta into the EXISTING compiler (which buffers an incomplete
 * trailing line by design); anything else resets and replays.
 */
export function createSpecParser(options: SpecParserOptions): SpecParser {
  const { caps, knownTypes } = options;
  let compiler: SpecStreamCompiler<Record<string, unknown>> | null = null;
  let mode: SourceMode | null = null;
  let lastSource = "";
  let lastGood: Spec | null = null;
  let lastGoodElements: ElementMap | null = null;
  /** Whether the current push extends the previous source (same stream). */
  let sameStream = false;

  function reset(): void {
    compiler = null;
    mode = null;
    lastSource = "";
    lastGood = null;
    lastGoodElements = null;
  }

  function invalid(errors: GenUIDiagnostic[]): GenUIParseState {
    return { status: "invalid", errors, lastGood };
  }

  function ready(
    spec: Spec,
    dropped: number,
    extraWarnings: readonly GenUIDiagnostic[] = [],
  ): GenUIParseState {
    // Only a continuation of the same stream reconciles against the previous
    // tree; a replaced source starts from its own elements.
    let merged = sameStream
      ? mergeLastValid({ ...spec.elements }, lastGoodElements)
      : { ...spec.elements };
    // The cap was checked on the pre-merge spec; restoring salvaged elements
    // can push the final tree back over it, so it is checked again here.
    if (Object.keys(merged).length > caps.maxElements) {
      return invalid([
        {
          code: "too-many-elements",
          message: `Spec has ${Object.keys(merged).length} elements after merge; the limit is ${caps.maxElements}`,
        },
      ]);
    }
    const { elements: normalizedElements, warnings: bindingWarnings } = normalizeBindings(merged);
    merged = normalizedElements;
    const warnings = [...extraWarnings, ...bindingWarnings, ...normalizeProps(merged)];
    const finalSpec: Spec = { ...spec, elements: merged };
    lastGood = finalSpec;
    lastGoodElements = merged;
    const reached = reachableElements(finalSpec.root, merged);
    const unused = Object.keys(merged).filter((key) => !reached.has(key));
    return { status: "ready", spec: finalSpec, dropped, unused, warnings };
  }

  function checkCapsAndRoot(spec: Spec | null, dropped: number): GenUIParseState {
    if (spec === null) return invalid([{ code: "unsupported-format", message: "No spec found" }]);
    const elementCount = Object.keys(spec.elements).length;
    if (elementCount > caps.maxElements) {
      return invalid([
        {
          code: "too-many-elements",
          message: `Spec has ${elementCount} elements; the limit is ${caps.maxElements}`,
        },
      ]);
    }
    // Pre-rename chart names become catalog names before any known-type
    // accounting, so a stored single-chart spec is not rejected as unknown.
    for (const element of Object.values(spec.elements)) {
      const alias = TYPE_ALIASES[element.type];
      if (alias !== undefined) element.type = alias;
    }
    const root = spec.root;
    if (typeof root !== "string" || root === "" || spec.elements[root] === undefined) {
      // Not a failure while streaming: the root line may not have arrived.
      return { status: "empty" };
    }
    if (knownTypes !== undefined) {
      // Unknown types are RENDERABLE: the registry's GenUIFallback stands in
      // for them. Only a spec where nothing at all is known is rejected.
      const unknown: GenUIDiagnostic[] = [];
      let knownCount = 0;
      for (const [key, element] of Object.entries(spec.elements)) {
        if (knownTypes.has(element.type)) knownCount += 1;
        else
          unknown.push({
            code: "unknown-type",
            message: `Element "${key}" has unknown type "${element.type}"`,
          });
      }
      if (knownCount === 0) return invalid(unknown);
      return ready(spec, dropped, unknown);
    }
    return ready(spec, dropped);
  }

  function push(source: string): GenUIParseState {
    if (source.length > caps.maxChars) {
      return invalid([
        {
          code: "oversized-source",
          message: `Spec source is ${source.length} characters; the limit is ${caps.maxChars}`,
        },
      ]);
    }
    const trimmed = source.trim();
    if (trimmed === "") return { status: "empty" };

    // Append-only is decided FIRST: a mid-line delta must reach the existing
    // compiler, which buffers the incomplete line, instead of being re-routed.
    const appendOnly = lastSource.length > 0 && source.startsWith(lastSource);
    const delta = appendOnly ? source.slice(lastSource.length) : source;
    lastSource = source;
    // A non-prefix source is a NEW stream, not a replay: its parse must not
    // MERGE or FALL BACK TO the previous source's tree (prefix extensions -
    // reconnect replays - stay continuations). Dropping `lastGood` with the
    // compiler is what keeps an invalid edit from rendering stale elements.
    sameStream = appendOnly;
    if (!appendOnly) {
      compiler = null;
      mode = null;
      lastGood = null;
      lastGoodElements = null;
    }
    if (mode === null) {
      // A first delta may end before the colon of `{"op":` - latching "json"
      // there would make the fence a JSON object forever. While the only
      // evidence is a single line that could still become a patch line, stay
      // undecided (and report nothing usable). Anything else latches now: a
      // completed patch line, a JSON object, a line break, or text that can
      // no longer be a patch prefix.
      const stillGrowingPatch =
        !trimmed.includes("\n") &&
        !isCompleteJsonObject(trimmed) &&
        !looksLikePatchStream(trimmed) &&
        couldBecomePatchLine(trimmed);
      if (stillGrowingPatch) {
        // Feed the compiler anyway - it only buffers - so the prefix is not
        // lost if this line turns out to be a patch.
        compiler ??= createSpecStreamCompiler();
        compiler.push(delta);
        return { status: "empty" };
      }
      mode = looksLikePatchStream(trimmed) ? "jsonl" : "json";
      if (mode === "json") compiler = null;
    }

    try {
      if (mode === "jsonl") {
        compiler ??= createSpecStreamCompiler();
        const lines = trimmed.split(/\r?\n/).filter((line) => line.trim().length > 0);
        // The library's patch switch has no default: an unknown op name is
        // counted as applied while changing nothing. Name it instead - only
        // COMPLETE lines are judged (an unparsable trailing line stays
        // buffered by the compiler).
        for (const line of lines) {
          let op: unknown;
          try {
            op = (JSON.parse(line) as { op?: unknown }).op;
          } catch {
            continue;
          }
          if (op === undefined) {
            return invalid([{ code: "invalid-patch", message: 'Patch line has no "op"' }]);
          }
          if (typeof op !== "string" || !PATCH_OPS.has(op)) {
            return invalid([
              { code: "invalid-patch", message: `Unknown patch operation "${String(op)}"` },
            ]);
          }
        }
        // A COMPLETE final line has no trailing newline yet; push one so the
        // compiler applies it. An incomplete line is left buffered.
        const lastLine = lines.at(-1) ?? "";
        const flush = isPatchLine(lastLine) && !delta.endsWith("\n") ? "\n" : "";
        const { result } = compiler.push(delta + flush);
        const applied = compiler.getPatches().length;
        const dropped = Math.max(0, lines.length - applied);
        const spec = toSpec(result);
        if (spec === null) {
          // Patches may have applied without a root yet - not a failure, just
          // nothing usable. Zero applied lines is a failure.
          if (applied === 0 && lines.length > 0) {
            return invalid([{ code: "invalid-patch", message: "No patch line could be applied" }]);
          }
          return { status: "empty" };
        }
        return checkCapsAndRoot(spec, dropped);
      }

      let value: unknown;
      try {
        value = JSON.parse(trimmed);
      } catch (error) {
        return invalid([
          {
            code: "invalid-json",
            message: error instanceof Error ? error.message : "Invalid JSON",
          },
        ]);
      }
      if (!isRecord(value)) {
        return invalid([{ code: "unsupported-format", message: "Spec is not a JSON object" }]);
      }
      if (typeof value.type === "string") {
        // A nested tree: the official converter owns the flattening (and its
        // declared return type is already Spec).
        return checkCapsAndRoot(nestedToFlat(value), 0);
      }
      return checkCapsAndRoot(toSpec(value, { inferRoot: true }), 0);
    } catch (error) {
      // A failing RFC 6902 test op (or any library throw on model JSON) is a
      // parse failure, never a render crash - the boundary is Phase 3.
      //
      // The compiler may hold a root replaced to a missing id or mutations
      // applied before the throw, so its result is never promoted unchecked.
      // It becomes last-good only when it passes the SAME structural checks a
      // normal result does (root present, element cap, known types); otherwise
      // the previous validated lastGood stands.
      const recovered = compiler === null ? null : toSpec(compiler.getResult());
      if (recovered !== null) {
        // Same pre-rename aliasing as the normal path, BEFORE the known-type
        // gate below - otherwise a recovered old-name chart never promotes.
        for (const element of Object.values(recovered.elements)) {
          const alias = TYPE_ALIASES[element.type];
          if (alias !== undefined) element.type = alias;
        }
        const withinCap = Object.keys(recovered.elements).length <= caps.maxElements;
        const rootExists = recovered.elements[recovered.root] !== undefined;
        const typesKnown =
          knownTypes === undefined ||
          Object.values(recovered.elements).every((element) => knownTypes.has(element.type));
        if (withinCap && rootExists && typesKnown) {
          // Keep the two last-good representations in step and apply the same
          // binding and alias normalization a normal ready spec gets. The
          // state stays invalid, so the binding warnings are discarded.
          recovered.elements = normalizeBindings(recovered.elements).elements;
          normalizeProps(recovered.elements);
          lastGood = recovered;
          lastGoodElements = recovered.elements;
        }
      }
      return invalid([
        {
          code: "invalid-patch",
          message: error instanceof Error ? error.message : String(error),
        },
      ]);
    }
  }

  return { push, reset };
}
