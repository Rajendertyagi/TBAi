import { describe, expect, it } from "bun:test";
import { composeLayerAInstructions } from "@/context/index.ts";
import { GENUI_INSTRUCTIONS } from "../../../src/shared/genui/prompt";

/**
 * The on-demand GenUI guidance seam.
 *
 * Layer A is the only instructions literal in the Direct path; the GenUI
 * guidance is appended to it only when the request opted in.
 */
describe("composeLayerAInstructions", () => {
  it("is exactly the system prompt when GenUI is off", () => {
    expect(composeLayerAInstructions("You are TBAi.", false)).toBe("You are TBAi.");
    expect(composeLayerAInstructions("You are TBAi.", undefined)).toBe("You are TBAi.");
  });

  it("appends the catalog guidance when GenUI is on", () => {
    const composed = composeLayerAInstructions("You are TBAi.", true) ?? "";
    expect(composed.startsWith("You are TBAi.\n\n")).toBe(true);
    expect(composed).toContain(GENUI_INSTRUCTIONS);
  });

  it("supplies the guidance alone when there is no system prompt", () => {
    expect(composeLayerAInstructions(undefined, true)).toBe(GENUI_INSTRUCTIONS);
    expect(composeLayerAInstructions(undefined, false)).toBeUndefined();
  });
});
