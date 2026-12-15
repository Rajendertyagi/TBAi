/**
 * Bounds and validates chart data before it reaches Recharts.
 *
 * The data is model output, so every value is untrusted: non-finite numbers
 * (NaN, Infinity) would make the library render nothing or throw, and an
 * unbounded array would mount one SVG node per point.
 */
import { GENUI_MAX_CHART_POINTS } from "@/config/markdown";

export interface ChartDatum {
  readonly label: string;
  readonly value: number;
}

export interface BoundedChartData {
  readonly data: readonly ChartDatum[];
  /** True when the point cap (or a bad entry at the end) cut something. */
  readonly truncated: boolean;
}

/**
 * @param raw The `data` prop as the model wrote it.
 * @param allowNegative Whether negative values are meaningful. Bar/Line/Area
 *   accept them (deltas, temperatures); Pie passes false - a negative slice
 *   is not a part of a whole and is dropped like any other invalid entry.
 * @returns The usable points, or null when nothing valid remains.
 */
export function boundChartData(raw: unknown, allowNegative = true): BoundedChartData | null {
  if (!Array.isArray(raw)) return null;
  const points: ChartDatum[] = [];
  let truncated = false;
  for (const entry of raw) {
    if (points.length >= GENUI_MAX_CHART_POINTS) {
      truncated = true;
      break;
    }
    if (entry === null || typeof entry !== "object") {
      truncated = true;
      continue;
    }
    const record = entry as Record<string, unknown>;
    const label = typeof record.label === "string" ? record.label : String(record.label ?? "");
    const value = typeof record.value === "number" ? record.value : Number(record.value);
    // A non-finite value is refused, never passed on as NaN/Infinity.
    if (label.trim() === "" || !Number.isFinite(value) || (!allowNegative && value < 0)) {
      truncated = true;
      continue;
    }
    points.push({ label, value });
  }
  return points.length === 0 ? null : { data: points, truncated };
}
