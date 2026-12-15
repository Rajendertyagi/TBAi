/**
 * Tier-1 compact GenUI guidance: small enough to ship every turn, and every
 * name it mentions must exist in the catalog (it is generated from it).
 */
import { describe, expect, it } from "bun:test";
import {
  GENUI_ACTION_NAMES,
  genUiComponentDefinitions,
} from "../../../../src/shared/genui/catalog";
import {
  COMPACT_COMPONENT_NAMES,
  GENUI_COMPACT_INSTRUCTIONS,
} from "../../../../src/shared/genui/prompt";

describe("GENUI_COMPACT_INSTRUCTIONS", () => {
  it("stays within the Tier-1 budget", () => {
    expect(GENUI_COMPACT_INSTRUCTIONS.length).toBeLessThanOrEqual(2000);
  });

  it("names only real catalog components, including the rare ones it points at", () => {
    const catalogued = new Set(Object.keys(genUiComponentDefinitions));
    // The invariant the length cap cannot catch: a renamed/removed component
    // must fail here instead of silently shrinking Tier 1.
    for (const name of COMPACT_COMPONENT_NAMES) expect(catalogued.has(name)).toBe(true);
    for (const name of ["Tabs", "Dialog", "Drawer", "Slider"]) {
      expect(catalogued.has(name)).toBe(true);
      expect(GENUI_COMPACT_INSTRUCTIONS).toContain(name);
    }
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
    // Mode-neutral on purpose: the same text serves OpenCode (skill) and
    // Direct (toggle), so it must not name an OpenCode-only path.
    expect(GENUI_COMPACT_INSTRUCTIONS).toContain("full GenUI reference");
    expect(GENUI_COMPACT_INSTRUCTIONS).not.toContain("references/catalog.md");
  });
});
