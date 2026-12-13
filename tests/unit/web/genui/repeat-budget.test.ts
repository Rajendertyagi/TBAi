/** Repeat budget: immutable capping and its documented limits. */
import { describe, expect, it } from "bun:test";
import type { Spec, UIElement } from "@json-render/core";
import { applyRepeatBudget } from "@web/features/genui/repeatBudget.ts";

const rows = Array.from({ length: 500 }, (_, index) => ({ id: `r${index}` }));

function spec(state: Record<string, unknown>, repeat: UIElement["repeat"]): Spec {
  return {
    root: "main",
    elements: { main: { type: "Stack", props: {}, children: ["row"], repeat } },
    state,
  };
}

describe("applyRepeatBudget", () => {
  it("caps a nested state path without mutating the source state", () => {
    const source = { form: { rows } };
    const originalRows = source.form.rows;
    const result = applyRepeatBudget(spec(source, { statePath: "/form/rows" }), 50);
    expect((result.spec.state as { form: { rows: unknown[] } }).form.rows).toHaveLength(50);
    // The parser's last-good state is shared with the input and read during
    // render: it must be untouched.
    expect(source.form.rows).toHaveLength(500);
    expect(source.form.rows).toBe(originalRows);
    expect(result.notes[0]?.path).toBe("/form/rows");

    // A later patch re-runs on the still-complete source: the note persists.
    const again = applyRepeatBudget(spec(source, { statePath: "/form/rows" }), 50);
    expect(again.notes).toHaveLength(1);
  });

  it("does not cap item-scoped nested repeat paths (documented bypass)", () => {
    const source = { rows: Array.from({ length: 10 }, () => ({ sub: [1, 2, 3] })) };
    const result = applyRepeatBudget(spec(source, { statePath: { $item: "sub" } }), 1);
    expect(result.notes).toEqual([]);
    expect((result.spec.state as { rows: unknown[] }).rows).toHaveLength(10);
  });
});
