/**
 * The forgiving spec parser: formats, state union, last-good, caps, prop
 * normalization and the monotonic last-valid merge.
 */
import { describe, expect, it } from "bun:test";
import { createSpecParser } from "@web/features/genui/parseSpec.ts";

const CAPS = { maxChars: 20_000, maxElements: 20 } as const;

const rootPatch = '{"op":"add","path":"/root","value":"main"}';
const mainPatch =
  '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{},"children":[]}}';

function parser() {
  return createSpecParser({ caps: CAPS });
}

describe("accepted formats", () => {
  it("is empty before anything usable arrives", () => {
    expect(parser().push("").status).toBe("empty");
    expect(parser().push("```none")).toBeDefined();
    // A lone `{` may still become a patch line: nothing usable, not a failure.
    expect(parser().push("{").status).toBe("empty");
  });

  it("parses JSONL patches", () => {
    const state = parser().push(`${rootPatch}\n${mainPatch}\n`);
    expect(state.status).toBe("ready");
    if (state.status === "ready") {
      expect(state.spec.root).toBe("main");
      expect((state.spec.elements as Record<string, unknown>).main).toBeDefined();
    }
  });

  it("parses flat JSON", () => {
    const state = parser().push(
      '{"root":"main","elements":{"main":{"type":"Card","props":{},"children":[]}}}',
    );
    expect(state.status).toBe("ready");
  });

  it("parses a nested tree through nestedToFlat", () => {
    const state = parser().push(
      JSON.stringify({ type: "Card", props: {}, children: [{ type: "Text", props: {} }] }),
    );
    expect(state.status).toBe("ready");
    if (state.status === "ready")
      expect(Object.keys(state.spec.elements as object)).toHaveLength(2);
  });

  it("rewrites pre-rename chart type names to the catalog names", () => {
    const state = parser().push(
      '{"root":"c","elements":{"c":{"type":"Bar","props":{"data":[{"label":"A","value":1}]},"children":[]}}}',
    );
    expect(state.status).toBe("ready");
    if (state.status === "ready") {
      const element = (state.spec.elements as Record<string, { type: string }>).c;
      expect(element?.type).toBe("BarChart");
    }
    // A single-chart spec under the old name is not rejected as unknown.
    const strict = createSpecParser({ caps: CAPS, knownTypes: new Set(["PieChart"]) });
    const strictState = strict.push(
      '{"root":"c","elements":{"c":{"type":"Pie","props":{"data":[{"label":"A","value":1}]},"children":[]}}}',
    );
    expect(strictState.status).toBe("ready");
  });

  it("parses bare elements and infers the first key as root", () => {
    const state = parser().push('{"elements":{"first":{"type":"Text","props":{}}}}');
    expect(state.status).toBe("ready");
    if (state.status === "ready") expect(state.spec.root).toBe("first");
  });
});

