/** Repeat budget: immutable capping and its documented limits. */
import { describe, expect, it } from "bun:test";
import { evaluateStaticSpec, type Spec, type UIElement } from "@json-render/core";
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

describe("aggregate rendered-node budget", () => {
  const MAX = 500;
  /** Stack root repeating `rows`, each row repeating its own `sub` array. */
  function nestedSpec(rows: Array<{ sub: number[] }>): Spec {
    return {
      root: "main",
      elements: {
        main: { type: "Stack", props: {}, children: ["row"], repeat: { statePath: "/rows" } },
        row: {
          type: "Stack",
          props: {},
          children: ["leaf"],
          repeat: { statePath: { $item: "sub" } },
        },
        leaf: { type: "Text", props: { text: "x" } },
      },
      state: { rows },
    };
  }
  const manyRows = (count: number) =>
    Array.from({ length: count }, () => ({ sub: Array.from({ length: 10 }, (_, i) => i) }));

  it("caps nested expansions under one aggregate budget", () => {
    const result = applyRepeatBudget(nestedSpec(manyRows(500)), 50, MAX);
    const rows = (result.spec.state as { rows: unknown[] }).rows;
    // Per array first: 50 rows. Then the aggregate: each row expands to 11
    // instances (row + 10 leaves), so only 45 rows fit in 500.
    expect(rows.length).toBe(Math.floor(MAX / 11));
    expect(result.notes.some((note) => note.path === "/rows")).toBe(true);
  });

  it("shares one budget across sibling repeats", () => {
    const specTwo: Spec = {
      root: "main",
      elements: {
        main: { type: "Stack", props: {}, children: ["a", "b"] },
        a: { type: "Stack", props: {}, children: ["aLeaf"], repeat: { statePath: "/a" } },
        aLeaf: { type: "Text", props: { text: "a" } },
        b: { type: "Stack", props: {}, children: ["bLeaf"], repeat: { statePath: "/b" } },
        bLeaf: { type: "Text", props: { text: "b" } },
      },
      state: { a: Array.from({ length: 100 }, () => 0), b: Array.from({ length: 100 }, () => 0) },
    };
    // Each item costs one leaf instance. 150 fits first repeat (100) plus 50
    // of the second - the budget is shared, not per array.
    const result = applyRepeatBudget(specTwo, 1000, 150);
    const state = result.spec.state as { a: unknown[]; b: unknown[] };
    expect(state.a.length).toBe(100);
    expect(state.b.length).toBe(50);
    expect(result.notes.map((note) => note.path)).toEqual(["/b"]);
  });

  it("counts an item-scoped path inside its parent (no write of its own)", () => {
    const result = applyRepeatBudget(nestedSpec(manyRows(30)), 50, MAX);
    const rows = (result.spec.state as { rows: unknown[] }).rows;
    // 30 rows x 11 instances = 330 < 500: nothing is cut.
    expect(rows.length).toBe(30);
    expect(result.notes).toEqual([]);
    // The $item array is never rewritten (it lives per row), so no note can
    // name it - the parent budget is what bounds it.
    expect(result.notes.some((note) => note.path.includes("sub"))).toBe(false);
  });

  it("shrinks the kept count when the array grows after mount", () => {
    const smaller = applyRepeatBudget(nestedSpec(manyRows(100)), 50, MAX);
    const larger = applyRepeatBudget(nestedSpec(manyRows(500)), 50, MAX);
    const keepOf = (result: ReturnType<typeof applyRepeatBudget>) =>
      (result.spec.state as { rows: unknown[] }).rows.length;
    expect(keepOf(larger)).toBeLessThanOrEqual(keepOf(smaller));
  });

  it("prices each row exactly, not by an average", () => {
    const rows = [{ sub: Array.from({ length: 50 }, () => 0) }, { sub: [0] }];
    // Row 0 costs 51 instances (row + 50 leaves), row 1 costs 2.
    // An average-based estimate (26.5) would keep row 0 under a budget of 30.
    const tight = applyRepeatBudget(nestedSpec(rows), 50, 30);
    expect((tight.spec.state as { rows: unknown[] }).rows).toHaveLength(0);
    // 51 fits but the next row (2) no longer does: keeps one, never a
    // partial second row.
    const one = applyRepeatBudget(nestedSpec(rows), 50, 52);
    expect((one.spec.state as { rows: unknown[] }).rows).toHaveLength(1);
  });

  it("does not charge a nested string-path repeat twice", () => {
    const specNested: Spec = {
      root: "main",
      elements: {
        main: { type: "Stack", props: {}, children: ["row"], repeat: { statePath: "/parents" } },
        row: { type: "Stack", props: {}, children: ["shared"], repeat: { statePath: "/shared" } },
        shared: { type: "Text", props: { text: "s" } },
      },
      state: {
        parents: [{}, {}],
        shared: Array.from({ length: 100 }, () => 0),
      },
    };
    // Each parent row costs 101 (row + 100 shared leaves). Two rows fit in
    // 250, and the nested repeat is already priced - it must not be
    // truncated again by a second charge.
    const result = applyRepeatBudget(specNested, 1000, 250);
    const state = result.spec.state as { parents: unknown[]; shared: unknown[] };
    expect(state.parents).toHaveLength(2);
    expect(state.shared).toHaveLength(100);
    // A tighter budget keeps one parent row, still exact.
    const tight = applyRepeatBudget(specNested, 1000, 150);
    expect((tight.spec.state as { parents: unknown[] }).parents).toHaveLength(1);
  });

  it("stops pricing a deeply nested repeat instead of expanding it fully", () => {
    const elements: Record<string, unknown> = {
      main: { type: "Stack", props: {}, children: ["l1"], repeat: { statePath: "/shared" } },
    };
    for (let level = 1; level <= 6; level += 1) {
      elements[`l${level}`] = {
        type: "Stack",
        props: {},
        children: level < 6 ? [`l${level + 1}`] : [],
        repeat: { statePath: "/shared" },
      };
    }
    const nested: Spec = {
      root: "main",
      elements: elements as never,
      state: { shared: Array.from({ length: 500 }, () => 0) },
    };
    // Each level re-reads the same array (the pathological case). Without an
    // early abort this would expand 50^6 instances; it must finish at once.
    const result = applyRepeatBudget(nested, 50, 100);
    // One row already costs more than the whole budget: prefix-only keeps none.
    expect((result.spec.state as { shared: unknown[] }).shared).toHaveLength(0);
  });

  it("resolves a nested $item pointer", () => {
    const elements = {
      main: { type: "Stack", props: {}, children: ["row"], repeat: { statePath: "/rows" } },
      row: {
        type: "Stack",
        props: {},
        children: ["leaf"],
        repeat: { statePath: { $item: "nested/rows" } },
      },
      leaf: { type: "Text", props: { text: "x" } },
    };
    const nested = {
      root: "main",
      elements,
      state: { rows: [{ nested: { rows: [1, 2, 3] } }] },
    } as unknown as Spec;
    // One row prices as 1 + 3 leaves = 4: a budget of 2 cannot fit it.
    // Reading `$item` as a plain property finds no array and prices the row 1.
    const tight = applyRepeatBudget(nested, 50, 2);
    expect((tight.spec.state as { rows: unknown[] }).rows).toHaveLength(0);
    const roomy = applyRepeatBudget(nested, 50, 100);
    expect((roomy.spec.state as { rows: unknown[] }).rows).toHaveLength(1);
  });

  it("treats depth exhaustion as over budget, not free", () => {
    const elements: Record<string, unknown> = {};
    const levels = 70;
    for (let level = 0; level < levels; level += 1) {
      elements[`l${level}`] = {
        type: "Stack",
        props: {},
        children: level + 1 < levels ? [`l${level + 1}`] : [],
        repeat: { statePath: "/shared" },
      };
    }
    const deep = { root: "l0", elements, state: { shared: [0] } } as unknown as Spec;
    // The node COUNT is tiny (one item per level) but the depth is 70: the old
    // guard returned 0 past the depth cap, so the row looked free and survived.
    const result = applyRepeatBudget(deep, 50, 1000);
    expect((result.spec.state as { shared: unknown[] }).shared).toHaveLength(0);
  });

  it("resolves $item pointers at depth three", () => {
    const elements = {
      main: { type: "Stack", props: {}, children: ["l1"], repeat: { statePath: "/rows" } },
      l1: {
        type: "Stack",
        props: {},
        children: ["l2"],
        repeat: { statePath: { $item: "nested/rows" } },
      },
      l2: {
        type: "Stack",
        props: {},
        children: ["leaf"],
        repeat: { statePath: { $item: "nested/rows" } },
      },
      leaf: { type: "Text", props: { text: "x" } },
    };
    const nested = {
      root: "main",
      elements,
      state: { rows: [{ nested: { rows: [{ nested: { rows: [1, 2, 3] } }] } }] },
    } as unknown as Spec;
    // One outer row prices as 1 + 1 + (1 + 3) = 5: a budget of 4 cannot fit it.
    const tight = applyRepeatBudget(nested, 50, 4);
    expect((tight.spec.state as { rows: unknown[] }).rows).toHaveLength(0);
    const roomy = applyRepeatBudget(nested, 50, 100);
    expect((roomy.spec.state as { rows: unknown[] }).rows).toHaveLength(1);
  });

  it("counts a shared child once per occurrence (same-row diamond)", () => {
    const elements = {
      main: { type: "Stack", props: {}, children: ["row"] },
      row: { type: "Stack", props: {}, children: ["leaf", "leaf"], repeat: { statePath: "/rows" } },
      leaf: { type: "Text", props: { text: "x" } },
    };
    const diamond = {
      root: "main",
      elements,
      state: { rows: [{}] },
    } as unknown as Spec;
    // The row renders the SAME leaf twice: its children cost 2, not 1.
    expect((applyRepeatBudget(diamond, 50, 2).spec.state as { rows: unknown[] }).rows).toHaveLength(
      1,
    );
    expect((applyRepeatBudget(diamond, 50, 1).spec.state as { rows: unknown[] }).rows).toHaveLength(
      0,
    );
  });

  it("prices a repeat container's slots once, outside its rows", () => {
    const elements = {
      main: {
        type: "Stack",
        props: {},
        children: ["leaf"],
        slots: { footer: ["foot"] },
        repeat: { statePath: "/rows" },
      },
      leaf: { type: "Text", props: { text: "x" } },
      foot: { type: "Text", props: { text: "f" } },
    };
    const slotted = {
      root: "main",
      elements,
      state: { rows: Array.from({ length: 10 }, () => ({})) },
    } as unknown as Spec;
    // 10 rows x 1 leaf + 1 slot = 11, inside a budget of 12. Counting the slot
    // per row (2 each) would keep only 6 rows.
    const result = applyRepeatBudget(slotted, 50, 12);
    expect((result.spec.state as { rows: unknown[] }).rows).toHaveLength(10);
    expect(result.notes).toEqual([]);
  });

  it("keeps the rendered instance count within the budget (official oracle)", () => {
    const budget = 500;
    const budgeted = applyRepeatBudget(nestedSpec(manyRows(200)), 50, budget);
    // evaluateStaticSpec is the library's own repeat expander: the independent
    // count must not exceed the budget (without the budget this is ~2,200).
    const evaluated = evaluateStaticSpec(budgeted.spec, { maxNodes: 100_000 });
    if (evaluated.status !== "ok") throw new Error("oracle evaluation failed");
    // The oracle counts a wrapper node per repeat item ON TOP of the element
    // instances, so its count is bounded by budget (instances) + kept rows
    // (<= budget): nodeCount <= 2 * budget.
    expect(evaluated.nodeCount).toBeLessThanOrEqual(2 * budget);
    // And the cap is real, not an accident of a tiny fixture.
    const uncapped = evaluateStaticSpec(nestedSpec(manyRows(200)), { maxNodes: 100_000 });
    if (uncapped.status !== "ok") throw new Error("oracle evaluation failed");
    expect(uncapped.nodeCount).toBeGreaterThan(budget);
  });

  it("budgets nested repeats inside a slot even when the outer rows are empty", () => {
    const elements = {
      main: {
        type: "Stack",
        props: {},
        children: [],
        slots: { footer: ["slotRow"] },
        repeat: { statePath: "/rows" },
      },
      slotRow: {
        type: "Stack",
        props: {},
        children: ["inner"],
        repeat: { statePath: "/slotRows" },
      },
      inner: {
        type: "Stack",
        props: {},
        children: ["leaf"],
        repeat: { statePath: { $item: "sub" } },
      },
      leaf: { type: "Text", props: { text: "x" } },
    };
    const slotted = {
      root: "main",
      elements,
      state: {
        rows: [],
        slotRows: Array.from({ length: 50 }, () => ({
          sub: Array.from({ length: 50 }, () => 0),
        })),
      },
    } as unknown as Spec;
    const result = applyRepeatBudget(slotted, 50, 500);
    // One slot row prices as 1 + 50 leaves = 51: 500 / 51 = 9 rows.
    expect((result.spec.state as { slotRows: unknown[] }).slotRows).toHaveLength(9);
    expect(result.notes.some((note) => note.path === "/slotRows")).toBe(true);
  });

  it("leaves slot repeat content alone when it fits", () => {
    const elements = {
      main: {
        type: "Stack",
        props: {},
        children: [],
        slots: { footer: ["slotRow"] },
        repeat: { statePath: "/rows" },
      },
      slotRow: { type: "Stack", props: {}, children: ["leaf"], repeat: { statePath: "/slotRows" } },
      leaf: { type: "Text", props: { text: "x" } },
    };
    const slotted = {
      root: "main",
      elements,
      state: { rows: [], slotRows: [1, 2, 3] },
    } as unknown as Spec;
    const result = applyRepeatBudget(slotted, 50, 500);
    expect((result.spec.state as { slotRows: unknown[] }).slotRows).toHaveLength(3);
    expect(result.notes).toEqual([]);
  });

  it("charges a shared repeat once per rendered reference", () => {
    const elements: Record<string, unknown> = {
      main: {
        type: "Stack",
        props: {},
        children: Array.from({ length: 11 }, (_, index) => `p${index}`),
      },
      shared: {
        type: "Stack",
        props: {},
        children: ["leaf"],
        repeat: { statePath: "/rows" },
      },
      leaf: { type: "Text", props: { text: "x" } },
    };
    for (let index = 0; index < 11; index += 1) {
      elements[`p${index}`] = { type: "Stack", props: {}, children: ["shared"] };
    }
    const shared = {
      root: "main",
      elements,
      state: { rows: Array.from({ length: 50 }, () => ({})) },
    } as unknown as Spec;
    // 11 references x 1 leaf per row: only floor(500 / 11) = 45 rows fit.
    // Charging the array once would keep all 50.
    const result = applyRepeatBudget(shared, 50, 500);
    expect((result.spec.state as { rows: unknown[] }).rows).toHaveLength(45);
  });

  it("charges two references in one row twice", () => {
    const elements = {
      main: { type: "Stack", props: {}, children: ["shared", "shared"] },
      shared: {
        type: "Stack",
        props: {},
        children: ["leaf"],
        repeat: { statePath: "/rows" },
      },
      leaf: { type: "Text", props: { text: "x" } },
    };
    const shared = {
      root: "main",
      elements,
      state: { rows: Array.from({ length: 50 }, () => ({})) },
    } as unknown as Spec;
    // Two mounts per row: floor(60 / 2) = 30 rows.
    const result = applyRepeatBudget(shared, 50, 60);
    expect((result.spec.state as { rows: unknown[] }).rows).toHaveLength(30);
  });

  it("counts a shared repeat's slot content once per reference", () => {
    const elements = {
      root: { type: "Stack", props: {}, children: ["p0", "p1"] },
      p0: { type: "Stack", props: {}, children: ["outer"] },
      p1: { type: "Stack", props: {}, children: ["outer"] },
      // Zero rows: the slot is the only content, and it renders once per
      // reference to the container.
      outer: {
        type: "Stack",
        props: {},
        children: [],
        slots: { footer: ["slotRow"] },
        repeat: { statePath: "/rows" },
      },
      slotRow: {
        type: "Stack",
        props: {},
        children: ["inner"],
        repeat: { statePath: "/slotRows" },
      },
      inner: {
        type: "Stack",
        props: {},
        children: ["leaf"],
        repeat: { statePath: { $item: "sub" } },
      },
      leaf: { type: "Text", props: { text: "x" } },
    };
    const shared = {
      root: "root",
      elements,
      state: {
        rows: [],
        slotRows: Array.from({ length: 50 }, () => ({
          sub: Array.from({ length: 50 }, () => 0),
        })),
      },
    } as unknown as Spec;
    const result = applyRepeatBudget(shared, 50, 500);
    const slotRows = (result.spec.state as { slotRows: unknown[] }).slotRows;
    // Two mounts x 51 instances per row: floor(500 / (2 * 51)) = 4 rows.
    // Counting the shared slot once would keep 9 (2 x 9 x 51 = 918 > 500).
    expect(slotRows).toHaveLength(4);
  });

  it("prices slots once per container even when the container repeats", () => {
    const elements = {
      main: {
        type: "Stack",
        props: {},
        children: ["leaf"],
        slots: { footer: ["foot"] },
        repeat: { statePath: "/rows" },
      },
      leaf: { type: "Text", props: {} },
      foot: {
        type: "Stack",
        props: {},
        children: ["footLeaf"],
        repeat: { statePath: "/footRows" },
      },
      footLeaf: { type: "Text", props: {} },
    };
    const slotted = {
      root: "main",
      elements,
      state: { rows: [{}, {}, {}], footRows: Array.from({ length: 50 }, () => ({})) },
    } as unknown as Spec;
    // The slot renders once per CONTAINER (3 rows do not triple it): after the
    // 3 row leaves, 57 remain, which covers all 50 slot rows. Multiplying the
    // slot by 3 rows would leave a share of 19 and truncate to 19.
    const result = applyRepeatBudget(slotted, 50, 60);
    expect((result.spec.state as { footRows: unknown[] }).footRows).toHaveLength(50);
  });

  it("keeps untouched branches by identity", () => {
    const meta = { id: "m1" };
    const source = { rows: manyRows(500), meta };
    const specSource: Spec = { ...nestedSpec(source.rows), state: source };
    const result = applyRepeatBudget(specSource, 50, MAX);
    expect((result.spec.state as { meta: unknown }).meta).toBe(meta);
  });
});

