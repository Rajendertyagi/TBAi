/**
 * The GenUI generation prompt (zero React), generated from the catalog.
 *
 * One source of truth: the guidance is `catalog.prompt()` over the shared
 * catalog, never a hand-maintained component list, so it cannot drift from
 * what the registry can render. Delivered on demand only (OpenCode skill /
 * Direct toggle) - never appended to every turn.
 */

import { GENUI_FENCE_LANGUAGES, genUiCatalog } from "./catalog";

/** The rules TBAi adds on top of the catalog's own component descriptions. */
export const GENUI_CUSTOM_RULES: readonly string[] = [
  "Use the available catalog components; do not invent component names.",
  "Use a UI block when it materially improves the answer; otherwise answer with prose only.",
  "Keep explanatory prose outside the spec fence.",
  `For a UI block, stream valid JSONL patches inside one ${"```"}${GENUI_FENCE_LANGUAGES[0]} fence.`,
  "Prefer readable cards, tables, metrics and concise forms.",
  "Keep layouts responsive and avoid excessive nesting.",
  "Do not repeat the same information in both prose and the generated UI unless useful.",
];

/**
 * The full guidance string for a GenUI-enabled turn.
 *
 * `mode: "inline"` is the supported mode (`mode: "chat"` is deprecated);
 * the fence requirement comes from the custom rules above.
 */
export const GENUI_INSTRUCTIONS: string = genUiCatalog.prompt({
  mode: "inline",
  customRules: [...GENUI_CUSTOM_RULES],
});
