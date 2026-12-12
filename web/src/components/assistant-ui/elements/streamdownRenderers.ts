"use client";

/**
 * Language renderers handed to Streamdown's native plugin config.
 *
 * Owner: `web/src/components/assistant-ui/elements/`. Two readers need the
 * same registry for different reasons:
 *
 * - `markdown-text.tsx` passes it as `plugins.renderers`;
 * - `streamdownCode.tsx` asks whether a language is renderer-owned, because a
 *   renderer applies its own budgeting and must receive the whole fence.
 *
 * `diff` owns the CodeDiff stack; `ui-spec` will join here once its renderer
 * exists. Stable module array: `plugins` is reference-compared by the root
 * memo.
 */

import type { PluginConfig } from "streamdown";
import { DiffRenderer } from "@/components/assistant-ui/elements/streamdownDiff";

export const STREAMDOWN_RENDERERS: NonNullable<PluginConfig["renderers"]> = [
  { language: "diff", component: DiffRenderer },
];

/**
 * Whether a language is handled by a native renderer.
 *
 * Streamdown's code component consults `plugins.renderers` before its own
 * highlighting, so the dispatcher must not pre-bound text for these: the
 * renderer's own budget (the diff preview's) would otherwise apply twice.
 */
export function hasStreamdownRenderer(language: string): boolean {
  return STREAMDOWN_RENDERERS.some((entry) =>
    Array.isArray(entry.language) ? entry.language.includes(language) : entry.language === language,
  );
}
