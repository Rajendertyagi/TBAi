/**
 * Fit-to-panel viewport math for the live Browser.
 *
 * The page viewport is a backend property of the managed session, so the UI
 * computes a desired size and posts it to `/api/workbench/browser/viewport`.
 * Fit means "as large as the panel area allows", clamped to the streamed-frame
 * bounds - never a fixed default that would snap back to 1280x720.
 *
 * The bounds are the frontend mirror of the backend's `clampBrowserViewport`
 * (`src/services/browser/tabs.ts`), which clamps again authoritatively; the
 * mirror only lets the UI label a size before the round-trip.
 */

/** One page viewport in CSS pixels. */
export interface BrowserViewportSize {
  width: number;
  height: number;
}

/**
 * Viewport bounds, mirrored from the backend: the maxima are the streamed
 * frame ceilings, the minima keep the page usable.
 */
export const BROWSER_VIEWPORT_BOUNDS = {
  minWidth: 320,
  minHeight: 240,
  maxWidth: 1440,
  maxHeight: 900,
} as const;

/** Clamp a requested size into the streamed-frame bounds (integers). */
export function clampViewport(width: number, height: number): BrowserViewportSize {
  const bounds = BROWSER_VIEWPORT_BOUNDS;
  const clamp = (value: number, min: number, max: number) =>
    Math.min(max, Math.max(min, Math.round(Number.isFinite(value) ? value : min)));
  return {
    width: clamp(width, bounds.minWidth, bounds.maxWidth),
    height: clamp(height, bounds.minHeight, bounds.maxHeight),
  };
}

/** The panel area's own size, clamped: Fit follows the panel, whatever it is. */
export function fitViewport(host: { width: number; height: number }): BrowserViewportSize {
  return clampViewport(host.width, host.height);
}

/** Quick viewport presets offered by the device bar. */
export type ViewportPresetId = "fit" | "desktop" | "tablet" | "mobile";

/** One preset: Fit has no fixed size, the others are named device sizes. */
export interface ViewportPreset {
  id: ViewportPresetId;
  label: string;
  width?: number;
  height?: number;
}

export const VIEWPORT_PRESETS: readonly ViewportPreset[] = [
  { id: "fit", label: "Fit" },
  { id: "desktop", label: "Desktop", width: 1280, height: 800 },
  { id: "tablet", label: "Tablet", width: 768, height: 1024 },
  { id: "mobile", label: "Mobile", width: 390, height: 844 },
] as const;

/** Find one preset by id (undefined for an unknown id). */
export function viewportPreset(id: string): ViewportPreset | undefined {
  return VIEWPORT_PRESETS.find((preset) => preset.id === id);
}

/**
 * The size one preset asks for: Fit re-derives from the host, a fixed preset
 * is clamped like every other request (Tablet's 1024 height becomes 900).
 */
export function presetViewport(id: ViewportPresetId, host: { width: number; height: number }) {
  const preset = viewportPreset(id);
  if (!preset || preset.width === undefined || preset.height === undefined) {
    return fitViewport(host);
  }
  return clampViewport(preset.width, preset.height);
}

/** Key of one requested size, for de-duplicating repeated posts. */
export function viewportKey(size: BrowserViewportSize): string {
  return `${size.width}x${size.height}`;
}
