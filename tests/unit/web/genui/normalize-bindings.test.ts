/**
 * The generic binding normalizer: hostile shapes never throw, canonical
 * bindings round-trip untouched, near-miss shapes fold into `element.on`,
 * and `params` data is never mistaken for a binding.
 */
import { describe, expect, it } from "bun:test";
import type { UIElement } from "@json-render/core";
import { confineSubmitBindings } from "@web/features/genui/confineSubmitBindings.ts";
import { normalizeBindings } from "@web/features/genui/normalizeBindings.ts";
import { createSpecParser } from "@web/features/genui/parseSpec.ts";
import type { GenUIDiagnostic } from "@web/features/genui/types.ts";

function element(overrides: Record<string, unknown>): UIElement {
  return { type: "Text", props: {}, children: [], ...overrides } as unknown as UIElement;
}

function codes(warnings: readonly GenUIDiagnostic[]): string[] {
  return warnings.map((warning) => warning.code);
}

function countCode(warnings: readonly GenUIDiagnostic[], code: string): number {
  return codes(warnings).filter((entry) => entry === code).length;
}

/** Widens a typed actual to unknown so hostile literals can be asserted. */
function raw(value: unknown): unknown {
  return value;
}

describe("hostile shapes never throw", () => {
  it("leaves a non-record on untouched with one conflict", () => {
    const input = { main: element({ on: "press" }) };
    const { elements, warnings } = normalizeBindings(input);
    expect(raw(elements.main?.on)).toBe("press");
    expect(countCode(warnings, "binding-conflict")).toBe(1);
  });

  it("leaves non-record on/watch arrays untouched with one conflict each", () => {
    const input = {
      main: element({ on: [{ action: "setState" }], watch: "/x" }),
    };
    const { elements, warnings } = normalizeBindings(input);
    expect(raw(elements.main?.on)).toEqual([{ action: "setState" }]);
    expect(raw(elements.main?.watch)).toBe("/x");
    expect(countCode(warnings, "binding-conflict")).toBe(2);
  });

  it("leaves number and null event values untouched with one conflict each", () => {
    const input = { main: element({ on: { press: 42, change: null } }) };
    const { elements, warnings } = normalizeBindings(input);
    const on = elements.main?.on as unknown as Record<string, unknown>;
    expect(on.press).toBe(42);
    expect(on.change).toBeNull();
    expect(countCode(warnings, "binding-conflict")).toBe(2);
  });

  it("normalizes the valid entries of a mixed binding array", () => {
    const input = {
      main: element({ on: { press: ["setState", 42, { action: "showToast" }] } }),
    };
    const { elements, warnings } = normalizeBindings(input);
    expect(raw(elements.main?.on?.press)).toEqual([
      { action: "setState" },
      42,
      { action: "showToast" },
    ]);
    expect(countCode(warnings, "binding-conflict")).toBe(1);
    expect(countCode(warnings, "binding-normalized")).toBe(1);
  });

  it("leaves a binding without a string action untouched with one conflict", () => {
    const input = {
      main: element({ on: { press: { message: "hi" }, change: { action: 42 } } }),
    };
    const { elements, warnings } = normalizeBindings(input);
    expect(raw(elements.main?.on?.press)).toEqual({ message: "hi" });
    expect(raw(elements.main?.on?.change)).toEqual({ action: 42 });
    expect(countCode(warnings, "binding-conflict")).toBe(2);
  });

  it("warns per non-object step and per unknown step action, touching neither", () => {
    const steps = [42, "x", { action: "bogusStep" }, { navigate: "/y" }];
    const input = {
      main: element({ on: { press: { action: "setState", onSuccess: steps } } }),
    };
    const { elements, warnings } = normalizeBindings(input);
    expect(raw(elements.main?.on?.press)).toEqual({ action: "setState", onSuccess: steps });
    expect(countCode(warnings, "binding-conflict")).toBe(2);
    expect(countCode(warnings, "binding-unknown-action")).toBe(1);
    expect(countCode(warnings, "binding-normalized")).toBe(0);
  });

  it("survives deeply nested binding arrays", () => {
    let nested: unknown = "setState";
    for (let depth = 0; depth < 10; depth += 1) nested = [nested];
    const input = { main: element({ on: { press: nested } }) };
    const { elements, warnings } = normalizeBindings(input);
    expect(raw(elements.main?.on?.press)).toEqual(nested);
    expect(codes(warnings)).toContain("binding-conflict");
  });

  it("pins the depth-cap boundary at exactly 8 (folds) vs 9 (conflicts)", () => {
    let atCap: unknown = "setState";
    for (let depth = 0; depth < 8; depth += 1) atCap = [atCap];
    const folded = normalizeBindings({ main: element({ on: { press: atCap } }) });
    let expectedFolded: unknown = { action: "setState" };
    for (let depth = 0; depth < 8; depth += 1) expectedFolded = [expectedFolded];
    expect(raw(folded.elements.main?.on?.press)).toEqual(expectedFolded);
    expect(countCode(folded.warnings, "binding-conflict")).toBe(0);
    expect(countCode(folded.warnings, "binding-normalized")).toBe(1);

    let overCap: unknown = "setState";
    for (let depth = 0; depth < 9; depth += 1) overCap = [overCap];
    const conflicted = normalizeBindings({ main: element({ on: { press: overCap } }) });
    expect(raw(conflicted.elements.main?.on?.press)).toEqual(overCap);
    expect(countCode(conflicted.warnings, "binding-conflict")).toBe(1);
    expect(countCode(conflicted.warnings, "binding-normalized")).toBe(0);
  });

  it("survives a null element and non-record props", () => {
    const input = {
      main: null,
      other: element({ props: "nope" }),
    } as unknown as Record<string, UIElement>;
    expect(() => normalizeBindings(input)).not.toThrow();
    const { elements } = normalizeBindings(input);
    expect(elements.main).toBeNull();
    expect(raw(elements.other?.props)).toBe("nope");
  });
});

