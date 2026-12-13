/**
 * GenUI forgiving-parser compatibility spike.
 *
 * Proves the official 0.24.0 primitives support every accepted input format and
 * the parser state contract of the GenUI plan (§7.2/§7.5): `empty | ready |
 * invalid` with last-good retention, incremental compilation, the replay rule,
 * lossless-only auto-fix, and non-blocking settle validation.
 *
 * Spike only: the state machine below models `web/src/features/genui/parseSpec.ts`
 * (Phase 2); it is not the product parser.
 */
import { describe, expect, it } from "bun:test";
import {
  autoFixSpec,
  compileSpecStream,
  createSpecStreamCompiler,
  nestedToFlat,
  parseSpecStreamLine,
  validateSpec,
} from "@json-render/core";
import { genUiCatalog } from "@backend/shared/genui/catalog.ts";

interface SpecLike extends Record<string, unknown> {
  root?: string;
  elements?: Record<string, unknown>;
  state?: Record<string, unknown>;
}

type SpikeState =
  | { status: "empty" }
  | { status: "ready"; spec: SpecLike; dropped: number; unused: string[] }
  | { status: "invalid"; errors: string[]; lastGood: SpecLike | null };

function ready(spec: SpecLike): SpikeState {
  return { status: "ready", spec, dropped: 0, unused: [] };
}

function invalid(previous: SpikeState, message: string): SpikeState {
  const lastGood = previous.status === "ready" ? previous.spec : null;
  return { status: "invalid", errors: [message], lastGood };
}

/**
 * The spike parser: JSONL patches first, then one JSON object (flat, nested or
 * bare elements). A failure never erases the last good spec.
 */
function parseSpecSource(source: string, previous: SpikeState = { status: "empty" }): SpikeState {
  const trimmed = source.trim();
  // Blank source is not a failure: keep what was already valid.
  if (trimmed === "") return previous;
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const isPatchLine = (line: string): boolean => {
    try {
      const value = JSON.parse(line) as { op?: unknown; path?: unknown };
      return typeof value === "object" && value !== null && "op" in value && "path" in value;
    } catch {
      return false;
    }
  };
  try {
    if (lines.length > 0 && lines.every(isPatchLine)) {
      return ready(compileSpecStream<SpecLike>(lines.join("\n")));
    }
    const value = JSON.parse(trimmed) as Record<string, unknown>;
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return invalid(previous, "spec is not an object");
    }
    if (typeof value.type === "string") {
      // A nested tree: the official converter owns the flattening.
      return ready(nestedToFlat(value) as SpecLike);
    }
    if (value.root !== undefined && value.elements !== undefined) return ready(value as SpecLike);
    if (value.elements !== undefined) {
      // Bare { elements }: root is the first key (insertion order).
      const elements = value.elements as Record<string, unknown>;
      const root = Object.keys(elements)[0];
      if (root === undefined) return invalid(previous, "elements is empty");
      return ready({ ...value, root } as SpecLike);
    }
    return invalid(previous, "no root/elements in spec");
  } catch (error) {
    return invalid(previous, error instanceof Error ? error.message : String(error));
  }
}

describe("SpecStream compiler", () => {
  it("applies complete lines and buffers the incomplete trailing one", () => {
    const compiler = createSpecStreamCompiler<SpecLike>();
    const first = compiler.push(
      '{"op":"add","path":"/root","value":"main"}\n{"op":"add","path":"/elements/main","value":{"type":"Card"}}\n{"op":"add","path":"/elements/te',
    );
    expect(first.newPatches).toHaveLength(2);
    expect(first.result.root).toBe("main");
    expect(first.result.elements?.main).toEqual({ type: "Card" });

    const second = compiler.push('xt","value":{"type":"Text"}}\n');
    expect(second.newPatches).toHaveLength(1);
    expect(second.result.elements?.text).toEqual({ type: "Text" });
  });

  it("ignores an invalid line without throwing", () => {
    expect(parseSpecStreamLine("not json")).toBeNull();
    expect(parseSpecStreamLine("")).toBeNull();
    const compiler = createSpecStreamCompiler<SpecLike>();
    const pushed = compiler.push('not json\n{"op":"add","path":"/root","value":"main"}\n');
    expect(pushed.newPatches).toHaveLength(1);
    expect(pushed.result.root).toBe("main");
  });

  it("replaying the accumulated text from zero applies each patch exactly once", () => {
    const text = [
      '{"op":"add","path":"/root","value":"main"}',
      '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{}}}',
    ].join("\n");
    // Incremental: split at an arbitrary point.
    const incremental = createSpecStreamCompiler<SpecLike>();
    incremental.push(text.slice(0, 40));
    incremental.push(text.slice(40));
    // Replay after reconnect: a FRESH compiler over the whole text.
    const replayed = compileSpecStream<SpecLike>(text);
    expect(incremental.getResult()).toEqual(replayed);
  });
});

