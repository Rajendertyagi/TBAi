/**
 * `compactTypeOf` / `compactPropsOf`: the typed shorthand Tier-1 guidance is
 * built from. The renderer is TOTAL (never throws), caps every rendered type
 * at 40 characters suffix-inclusive, and dispatches on `def.type` only.
 */
import { describe, expect, it } from "bun:test";
import { z } from "zod";
import {
  compactPropsOf,
  compactTypeOf,
  genUiComponentDefinitions,
} from "../../../../src/shared/genui/catalog";
import { COMPACT_COMPONENT_NAMES } from "../../../../src/shared/genui/prompt";

describe("compactTypeOf on real catalog schemas", () => {
  it("renders Metric.value as a string | number union", () => {
    expect(compactTypeOf(genUiComponentDefinitions.Metric.props.shape.value)).toBe(
      "string | number",
    );
  });

  it("renders Card.title nullable with exactly one ?", () => {
    const rendered = compactTypeOf(genUiComponentDefinitions.Card.props.shape.title);
    expect(rendered).toBe("string?");
    expect(rendered.split("?")).toHaveLength(2);
  });

  it("renders Table.rows as string[][]", () => {
    expect(compactTypeOf(genUiComponentDefinitions.Table.props.shape.rows)).toBe("string[][]");
  });

  it("renders ChoiceCard.options as a parenthesized union array within budget", () => {
    const rendered = compactTypeOf(genUiComponentDefinitions.ChoiceCard.props.shape.options);
    expect(rendered).toBe("(string | {label: string, value: stri)[]");
    expect(rendered.endsWith("[]")).toBe(true);
    expect(rendered.length).toBeLessThanOrEqual(40);
  });

  it("parenthesizes a nullable union before ?", () => {
    expect(compactTypeOf(genUiComponentDefinitions.Metric.props.shape.delta)).toBe(
      "(string | number)?",
    );
    expect(compactTypeOf(genUiComponentDefinitions.ChoiceCard.props.shape.value)).toBe(
      "(string | string[])?",
    );
  });

  it("never exceeds 40 characters for any compact component prop", () => {
    const definitions: Record<string, { props: { shape: Record<string, unknown> } }> =
      genUiComponentDefinitions;
    for (const name of COMPACT_COMPONENT_NAMES) {
      const shape = definitions[name]?.props.shape ?? {};
      for (const schema of Object.values(shape)) {
        expect(compactTypeOf(schema).length).toBeLessThanOrEqual(40);
      }
    }
  });
});

describe("compactTypeOf suffix-inclusive truncation", () => {
  it("keeps the ? suffix on a truncated long enum", () => {
    const rendered = compactTypeOf(
      z.enum(["alpha", "beta", "gamma", "delta", "epsilon", "zeta"]).nullable(),
    );
    expect(rendered.length).toBeLessThanOrEqual(40);
    expect(rendered.endsWith("?")).toBe(true);
  });

  it("keeps the [] suffix on a truncated long union array", () => {
    const rendered = compactTypeOf(
      z.array(
        z.union([
          z.string(),
          z.object({
            label: z.string(),
            value: z.string(),
            description: z.string().nullish(),
          }),
        ]),
      ),
    );
    expect(rendered.length).toBeLessThanOrEqual(40);
    expect(rendered.endsWith("[]")).toBe(true);
  });

  it("keeps the } suffix on a truncated long object", () => {
    const rendered = compactTypeOf(
      z.object({
        alpha: z.string(),
        beta: z.string(),
        gamma: z.string(),
        delta: z.string(),
        epsilon: z.string(),
      }),
    );
    expect(rendered.length).toBeLessThanOrEqual(40);
    expect(rendered.endsWith("}")).toBe(true);
  });

  it("parenthesizes the contract example (string | string[])?", () => {
    expect(compactTypeOf(z.union([z.string(), z.array(z.string())]).optional())).toBe(
      "(string | string[])?",
    );
  });

  it("collapses nullable + optional to exactly one ?", () => {
    expect(compactTypeOf(z.string().nullish())).toBe("string?");
    expect(compactTypeOf(z.string().nullable().optional())).toBe("string?");
    expect(compactTypeOf(z.union([z.string(), z.number()]).nullish())).toBe("(string | number)?");
  });
});

