/**
 * GenUI provisioning: the OPENCODE_CONFIG_CONTENT merge is non-destructive.
 */
import { describe, expect, it } from "bun:test";
import {
  GENUI_COMPACT_FILE,
  GENUI_SKILLS_DIR,
  mergeOpenCodeConfigContent,
} from "../../../../src/services/opencode/genuiProvisioning";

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