describe("non-mutation and props cleanup", () => {
  it("never mutates the input and builds new element objects", () => {
    const input = {
      main: element({
        props: { label: "Go", on: { press: "showToast" } },
        on: { change: { action: "showToast", message: "hi" } },
      }),
    };
    const snapshot = JSON.parse(JSON.stringify(input)) as unknown;
    const { elements } = normalizeBindings(input);
    expect(raw(input)).toEqual(snapshot);
    expect(elements.main).not.toBe(input.main);
    expect(elements.main?.props).not.toBe(input.main.props);
  });

  it("deletes props.on and props.onPress in every case", () => {
    const input = {
      folded: element({
        props: { on: { press: { action: "setState" } }, onPress: { action: "showToast" } },
      }),
      hostileOn: element({ on: "press", props: { on: { press: { action: "setState" } } } }),
      nonRecord: element({ props: { on: "setState", onPress: 42 } }),
    };
    const { elements } = normalizeBindings(input);
    for (const key of ["folded", "hostileOn", "nonRecord"]) {
      expect("on" in (elements[key]?.props ?? {})).toBe(false);
      expect("onPress" in (elements[key]?.props ?? {})).toBe(false);
    }
    expect(raw(elements.hostileOn?.on)).toBe("press");
  });
});

describe("reserved keys and params", () => {
  it("keeps a canonical binding with every reserved key verbatim and unwarned", () => {
    const binding = {
      action: "showToast",
      params: { message: "hi" },
      confirm: { title: "Sure?", message: "Really?" },
      onSuccess: { action: "setState" },
      onError: { action: "pushState" },
      preventDefault: true,
    };
    const { elements, warnings } = normalizeBindings({
      main: element({ on: { press: binding } }),
    });
    expect(elements.main?.on?.press).toEqual(binding);
    expect(warnings).toEqual([]);
  });

  it("never descends into params: an action key inside params stays unwarned", () => {
    const binding = {
      action: "setState",
      params: { action: "bogus", nested: { action: "also-bogus" } },
    };
    const { elements, warnings } = normalizeBindings({
      main: element({ on: { press: binding } }),
    });
    expect(elements.main?.on?.press).toEqual(binding);
    expect(warnings).toEqual([]);
  });

  it("folds sibling keys into params when params is absent, keeping reserved keys", () => {
    const input = {
      main: element({
        on: {
          press: {
            action: "showToast",
            message: "hi",
            variant: "success",
            preventDefault: true,
            confirm: { title: "T", message: "M" },
          },
        },
      }),
    };
    const { elements, warnings } = normalizeBindings(input);
    expect(elements.main?.on?.press).toEqual({
      action: "showToast",
      params: { message: "hi", variant: "success" },
      preventDefault: true,
      confirm: { title: "T", message: "M" },
    });
    expect(countCode(warnings, "binding-normalized")).toBe(1);
    expect(countCode(warnings, "binding-conflict")).toBe(0);
  });

  it("leaves a binding with both params and siblings untouched with one conflict", () => {
    const binding = { action: "showToast", params: { message: "hi" }, extra: 1 };
    const { elements, warnings } = normalizeBindings({
      main: element({ on: { press: binding } }),
    });
    expect(elements.main?.on?.press).toEqual(binding);
    expect(countCode(warnings, "binding-conflict")).toBe(1);
    expect(countCode(warnings, "binding-normalized")).toBe(0);
  });
});

