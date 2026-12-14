import { describe, expect, it } from "bun:test";
import path from "node:path";
import { genUiControlsVisible } from "@web/components/composerGenUiGate.ts";
import { REPO_ROOT } from "../../../helpers/repo-root";

/** Truth table for the Code-mode gating of the GenUI guidance controls. */
describe("genUiControlsVisible", () => {
  it("shows the controls only outside code mode", () => {
    expect(genUiControlsVisible(false, false)).toBe(true);
    expect(genUiControlsVisible(true, false)).toBe(false);
    expect(genUiControlsVisible(false, true)).toBe(false);
    expect(genUiControlsVisible(true, true)).toBe(false);
  });

  it("is the only gate at both composer render sites", async () => {
    const source = await Bun.file(path.join(REPO_ROOT, "web/src/components/Composer.tsx")).text();
    // Two call sites: the chip conditional and the dropdown's showGenUi prop.
    expect(source.split("genUiControlsVisible(").length - 1).toBe(2);
    // No raw duplicate of the condition left inline.
    expect(source).not.toContain("!isCodeSurface && !showOpenCodeDraft");
  });
});