describe("accepted input formats", () => {
  it("flat JSON", () => {
    const state = parseSpecSource('{"root":"main","elements":{"main":{"type":"Card"}}}');
    expect(state.status).toBe("ready");
    if (state.status === "ready") expect(state.spec.root).toBe("main");
  });

  it("nested JSON through nestedToFlat", () => {
    const nested = {
      type: "Card",
      props: { title: "Hello" },
      children: [{ type: "Text", props: { content: "World" } }],
    };
    const flat = nestedToFlat(nested) as SpecLike;
    expect(Object.keys(flat.elements ?? {})).toHaveLength(2);
    const state = parseSpecSource(JSON.stringify(nested));
    expect(state.status).toBe("ready");
    if (state.status === "ready") expect(state.spec.root).toBe(flat.root);
  });

  it("bare { elements } infers the first key as root", () => {
    const state = parseSpecSource('{"elements":{"alpha":{"type":"Text"},"beta":{"type":"Card"}}}');
    expect(state.status).toBe("ready");
    if (state.status === "ready") expect(state.spec.root).toBe("alpha");
  });

  it("ignores blank lines between patch lines", () => {
    const state = parseSpecSource(
      '{"op":"add","path":"/root","value":"main"}\n\n{"op":"add","path":"/elements/main","value":{"type":"Card"}}',
    );
    expect(state.status).toBe("ready");
  });
});

describe("parser state contract", () => {
  it("is empty before any usable spec", () => {
    expect(parseSpecSource("").status).toBe("empty");
  });

  it("is ready with the root once patches apply", () => {
    const state = parseSpecSource('{"op":"add","path":"/root","value":"main"}');
    expect(state.status).toBe("ready");
    if (state.status === "ready") expect(state.spec.root).toBe("main");
  });

  it("is invalid with the last good spec kept, never an empty spec", () => {
    const good = parseSpecSource('{"root":"main","elements":{"main":{"type":"Card"}}}');
    const broken = parseSpecSource("{not json", good);
    expect(broken.status).toBe("invalid");
    if (broken.status === "invalid") {
      expect(broken.lastGood?.root).toBe("main");
      expect(broken.errors.length).toBeGreaterThan(0);
    }
    // A blank update after an error keeps the error state (no fake empty).
    expect(parseSpecSource("   ", broken).status).toBe("invalid");
  });
});

describe("settle validation is non-blocking", () => {
  const danglingChild = {
    root: "main",
    elements: { main: { type: "Card", props: {}, children: ["ghost"] } },
  };

  it("autoFixSpec with lossy:false never prunes content; lossy:true does", () => {
    const lossless = autoFixSpec(danglingChild as never, { lossy: false });
    expect(lossless.fixes).toEqual([]);
    const losslessMain = lossless.spec.elements?.main as { children?: string[] } | undefined;
    expect(losslessMain?.children).toEqual(["ghost"]);

    const lossy = autoFixSpec(danglingChild as never, { lossy: true });
    expect(lossy.fixes.length).toBeGreaterThan(0);
    const lossyMain = lossy.spec.elements?.main as { children?: string[] } | undefined;
    expect(lossyMain?.children).toEqual([]);
  });

  it("validateSpec reports the issue while the spec stays renderable", () => {
    const structural = validateSpec(danglingChild as never);
    expect(structural.valid).toBe(false);
    expect(structural.issues.length).toBeGreaterThan(0);
    // The render decision does not depend on this: the root and elements are
    // intact, so the block still renders (warnings go to the Raw view).
    expect(danglingChild.root).toBe("main");
    expect(danglingChild.elements.main).toBeDefined();
  });

  it("catalog.validate reports schema issues without removing the tree", () => {
    const spec = { root: "main", elements: { main: { type: "NotAComponent" } } };
    const result = genUiCatalog.validate(spec as never);
    expect(result.success).toBe(false);
    // The spec itself is untouched - the caller decides what to surface.
    expect(spec.root).toBe("main");
    expect(spec.elements.main.type).toBe("NotAComponent");
  });
});