describe("action allowlist", () => {
  it("keeps an unknown action verbatim with one unknown-action warning", () => {
    const { elements, warnings } = normalizeBindings({
      main: element({ on: { press: { action: "bogusAction" } } }),
    });
    expect(elements.main?.on?.press).toEqual({ action: "bogusAction" });
    expect(countCode(warnings, "binding-unknown-action")).toBe(1);
    expect(countCode(warnings, "binding-normalized")).toBe(0);
  });

  it("converts a string binding and warns when its action is unknown", () => {
    const { elements, warnings } = normalizeBindings({
      main: element({ on: { press: "bogusAction" } }),
    });
    expect(elements.main?.on?.press).toEqual({ action: "bogusAction" });
    expect(countCode(warnings, "binding-unknown-action")).toBe(1);
    expect(countCode(warnings, "binding-normalized")).toBe(1);
  });

  it("accepts every catalog and built-in action name without warnings", () => {
    for (const action of [
      "submitResponse",
      "copyToClipboard",
      "openUrl",
      "showToast",
      "downloadFile",
      "setState",
      "pushState",
      "removeState",
      "validateForm",
      "push",
      "pop",
    ]) {
      const { warnings } = normalizeBindings({
        main: element({ on: { press: { action } } }),
      });
      expect(warnings).toEqual([]);
    }
  });

  it("warns unknown step actions but stays silent for navigate and set steps", () => {
    const input = {
      main: element({
        on: {
          press: {
            action: "setState",
            onSuccess: [{ navigate: "/next" }, { action: "bogusStep" }],
            onError: { set: { "/error": true } },
          },
        },
      }),
    };
    const { warnings } = normalizeBindings(input);
    expect(countCode(warnings, "binding-unknown-action")).toBe(1);
    expect(countCode(warnings, "binding-conflict")).toBe(0);
  });
});

describe("binding array shapes", () => {
  it("keeps the single-vs-array shape of every binding", () => {
    const input = {
      main: element({
        on: {
          press: { action: "setState" },
          change: [{ action: "setState" }],
          submit: ["setState", { action: "showToast", message: "x" }],
        },
      }),
    };
    const { elements } = normalizeBindings(input);
    expect(elements.main?.on?.press).toEqual({ action: "setState" });
    expect(Array.isArray(elements.main?.on?.change)).toBe(true);
    expect(elements.main?.on?.change).toEqual([{ action: "setState" }]);
    expect(elements.main?.on?.submit).toEqual([
      { action: "setState" },
      { action: "showToast", params: { message: "x" } },
    ]);
  });
});

