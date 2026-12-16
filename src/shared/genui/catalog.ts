/**
 * The shared GenUI catalog (zero React).
 *
 * Owner of the model-visible component vocabulary: the standard shadcn
 * definitions combined with TBAi's own schema, built once for both programs.
 *
 * Import boundary (AGENTS.md / the GenUI plan §3.4):
 * - allowed here: `@json-render/core`, `@json-render/react/schema` and
 *   `@json-render/shadcn/catalog` - schema-only entries;
 * - never here: the React runtime (`@json-render/react`) or the shadcn
 *   component implementations (`@json-render/shadcn`).
 *
 * This module must stay zero-React: no JSX and no React imports, because the
 * backend TypeScript program compiles it too.
 */

import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";
import { z } from "zod";

/**
 * Params of the ONE app-owned GenUI action.
 *
 * `fields` carries the form's collected decisions (label -> value); the
 * handler serializes them into one readable user message.
 */
export const SUBMIT_RESPONSE_PARAMS = z.object({
  title: z.string().optional(),
  fields: z.record(z.string(), z.unknown()),
});

/**
 * The fence tags that carry a spec. `spec` is canonical, `ui-spec` the
 * documented alias. Matching is exact and case-sensitive: anything else
 * (including `Spec`) falls through to an ordinary code block.
 */
export const GENUI_FENCE_LANGUAGES = ["spec", "ui-spec"] as const;

export type GenUiFenceLanguage = (typeof GENUI_FENCE_LANGUAGES)[number];

/** Whether a fence language is a reserved GenUI carrier. */
export function isGenUiFenceLanguage(language: string): boolean {
  return (GENUI_FENCE_LANGUAGES as readonly string[]).includes(language);
}

/**
 * TBAi-owned examples for definitions upstream ships without one.
 *
 * Upstream `@json-render/shadcn` has examples for 12 of 36 definitions. The
 * catalog is TBAi's, so the missing ones are supplied here with the exact prop
 * names from each Zod schema. They complete the documented shape of each definition (upstream entries carry one too); the prompt component vocabulary comes from the schemas, not these literals. Minimal on
 * purpose: only props that make the component's shape obvious.
 */
const TBaiComponentExamples: Readonly<Record<string, Record<string, unknown>>> = {
  Separator: { orientation: "horizontal" },
  Tabs: { tabs: [{ label: "Overview", value: "overview" }], defaultValue: "overview", value: null },
  Accordion: { items: [{ title: "Details", content: "Hidden until opened" }], type: "single" },
  Collapsible: { title: "More", defaultOpen: false },
  Dialog: { title: "Confirm", description: "Are you sure?", openPath: "/dialogOpen" },
  Drawer: { title: "Filters", description: "Narrow the list", openPath: "/drawerOpen" },
  Carousel: { items: [{ title: "First", description: "First slide" }] },
  Image: { src: null, alt: "Preview", width: 320, height: 180 },
  Skeleton: { width: "100%", height: "1rem", rounded: true },
  Spinner: { size: "md", label: "Loading" },
  Tooltip: { content: "Helpful hint", text: "Hover me" },
  Popover: { trigger: "More", content: "Details" },
  Textarea: { label: "Notes", name: "notes", placeholder: "Write here…", rows: 3 },
  Select: { label: "Country", name: "country", options: ["Kenya", "India"] },
  Checkbox: { label: "Agree", name: "agree", checked: false },
  Radio: { label: "Plan", name: "plan", options: ["Free", "Pro"] },
  Switch: { label: "Notifications", name: "notify", checked: false },
  Slider: { label: "Volume", min: 0, max: 100, step: 1, value: 50 },
  Link: { label: "Docs", href: "https://example.com" },
  DropdownMenu: { label: "Actions", items: [{ label: "Copy", value: "copy" }], value: null },
  Toggle: { label: "Bold", pressed: false, variant: "outline" },
  ToggleGroup: { items: [{ label: "Left", value: "left" }], type: "single", value: null },
  ButtonGroup: { buttons: [{ label: "Save", value: "save" }], selected: null },
  Pagination: { totalPages: 5, page: 1 },
};

