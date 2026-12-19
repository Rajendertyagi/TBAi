/**
 * Viewport preset fitting (P4a-2): the preset is a target width and the note
 * must state the actual scale whenever the pane is narrower. Pure math, no
 * DOM - the surface measures the pane and calls this.
 */
import { describe, expect, it } from "bun:test";
import {
  ARTIFACT_VIEWPORT_WIDTHS,
  describeArtifactViewport,
} from "@web/features/right-panel/artifact/viewport";
import { rightPanelConfig } from "@web/features/right-panel/config";

describe("describeArtifactViewport", () => {
  it("pins the preset widths: fit is the pane, desktop/tablet/phone are device sizes", () => {
    expect(ARTIFACT_VIEWPORT_WIDTHS).toEqual({
      fit: null,
      desktop: 1280,
      tablet: 768,
      phone: 390,
    });
  });

  it("fit uses the pane's full width with no max width", () => {
    const fit = describeArtifactViewport("fit", 600);
    expect(fit.maxWidth).toBeNull();
    expect(fit.scale).toBe(1);
    expect(fit.note).toBe(rightPanelConfig.copy.artifactFitNote);
  });

  it("makes no scale claim before the pane is measured", () => {
    const fit = describeArtifactViewport("desktop", 0);
    expect(fit.maxWidth).toBe(1280);
    expect(fit.scale).toBe(1);
    expect(fit.measured).toBe(false);
    expect(fit.note).toBe(rightPanelConfig.copy.artifactPresetWidth("Desktop", 1280));
  });

  it("reports full size when the pane holds the preset", () => {
    const fit = describeArtifactViewport("tablet", 1024);
    expect(fit.maxWidth).toBe(768);
    expect(fit.scale).toBe(1);
    expect(fit.measured).toBe(true);
    expect(fit.note).toBe(rightPanelConfig.copy.artifactPresetFull("Tablet", 768));
  });

  it("reports the honest percentage when the pane is narrower", () => {
    const half = describeArtifactViewport("desktop", 640);
    expect(half.scale).toBe(0.5);
    expect(half.note).toBe(rightPanelConfig.copy.artifactScaleNote(50, "Desktop", 1280, 640));

    const phone = describeArtifactViewport("phone", 300);
    expect(phone.scale).toBeCloseTo(300 / 390, 5);
    expect(phone.note).toBe(rightPanelConfig.copy.artifactScaleNote(77, "Phone", 390, 300));
  });
});