describe("props.on folding precedence", () => {
  it("keeps element.on whole over props.on over props.onPress, one conflict per collision", () => {
    const winner = { action: "setState", params: { statePath: "/a", value: 1 } };
    const input = {
      main: element({
        on: { press: winner },
        props: {
          on: { press: { action: "showToast", params: { message: "B" } } },
          onPress: { action: "showToast", params: { message: "C" } },
        },
      }),
    };
    const { elements, warnings } = normalizeBindings(input);
    expect(elements.main?.on?.press).toEqual(winner);
    expect(countCode(warnings, "binding-conflict")).toBe(2);
  });

  it("keeps props.on whole over props.onPress for the press event", () => {
    const input = {
      main: element({
        props: {
          on: { press: { action: "showToast", params: { message: "B" } } },
          onPress: { action: "showToast", params: { message: "C" } },
        },
      }),
    };
    const { elements, warnings } = normalizeBindings(input);
    expect(elements.main?.on?.press).toEqual({
      action: "showToast",
      params: { message: "B" },
    });
    expect(countCode(warnings, "binding-conflict")).toBe(1);
  });

  it("folds props.onPress alone into element.on.press and merges distinct events", () => {
    const input = {
      main: element({
        on: { change: { action: "setState" } },
        props: { onPress: "showToast", on: { submit: { action: "validateForm" } } },
      }),
    };
    const { elements, warnings } = normalizeBindings(input);
    expect(elements.main?.on?.press).toEqual({ action: "showToast" });
    expect(elements.main?.on?.change).toEqual({ action: "setState" });
    expect(elements.main?.on?.submit).toEqual({ action: "validateForm" });
    expect(countCode(warnings, "binding-conflict")).toBe(0);
  });
});

describe("normalize then confineSubmitBindings", () => {
  it("strips a submitResponse folded from props.on.change", () => {
    const { elements } = normalizeBindings({
      input: element({
        type: "Input",
        props: { on: { change: { action: "submitResponse" } } },
      }),
    });
    expect(elements.input?.on?.change).toEqual({ action: "submitResponse" });
    const confined = confineSubmitBindings({
      root: "input",
      elements,
    } as unknown as Parameters<typeof confineSubmitBindings>[0]);
    expect(confined.spec.elements.input?.on).toEqual({});
    expect(confined.warnings).toHaveLength(1);
    expect(confined.warnings.join(" ")).toContain("change");
  });

  it("keeps a Button submitResponse folded from props.on.press", () => {
    const { elements } = normalizeBindings({
      btn: element({
        type: "Button",
        props: { on: { press: { action: "submitResponse" } } },
      }),
    });
    const confined = confineSubmitBindings({
      root: "btn",
      elements,
    } as unknown as Parameters<typeof confineSubmitBindings>[0]);
    expect(confined.spec.elements.btn?.on?.press).toEqual({ action: "submitResponse" });
    expect(confined.warnings).toEqual([]);
  });
});

describe("round trip and idempotence", () => {
  it("returns a canonical map deep-equal with zero warnings, twice", () => {
    const input = {
      main: element({
        type: "Card",
        children: ["btn"],
        on: {
          press: {
            action: "showToast",
            params: { message: "hi", action: "bogus-in-params" },
            onSuccess: { action: "pushState" },
          },
        },
        watch: { "/x": { action: "setState", params: { statePath: "/y", value: 1 } } },
      }),
      btn: element({ type: "Button", props: { label: "Go" } }),
    };
    const first = normalizeBindings(input);
    expect(first.warnings).toEqual([]);
    expect(first.elements).toEqual(input);
    const second = normalizeBindings(first.elements);
    expect(second.warnings).toEqual([]);
    expect(second.elements).toEqual(first.elements);
  });

  it("is idempotent after folding: the second pass is deep-equal and silent", () => {
    const input = {
      main: element({
        on: { press: "setState", change: { action: "showToast", message: "hi" } },
        props: { on: { submit: { action: "validateForm" } } },
      }),
    };
    const first = normalizeBindings(input);
    expect(first.warnings.length).toBeGreaterThan(0);
    const second = normalizeBindings(first.elements);
    expect(second.warnings).toEqual([]);
    expect(second.elements).toEqual(first.elements);
  });
});