/**
 * Every definition, with TBAi's example where upstream has none.
 *
 * Spread rather than mutate: the package's export is shared module state.
 */
const exampleOverrides = {
  Separator: { ...shadcnComponentDefinitions.Separator, example: TBaiComponentExamples.Separator },
  Tabs: { ...shadcnComponentDefinitions.Tabs, example: TBaiComponentExamples.Tabs },
  Accordion: { ...shadcnComponentDefinitions.Accordion, example: TBaiComponentExamples.Accordion },
  Collapsible: {
    ...shadcnComponentDefinitions.Collapsible,
    example: TBaiComponentExamples.Collapsible,
  },
  Dialog: { ...shadcnComponentDefinitions.Dialog, example: TBaiComponentExamples.Dialog },
  Drawer: { ...shadcnComponentDefinitions.Drawer, example: TBaiComponentExamples.Drawer },
  Carousel: { ...shadcnComponentDefinitions.Carousel, example: TBaiComponentExamples.Carousel },
  Image: { ...shadcnComponentDefinitions.Image, example: TBaiComponentExamples.Image },
  Skeleton: { ...shadcnComponentDefinitions.Skeleton, example: TBaiComponentExamples.Skeleton },
  Spinner: { ...shadcnComponentDefinitions.Spinner, example: TBaiComponentExamples.Spinner },
  Tooltip: { ...shadcnComponentDefinitions.Tooltip, example: TBaiComponentExamples.Tooltip },
  Popover: { ...shadcnComponentDefinitions.Popover, example: TBaiComponentExamples.Popover },
  Textarea: { ...shadcnComponentDefinitions.Textarea, example: TBaiComponentExamples.Textarea },
  Select: { ...shadcnComponentDefinitions.Select, example: TBaiComponentExamples.Select },
  Checkbox: { ...shadcnComponentDefinitions.Checkbox, example: TBaiComponentExamples.Checkbox },
  Radio: { ...shadcnComponentDefinitions.Radio, example: TBaiComponentExamples.Radio },
  Switch: { ...shadcnComponentDefinitions.Switch, example: TBaiComponentExamples.Switch },
  Slider: { ...shadcnComponentDefinitions.Slider, example: TBaiComponentExamples.Slider },
  Link: { ...shadcnComponentDefinitions.Link, example: TBaiComponentExamples.Link },
  DropdownMenu: {
    ...shadcnComponentDefinitions.DropdownMenu,
    example: TBaiComponentExamples.DropdownMenu,
  },
  Toggle: { ...shadcnComponentDefinitions.Toggle, example: TBaiComponentExamples.Toggle },
  ToggleGroup: {
    ...shadcnComponentDefinitions.ToggleGroup,
    example: TBaiComponentExamples.ToggleGroup,
  },
  ButtonGroup: {
    ...shadcnComponentDefinitions.ButtonGroup,
    example: TBaiComponentExamples.ButtonGroup,
  },
  Pagination: {
    ...shadcnComponentDefinitions.Pagination,
    example: TBaiComponentExamples.Pagination,
  },
};

/**
 * TBAi-owned components beyond the standard shadcn vocabulary.
 *
 * Each is part of the same catalog (its prompts, its validation and its
 * registry), so the model sees them exactly like the standard set.
 */
/** Shared props for the four chart components (data is bounded at render). */
const CHART_PROPS = z.object({
  // Numeric strings accepted like Metric: models emit them often, and the
  // renderer coerces ("42" -> 42) and refuses non-finite results.
  data: z.array(z.object({ label: z.string(), value: z.union([z.number(), z.string()]) })),
  // A display name, or the Recharts-style array whose first `key` names the
  // value field (the renderer reads both).
  series: z
    .union([z.string(), z.array(z.object({ key: z.string(), label: z.string().nullish() }))])
    .nullish(),
  height: z.number().nullish(),
  // Recharts-style hints: the renderer reads them when a row lacks
  // label/value (declared so a model using them is not flagged unknown).
  xKey: z.string().nullish(),
  yKey: z.string().nullish(),
});