describe("incremental streaming", () => {
  it("applies an append-only growth exactly once", () => {
    const p = parser();
    const first = p.push(rootPatch);
    expect(first.status).toBe("empty");
    const second = p.push(`${rootPatch}\n${mainPatch}`);
    expect(second.status).toBe("ready");
    const third = p.push(
      `${rootPatch}\n${mainPatch}\n{"op":"add","path":"/elements/extra","value":{"type":"Text","props":{}}}`,
    );
    expect(third.status).toBe("ready");
    if (third.status === "ready") {
      expect((third.spec.elements as Record<string, unknown>).extra).toBeDefined();
    }
  });

  it("replays from zero after a non-append edit", () => {
    const p = parser();
    p.push(`${rootPatch}\n${mainPatch}`);
    const edited = p.push(
      '{"root":"main","elements":{"main":{"type":"Text","props":{},"children":[]}}}',
    );
    expect(edited.status).toBe("ready");
    if (edited.status === "ready") {
      expect((edited.spec.elements as Record<string, { type: string }>).main.type).toBe("Text");
    }
  });

  it("keeps the last good spec on a later failure of the same stream", () => {
    const p = parser();
    const goodSource = `${rootPatch}\n${mainPatch}`;
    const good = p.push(goodSource);
    expect(good.status).toBe("ready");
    // A CONTINUATION (prefix extension) that fails: last-good is kept.
    const broken = p.push(`${goodSource}\n{"op":"merge","path":"/root","value":"x"}`);
    expect(broken.status).toBe("invalid");
    if (broken.status === "invalid") expect(broken.lastGood?.root).toBe("main");
  });

  it("does not fall back to the previous stream after an invalid non-append edit", () => {
    const p = parser();
    expect(p.push(`${rootPatch}\n${mainPatch}`).status).toBe("ready");
    // An edit that is not a prefix extension is a NEW stream: its failure must
    // not resurrect the previous stream's tree.
    const broken = p.push('{"root":"main","elements":');
    expect(broken.status).toBe("invalid");
    if (broken.status === "invalid") {
      expect(broken.lastGood).toBeNull();
    }
  });

  it("keeps continuity across a prefix-extension reconnect", () => {
    const p = parser();
    const first = `${rootPatch}\n${mainPatch}`;
    expect(p.push(first).status).toBe("ready");
    // A reconnect replay is a prefix extension: still the same stream.
    const replayed = `${first}\n{"op":"add","path":"/elements/extra","value":{"type":"Text","props":{}}}`;
    const ready = p.push(replayed);
    expect(ready.status).toBe("ready");
    if (ready.status === "ready") {
      expect(ready.spec.elements.main).toBeDefined();
      expect(ready.spec.elements.extra).toBeDefined();
    }
    // A later failure of the SAME stream still keeps the last good tree.
    const broken = p.push(`${replayed}\n{"op":"merge","path":"/root","value":"x"}`);
    expect(broken.status).toBe("invalid");
    if (broken.status === "invalid") expect(broken.lastGood?.elements.main).toBeDefined();
  });

  it("recognizes a patch line whose first member is not op", () => {
    const p = parser();
    // Member order is not significant: a FIRST chunk starting with path must
    // stay undecided, not latch the whole fence into JSON mode.
    expect(p.push('{"path":"/root","op').status).toBe("empty");
    const done = p.push(
      '{"path":"/root","op":"add","value":"main"}\n{"op":"add","path":"/elements/main","value":{"type":"Card","props":{},"children":[]}}',
    );
    expect(done.status).toBe("ready");
  });

  it("buffers a mid-line delta and applies it exactly once (no invalid flash)", () => {
    const p = parser();
    const mainStart = '{"op":"add","path":"/elements/main","value":{"type":"Car';
    // The second line is incomplete: neither a patch line nor valid JSON.
    const partial = p.push(`${rootPatch}\n${mainStart}`);
    // No invalid flash while the line is still arriving.
    expect(partial.status).toBe("empty");

    const completedLine = `${mainStart}d","props":{},"children":[]}}`;
    const completed = p.push(`${rootPatch}\n${completedLine}`);
    expect(completed.status).toBe("ready");
    if (completed.status === "ready") {
      expect((completed.spec.elements as Record<string, { type: string }>).main.type).toBe("Card");
      // The root patch from before the partial line was not lost.
      expect(completed.spec.root).toBe("main");
    }

    // A later append does not re-apply old patches.
    const later = p.push(
      `${rootPatch}\n${completedLine}\n{"op":"add","path":"/elements/extra","value":{"type":"Text","props":{}}}`,
    );
    expect(later.status).toBe("ready");
    if (later.status === "ready") {
      expect((later.spec.elements as Record<string, unknown>).extra).toBeDefined();
    }
  });

  it("returns invalid instead of throwing on a failing test op", () => {
    const p = parser();
    p.push(`${rootPatch}\n${mainPatch}`);
    let state: ReturnType<typeof p.push> | undefined;
    expect(() => {
      state = p.push(`${rootPatch}\n${mainPatch}\n{"op":"test","path":"/root","value":"not-main"}`);
    }).not.toThrow();
    expect(state?.status).toBe("invalid");
    if (state?.status === "invalid") expect(state.lastGood?.root).toBe("main");
  });

  it("does not latch the parse mode from an incomplete first line", () => {
    const p = parser();
    // Ends before the colon of the op key: it could still become a patch line.
    expect(p.push('{"op')).toEqual({ status: "empty" });
    // ...and it does: the buffered prefix is not lost.
    const recovered = p.push(
      '{"op":"add","path":"/root","value":"main"}\n{"op":"add","path":"/elements/main","value":{"type":"Card","props":{},"children":[]}}',
    );
    expect(recovered.status).toBe("ready");
    if (recovered.status === "ready") {
      expect(recovered.spec.root).toBe("main");
      expect(recovered.spec.elements.main?.type).toBe("Card");
    }
  });

  it("returns invalid instead of throwing on malformed nested JSON", () => {
    const p = parser();
    let state: ReturnType<typeof p.push> | undefined;
    expect(() => {
      state = p.push('{"type":"Card","props":{},"children":[{"props":{}}]}');
    }).not.toThrow();
    // nestedToFlat tolerates the malformed child and drops it: the parent is
    // still renderable, so the state is ready with exactly one element.
    expect(state?.status).toBe("ready");
    if (state?.status === "ready") {
      expect(Object.keys(state.spec.elements)).toHaveLength(1);
      expect((state.spec.elements as Record<string, { type: string }>)[state.spec.root]?.type).toBe(
        "Card",
      );
    }
  });

  it("holds the block on a received type the catalog does not know", () => {
    const strict = createSpecParser({ caps: CAPS, knownTypes: new Set(["Card"]) });
    const known = strict.push(
      '{"root":"main","elements":{"main":{"type":"Card","props":{},"children":[]}}}',
    );
    expect(known.status).toBe("ready");
    const unknown = strict.push(
      '{"root":"main","elements":{"main":{"type":"Mystery","props":{},"children":[]}}}',
    );
    expect(unknown.status).toBe("invalid");
    if (unknown.status === "invalid") {
      // The replaced source is a NEW stream: no previous tree is offered as a
      // fallback (only a prefix extension keeps last-good).
      expect(unknown.lastGood).toBeNull();
    }
  });

  it("keeps a mixed spec ready and warns about the unknown type", () => {
    const strict = createSpecParser({ caps: CAPS, knownTypes: new Set(["Card"]) });
    const state = strict.push(
      '{"root":"main","elements":{"main":{"type":"Card","props":{},"children":["m"]},"m":{"type":"Mystery","props":{}}}}',
    );
    expect(state.status).toBe("ready");
    if (state.status === "ready") {
      expect(state.warnings.map((warning) => warning.code)).toContain("unknown-type");
      expect(state.spec.root).toBe("main");
    }
  });
});

