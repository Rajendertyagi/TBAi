/**
 * Viewport presets for the Artifact preview: a preset names a target width,
 * and the pane may be narrower than it.
 *
 * The honest scale note is the whole point of this module: claiming a
 * "Desktop" preview while silently squeezing it to a third of its width would
 * be a lie about what the reader is looking at. `describeArtifactViewport`
 * returns the width the content may occupy and a note that states the actual
 * scale whenever the pane cannot hold the preset.
 */

import { rightPanelConfig } from "../config";
import type { ArtifactViewportPreset } from "../state/rightPanelStore";

/**
 * Rendered width (px) of each preset, or null for `fit` (the pane's width).
 * Desktop/tablet/phone match the plan's device sizes.
 */
export const ARTIFACT_VIEWPORT_WIDTHS: Readonly<Record<ArtifactViewportPreset, number | null>> = {
  fit: null,
  desktop: 1280,
  tablet: 768,
  phone: 390,
};

/** User-facing label per preset (the same labels the toggle renders). */
export const ARTIFACT_VIEWPORT_LABELS: Readonly<Record<ArtifactViewportPreset, string>> = {
  fit: rightPanelConfig.copy.artifactViewportFit,
  desktop: rightPanelConfig.copy.artifactViewportDesktop,
  tablet: rightPanelConfig.copy.artifactViewportTablet,
  phone: rightPanelConfig.copy.artifactViewportPhone,
};

/** How one preset fits a measured pane. */
export interface ArtifactViewportFit {
  /** Max width the preview may occupy; null means the pane's full width. */
  maxWidth: number | null;
  /** Fraction of the preset actually visible (1 = full size, or no preset). */
  scale: number;
  /** Whether a pane width was measured (false renders no scale claim). */
  measured: boolean;
  /** The honest note: what is shown, and why it is scaled when it is. */
  note: string;
}

/**
 * Fit one preset into a measured pane width.
 *
 * `paneWidth <= 0` means "not measured yet" (hidden pane, test DOM): the
 * preset width is still reported but no scale claim is made.
 */
export function describeArtifactViewport(
  preset: ArtifactViewportPreset,
  paneWidth: number,
): ArtifactViewportFit {
  const presetWidth = ARTIFACT_VIEWPORT_WIDTHS[preset];
  const label = ARTIFACT_VIEWPORT_LABELS[preset];
  if (presetWidth === null) {
    return {
      maxWidth: null,
      scale: 1,
      measured: paneWidth > 0,
      note: rightPanelConfig.copy.artifactFitNote,
    };
  }
  if (paneWidth <= 0) {
    return {
      maxWidth: presetWidth,
      scale: 1,
      measured: false,
      note: rightPanelConfig.copy.artifactPresetWidth(label, presetWidth),
    };
  }
  const scale = Math.min(1, paneWidth / presetWidth);
  return {
    maxWidth: presetWidth,
    scale,
    measured: true,
    note:
      scale >= 1
        ? rightPanelConfig.copy.artifactPresetFull(label, presetWidth)
        : rightPanelConfig.copy.artifactScaleNote(
            Math.round(scale * 100),
            label,
            presetWidth,
            Math.round(paneWidth),
          ),
  };
}