const tbaiComponentDefinitions = {
  Metric: {
    props: z.object({
      label: z.string(),
      // Models pass numbers as often as strings for a KPI: accept both and
      // let the renderer stringify. Optional keys are `.nullish()` because
      // they are routinely OMITTED, and a missing key must not warn.
      value: z.union([z.string(), z.number()]),
      delta: z.union([z.string(), z.number()]).nullish(),
      trend: z.enum(["up", "down", "neutral"]).nullish(),
      caption: z.string().nullish(),
    }),
    description:
      "A KPI tile: one label, one value, an optional delta with a trend direction, and an optional caption. Use it for dashboards and summaries instead of nesting Text and Badge.",
    example: {
      label: "Monthly active users",
      value: "12,480",
      delta: "+8.2%",
      trend: "up",
      caption: "from last month",
    },
  },
  ChoiceCard: {
    props: z.object({
      title: z.string(),
      description: z.string().nullish(),
      // Models pass either plain strings or full option objects: accept both.
      options: z.array(
        z.union([
          z.string(),
          z.object({
            label: z.string(),
            value: z.string(),
            description: z.string().nullish(),
          }),
        ]),
      ),
      multiple: z.boolean().nullish(),
      allowNote: z.boolean().nullish(),
      value: z.union([z.string(), z.array(z.string())]).nullish(),
      note: z.string().nullish(),
    }),
    description:
      "A decision card: a question with clickable options (radio-like unless `multiple`, then checkbox-like) and an optional free-form note. Bind `value`/`note` with $bindState when the answer should be collected.",
    example: {
      title: "Which environment?",
      description: "Pick one to deploy to.",
      options: [
        { label: "Staging", value: "staging" },
        { label: "Production", value: "prod" },
      ],
      multiple: false,
      allowNote: true,
      value: null,
      note: null,
    },
  },
  // One shared data schema for the four chart types (finite values are
  // re-checked at render, where the caps live). Named BarChart/LineChart/
  // AreaChart/PieChart to match what models emit from Recharts knowledge;
  // the short names remain as parser-level aliases for stored specs.
  BarChart: {
    props: CHART_PROPS,
    description:
      "A bar chart from labelled values (data: [{label, value}]). Use it to compare categories.",
    example: {
      data: [
        { label: "Mon", value: 12 },
        { label: "Tue", value: 20 },
      ],
      series: null,
      height: null,
    },
  },
  LineChart: {
    props: CHART_PROPS,
    description:
      "A line chart from labelled values (data: [{label, value}]). Use it for a trend over ordered points.",
    example: {
      data: [
        { label: "Q1", value: 3 },
        { label: "Q2", value: 7 },
      ],
      series: null,
      height: null,
    },
  },
  AreaChart: {
    props: CHART_PROPS,
    description:
      "An area chart from labelled values (data: [{label, value}]). Use it for a magnitude over time.",
    example: {
      data: [
        { label: "Jan", value: 5 },
        { label: "Feb", value: 9 },
      ],
      series: null,
      height: null,
    },
  },
  PieChart: {
    props: CHART_PROPS,
    description:
      "A pie chart from labelled values (data: [{label, value}]). Use it for parts of one whole.",
    example: {
      data: [
        { label: "A", value: 60 },
        { label: "B", value: 40 },
      ],
      series: null,
      height: null,
    },
  },
  CodeSnippet: {
    props: z.object({
      code: z.string(),
      language: z.string().nullish(),
      title: z.string().nullish(),
    }),
    description:
      "A short copyable code or command snippet with an optional title and language label and a Copy button. Use it for one command or a few lines - not for long files (the content is bounded).",
    example: {
      code: "bun run verify",
      language: "bash",
      title: "Run the gates",
    },
  },
};