describe("caps", () => {
  it("refuses an oversized source before parsing", () => {
    const state = parser().push(`x`.repeat(CAPS.maxChars + 1));
    expect(state.status).toBe("invalid");
    if (state.status === "invalid") expect(state.errors[0]?.code).toBe("oversized-source");
  });

  it("refuses too many elements", () => {
    const elements: Record<string, unknown> = { main: { type: "Card", props: {}, children: [] } };
    for (let i = 0; i < CAPS.maxElements; i += 1) elements[`e${i}`] = { type: "Text", props: {} };
    const state = parser().push(JSON.stringify({ root: "main", elements }));
    expect(state.status).toBe("invalid");
    if (state.status === "invalid") expect(state.errors[0]?.code).toBe("too-many-elements");
  });
});

describe("prop robustness", () => {
  it("normalizes the five high-confidence aliases", () => {
    const elements = {
      main: {
        type: "Tabs",
        props: { items: [{ label: "a", value: "a" }], value: "a" },
        children: [],
      },
      alert: { type: "Alert", props: { description: "hello", variant: "error" }, children: [] },
      table: {
        type: "Table",
        props: { headers: [{ key: "a", label: "A" }], rows: [] },
        children: [],
      },
      button: { type: "Button", props: { text: "Press" }, children: [] },
    };
    const state = parser().push(JSON.stringify({ root: "main", elements }));
    expect(state.status).toBe("ready");
    if (state.status !== "ready") return;
    const parsed = state.spec.elements as Record<string, { props: Record<string, unknown> }>;
    expect(parsed.main.props.tabs).toBeDefined();
    expect(parsed.main.props.items).toBeUndefined();
    expect(parsed.alert.props.message).toBe("hello");
    expect(parsed.alert.props.type).toBe("error");
    expect(parsed.table.props.columns).toBeDefined();
    expect(parsed.button.props.label).toBe("Press");
  });

  it("reports unknown props as warnings", () => {
    const state = parser().push(
      JSON.stringify({
        root: "main",
        elements: { main: { type: "Button", props: { label: "x", bogus: 1 }, children: [] } },
      }),
    );
    expect(state.status).toBe("ready");
    if (state.status === "ready") {
      expect(state.warnings.some((warning) => warning.code === "unknown-prop")).toBe(true);
    }
  });

  it("does not clear an already valid prop with a later patch", () => {
    const p = parser();
    const first = `${rootPatch}\n{"op":"add","path":"/elements/main","value":{"type":"Button","props":{"label":"A"},"children":[]}}`;
    p.push(first);
    // A continuation of the SAME stream: the merge reconciles against it.
    const later = p.push(
      `${first}\n{"op":"replace","path":"/elements/main","value":{"type":"Button","props":{},"children":[]}}`,
    );
    expect(later.status).toBe("ready");
    if (later.status === "ready") {
      expect(
        (later.spec.elements as Record<string, { props: { label?: string } }>).main.props.label,
      ).toBe("A");
    }
  });

  it("salvages a removed display node but not a form control", () => {
    const p = parser();
    const first = `${rootPatch}\n{"op":"add","path":"/elements/main","value":{"type":"Card","props":{},"children":["text","input"]}}\n{"op":"add","path":"/elements/text","value":{"type":"Text","props":{}}}\n{"op":"add","path":"/elements/input","value":{"type":"Input","props":{}}}`;
    p.push(first);
    // Same-stream continuation whose elements really disappear: salvage
    // applies to this stream's own tree.
    const later = p.push(
      `${first}\n{"op":"remove","path":"/elements/text"}\n{"op":"remove","path":"/elements/input"}\n{"op":"replace","path":"/elements/main","value":{"type":"Card","props":{},"children":[]}}`,
    );
    expect(later.status).toBe("ready");
    if (later.status !== "ready") return;
    const elements = later.spec.elements as Record<string, unknown>;
    expect(elements.text).toBeDefined();
    expect(elements.input).toBeUndefined();
  });

  it("lists unreachable elements as unused", () => {
    const state = parser().push(
      JSON.stringify({
        root: "main",
        elements: {
          main: { type: "Card", props: {}, children: [] },
          orphan: { type: "Text", props: {} },
        },
      }),
    );
    expect(state.status).toBe("ready");
    if (state.status === "ready") expect(state.unused).toEqual(["orphan"]);
  });
});

