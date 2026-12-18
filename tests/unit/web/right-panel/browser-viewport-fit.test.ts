/**
 * Fit-to-panel viewport math: the panel's own size is the default request,
 * always clamped into the streamed-frame bounds (never a fixed 1280x720
 * revert), and the device presets are explicit sizes that clamp the same way.
 */
import { describe, expect, it } from "bun:test";
import {
  BROWSER_VIEWPORT_BOUNDS,
  clampViewport,
  fitViewport,
  presetViewport,
  VIEWPORT_PRESETS,
  viewportKey,
  viewportPreset,
} from "@web/features/right-panel/browser/viewportFit";

describe("clampViewport", () => {
  it("keeps an in-range size unchanged", () => {
    expect(clampViewport(800, 600)).toEqual({ width: 800, height: 600 });
  });

  it("clamps both axes to the streamed-frame bounds", () => {
    expect(clampViewport(5, 5)).toEqual({
      width: BROWSER_VIEWPORT_BOUNDS.minWidth,
      height: BROWSER_VIEWPORT_BOUNDS.minHeight,
    });
    expect(clampViewport(99_999, 99_999)).toEqual({
      width: BROWSER_VIEWPORT_BOUNDS.maxWidth,
      height: BROWSER_VIEWPORT_BOUNDS.maxHeight,
    });
    expect(clampViewport(2000, 100)).toEqual({ width: 1440, height: 240 });
  });

  it("rounds fractional measurements and survives a non-finite one", () => {
    expect(clampViewport(800.6, 600.4)).toEqual({ width: 801, height: 600 });
    expect(clampViewport(Number.NaN, 600)).toEqual({ width: 320, height: 600 });
  });
});

describe("fitViewport", () => {
  it("follows the panel size instead of a fixed default", () => {
    expect(fitViewport({ width: 640, height: 480 })).toEqual({ width: 640, height: 480 });
    expect(fitViewport({ width: 700, height: 900 })).toEqual({ width: 700, height: 900 });
  });

  it("clamps a tiny or huge panel", () => {
    expect(fitViewport({ width: 100, height: 100 })).toEqual({ width: 320, height: 240 });
    expect(fitViewport({ width: 4000, height: 3000 })).toEqual({ width: 1440, height: 900 });
  });
});

describe("presets", () => {
  it("declares exactly the documented set", () => {
    expect(VIEWPORT_PRESETS.map((preset) => preset.id)).toEqual([
      "fit",
      "desktop",
      "tablet",
      "mobile",
    ]);
    expect(viewportPreset("desktop")?.width).toBe(1280);
    expect(viewportPreset("nope")).toBeUndefined();
  });

  it("resolves a fixed preset to its named size", () => {
    expect(presetViewport("desktop", { width: 500, height: 400 })).toEqual({
      width: 1280,
      height: 800,
    });
    expect(presetViewport("mobile", { width: 500, height: 400 })).toEqual({
      width: 390,
      height: 844,
    });
  });

  it("clamps a preset taller than the stream ceiling (Tablet)", () => {
    expect(presetViewport("tablet", { width: 500, height: 400 })).toEqual({
      width: 768,
      height: 900,
    });
  });

  it("re-derives Fit from the host", () => {
    expect(presetViewport("fit", { width: 900, height: 700 })).toEqual({
      width: 900,
      height: 700,
    });
    expect(presetViewport("fit", { width: 100, height: 100 })).toEqual({
      width: 320,
      height: 240,
    });
  });
});

describe("viewportKey", () => {
  it("is stable per size", () => {
    expect(viewportKey({ width: 800, height: 600 })).toBe("800x600");
  });
});