/** Every definition: upstream first, TBAi examples and components after. */
const catalogComponentDefinitions = {
  ...shadcnComponentDefinitions,
  ...exampleOverrides,
  ...tbaiComponentDefinitions,
};

/** Every catalog definition, with TBAi examples where upstream has none. */
export const genUiComponentDefinitions = catalogComponentDefinitions;

// The app-owned actions. They never execute a tool: they append a normal
// user message or touch the local environment, and the ordinary assistant
// run decides what happens next.
const GENUI_ACTIONS = {
  submitResponse: {
    params: SUBMIT_RESPONSE_PARAMS,
    description:
      "Send the completed form or decisions back to the chat as ONE ordinary user message. Never executes tools or commands.",
  },
  copyToClipboard: {
    params: z.object({ text: z.string(), label: z.string().nullish() }),
    description: "Copy a short text to the clipboard. Bind it to a Button press.",
  },
  openUrl: {
    params: z.object({ url: z.string() }),
    description:
      "Open an https or mailto URL in the user's browser/mail app after the app's URL policy allows it. Bind it to a Button press - never to a watcher.",
  },
  showToast: {
    params: z.object({
      message: z.string(),
      variant: z.enum(["info", "success", "warning", "error"]).nullish(),
    }),
    description: "Show a short toast message. Bind it to a Button press.",
  },
  downloadFile: {
    params: z.object({
      filename: z.string(),
      content: z.string(),
      mimeType: z.enum(["text/csv", "application/json", "text/plain"]).nullish(),
    }),
    description:
      "Download a small generated text file (CSV, JSON or plain text). The payload is size-limited. Bind it to a Button press.",
  },
};

/**
 * The app-owned action names, so guidance can name them without a
 * hand-maintained second list.
 */
export const GENUI_ACTION_NAMES: readonly string[] = Object.keys(GENUI_ACTIONS);

/**
 * The app-owned actions' params schemas by name, derived from
 * {@link GENUI_ACTIONS} so guidance signatures cannot drift from the schemas
 * the catalog validates against.
 */
export const GENUI_ACTION_PARAMS: Readonly<Record<string, z.ZodType>> = Object.fromEntries(
  Object.entries(GENUI_ACTIONS).map(([n, a]): [string, z.ZodType] => [n, a.params]),
);

/**
 * The one catalog: every standard shadcn definition.
 */
export const genUiCatalog = defineCatalog(schema, {
  components: {
    ...catalogComponentDefinitions,
  },
  actions: GENUI_ACTIONS,
});

/**
 * Prop names of a component definition, defensively.
 *
 * A definition's `props` is a Zod object today (`.shape`), but a future TBAi
 * definition could be a scalar or a union - which has no shape. Those yield an
 * empty list instead of throwing at module import.
 *
 * @param definition A catalog definition (only `props` is read).
 * @returns The declared prop names, or an empty list.
 */
export function propNamesOf(definition: { readonly props?: unknown }): readonly string[] {
  const props = definition.props;
  if (props === null || typeof props !== "object" || !("shape" in props)) return [];
  const shape = (props as { shape?: unknown }).shape;
  if (shape === null || typeof shape !== "object") return [];
  return Object.keys(shape);
}

/** Longest rendered type for one prop in the compact guidance. */
const COMPACT_TYPE_MAX_CHARS = 40;

/**
 * Appends `suffix` to `inner`, truncating the inner text first so the total
 * never exceeds {@link COMPACT_TYPE_MAX_CHARS} and the suffix always survives.
 *
 * @param inner The rendered inner type text.
 * @param suffix One of `"?"`, `"[]"`, `"}"`.
 * @returns `inner` truncated to the remaining budget, plus `suffix`.
 */
function withSuffix(inner: string, suffix: string): string {
  return `${inner.slice(0, COMPACT_TYPE_MAX_CHARS - suffix.length)}${suffix}`;
}