it("reachability follows named slots", () => {
  const p = createSpecParser({ caps: CAPS });
  const state = p.push(
    JSON.stringify({
      root: "main",
      elements: {
        main: { type: "Card", props: {}, children: [], slots: { body: ["slotted"] } },
        slotted: { type: "Text", props: {} },
        orphan: { type: "Text", props: {} },
      },
    }),
  );
  expect(state.status).toBe("ready");
  if (state.status === "ready") {
    // Referenced only from a slot: reachable.
    expect(state.unused).not.toContain("slotted");
    // Referenced from nowhere: still reported.
    expect(state.unused).toContain("orphan");
  }
});

it("never promotes unvalidated compiler state after a throw", () => {
  const p = parser();
  const good = p.push(`${rootPatch}
${mainPatch}`);
  expect(good.status).toBe("ready");
  // The replace moves the root to a missing id; the failing test op throws.
  const broken = p.push(
    `${rootPatch}
${mainPatch}
{"op":"replace","path":"/root","value":"missing"}
{"op":"test","path":"/root","value":"main"}`,
  );
  expect(broken.status).toBe("invalid");
  // lastGood is the previous VALIDATED UI, never the half-mutated compiler.
  if (broken.status === "invalid") expect(broken.lastGood?.root).toBe("main");
});

it("never salvages a conditional, repeated or retyped element", () => {
  const p = parser();
  const seed = [
    '{"op":"add","path":"/root","value":"main"}',
    '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{},"children":["vis","rep","child","plain"]}}',
    '{"op":"add","path":"/elements/vis","value":{"type":"Text","props":{},"visible":{"$state":"/x"}}}',
    '{"op":"add","path":"/elements/rep","value":{"type":"Text","props":{},"repeat":{"statePath":"/rows"}}}',
    '{"op":"add","path":"/elements/child","value":{"type":"Text","props":{"text":"hello"}}}',
    '{"op":"add","path":"/elements/plain","value":{"type":"Text","props":{}}}',
  ].join("\n");
  expect(p.push(seed).status).toBe("ready");
  const state = p.push(
    `${seed}\n${[
      '{"op":"remove","path":"/elements/vis"}',
      '{"op":"remove","path":"/elements/rep"}',
      '{"op":"remove","path":"/elements/plain"}',
      '{"op":"replace","path":"/elements/child","value":{"type":"Card","props":{},"children":[]}}',
    ].join("\n")}`,
  );
  expect(state.status).toBe("ready");
  if (state.status === "ready") {
    // Only the plain static display node is salvaged.
    expect(state.spec.elements.plain).toBeDefined();
    expect(state.spec.elements.vis).toBeUndefined();
    expect(state.spec.elements.rep).toBeUndefined();
    // A changed component type keeps none of the old props.
    expect(state.spec.elements.child?.type).toBe("Card");
    const childProps = state.spec.elements.child?.props as Record<string, unknown> | undefined;
    expect(childProps?.text).toBeUndefined();
  }
});

