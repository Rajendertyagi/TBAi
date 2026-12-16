/** Settled-spec cleanup of child references to missing elements. */
import { describe, expect, it } from "bun:test";
import type { Spec } from "@json-render/core";
import { stripDanglingChildren } from "@web/features/genui/stripDanglingChildren.ts";

function spec(elements: Record<string, unknown>): Spec {
  return { root: "main", elements } as unknown as Spec;
}

describe("stripDanglingChildren", () => {
  it("removes child ids that have no element", () => {
    const input = spec({
      main: { type: "Stack", props: {}, children: ["a", "missing", "b"] },
      a: { type: "Text", props: {}, children: [] },
      b: { type: "Text", props: {}, children: [] },
    });
    const output = stripDanglingChildren(input);
    const main = (output.elements as Record<string, { children: string[] }>).main;
    expect(main?.children).toEqual(["a", "b"]);
    // Untouched siblings keep their identity.
    expect(output.elements.a).toBe(input.elements.a);
  });

  it("returns the same spec object when nothing is dangling", () => {
    const input = spec({
      main: { type: "Stack", props: {}, children: ["a"] },
      a: { type: "Text", props: {}, children: [] },
    });
    expect(stripDanglingChildren(input)).toBe(input);
  });

  it("tolerates elements without a children array", () => {
    const input = spec({ main: { type: "Text", props: {} } });
    expect(stripDanglingChildren(input)).toBe(input);
  });
});