it("keeps arrays as arrays on an indexed path and shares untouched branches", () => {
  const groups = [{ items: Array.from({ length: 500 }, (_, i) => i), meta: { id: "g1" } }];
  const source = { groups };
  const result = applyRepeatBudget(spec(source, { statePath: "/groups/0/items" }), 50);
  const next = (result.spec.state as { groups: unknown }).groups;
  expect(Array.isArray(next)).toBe(true);
  const first = (next as Array<{ items: unknown[]; meta: unknown }>)[0];
  expect(Array.isArray(first?.items)).toBe(true);
  expect(first?.items).toHaveLength(50);
  // Source untouched, untouched branch keeps identity.
  expect(source.groups[0]?.items).toHaveLength(500);
  expect(first?.meta).toBe(source.groups[0]?.meta);

  // Nested arrays too.
  const nested = { grid: [[1, 2, 3, 4, 5]] };
  const nestedResult = applyRepeatBudget(spec(nested, { statePath: "/grid/0" }), 2);
  const grid = (nestedResult.spec.state as { grid: unknown }).grid;
  expect(Array.isArray(grid)).toBe(true);
  expect(Array.isArray((grid as number[][])[0])).toBe(true);
  expect((grid as number[][])[0]).toHaveLength(2);
});

it("resolves noncanonical array indices like the official pointer reader", () => {
  // "00" is index 0 for getByPath (parseInt); the old reader did a string
  // lookup and saw undefined, so nothing was capped.
  const result = applyRepeatBudget(spec({ rows: [[1, 2, 3]] }, { statePath: "/rows/00" }), 2);
  expect((result.spec.state as { rows: number[][] }).rows[0]).toHaveLength(2);
  expect(result.notes).toHaveLength(1);
});

