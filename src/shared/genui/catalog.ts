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
 * The one catalog: every standard shadcn definition.
 *
 * TBAi-owned components and the `submitResponse` action join in later phases;
 * declaring an action now would ship a dead catalog entry.
 */
export const genUiCatalog = defineCatalog(schema, {
  components: {
    ...shadcnComponentDefinitions,
  },
  // No TBAi action until the form-to-chat phase owns a real one.
  actions: {},
});

/**
 * Each component's prop names, read from its own Zod schema.
 *
 * Zero-React and derived from the same definitions the catalog and prompt use,
 * so the parser's unknown-prop diagnostics cannot drift from the vocabulary.
 */
export const genUiComponentPropNames: Readonly<Record<string, readonly string[]>> =
  Object.fromEntries(
    Object.entries(shadcnComponentDefinitions).map(([name, definition]) => [
      name,
      Object.keys(definition.props.shape),
    ]),
  );
