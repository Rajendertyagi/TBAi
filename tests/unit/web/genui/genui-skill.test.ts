/**
 * The OpenCode GenUI skill is generated guidance's on-demand delivery.
 *
 * It must not become a second hand-maintained catalog: it claims only the
 * reserved fence tags and points at the catalog/prompt modules.
 */
import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { GENUI_FENCE_LANGUAGES } from "@backend/shared/genui/catalog.ts";
import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";
import { REPO_ROOT } from "../../../helpers/repo-root";

const SKILL_PATH = path.join(REPO_ROOT, ".opencode", "skills", "genui", "SKILL.md");

describe("GenUI OpenCode skill", () => {
  const source = fs.readFileSync(SKILL_PATH, "utf8");

  it("has skill frontmatter", () => {
    expect(source.startsWith("---\nname: genui")).toBe(true);
    expect(source).toContain("description:");
  });

  it("claims exactly the reserved fence tags", () => {
    for (const language of GENUI_FENCE_LANGUAGES) expect(source).toContain(`\`${language}\``);
    // Ordinary JSON fences must stay code.
    expect(source).toContain("`json`");
  });

  it("points at the catalog and prompt instead of duplicating them", () => {
    expect(source).toContain("src/shared/genui/catalog.ts");
    expect(source).toContain("src/shared/genui/prompt.ts");
    expect(source).toContain("GENUI_INSTRUCTIONS");
  });

  it("carries no second hand-maintained component list", () => {
    // The catalog is the source of truth; a name enumerated here would be a
    // second list that can drift.
    for (const name of Object.keys(shadcnComponentDefinitions)) {
      expect(source).not.toContain(`\`${name}\``);
    }
  });
});
