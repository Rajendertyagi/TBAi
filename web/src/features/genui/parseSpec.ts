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
 * State is the `empty | ready | invalid` union. A failure NEVER erases the last
 * good spec, and non-append text (edit, reset, reconnect replay) resets the
 * compiler and replays from zero so patches apply exactly once.
 */

import {
  createSpecStreamCompiler,
  nestedToFlat,
  type Spec,
  type SpecStreamCompiler,
} from "@json-render/core";
import { genUiComponentPropNames } from "@shared/genui/catalog";
import type { GenUIDiagnostic, GenUIParseCaps, GenUIParseState, GenUIReadyState } from "./types";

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
]);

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

type ElementMap = Record<string, Record<string, unknown>>;

function isPatchLine(line: string): boolean {
  try {
    const value = JSON.parse(line) as { op?: unknown; path?: unknown } | null;
    return typeof value === "object" && value !== null && "op" in value && "path" in value;
  } catch {
    return false;
  }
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
    const children = Array.isArray(element?.children) ? (element.children as unknown[]) : [];
    for (const child of children) if (typeof child === "string") queue.push(child);
  }
  return reached;
}

/** A display-only element may be salvaged; forms and expressions may not. */
function isSalvageable(type: unknown, props: Record<string, unknown>): boolean {
  if (typeof type !== "string" || FORM_TYPES.has(type)) return false;
  return !Object.values(props).some(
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
    merged[key] = {
      ...element,
      props: {
        ...(before.props as Record<string, unknown> | undefined),
        ...(element.props as Record<string, unknown> | undefined),
      },
    };
  }
  for (const [key, before] of Object.entries(previous)) {
    if (key in merged) continue;
    if (isSalvageable(before.type, (before.props as Record<string, unknown>) ?? {})) {
      merged[key] = before;
    }
  }
  return merged;
}

/** Applies the alias map in place and reports unknown prop names. */
function normalizeProps(elements: ElementMap): GenUIDiagnostic[] {
  const diagnostics: GenUIDiagnostic[] = [];
  for (const [key, element] of Object.entries(elements)) {
    if (typeof element.type !== "string") continue;
    const props = (element.props as Record<string, unknown> | undefined) ?? {};
    const aliases = PROP_ALIASES[element.type];
    if (aliases) {
      for (const [from, to] of Object.entries(aliases)) {
        if (props[to] === undefined && props[from] !== undefined) {
          props[to] = props[from];
          delete props[from];
        }
      }
    }
    element.props = props;
    const known = genUiComponentPropNames[element.type];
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

function specFromObject(value: Record<string, unknown>): Spec | null {
  if (typeof value.type === "string") {
    // A nested tree: the official converter owns the flattening.
    return nestedToFlat(value) as Spec;
  }
  const elements = value.elements;
  if (elements === undefined || elements === null || typeof elements !== "object") return null;
  if (typeof value.root === "string") return value as unknown as Spec;
  const root = Object.keys(elements as Record<string, unknown>)[0];
  if (root === undefined) return null;
  return { ...value, root } as unknown as Spec;
}

/**
 * Creates a parser for one fence block.
 *
 * The compiler is per-block and incremental: append-only text pushes only its
 * delta; anything else resets and replays.
 */
export function createSpecParser(options: SpecParserOptions): SpecParser {
  const { caps, knownTypes } = options;
  let compiler: SpecStreamCompiler<Record<string, unknown>> | null = null;
  let lastSource = "";
  let lastGood: Spec | null = null;
  let lastGoodElements: ElementMap | null = null;

  function reset(): void {
    compiler = null;
    lastSource = "";
    lastGood = null;
    lastGoodElements = null;
  }

  function invalid(errors: GenUIDiagnostic[]): GenUIParseState {
    return { status: "invalid", errors, lastGood };
  }

  function ready(spec: Spec, dropped: number): GenUIReadyState {
    const elements = spec.elements as unknown as ElementMap;
    const merged = mergeLastValid(elements, lastGoodElements);
    const normalized = normalizeProps(merged);
    const finalSpec: Spec = { ...spec, elements: merged as unknown as Spec["elements"] };
    lastGood = finalSpec;
    lastGoodElements = merged;
    const reached = reachableElements(finalSpec.root, merged);
    const unused = Object.keys(merged).filter((key) => !reached.has(key));
    return {
      status: "ready",
      spec: finalSpec,
      dropped,
      unused,
      warnings: normalized,
    };
  }

  function checkCapsAndRoot(spec: Spec | null, dropped: number): GenUIParseState {
    if (spec === null) return invalid([{ code: "unsupported-format", message: "No spec found" }]);
    const elements = spec.elements as unknown as ElementMap;
    if (Object.keys(elements).length > caps.maxElements) {
      return invalid([
        {
          code: "too-many-elements",
          message: `Spec has ${Object.keys(elements).length} elements; the limit is ${caps.maxElements}`,
        },
      ]);
    }
    const root = spec.root;
    if (typeof root !== "string" || root === "" || elements[root] === undefined) {
      // Not a failure while streaming: the root line may not have arrived.
      return { status: "empty" };
    }
    if (knownTypes !== undefined) {
      for (const [key, element] of Object.entries(elements)) {
        if (typeof element.type === "string" && !knownTypes.has(element.type)) {
          return invalid([
            {
              code: "unsupported-format",
              message: `Element "${key}" has unknown type "${element.type}"`,
            },
          ]);
        }
      }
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

    const lines = trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    if (lines.every(isPatchLine)) {
      const appendOnly = lastSource.length > 0 && source.startsWith(lastSource);
      if (compiler === null || !appendOnly) compiler = createSpecStreamCompiler();
      compiler.push(appendOnly ? source.slice(lastSource.length) : source);
      lastSource = source;
      const result = compiler.getResult() as Record<string, unknown>;
      // Lines the official compiler silently discarded (it never throws on a
      // bad line, so this is the only trace they leave).
      const dropped = Math.max(0, lines.length - compiler.getPatches().length);
      const spec =
        typeof result.root === "string" && typeof result.elements === "object"
          ? (result as unknown as Spec)
          : null;
      if (spec === null) {
        // Patches may have applied without a root yet - not a failure, just
        // nothing usable. Zero usable lines is a failure.
        if (lines.length > 0 && Object.keys(result).length === 0) {
          return invalid([{ code: "invalid-patch", message: "No patch line could be applied" }]);
        }
        return { status: "empty" };
      }
      return checkCapsAndRoot(spec, dropped);
    }

    // JSON object formats are parsed whole; a non-append edit naturally re-reads.
    lastSource = source;
    compiler = null;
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
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return invalid([{ code: "unsupported-format", message: "Spec is not a JSON object" }]);
    }
    return checkCapsAndRoot(specFromObject(value as Record<string, unknown>), 0);
  }

  return { push, reset };
}
