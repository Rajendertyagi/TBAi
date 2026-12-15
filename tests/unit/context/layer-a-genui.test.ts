import { describe, expect, it } from "bun:test";
import { composeLayerAInstructions } from "@/context/index.ts";
import { GENUI_COMPACT_INSTRUCTIONS, GENUI_INSTRUCTIONS } from "../../../src/shared/genui/prompt";

/**
 * The two-tier GenUI guidance seam.
 *
 * Layer A is the only instructions literal in the Direct path: the compact
 * cheat sheet is always included, and the "Full GenUI catalog" toggle swaps
 * in the complete guidance instead (never both).
 */
describe("composeLayerAInstructions", () => {
  it("always includes the compact guidance, toggle or not", () => {
    expect(composeLayerAInstructions("You are TBAi.", false)).toBe(
      `You are TBAi.\n\n${GENUI_COMPACT_INSTRUCTIONS}`,
    );
    expect(composeLayerAInstructions("You are TBAi.", undefined)).toBe(
      `You are TBAi.\n\n${GENUI_COMPACT_INSTRUCTIONS}`,
    );
  });

  it("swaps in the full catalog guidance when the toggle is on", () => {
    const composed = composeLayerAInstructions("You are TBAi.", true) ?? "";
    expect(composed.startsWith("You are TBAi.\n\n")).toBe(true);
    expect(composed).toContain(GENUI_INSTRUCTIONS);
    // Never both: the compact text is not appended beside the full prompt.
    expect(composed).not.toContain(GENUI_COMPACT_INSTRUCTIONS);
  });

  it("supplies the guidance alone when there is no system prompt", () => {
    expect(composeLayerAInstructions(undefined, true)).toBe(GENUI_INSTRUCTIONS);
    expect(composeLayerAInstructions(undefined, false)).toBe(GENUI_COMPACT_INSTRUCTIONS);
  });
});