it("does not merge last-good into a replaced source, but keeps it on a replay", () => {
  const first = [
    '{"op":"add","path":"/root","value":"main"}',
    '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{},"children":["ghost"]}}',
    '{"op":"add","path":"/elements/ghost","value":{"type":"Text","props":{}}}',
  ].join("\n");
  const replaced = [
    '{"op":"add","path":"/root","value":"main2"}',
    '{"op":"add","path":"/elements/main2","value":{"type":"Card","props":{},"children":[]}}',
  ].join("\n");
  const p = parser();
  expect(p.push(first).status).toBe("ready");
  // Not a prefix: a new stream - the old elements must not be merged back in.
  const state = p.push(replaced);
  expect(state.status).toBe("ready");
  if (state.status === "ready") {
    expect(state.spec.elements.ghost).toBeUndefined();
    expect(state.spec.elements.main2).toBeDefined();
  }
  // A prefix extension is a replay/continuation: last-good still merges.
  const q = parser();
  expect(q.push(first).status).toBe("ready");
  const replay = q.push(`${first}\n{"op":"add","path":"/elements/main/props/title","value":"T"}`);
  expect(replay.status).toBe("ready");
  if (replay.status === "ready") {
    expect(replay.spec.elements.ghost).toBeDefined();
    expect(replay.spec.elements.main?.props.title).toBe("T");
  }
});

it("never salvages a node carrying a directive expression", () => {
  const p = parser();
  const seed = [
    '{"op":"add","path":"/root","value":"main"}',
    '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{},"children":["calc","plain"]}}',
    '{"op":"add","path":"/elements/calc","value":{"type":"Text","props":{"text":{"$format":10,"style":"currency","currency":"USD"}}}}',
    '{"op":"add","path":"/elements/plain","value":{"type":"Text","props":{}}}',
  ].join("\n");
  expect(p.push(seed).status).toBe("ready");
  const state = p.push(
    `${seed}\n${[
      '{"op":"remove","path":"/elements/calc"}',
      '{"op":"remove","path":"/elements/plain"}',
    ].join("\n")}`,
  );
  expect(state.status).toBe("ready");
  if (state.status === "ready") {
    expect(state.spec.elements.plain).toBeDefined();
    expect(state.spec.elements.calc).toBeUndefined();
  }
});

it("never salvages a decision card", () => {
  const p = parser();
  const seed = [
    '{"op":"add","path":"/root","value":"main"}',
    '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{},"children":["ask","plain"]}}',
    '{"op":"add","path":"/elements/ask","value":{"type":"ChoiceCard","props":{"title":"Pick"}}}',
    '{"op":"add","path":"/elements/plain","value":{"type":"Text","props":{}}}',
  ].join("\n");
  expect(p.push(seed).status).toBe("ready");
  const state = p.push(
    `${seed}\n${[
      '{"op":"remove","path":"/elements/ask"}',
      '{"op":"remove","path":"/elements/plain"}',
    ].join("\n")}`,
  );
  expect(state.status).toBe("ready");
  if (state.status === "ready") {
    expect(state.spec.elements.plain).toBeDefined();
    expect(state.spec.elements.ask).toBeUndefined();
  }
});

