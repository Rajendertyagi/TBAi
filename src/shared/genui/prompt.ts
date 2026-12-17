/**
 * The GenUI generation prompt (zero React), generated from the catalog.
 *
 * One source of truth: the guidance is `catalog.prompt()` over the shared
 * catalog, never a hand-maintained component list, so it cannot drift from
 * what the registry can render. Two tiers: the compact cheat sheet rides on
 * every GenUI-capable turn, the full prompt is on demand (OpenCode skill /
 * Direct "Full GenUI catalog" toggle).
 */

import { standardDirectives } from "@json-render/directives";
import {
  compactPropsOf,
  GENUI_ACTION_NAMES,
  GENUI_ACTION_PARAMS,
  GENUI_FENCE_LANGUAGES,
  genUiCatalog,
  genUiComponentDefinitions,
  genUiComponentPropNames,
} from "./catalog";

/** The rules TBAi adds on top of the catalog's own component descriptions. */
export const GENUI_CUSTOM_RULES: readonly string[] = [
  "Use the available catalog components; do not invent component names.",
  "For charts, use BarChart, LineChart, AreaChart, or PieChart with data: [{label, value}] — never invent Chart or Rechart.",
  "Gantt diagrams: task names must not contain ':', omit '%' progress fields, and 'after' takes a single task id.",
  "Use a UI block when it materially improves the answer; otherwise answer with prose only.",
  "Keep explanatory prose outside the spec fence.",
  `For a UI block, stream valid JSONL patches inside one ${"```"}${GENUI_FENCE_LANGUAGES[0]} fence.`,
  "Prefer readable cards, tables, metrics and concise forms.",
  "Keep layouts responsive and avoid excessive nesting.",
  "Do not repeat the same information in both prose and the generated UI unless useful.",
  "Prefer structured props (gap, align, variant) over invented className utilities.",
];

/**
 * The four chart components share one props schema, so Tier 1 renders them
 * as ONE merged line. The merge is a rendering detail only:
 * {@link COMPACT_COMPONENT_NAMES} still contains all four names. This is the
 * single definition of the chart names; {@link COMPACT_COMPONENT_NAMES}
 * spreads it instead of repeating the literals.
 */
const CHART_COMPONENT_NAMES: readonly string[] = ["BarChart", "LineChart", "AreaChart", "PieChart"];

/**
 * The everyday components Tier 1 covers. Everything else is "read the full
 * skill" - the catalog reference remains the complete vocabulary.
 */
export const COMPACT_COMPONENT_NAMES: readonly string[] = [
  "Card",
  "Stack",
  "Grid",
  "Heading",
  "Text",
  "Table",
  "Badge",
  "Metric",
  "ChoiceCard",
  "CodeSnippet",
  ...CHART_COMPONENT_NAMES,
  "Button",
];

/** First sentence of a catalog description, cut to a budget. */
function shortDescription(description: unknown, maxChars: number): string {
  if (typeof description !== "string") return "";
  const firstSentence = description.split(/(?<=\.)\s/)[0] ?? description;
  return firstSentence.length > maxChars
    ? `${firstSentence.slice(0, maxChars - 1)}…`
    : firstSentence;
}

/**
 * Builds one `- Name (prop: type, ...): description` line per component, read
 * from the SAME catalog definitions the full prompt and the renderer use, so
 * the compact guidance cannot drift from the vocabulary. The four charts
 * share one props schema and render as ONE merged line.
 */
function compactComponentLines(names: readonly string[], descriptionChars: number): string[] {
  const definitions: Record<string, unknown> = genUiComponentDefinitions;
  const lines: string[] = [];
  for (const name of names) {
    if (CHART_COMPONENT_NAMES.includes(name)) {
      if (name !== CHART_COMPONENT_NAMES[0]) continue;
      const sharedProps = compactPropsOf(genUiComponentDefinitions.BarChart);
      lines.push(
        `- ${CHART_COMPONENT_NAMES.join(", ")}${sharedProps === "" ? "" : ` (${sharedProps})`}: Charts from labelled values (data: [{label, value}]).`,
      );
      continue;
    }
    const definition = definitions[name] as
      | { readonly props?: unknown; readonly description?: unknown }
      | undefined;
    if (definition === undefined) continue;
    const props = compactPropsOf(definition);
    const description = shortDescription(
      "description" in definition ? definition.description : "",
      descriptionChars,
    );
    lines.push(
      `- ${name}${props === "" ? "" : ` (${props})`}${description === "" ? "" : `: ${description}`}`,
    );
  }
  return lines;
}

/** Longest rendered description for one component in the compact guidance. */
export const COMPACT_DESCRIPTION_MAX_CHARS = 40;

/** Structural view of a Zod field schema for signature rendering. */
interface ActionFieldSchema {
  readonly def?: { readonly type?: unknown };
  isOptional?: () => unknown;
  isNullable?: () => unknown;
}

