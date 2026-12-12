/**
 * Pure width-based zoom math for the mermaid overlay (Phase 4).
 *
 * Width-based (Codeg pattern): the content host's WIDTH scales
 * (`fitWidth * scale`, rounded to whole pixels) and the SVG fills it —
 * never `transform: scale()` on the SVG itself, which rasterizes blurry.
 * Pan is a plain translate with no transition/will-change. All functions
 * are pure and unit-tested; offsets are clamped so the content cannot be
 * panned fully out of view.
 */

const MERMAID_MIN_SCALE = 0.5;
const MERMAID_MAX_SCALE = 4;

export interface ZoomState {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

/** Clamps a scale factor into [MIN, MAX]. */
export function clampScale(scale: number): number {
  return Math.min(MERMAID_MAX_SCALE, Math.max(MERMAID_MIN_SCALE, scale));
}

/**
 * Clamps one pan axis: when content is larger than the viewport the
 * offset ranges over `[viewport - content, 0]`; when smaller it ranges
 * over `[0, viewport - content]` (content stays fully inside).
 */
export function clampPanOffset(offset: number, viewportSize: number, contentSize: number): number {
  const lo = Math.min(0, viewportSize - contentSize);
  const hi = Math.max(0, viewportSize - contentSize);
  return Math.round(Math.min(hi, Math.max(lo, offset)));
}

/** Content host width in whole pixels for a scale (fit-to-width at 1). */
export function contentWidthForScale(fitWidthPx: number, scale: number): number {
  return Math.round(fitWidthPx * clampScale(scale));
}

/**
 * Scroll offset that keeps the visual centre fixed when the content width
 * changes by `ratio` (new scale / old scale). The inline mermaid card is a
 * horizontal scroller, so without this a width-based zoom grows to the
 * right and the diagram drifts left instead of zooming around its centre.
 */
export function centeredScrollLeft(
  previousScrollLeft: number,
  viewportWidth: number,
  ratio: number,
): number {
  if (!(viewportWidth > 0) || !(ratio > 0)) return previousScrollLeft;
  return Math.max(
    0,
    Math.round((previousScrollLeft + viewportWidth / 2) * ratio - viewportWidth / 2),
  );
}

/**
 * Zooms by `factor` anchored at viewport point (cx, cy): the content
 * point under the anchor stays under the anchor. Pan is clamped against
 * the POST-zoom content size (current size scaled by the same ratio),
 * so a zoom-out cannot leave the offset outside the new bounds.
 * Offsets are rounded to whole pixels.
 */
export function zoomAroundPoint(
  state: ZoomState,
  factor: number,
  cx: number,
  cy: number,
  viewport: ViewportSize,
  content: ViewportSize,
): ZoomState {
  const scale = clampScale(state.scale * factor);
  const ratio = scale / state.scale;
  const nextContent: ViewportSize = {
    width: content.width * ratio,
    height: content.height * ratio,
  };
  return {
    scale,
    x: clampPanOffset(cx - (cx - state.x) * ratio, viewport.width, nextContent.width),
    y: clampPanOffset(cy - (cy - state.y) * ratio, viewport.height, nextContent.height),
  };
}

/** Pans by a delta, clamped and rounded to whole pixels. */
export function panBy(
  state: ZoomState,
  dx: number,
  dy: number,
  viewport: ViewportSize,
  content: ViewportSize,
): ZoomState {
  return {
    scale: state.scale,
    x: clampPanOffset(state.x + dx, viewport.width, content.width),
    y: clampPanOffset(state.y + dy, viewport.height, content.height),
  };
}
