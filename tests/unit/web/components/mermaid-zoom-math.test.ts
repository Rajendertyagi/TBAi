import { describe, expect, it } from "bun:test";
import {
  centeredScrollLeft,
  clampPanOffset,
  clampScale,
  contentWidthForScale,
  panBy,
  zoomAroundPoint,
} from "@web/components/assistant-ui/elements/mermaidZoomMath.ts";

/**
 * Pure width-based zoom math (Phase 4): scale clamping, whole-pixel
 * content widths, pointer-anchored zoom invariance, pan clamping.
 */
describe("mermaid zoom math", () => {
  it("clamps scale to [0.5, 4]", () => {
    expect(clampScale(0.1)).toBe(0.5);
    expect(clampScale(10)).toBe(4);
    expect(clampScale(1.5)).toBe(1.5);
  });

  it("rounds content width to whole pixels", () => {
    expect(contentWidthForScale(333, 1.5)).toBe(500);
    expect(contentWidthForScale(100, 0.333)).toBe(50);
  });

  it("keeps the anchored content point under the cursor (unclamped)", () => {
    const viewport = { width: 1000, height: 800 };
    const content = { width: 2000, height: 1600 };
    const state = { scale: 1, x: -200, y: -100 };
    const cx = 400;
    const cy = 300;
    const beforeX = (cx - state.x) / state.scale;
    const beforeY = (cy - state.y) / state.scale;

    const next = zoomAroundPoint(state, 2, cx, cy, viewport, content);
    expect(next.scale).toBe(2);
    expect((cx - next.x) / next.scale).toBeCloseTo(beforeX, 6);
    expect((cy - next.y) / next.scale).toBeCloseTo(beforeY, 6);
  });

  it("clamps pan so content cannot leave the viewport entirely", () => {
    // Content larger than viewport: offset in [viewport-content, 0].
    expect(clampPanOffset(50, 400, 1000)).toBe(0);
    expect(clampPanOffset(-9999, 400, 1000)).toBe(-600);
    // Content smaller: offset in [0, viewport-content].
    expect(clampPanOffset(-50, 1000, 400)).toBe(0);
    expect(clampPanOffset(9999, 1000, 400)).toBe(600);
  });

  it("clamps zoom-out pan against the POST-zoom content size", () => {
    // At scale 2 the content is 2000px wide in a 1000px viewport; zooming
    // out to scale 1 shrinks it to 1000px, where the only valid offset
    // is 0. Clamping against the pre-zoom size would wrongly keep -500.
    const next = zoomAroundPoint(
      { scale: 2, x: -1500, y: 0 },
      0.5,
      500,
      0,
      { width: 1000, height: 800 },
      { width: 2000, height: 1600 },
    );
    expect(next.scale).toBe(1);
    expect(next.x).toBe(0);
  });

  it("pans by delta with clamping and whole-pixel rounding", () => {
    const viewport = { width: 400, height: 400 };
    const content = { width: 1000, height: 1000 };
    const next = panBy({ scale: 1, x: -100.4, y: -50.6 }, -20.2, 10.8, viewport, content);
    expect(next.x).toBe(-121);
    expect(next.y).toBe(-40);
    expect(next.scale).toBe(1);
  });

  it("keeps the visual centre fixed when the scrolled content scales", () => {
    // 800px viewport, scrolled 200px in: the centre sits at content x=600.
    // Doubling the content width must put that same point back under the
    // centre: 600*2 - 400 = 800.
    expect(centeredScrollLeft(200, 800, 2)).toBe(800);
    // Zooming out halves it back: 800 -> 200.
    expect(centeredScrollLeft(800, 800, 0.5)).toBe(200);
    // At scale 1 the offset is unchanged (rounded), and 0 never goes negative.
    expect(centeredScrollLeft(123, 800, 1)).toBe(123);
    expect(centeredScrollLeft(0, 800, 0.5)).toBe(0);
    // No viewport measurement (hidden / happy-dom): leave it alone.
    expect(centeredScrollLeft(42, 0, 2)).toBe(42);
  });
});