/**
 * Whether an action param may be omitted: its schema accepts `undefined`
 * (optional) or `null` (nullable). Bare `any`/`unknown` fields report both,
 * so they are excluded explicitly - they are never marked optional.
 */
function isOptionalActionField(field: unknown): boolean {
  if (field === null || typeof field !== "object") return false;
  const schema = field as ActionFieldSchema;
  if (schema.def?.type === "any" || schema.def?.type === "unknown") return false;
  return schema.isOptional?.() === true || schema.isNullable?.() === true;
}

/**
 * The shape of an action params schema, or `null` when it has none.
 * Dispatches on the schema's own shape like the catalog renderers (never
 * `instanceof`, so a second zod copy cannot break it).
 */
function actionParamsShape(params: unknown): Record<string, unknown> | null {
  if (params === null || typeof params !== "object") return null;
  const shape = (params as { readonly shape?: unknown }).shape;
  if (shape === null || typeof shape !== "object") return null;
  return shape as Record<string, unknown>;
}

/**
 * Typed signature of one app action for Tier-1 guidance, e.g.
 * `showToast(message, variant?)`: the params schema's top-level names in
 * declared order, each suffixed `?` when the field is optional or nullable.
 * An unknown action name (or a params schema with no shape) renders as the
 * bare name.
 *
 * @param name An app action name, e.g. `showToast`.
 * @returns The signature, or the bare name when the action is unknown.
 */
export function actionSignature(name: string): string {
  const params = GENUI_ACTION_PARAMS[name];
  if (params === undefined) return name;
  const shape = actionParamsShape(params);
  if (shape === null) return name;
  const fields = Object.entries(shape).map(
    ([fieldName, field]) => `${fieldName}${isOptionalActionField(field) ? "?" : ""}`,
  );
  return `${name}(${fields.join(", ")})`;
}

/**
 * Tier-1 guidance: a 2,584-char (~2.58 KB) cheat sheet delivered on every GenUI-capable
 * turn, so natural prompts work without loading the full catalog. Tier 2 is
 * {@link GENUI_INSTRUCTIONS}, read on demand for rare components.
 *
 * Built from the catalog definitions and the fence languages - the only
 * hand-written text is the framing sentences.
 */
export const GENUI_COMPACT_INSTRUCTIONS: string = [
  `GenUI: when a UI block materially improves the answer, end with ONE ${"```"}${GENUI_FENCE_LANGUAGES[0]} fence of JSONL patches (tag it ${GENUI_FENCE_LANGUAGES[0]}, not json); otherwise answer in prose only.`,
  'Fence: {"op":"add","path":"/root","value":"main"}, then /elements/<key> ({"type","props","children"}), then /state for defaults.',
  "Components (props):",
  ...compactComponentLines(COMPACT_COMPONENT_NAMES, COMPACT_DESCRIPTION_MAX_CHARS),
  `Actions (bind to Button.on.press only): ${GENUI_ACTION_NAMES.map(actionSignature).join(", ")} - e.g. "on": {"press": {"action": "showToast", "params": {"message": "hi"}}}.`,
  'Bindings: {"$bindState": "/path"} on inputs, {"$state": "/path"} to read; directives are prop expressions, e.g. {"$format": "currency", "value": {"$state": "/total"}}.',
  "Gantt diagrams: task names must not contain ':', omit '%' progress fields, and 'after' takes a single task id.",
  "Never invent component names. For anything beyond this list (Tabs, Dialog, Drawer, Slider, ...), use the full GenUI reference (OpenCode skill or Direct Full catalog).",
].join("\n");

/**
 * The full guidance string for a GenUI-enabled turn.
 *
 * `mode: "inline"` is the supported mode (`mode: "chat"` is deprecated);
 * the fence requirement comes from the custom rules above.
 */
export const GENUI_INSTRUCTIONS: string = genUiCatalog.prompt({
  mode: "inline",
  customRules: [...GENUI_CUSTOM_RULES],
  // The SAME directive array the runtime registers: the model is taught
  // exactly what it can use ($math, $format, $count, ...).
  directives: standardDirectives,
});

/**
 * The self-contained GenUI reference bundled with the OpenCode skill.
 *
 * It must stand alone in ANY workspace (the skill cannot read this repo), so it
 * inlines the generated guidance and the component prop names instead of
 * pointing at source files. A staleness test compares the checked-in file with
 * this function's output.
 *
 * @returns The Markdown reference.
 */
export function buildGenUiSkillReference(): string {
  return [
    "<!-- Generated by src/shared/genui/prompt.ts (buildGenUiSkillReference). Do not edit by hand. -->",
    "",
    "# GenUI catalog reference",
    "",
    GENUI_INSTRUCTIONS,
    "",
    "## Component prop names",
    "",
    ...Object.entries(genUiComponentPropNames).map(
      ([name, props]) => `- ${name}: ${props.join(", ")}`,
    ),
    "",
  ].join("\n");
}