describe("parse-spec integration", () => {
  const caps = { maxChars: 20_000, maxElements: 20 } as const;

  it("renders a sibling-text props.on binding as a folded element.on", () => {
    const parser = createSpecParser({ caps });
    const source = [
      '{"op":"add","path":"/root","value":"main"}',
      '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{},"children":["btn"]}}',
      '{"op":"add","path":"/elements/btn","value":{"type":"Button","props":{"label":"Go","on":{"press":{"action":"showToast","message":"hi"}}},"children":[]}}',
    ].join("\n");
    const state = parser.push(source);
    expect(state.status).toBe("ready");
    if (state.status !== "ready") return;
    const btn = state.spec.elements.btn;
    expect(btn?.on?.press).toEqual({ action: "showToast", params: { message: "hi" } });
    expect("on" in (btn?.props ?? {})).toBe(false);
    expect(codes(state.warnings)).toContain("binding-normalized");
  });

  it("renders a string props.on binding as an element.on object", () => {
    const parser = createSpecParser({ caps });
    const source = [
      '{"op":"add","path":"/root","value":"main"}',
      '{"op":"add","path":"/elements/main","value":{"type":"Input","props":{"on":{"change":"setState"}},"children":[]}}',
    ].join("\n");
    const state = parser.push(source);
    expect(state.status).toBe("ready");
    if (state.status !== "ready") return;
    expect(state.spec.elements.main?.on?.change).toEqual({ action: "setState" });
  });

  it("never salvages an element whose props carry a binding", () => {
    const parser = createSpecParser({ caps });
    const seed = [
      '{"op":"add","path":"/root","value":"main"}',
      '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{},"children":["act","plain"]}}',
      '{"op":"add","path":"/elements/act","value":{"type":"Text","props":{"on":{"press":{"action":"setState"}}}}}',
      '{"op":"add","path":"/elements/plain","value":{"type":"Text","props":{}}}',
    ].join("\n");
    expect(parser.push(seed).status).toBe("ready");
    const state = parser.push(
      `${seed}\n${[
        '{"op":"remove","path":"/elements/act"}',
        '{"op":"remove","path":"/elements/plain"}',
      ].join("\n")}`,
    );
    expect(state.status).toBe("ready");
    if (state.status !== "ready") return;
    expect(state.spec.elements.plain).toBeDefined();
    expect(state.spec.elements.act).toBeUndefined();
  });
});

