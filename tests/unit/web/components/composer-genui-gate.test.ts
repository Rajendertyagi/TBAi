import { describe, expect, it } from "bun:test";
import { genUiControlsVisible } from "@web/components/composerGenUiGate.ts";

/** Truth table for the Code-mode gating of the GenUI guidance controls. */
describe("genUiControlsVisible", () => {
  it("shows the controls only outside code mode", () => {
    expect(genUiControlsVisible(false, false)).toBe(true);
    expect(genUiControlsVisible(true, false)).toBe(false);
    expect(genUiControlsVisible(false, true)).toBe(false);
    expect(genUiControlsVisible(true, true)).toBe(false);
  });
});