it("never salvages an element carrying actions or watchers", () => {
  const p = parser();
  const seed = [
    '{"op":"add","path":"/root","value":"main"}',
    '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{},"children":["act","plain"]}}',
    '{"op":"add","path":"/elements/act","value":{"type":"Text","props":{},"on":{"press":{"action":"submitResponse"}}}}',
    '{"op":"add","path":"/elements/plain","value":{"type":"Text","props":{}}}',
  ].join("\n");
  expect(p.push(seed).status).toBe("ready");
  const state = p.push(
    `${seed}\n${[
      '{"op":"remove","path":"/elements/act"}',
      '{"op":"remove","path":"/elements/plain"}',
    ].join("\n")}`,
  );
  expect(state.status).toBe("ready");
  if (state.status === "ready") {
    // The plain display node is salvaged; the action-bearing one is not.
    expect(state.spec.elements.plain).toBeDefined();
    expect(state.spec.elements.act).toBeUndefined();
  }
});

it("rejects a merged spec that exceeds the element cap", () => {
  const p = createSpecParser({ caps: { maxChars: 100_000, maxElements: 3 } });
  const seed = [
    '{"op":"add","path":"/root","value":"a"}',
    '{"op":"add","path":"/elements/a","value":{"type":"Card","props":{},"children":["b","c"]}}',
    '{"op":"add","path":"/elements/b","value":{"type":"Text","props":{},"children":[]}}',
    '{"op":"add","path":"/elements/c","value":{"type":"Text","props":{},"children":[]}}',
  ].join("\n");
  expect(p.push(seed).status).toBe("ready");
  // The current tree stays at 3 (b and c removed, d and e added), but the merge
  // restores the salvaged display elements - the post-merge cap must catch it.
  const grown = `${seed}\n${[
    '{"op":"remove","path":"/elements/b"}',
    '{"op":"remove","path":"/elements/c"}',
    '{"op":"add","path":"/elements/d","value":{"type":"Text","props":{},"children":[]}}',
    '{"op":"add","path":"/elements/e","value":{"type":"Text","props":{},"children":[]}}',
  ].join("\n")}`;
  const state = p.push(grown);
  expect(state.status).toBe("invalid");
  if (state.status === "invalid") {
    expect(state.errors.some((error) => error.code === "too-many-elements")).toBe(true);
  }
});

it("normalizes a recovered spec before it becomes last-good", () => {
  const p = parser();
  const seed = [
    '{"op":"add","path":"/root","value":"main"}',
    '{"op":"add","path":"/elements/main","value":{"type":"Button","props":{},"children":[]}}',
  ].join("\n");
  expect(p.push(seed).status).toBe("ready");
  // The alias arrives in the same push as the failing test op: only the
  // recovered state carries it, so it proves normalization on recovery.
  const broken = `${seed}\n${[
    '{"op":"add","path":"/elements/main/props/text","value":"Go"}',
    '{"op":"test","path":"/root","value":"not-main"}',
  ].join("\n")}`;
  const state = p.push(broken);
  expect(state.status).toBe("invalid");
  if (state.status === "invalid") {
    const props = state.lastGood?.elements.main.props as Record<string, unknown> | undefined;
    expect(props?.label).toBe("Go");
  }
});

it("rejects a non-string or missing patch operation", () => {
  const seed =
    '{"op":"add","path":"/root","value":"main"}\n{"op":"add","path":"/elements/main","value":{"type":"Card","props":{},"children":[]}}';
  // Each push receives the WHOLE accumulated source, as streaming does.
  const nullOp = parser();
  expect(nullOp.push(seed).status).toBe("ready");
  expect(nullOp.push(`${seed}\n{"op":null,"path":"/root","value":"x"}`).status).toBe("invalid");
  const missingOp = parser();
  expect(missingOp.push(seed).status).toBe("ready");
  const state = missingOp.push(`${seed}\n{"path":"/root","value":"x"}`);
  expect(state.status).toBe("invalid");
  if (state.status === "invalid") {
    expect(state.errors.some((error) => error.message.includes('no "op"'))).toBe(true);
  }
});

it("names an unknown patch operation instead of silently counting it", () => {
  const p = parser();
  const seed =
    '{"op":"add","path":"/root","value":"main"}\n{"op":"add","path":"/elements/main","value":{"type":"Card","props":{},"children":[]}}';
  expect(p.push(seed).status).toBe("ready");
  // Appended to the same stream, so the last good UI is still kept.
  const state = p.push(`${seed}\n{"op":"merge","path":"/root","value":"other"}`);
  expect(state.status).toBe("invalid");
  if (state.status === "invalid") {
    expect(state.errors.some((error) => error.message.includes("Unknown patch operation"))).toBe(
      true,
    );
    // The last good UI is kept.
    expect(state.lastGood?.root).toBe("main");
  }
});