describe("container totality and prototype-safe keys", () => {
  it("does not throw when an elements property getter throws", () => {
    const hostile: Record<string, UIElement> = {};
    Object.defineProperty(hostile, "boom", {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error("boom");
      },
    });
    expect(() => normalizeBindings(hostile)).not.toThrow();
    const { elements, warnings } = normalizeBindings(hostile);
    expect(Array.isArray(warnings)).toBe(true);
    expect(warnings.length).toBeGreaterThan(0);
    expect(elements).toBeDefined();
  });

  it("emits one conflict when an element getter throws on every read", () => {
    const hostileEl = element({});
    Object.defineProperty(hostileEl, "on", {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error("boom");
      },
    });
    const { elements, warnings } = normalizeBindings({ main: hostileEl });
    expect(elements.main).toBeDefined();
    const conflicts = warnings.filter(
      (warning) =>
        warning.code === "binding-conflict" && warning.message.includes("could not be normalized"),
    );
    expect(conflicts).toHaveLength(1);
  });

  it("keeps a __proto__ event name as an own key without pollution", () => {
    const on: Record<string, unknown> = JSON.parse('{"__proto__":{"action":"showToast"}}');
    const { elements } = normalizeBindings({ main: element({ on }) });
    const resultOn = elements.main?.on as unknown as Record<string, unknown>;
    expect(Object.hasOwn(resultOn, "__proto__")).toBe(true);
    expect(Object.getOwnPropertyDescriptor(resultOn, "__proto__")?.value).toEqual({
      action: "showToast",
    });
    expect(Object.getPrototypeOf(resultOn)).toBe(Object.prototype);
    expect(Object.hasOwn(Object.prototype, "action")).toBe(false);
  });

  it("keeps a __proto__ param key as an own key without pollution", () => {
    const binding: Record<string, unknown> = JSON.parse(
      '{"action":"showToast","__proto__":{"pollutedByGenuiTest":true}}',
    );
    const { elements } = normalizeBindings({ main: element({ on: { press: binding } }) });
    const press = elements.main?.on?.press as unknown as Record<string, unknown>;
    const params = press.params as Record<string, unknown>;
    expect(Object.hasOwn(params, "__proto__")).toBe(true);
    expect(Object.getOwnPropertyDescriptor(params, "__proto__")?.value).toEqual({
      pollutedByGenuiTest: true,
    });
    expect(Object.getPrototypeOf(params)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).pollutedByGenuiTest).toBeUndefined();
    expect(Object.hasOwn(Object.prototype, "pollutedByGenuiTest")).toBe(false);
  });

  it("keeps a __proto__ element key as an own key", () => {
    const input: Record<string, UIElement> = JSON.parse(
      '{"__proto__":{"type":"Text","props":{},"children":[]}}',
    );
    const { elements } = normalizeBindings(input);
    expect(Object.hasOwn(elements, "__proto__")).toBe(true);
    const protoElement = Object.getOwnPropertyDescriptor(elements, "__proto__")?.value as
      | UIElement
      | undefined;
    expect(protoElement?.type).toBe("Text");
    expect(Object.getPrototypeOf(elements)).toBe(Object.prototype);
  });

  it("folds an inherited-name event from props.on without a false collision", () => {
    const { elements, warnings } = normalizeBindings({
      main: element({ props: { on: { toString: { action: "showToast" } } } }),
    });
    const on = elements.main?.on as unknown as Record<string, unknown>;
    expect(Object.hasOwn(on, "toString")).toBe(true);
    expect(Object.getOwnPropertyDescriptor(on, "toString")?.value).toEqual({
      action: "showToast",
    });
    expect(countCode(warnings, "binding-conflict")).toBe(0);
  });
});

describe("post-merge element.on replace semantics", () => {
  it("does not retain a folded props.on binding after a full element replacement", () => {
    // element.on has replace semantics in mergeLastValid (unlike the props
    // merge): a later full replacement without `on` drops the old binding.
    const caps = { maxChars: 20_000, maxElements: 20 } as const;
    const parser = createSpecParser({ caps });
    const seed = [
      '{"op":"add","path":"/root","value":"main"}',
      '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{},"children":["btn"]}}',
      '{"op":"add","path":"/elements/btn","value":{"type":"Button","props":{"label":"Go","on":{"press":{"action":"showToast"}}},"children":[]}}',
    ].join("\n");
    const first = parser.push(seed);
    expect(first.status).toBe("ready");
    if (first.status !== "ready") return;
    expect(first.spec.elements.btn?.on?.press).toEqual({ action: "showToast" });
    const state = parser.push(
      `${seed}\n{"op":"replace","path":"/elements/btn","value":{"type":"Button","props":{"label":"New"},"children":[]}}`,
    );
    expect(state.status).toBe("ready");
    if (state.status !== "ready") return;
    const btn = state.spec.elements.btn;
    expect(raw(btn?.props)).toEqual({ label: "New" });
    expect(btn?.on).toBeUndefined();
  });
});
