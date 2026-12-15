/**
 * GenUI provisioning: the OPENCODE_CONFIG_CONTENT merge is non-destructive.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  GENUI_COMPACT_FILE,
  GENUI_SKILLS_DIR,
  mergeOpenCodeConfigContent,
  provisionGenuiGuidance,
} from "../../../../src/services/opencode/genuiProvisioning";
import {
  buildGenUiSkillReference,
  GENUI_COMPACT_INSTRUCTIONS,
} from "../../../../src/shared/genui/prompt";

describe("mergeOpenCodeConfigContent", () => {
  it("creates the managed entries when nothing exists", () => {
    const merged = mergeOpenCodeConfigContent(undefined);
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(JSON.parse(merged.value)).toEqual({
      instructions: [GENUI_COMPACT_FILE],
      skills: { paths: [GENUI_SKILLS_DIR] },
    });
  });

  it("concatenates into an existing value without duplicates", () => {
    const existing = JSON.stringify({
      instructions: ["C:/user/rules.md", GENUI_COMPACT_FILE],
      skills: { paths: ["C:/user/skills", GENUI_SKILLS_DIR] },
      theme: "dark",
    });
    const merged = mergeOpenCodeConfigContent(existing);
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(JSON.parse(merged.value)).toEqual({
      instructions: ["C:/user/rules.md", GENUI_COMPACT_FILE],
      skills: { paths: ["C:/user/skills", GENUI_SKILLS_DIR] },
      theme: "dark",
    });
  });

  it("preserves unrelated keys and tolerates a missing skills object", () => {
    const merged = mergeOpenCodeConfigContent(JSON.stringify({ model: "x/y" }));
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    const parsed = JSON.parse(merged.value) as Record<string, unknown>;
    expect(parsed.model).toBe("x/y");
    expect(parsed.instructions).toEqual([GENUI_COMPACT_FILE]);
    expect(parsed.skills).toEqual({ paths: [GENUI_SKILLS_DIR] });
  });

  it("preserves the legacy array form of skills", () => {
    const merged = mergeOpenCodeConfigContent(JSON.stringify({ skills: ["C:/user/skills"] }));
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect((JSON.parse(merged.value) as { skills: { paths: string[] } }).skills.paths).toEqual([
      "C:/user/skills",
      GENUI_SKILLS_DIR,
    ]);
  });

  it("writes the three provisioned files with generated content", () => {
    provisionGenuiGuidance();
    expect(readFileSync(GENUI_COMPACT_FILE, "utf8")).toBe(`${GENUI_COMPACT_INSTRUCTIONS}\n`);
    const skillDir = path.join(GENUI_SKILLS_DIR, "genui");
    const skill = readFileSync(path.join(skillDir, "SKILL.md"), "utf8");
    expect(skill).toContain("name: genui");
    // The reference is named by ABSOLUTE path: a relative one fails to read
    // from any workspace that is not this repo (observed live).
    expect(skill).toContain(path.join(skillDir, "references", "catalog.md"));
    expect(skill).toContain('"press": {"action":');
    expect(readFileSync(path.join(skillDir, "references", "catalog.md"), "utf8")).toBe(
      buildGenUiSkillReference(),
    );
  });

  it("refuses invalid JSON and non-object values instead of clobbering", () => {
    expect(mergeOpenCodeConfigContent("{not json")).toEqual({
      ok: false,
      reason: "invalid-json",
    });
    expect(mergeOpenCodeConfigContent("[1,2]")).toEqual({
      ok: false,
      reason: "unexpected-shape",
    });
  });
});
