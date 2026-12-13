"use client";

/**
 * Language renderers handed to Streamdown's native plugin config.
 *
 * Owner: `web/src/components/assistant-ui/elements/`. This is the SINGLE
 * registry for every custom fence language (the pattern OpenChamber uses for
 * its `markdownComponents` list): a native renderer is selected by language
 * inside Streamdown's code component, before its own highlighting.
 *
 * Two other readers depend on it:
 *
 * - `markdown-text.tsx` passes it as `plugins.renderers`;
 * - `streamdownCode.tsx` asks whether a language is renderer-owned, because a
 *   renderer applies its own budgeting and must receive the whole fence.
 *
 * `diff` owns the CodeDiff stack, `mermaid` the TBAi renderer (native Mermaid
 * failed the parity gate - `docs/2026-12-13-mermaid-parity-evaluation.md`);
 * `ui-spec` will join here once its renderer exists. Stable module array:
 * `plugins` is reference-compared by the root memo.
 */

import type { PluginConfig } from "streamdown";
import { DiffRenderer } from "@/components/assistant-ui/elements/streamdownDiff";
import { StreamdownGenUIRenderer } from "@/components/assistant-ui/elements/streamdownGenUI";
import { StreamdownMermaidRenderer } from "@/components/assistant-ui/elements/streamdownMermaid";

export const STREAMDOWN_RENDERERS: NonNullable<PluginConfig["renderers"]> = [
  { language: "diff", component: DiffRenderer },
  { language: "mermaid", component: StreamdownMermaidRenderer },
  // The GenUI carrier: `spec` canonical, `ui-spec` alias. The component is a
  // lazy wrapper, so this registration costs the startup chunk nothing.
  { language: ["spec", "ui-spec"], component: StreamdownGenUIRenderer },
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
