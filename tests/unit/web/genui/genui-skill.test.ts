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
import { buildGenUiSkillReference } from "@backend/shared/genui/prompt.ts";
import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";
import { REPO_ROOT } from "../../../helpers/repo-root";

const SKILL_PATH = path.join(REPO_ROOT, ".opencode", "skills", "genui", "SKILL.md");
const REFERENCE_PATH = path.join(
  REPO_ROOT,
  ".opencode",
  "skills",
  "genui",
  "references",
  "catalog.md",
);

/**
 * Line endings are a checkout artifact, not content.
 *
 * With `core.autocrlf=true` (the Windows default) these files are checked out
 * with CRLF, while the generated reference is always LF. Comparing raw text
 * would fail on a fresh Windows checkout for a file nobody changed.
 */
const normalizeLineEndings = (text: string): string => text.replace(/\r\n/g, "\n");

const readMarkdown = (file: string): string => normalizeLineEndings(fs.readFileSync(file, "utf8"));

/** The frontmatter claim, factored out so a CRLF checkout is fed through it too. */
function expectSkillFrontmatter(source: string): void {
  expect(source.startsWith("---\nname: genui")).toBe(true);
  expect(source).toContain("description:");
}

/** The generated-reference claim, factored out so a CRLF checkout is fed through it too. */
function expectReferenceMatches(reference: string, generated: string): void {
  expect(reference).toBe(generated);
}

describe("GenUI OpenCode skill", () => {
  const source = readMarkdown(SKILL_PATH);

  it("has skill frontmatter", () => {
    expectSkillFrontmatter(source);
  });

  it("claims exactly the reserved fence tags", () => {
    for (const language of GENUI_FENCE_LANGUAGES) expect(source).toContain(`\`${language}\``);
    // Ordinary JSON fences must stay code.
    expect(source).toContain("`json`");
  });

  it("bundles a self-contained reference that matches the catalog", () => {
    // The skill must work in ANY workspace: no repo source paths, a bundled
    // generated reference instead.
    expect(source).toContain("references/catalog.md");
    expect(source).not.toContain("src/shared/genui/catalog.ts");
    expect(source).not.toContain("src/shared/genui/prompt.ts");
    expectReferenceMatches(readMarkdown(REFERENCE_PATH), buildGenUiSkillReference());
  });

  it("carries no second hand-maintained component list", () => {
    // The catalog is the source of truth; a name enumerated here would be a
    // second list that can drift.
    for (const name of Object.keys(shadcnComponentDefinitions)) {
      expect(source).not.toContain(`\`${name}\``);
    }
  });

  it("accepts a CRLF checkout but still rejects a content mismatch", () => {
    const asCrlf = (text: string): string => normalizeLineEndings(text).replace(/\n/g, "\r\n");
    // Same bytes apart from line endings: every claim still holds.
    expectSkillFrontmatter(normalizeLineEndings(asCrlf(source)));
    expectReferenceMatches(
      normalizeLineEndings(asCrlf(fs.readFileSync(REFERENCE_PATH, "utf8"))),
      buildGenUiSkillReference(),
    );
    // Normalization is what makes that pass: raw CRLF is rejected.
    expect(() => expectSkillFrontmatter(asCrlf(source))).toThrow();
    // And a genuine content difference is still a failure after normalization.
    expect(() =>
      expectReferenceMatches(
        `${normalizeLineEndings(asCrlf(buildGenUiSkillReference()))}drift`,
        buildGenUiSkillReference(),
      ),
    ).toThrow();
  });
});
