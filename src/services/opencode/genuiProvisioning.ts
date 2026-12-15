/**
 * GenUI guidance provisioning for the managed OpenCode runtime.
 *
 * Owner: `src/services/opencode/` - it prepares DATA that the managed server
 * reads, it never talks to the server itself.
 *
 * The guidance lives in TBAi's own data directory (not the user's
 * `~/.config/opencode/` and not a project `.opencode/`), so EVERY workspace
 * folder gets it - including packaged-app folders with no repo checkout. It
 * reaches the server through `OPENCODE_CONFIG_CONTENT`, MERGED into any
 * pre-existing value: instructions and skills paths are concatenated without
 * duplicates, and an unparseable existing value is left untouched rather than
 * clobbered.
 *
 * Two tiers: the compact cheat sheet is always loaded; the full `genui` skill
 * (SKILL.md + the generated catalog reference) is available on demand.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../../config/data-dir";
import { buildGenUiSkillReference, GENUI_COMPACT_INSTRUCTIONS } from "../../shared/genui/prompt";
import { logger } from "../../lib/logger";

/** Root of TBAi's provisioned OpenCode guidance. */
const GENUI_PROVISION_DIR = path.join(DATA_DIR, "opencode-genui");
/** The Tier-1 compact instructions file. */
export const GENUI_COMPACT_FILE = path.join(GENUI_PROVISION_DIR, "genui-compact.md");
/** The skills root (`genui` lives under it). */
export const GENUI_SKILLS_DIR = path.join(GENUI_PROVISION_DIR, "skills");
/** The full on-demand skill. */
const GENUI_SKILL_DIR = path.join(GENUI_SKILLS_DIR, "genui");

/** The generated catalog reference, by absolute path. */
const GENUI_CATALOG_FILE = path.join(GENUI_SKILL_DIR, "references", "catalog.md");

/**
 * The on-demand skill text. Short on purpose: the prop reference
 * (`GENUI_CATALOG_FILE`) is generated from the catalog and is complete.
 *
 * The reference is named by ABSOLUTE path: a model reading "references/
 * catalog.md" tries a workspace-relative read, which fails in every folder
 * that is not this one (observed live before this fix).
 */
function genuiSkillMd(): string {
  return `---
name: genui
description: Use when a reply should contain an interactive generated interface (a form, dashboard, filters, metric cards, charts). Emits a spec fence of JSONL patches that the chat renders with json-render. Not needed for ordinary prose or plain code.
---

# GenUI

The chat renders generated interfaces from a \`spec\` (or \`ui-spec\`) Markdown
fence of RFC 6902 JSONL patch lines: \`/root\`, then \`/elements/<key>\`, then
\`/state/*\` for form defaults.

- Use only catalogued components with exact prop names.
- The complete vocabulary and generation rules are in \`${GENUI_CATALOG_FILE}\`
  - read it (by that absolute path) for anything beyond the everyday list.
- App actions go on a Button's press binding, in the documented shape:
  \`"on": {"press": {"action": "<name>", "params": { ... }}}\`.
- Keep prose outside the fence and finish the fence before the response ends.
`;
}

/**
 * Writes the compact instructions and the full `genui` skill into TBAi's data
 * directory. Idempotent: every managed start rewrites the same files, so an
 * upgrade replaces stale content.
 */
export function provisionGenuiGuidance(): void {
  mkdirSync(path.join(GENUI_SKILL_DIR, "references"), { recursive: true });
  writeFileSync(GENUI_COMPACT_FILE, `${GENUI_COMPACT_INSTRUCTIONS}\n`, "utf8");
  writeFileSync(path.join(GENUI_SKILL_DIR, "SKILL.md"), genuiSkillMd(), "utf8");
  writeFileSync(
    path.join(GENUI_SKILL_DIR, "references", "catalog.md"),
    buildGenUiSkillReference(),
    "utf8",
  );
}

/** Appends `entry` to `list` unless present. Returns a new array. */
function withEntry(list: readonly string[], entry: string): string[] {
  return list.includes(entry) ? [...list] : [...list, entry];
}

export type ConfigContentMerge =
  | { readonly ok: true; readonly value: string; readonly reason: null }
  | { readonly ok: false; readonly reason: "invalid-json" | "unexpected-shape" };

/**
 * Merges TBAi's GenUI guidance into an existing `OPENCODE_CONFIG_CONTENT`.
 *
 * Non-destructive: `instructions` and `skills.paths` are concatenated without
 * duplicates, every other key is preserved, and an unparseable or non-object
 * value is refused (the caller leaves the user's value untouched).
 *
 * @param existing The pre-existing env value, or undefined.
 * @returns The merged JSON string, or the refusal reason.
 */
export function mergeOpenCodeConfigContent(existing: string | undefined): ConfigContentMerge {
  const managed = {
    instructions: [GENUI_COMPACT_FILE],
    skills: { paths: [GENUI_SKILLS_DIR] },
  };
  if (existing === undefined || existing.trim() === "") {
    return { ok: true, value: JSON.stringify(managed), reason: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(existing);
  } catch {
    return { ok: false, reason: "invalid-json" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "unexpected-shape" };
  }
  const record = { ...(parsed as Record<string, unknown>) };
  const instructions = Array.isArray(record.instructions)
    ? record.instructions.filter((entry): entry is string => typeof entry === "string")
    : [];
  record.instructions = withEntry(instructions, GENUI_COMPACT_FILE);
  // OpenCode accepts BOTH `skills: { paths: [...] }` and the legacy
  // `skills: [...]` array. Either form's entries are preserved: an array is
  // folded into `paths`, never dropped.
  const rawSkills = record.skills;
  const skills: Record<string, unknown> =
    rawSkills !== null && typeof rawSkills === "object" && !Array.isArray(rawSkills)
      ? { ...(rawSkills as Record<string, unknown>) }
      : {};
  const existingPaths = Array.isArray(rawSkills)
    ? rawSkills
    : Array.isArray(skills.paths)
      ? skills.paths
      : [];
  const paths = existingPaths.filter((entry): entry is string => typeof entry === "string");
  skills.paths = withEntry(paths, GENUI_SKILLS_DIR);
  record.skills = skills;
  return { ok: true, value: JSON.stringify(record), reason: null };
}

/**
 * The env TBAi adds to the managed OpenCode child: GenUI files provisioned,
 * and `OPENCODE_CONFIG_CONTENT` merged (never overwritten).
 *
 * @returns The env entries to spread over the inherited environment.
 */
export function genuiProvisioningEnv(): Record<string, string> {
  try {
    provisionGenuiGuidance();
  } catch (error) {
    // Optional guidance must never take down the managed server: a read-only
    // or full DATA_DIR degrades to no Tier-1 instructions, logged not thrown.
    logger.warn("opencode", "genui.provision_failed", {
      errorType: error instanceof Error ? error.name : typeof error,
    });
    return {};
  }
  const merged = mergeOpenCodeConfigContent(process.env.OPENCODE_CONFIG_CONTENT);
  if (!merged.ok) {
    // The user's own value is kept verbatim: a broken value is theirs to fix,
    // and replacing it would silently drop their configuration.
    logger.warn("opencode", "genui.config_content_not_merged", { reason: merged.reason });
    return {};
  }
  return { OPENCODE_CONFIG_CONTENT: merged.value };
}