/**
 * Whether `rendered` contains a top-level union separator at nesting depth
 * zero, outside any quoted literal. Both spaced (` | `, from `z.union`) and
 * compact (`|`, from enum/literal alternatives) separators count, so
 * `"a"|"b"` parenthesizes before a suffix just like `string | number` does.
 * A `|` inside a quoted value (e.g. the enum member `"a | b"`) is data, not
 * a separator, and brackets inside quotes do not affect depth.
 */
function hasTopLevelUnion(rendered: string): boolean {
  let depth = 0;
  let inQuote = false;
  for (let index = 0; index < rendered.length; index += 1) {
    const char = rendered[index];
    if (inQuote) {
      if (char === "\\") index += 1;
      else if (char === '"') inQuote = false;
      continue;
    }
    if (char === '"') inQuote = true;
    else if (char === "{" || char === "[" || char === "(") depth += 1;
    else if (char === "}" || char === "]" || char === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && char === "|") return true;
  }
  return false;
}

/**
 * Appends `suffix` to a rendered inner type, parenthesizing it first when it
 * is a top-level union so the suffix binds to the whole. When truncation is
 * needed the closing paren stays inside the budget, so the shorthand remains
 * balanced: `(string | string[])?`, never `(string | string[]?`.
 */
function withUnionSuffix(inner: string, suffix: string): string {
  if (!hasTopLevelUnion(inner)) return withSuffix(inner, suffix);
  const closing = `)${suffix}`;
  const budget = COMPACT_TYPE_MAX_CHARS - closing.length - 1;
  return `(${inner.slice(0, budget)})${suffix}`;
}

/**
 * Renders one literal value via `JSON.stringify`.
 *
 * @param value The literal value.
 * @returns Its JSON form, or `"any"` when it has none (BigInt throws).
 */
function renderLiteralValue(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "any";
  } catch {
    return "any";
  }
}

/**
 * Reads an object schema's shape, resolving a function shape if present.
 *
 * @param def The schema's `def` record.
 * @returns The shape record, or `null` when unreadable (including a throw).
 */