describe("compactTypeOf quote-aware union parenthesization", () => {
  it("parenthesizes an optional enum before ? so ? binds to the whole", () => {
    expect(compactTypeOf(z.enum(["a", "b"]).optional())).toBe('("a"|"b")?');
  });

  it("parenthesizes a multi-value literal before ?", () => {
    expect(compactTypeOf(z.literal(["a", "b"]).optional())).toBe('("a"|"b")?');
  });

  it("does not parenthesize a single enum value containing a pipe", () => {
    expect(compactTypeOf(z.enum(["a | b"]).optional())).toBe('"a | b"?');
    expect(compactTypeOf(z.enum(["a|b"]).optional())).toBe('"a|b"?');
    expect(compactTypeOf(z.enum(["only"]).optional())).toBe('"only"?');
  });

  it("still parenthesizes when a quoted pipe precedes a real separator", () => {
    expect(compactTypeOf(z.enum(["a | b", "c"]).optional())).toBe('("a | b"|"c")?');
  });

  it("keeps the closing paren when a parenthesized enum truncates", () => {
    const rendered = compactTypeOf(
      z.enum(["alpha", "beta", "gamma", "delta", "epsilon", "zeta"]).optional(),
    );
    expect(rendered.startsWith("(")).toBe(true);
    expect(rendered.endsWith(")?")).toBe(true);
    expect(rendered.length).toBeLessThanOrEqual(40);
  });

  it("parenthesizes an enum element before []", () => {
    expect(compactTypeOf(z.array(z.enum(["a", "b"])))).toBe('("a"|"b")[]');
  });
});

describe("compactTypeOf dispatch", () => {
  it("renders a record as object", () => {
    expect(compactTypeOf(z.record(z.string(), z.number()))).toBe("object");
  });

  it("renders enum keys via JSON.stringify so quotes stay readable", () => {
    expect(compactTypeOf(z.enum(['a"b', "c"]))).toBe('"a\\"b"|"c"');
  });

  it("renders literals via JSON.stringify, all values joined", () => {
    expect(compactTypeOf(z.literal("x"))).toBe('"x"');
    expect(compactTypeOf(z.literal(["a", "b"]))).toBe('"a"|"b"');
  });

  it("renders a pipe as its output type", () => {
    expect(
      compactTypeOf(
        z
          .string()
          .transform((value) => value.length)
          .pipe(z.number()),
      ),
    ).toBe("number");
  });

  it("renders a bare transform as any (zod 4.6.7 exposes no out schema)", () => {
    expect(compactTypeOf(z.string().transform((value) => value.length))).toBe("any");
  });

  it("unwraps default, prefault and catch to the inner type", () => {
    expect(compactTypeOf(z.string().default("x"))).toBe("string");
    expect(compactTypeOf(z.string().prefault("x"))).toBe("string");
    expect(compactTypeOf(z.string().catch("x"))).toBe("string");
  });

  it("renders every unhandled type as any", () => {
    const unhandled: unknown[] = [
      z.bigint(),
      z.symbol(),
      z.map(z.string(), z.number()),
      z.set(z.string()),
      z.promise(z.string()),
      z.function(),
      z.void(),
      z.never(),
      z.templateLiteral([z.literal("a-"), z.string()]),
    ];
    for (const schema of unhandled) expect(compactTypeOf(schema)).toBe("any");
  });
});

describe("compactTypeOf totality and depth cap", () => {
  it("never throws on undefined, {} or a throwing shape function", () => {
    expect(() => compactTypeOf(undefined)).not.toThrow();
    expect(compactTypeOf(undefined)).toBe("any");
    expect(() => compactTypeOf({})).not.toThrow();
    expect(compactTypeOf({})).toBe("any");
    const throwingShape = {
      def: {
        type: "object",
        shape: () => {
          throw new Error("boom");
        },
      },
    };
    expect(() => compactTypeOf(throwingShape)).not.toThrow();
    expect(compactTypeOf(throwingShape)).toBe("object");
  });

  it("never throws on a BigInt literal (JSON.stringify throws)", () => {
    expect(() => compactTypeOf(z.literal(10n))).not.toThrow();
    expect(compactTypeOf(z.literal(10n))).toBe("any");
  });

  it("caps nesting at the depth budget", () => {
    expect(compactTypeOf(z.array(z.array(z.array(z.string()))))).toBe("any[][][]");
    expect(compactTypeOf(z.array(z.string()), 0)).toBe("any[]");
    expect(compactTypeOf(z.object({ a: z.object({ b: z.object({ c: z.string() }) }) }))).toBe(
      "{a: {b: object}}",
    );
  });
});

describe("compactPropsOf", () => {
  it("renders name: type pairs for every declared prop", () => {
    const rendered = compactPropsOf(genUiComponentDefinitions.BarChart);
    expect(rendered).toContain("data: ");
    expect(rendered).toContain("series: ");
    expect(rendered).toContain("height: number?");
    expect(rendered).toContain("xKey: string?");
    expect(rendered).toContain("yKey: string?");
  });

  it("returns empty string when the schema has no readable shape", () => {
    expect(compactPropsOf({ props: {} })).toBe("");
    expect(compactPropsOf({ props: null })).toBe("");
    expect(compactPropsOf({})).toBe("");
  });
});