it("resolves empty pointer segments like the official reader", () => {
  const result = applyRepeatBudget(
    spec({ rows: { "": { items: [1, 2, 3] } } }, { statePath: "/rows//items" }),
    2,
  );
  expect((result.spec.state as { rows: { "": { items: number[] } } }).rows[""].items).toHaveLength(
    2,
  );
});

it("resolves escaped pointer keys", () => {
  const result = applyRepeatBudget(spec({ "a/b": [1, 2, 3] }, { statePath: "/a~1b" }), 2);
  expect((result.spec.state as Record<string, number[]>)["a/b"]).toHaveLength(2);
});

it("caps only reachable repeat arrays", () => {
  const data = Array.from({ length: 100 }, (_, index) => index);
  const source = {
    root: "main",
    elements: {
      main: { type: "Table", props: {}, children: [] },
      ghost: { type: "Stack", props: {}, children: [], repeat: { statePath: "/data" } },
    },
    state: { data },
  };
  // The unreachable repeat must not truncate /data the visible Table reads.
  const unreachable = applyRepeatBudget(source as never, 10);
  expect((unreachable.spec.state as { data: number[] }).data).toHaveLength(100);
  expect(unreachable.notes).toHaveLength(0);

  // The SAME repeat, reachable, does cap it.
  const reachable = applyRepeatBudget(
    {
      ...source,
      elements: { ...source.elements, main: { ...source.elements.main, children: ["ghost"] } },
    } as never,
    10,
  );
  expect((reachable.spec.state as { data: number[] }).data).toHaveLength(10);
});