function objectShapeOf(def: Record<string, unknown>): Record<string, unknown> | null {
  try {
    const rawShape = def.shape;
    const shape = typeof rawShape === "function" ? (rawShape as () => unknown)() : rawShape;
    if (shape === null || typeof shape !== "object") return null;
    return shape as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Renders a Zod schema as compact shorthand for Tier-1 guidance.
 *
 * Dispatches on `def.type` (never `instanceof`: a second zod copy must not
 * break it) and is TOTAL - it never throws. An unreadable schema renders as
 * `any`, the same contract as {@link propNamesOf}. Every unhandled zod type
 * also renders as `any` (bigint, symbol, map, set, promise, function, void,
 * never, template_literal, and the rest). Depth is capped so nested shapes
 * stay short: primitives at any depth, objects/arrays only two levels down.
 * Each rendered type is at most {@link COMPACT_TYPE_MAX_CHARS} characters,
 * suffix-inclusive: the inner text is truncated first and the suffix (`?`,
 * `[]`, `}`) always survives. A top-level union inner type is parenthesized
 * before `?`/`[]`, e.g. `(string | string[])?` (objects/arrays need no
 * parens: their own delimiters bind the suffix), and a truncated parenthesized
 * union keeps its closing paren inside the budget.
 *
 * @param schema Any value; only Zod-like objects render.
 * @param depth Remaining nesting budget.
 * @returns Shorthand such as `string`, `"a"|"b"`, `[{label: string}]`, `number?`.
 */
export function compactTypeOf(schema: unknown, depth = 2): string {
  try {
    const rendered = renderCompactType(schema, depth);
    return rendered.length > COMPACT_TYPE_MAX_CHARS
      ? rendered.slice(0, COMPACT_TYPE_MAX_CHARS)
      : rendered;
  } catch {
    return "any";
  }
}

function renderCompactType(schema: unknown, depth: number): string {
  if (schema === null || typeof schema !== "object") return "any";
  const def = (schema as { def?: unknown }).def;
  if (def === null || typeof def !== "object") return "any";
  const defRecord = def as Record<string, unknown>;
  const type = typeof defRecord.type === "string" ? defRecord.type : "";
  switch (type) {
    case "string":
      return "string";
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "unknown":
    case "any":
    case "transform":
      // A bare transform exposes no output schema in zod 4.6.7 (only the
      // transform function), so its output type is unknowable here.
      return "any";
    case "literal": {
      const values = Array.isArray(defRecord.values) ? defRecord.values : [defRecord.values];
      if (values.length === 0) return "any";
      return values.map(renderLiteralValue).join("|");
    }
    case "enum": {
      const entries = defRecord.entries;
      if (entries === null || typeof entries !== "object") return "string";
      const keys = Object.keys(entries);
      return keys.length === 0 ? "string" : keys.map((key) => JSON.stringify(key)).join("|");
    }
    case "nullable":
    case "optional": {
      // Nullable and optional collapse to ONE "?": the model may OMIT the prop.
      let inner = renderCompactType(defRecord.innerType, depth);
      if (inner.endsWith("?")) inner = inner.slice(0, -1);
      return withUnionSuffix(inner, "?");
    }
    case "array": {
      if (depth <= 0) return "any[]";
      const inner = renderCompactType(defRecord.element, depth - 1);
      return withUnionSuffix(inner, "[]");
    }
    case "union": {
      const options = Array.isArray(defRecord.options) ? defRecord.options : [];
      if (options.length === 0) return "any";
      return options.map((option) => renderCompactType(option, depth)).join(" | ");
    }
    case "object": {
      if (depth <= 0) return "object";
      const shape = objectShapeOf(defRecord);
      if (shape === null) return "object";
      let fields: string[];
      try {
        fields = Object.entries(shape).map(
          ([name, field]) => `${name}: ${compactTypeOf(field, depth - 1)}`,
        );
      } catch {
        return "object";
      }
      if (fields.length === 0) return "object";
      return withSuffix(`{${fields.join(", ")}`, "}");
    }
    case "record":
      return "object";
    case "pipe": {
      // The OUTPUT type is what the renderer receives.
      const out = defRecord.out;
      return out !== undefined && out !== schema ? renderCompactType(out, depth) : "any";
    }
    case "default":
    case "prefault":
    case "catch":
      return renderCompactType(defRecord.innerType, depth);
    default:
      return "any";
  }
}

/**
 * One component's typed prop shorthand, for Tier-1 guidance.
 *
 * @param definition A catalog definition (only `props` is read).
 * @returns `name: type, ...`, or "" when the schema has no readable shape.
 */
export function compactPropsOf(definition: { readonly props?: unknown }): string {
  try {
    const props = definition.props;
    if (props === null || typeof props !== "object" || !("shape" in props)) return "";
    const shape = (props as { shape?: unknown }).shape;
    if (shape === null || typeof shape !== "object") return "";
    return Object.entries(shape as Record<string, unknown>)
      .map(([name, schema]) => `${name}: ${compactTypeOf(schema)}`)
      .join(", ");
  } catch {
    return "";
  }
}

/**
 * Each component's prop names, read from its own Zod schema.
 *
 * Zero-React and derived from the same definitions the catalog and prompt use,
 * so the parser's unknown-prop diagnostics cannot drift from the vocabulary.
 */
export const genUiComponentPropNames: Readonly<Record<string, readonly string[]>> =
  Object.fromEntries(
    // The COMBINED definitions: TBAi-owned components (Metric, later charts)
    // must reach unknown-prop diagnostics and the skill reference too.
    Object.entries(catalogComponentDefinitions).map(([name, definition]) => [
      name,
      propNamesOf(definition),
    ]),
  );
