/**
 * The shared GenUI catalog and prompt (zero-React).
 *
 * These run in the WEB test program (they import the shared modules through
 * `@backend/*`; the web app itself uses the `@shared/*` alias), which is the
 * other half of "compiled by both programs": the backend program checks
 * `src/shared/genui` directly via the root tsconfig.
 */
import { describe, expect, it } from "bun:test";
import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";
import {
  GENUI_FENCE_LANGUAGES,
  genUiCatalog,
  genUiComponentDefinitions,
  genUiComponentPropNames,
  isGenUiFenceLanguage,
  propNamesOf,
} from "@backend/shared/genui/catalog.ts";
import { GENUI_INSTRUCTIONS } from "@backend/shared/genui/prompt.ts";

describe("shared GenUI catalog", () => {
  it("carries exactly the standard shadcn vocabulary", () => {
    const names = Object.keys(shadcnComponentDefinitions);
    // The plan targets the full standard set; the count is recorded so a
    // package drift is visible rather than silent.
    expect(names.length).toBe(36);
    for (const name of ["Card", "Stack", "Table", "Input", "Button"]) {
      expect(names).toContain(name);
    }
  });

  it("accepts numeric-string chart values (renderer coerces them)", () => {
    const definition = genUiComponentDefinitions.BarChart;
    const parsed = definition?.props.safeParse({
      data: [
        { label: "Mon", value: "42" },
        { label: "Tue", value: 7 },
      ],
      series: null,
      height: null,
    });
    expect(parsed?.success).toBe(true);
  });

  it("validates a minimal spec", () => {
    const result = genUiCatalog.validate({
      root: "main",
      elements: { main: { type: "Card", props: {}, children: [] } },
    });
    expect(result).toBeDefined();
  });

  it("claims only the reserved fence tags, exactly and case-sensitively", () => {
    expect(GENUI_FENCE_LANGUAGES).toEqual(["spec", "ui-spec"]);
    expect(isGenUiFenceLanguage("spec")).toBe(true);
    expect(isGenUiFenceLanguage("ui-spec")).toBe(true);
    expect(isGenUiFenceLanguage("Spec")).toBe(false);
    expect(isGenUiFenceLanguage("json")).toBe(false);
    expect(isGenUiFenceLanguage("jsonl")).toBe(false);
  });

  it("has an example for every catalog definition", () => {
    const missing = Object.entries(genUiComponentDefinitions)
      .filter(([, definition]) => !("example" in definition) || definition.example === undefined)
      .map(([name]) => name);
    expect(missing).toEqual([]);
    // 36 standard shadcn definitions + TBAi-owned components (Metric, CodeSnippet).
    expect(Object.keys(genUiComponentDefinitions)).toHaveLength(43);
  });

  it("every example is field-level schema valid", () => {
    // Not a whole-object safeParse: upstream examples also omit required-but-nullable props.
    const problems: string[] = [];
    for (const [name, definition] of Object.entries(genUiComponentDefinitions)) {
      const example = "example" in definition ? definition.example : undefined;
      if (example === undefined) {
        problems.push(`${name}: missing example`);
        continue;
      }
      const props = definition.props;
      if (!("shape" in props) || props.shape === null || typeof props.shape !== "object") continue;
      const shape = props.shape as Record<
        string,
        {
          safeParse(value: unknown): { success: boolean; error?: { message: string } };
          isOptional(): boolean;
          isNullable(): boolean;
        }
      >;
      const values = example as Record<string, unknown>;
      for (const [key, value] of Object.entries(values)) {
        const field = shape[key];
        if (field === undefined) {
          problems.push(`${name}.${key}: unknown prop`);
          continue;
        }
        const parsed = field.safeParse(value);
        if (!parsed.success) problems.push(`${name}.${key}: ${parsed.error?.message ?? "invalid"}`);
      }
      for (const [key, field] of Object.entries(shape)) {
        if (field.isOptional() || field.isNullable()) continue;
        if (!(key in values)) problems.push(`${name}.${key}: required prop missing`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("shows the TBAi-owned examples in the generated prompt", () => {
    // Props that exist only in our overrides.
    expect(GENUI_INSTRUCTIONS).toContain("totalPages");
    expect(GENUI_INSTRUCTIONS).toContain("defaultOpen");
  });

  it("extracts prop names defensively from any definition shape", () => {
    expect(propNamesOf({ props: { shape: { a: {}, b: {} } } })).toEqual(["a", "b"]);
    // A non-object schema has no shape: empty, never a throw.
    expect(propNamesOf({ props: {} })).toEqual([]);
    expect(propNamesOf({ props: null })).toEqual([]);
    expect(propNamesOf({})).toEqual([]);
    expect(propNamesOf({ props: "not-a-schema" })).toEqual([]);
  });

  it("yields prop names for every real definition, TBAi-owned included", () => {
    for (const name of Object.keys(genUiComponentDefinitions)) {
      expect(genUiComponentPropNames[name]?.length ?? 0).toBeGreaterThan(0);
    }
    expect(genUiComponentPropNames.Card).toContain("title");
    // The known defect this closes: a TBAi component missing from the map.
    expect(genUiComponentPropNames.Metric).toContain("caption");
  });
});

describe("shared GenUI prompt", () => {
  it("is generated from the catalog and names its components", () => {
    // Every catalog component is selectable through the prompt.
    for (const name of Object.keys(shadcnComponentDefinitions)) {
      expect(GENUI_INSTRUCTIONS).toContain(name);
    }
  });

  it("requires the spec fence", () => {
    expect(GENUI_INSTRUCTIONS).toContain("```spec");
  });

  it("is a substantial guidance block (prompt token tax is real)", () => {
    // Recorded size: the plan estimated ~15.4 KB for the 36-component prompt.
    expect(GENUI_INSTRUCTIONS.length).toBeGreaterThan(5_000);
    console.log(`[genui] prompt size: ${GENUI_INSTRUCTIONS.length} chars`);
  });
});
