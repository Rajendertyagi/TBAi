import { describe, expect, it } from "bun:test";
import {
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

  it("pans by delta with clamping and whole-pixel rounding", () => {
    const viewport = { width: 400, height: 400 };
    const content = { width: 1000, height: 1000 };
    const next = panBy({ scale: 1, x: -100.4, y: -50.6 }, -20.2, 10.8, viewport, content);
    expect(next.x).toBe(-121);
    expect(next.y).toBe(-40);
    expect(next.scale).toBe(1);
  });
});
