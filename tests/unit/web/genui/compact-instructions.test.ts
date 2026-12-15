/**
 * Tier-1 compact GenUI guidance: small enough to ship every turn, and every
 * name it mentions must exist in the catalog (it is generated from it).
 */
import { describe, expect, it } from "bun:test";
import {
  GENUI_ACTION_NAMES,
  genUiComponentDefinitions,
} from "../../../../src/shared/genui/catalog";
import { GENUI_COMPACT_INSTRUCTIONS } from "../../../../src/shared/genui/prompt";

describe("GENUI_COMPACT_INSTRUCTIONS", () => {
  it("stays within the Tier-1 budget", () => {
    expect(GENUI_COMPACT_INSTRUCTIONS.length).toBeLessThanOrEqual(2000);
  });

  it("mentions only catalogued component names", () => {
    const catalogued = new Set(Object.keys(genUiComponentDefinitions));
    const mentioned = [...GENUI_COMPACT_INSTRUCTIONS.matchAll(/^- ([A-Za-z]+)/gm)].map(
      (match) => match[1] ?? "",
    );
    expect(mentioned.length).toBeGreaterThan(0);
    for (const name of mentioned) expect(catalogued.has(name)).toBe(true);
  });

  it("mentions only real action names", () => {
    for (const action of [
      "submitResponse",
      "copyToClipboard",
      "openUrl",
      "showToast",
      "downloadFile",
    ]) {
      expect(GENUI_ACTION_NAMES).toContain(action);
      expect(GENUI_COMPACT_INSTRUCTIONS).toContain(action);
    }
  });

  it("names the fence language and points at the full reference", () => {
    expect(GENUI_COMPACT_INSTRUCTIONS).toContain("```spec");
    expect(GENUI_COMPACT_INSTRUCTIONS).toContain("references/catalog.md");
  });
});
