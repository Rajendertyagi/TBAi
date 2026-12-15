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

/** A finite number, or a numeric string coerced to one; null otherwise. */
function finiteNumber(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "string" && raw.trim() !== "") {
    const coerced = Number(raw);
    return Number.isFinite(coerced) ? coerced : null;
  }
  return null;
}

/** How a Recharts-shaped row is read when it lacks label/value. */
export interface ChartRowHints {
  /** Key for the label (the x axis). */
  readonly xKey?: unknown;
  /** Key for the value (the y axis). */
  readonly yKey?: unknown;
  /** `series` as a display string, or as an array whose first entry names a key. */
  readonly series?: unknown;
}

/** The series key of `series[0].key`, when series is an array of objects. */
function seriesKey(series: unknown): string | null {
  if (!Array.isArray(series) || series.length === 0) return null;
  const first: unknown = series[0];
  if (first === null || typeof first !== "object") return null;
  const key = (first as Record<string, unknown>).key;
  return typeof key === "string" && key !== "" ? key : null;
}

/**
 * Reads one row as {label, value}.
 *
 * Models trained on Recharts emit rows like `{day: "Mon", messages: 40}` and
 * props like `xKey`/`yKey`/`series`. The canonical `{label, value}` shape is
 * the fast path; otherwise the hinted keys win, and absent hints a row with
 * exactly one string field and one finite numeric field is mapped from those.
 *
 * @param record The row object.
 * @param hints xKey/yKey/series as the model wrote them.
 * @returns The normalized datum, or null when the row cannot be read.
 */
function normalizeRow(record: Record<string, unknown>, hints: ChartRowHints): ChartDatum | null {
  // A numeric label (a year, an index) is still a label: coerced, not dropped.
  const canonicalLabel =
    typeof record.label === "string"
      ? record.label
      : typeof record.label === "number" && Number.isFinite(record.label)
        ? String(record.label)
        : "";
  if (canonicalLabel.trim() !== "") {
    const value = finiteNumber(record.value);
    if (value !== null) return { label: canonicalLabel, value };
  }
  const xKey = typeof hints.xKey === "string" ? hints.xKey : null;
  const yKey = typeof hints.yKey === "string" ? hints.yKey : (seriesKey(hints.series) ?? null);
  if (xKey !== null || yKey !== null) {
    const label = xKey === null ? "" : String(record[xKey] ?? "");
    const value = yKey === null ? null : finiteNumber(record[yKey]);
    if (label.trim() !== "" && value !== null) return { label, value };
  }
  // Heuristic: exactly one field that is numeric (a numeric STRING counts as
  // numeric, so `{day: "Mon", messages: "65"}` reads like its number twin)
  // and exactly one field that is a non-numeric string.
  const entries = Object.entries(record);
  const numericFields = entries.filter(([, value]) => finiteNumber(value) !== null);
  const stringFields = entries.filter(
    ([, value]) => typeof value === "string" && finiteNumber(value) === null,
  );
  if (stringFields.length === 1 && numericFields.length === 1) {
    const label = stringFields[0]?.[1] as string;
    if (label.trim() === "") return null;
    return { label, value: finiteNumber(numericFields[0]?.[1]) as number };
  }
  return null;
}

/**
 * @param raw The `data` prop as the model wrote it.
 * @param allowNegative Whether negative values are meaningful. Bar/Line/Area
 *   accept them (deltas, temperatures); Pie passes false - a negative slice
 *   is not a part of a whole and is dropped like any other invalid entry.
 * @param hints Recharts-style keys to read when a row lacks label/value.
 * @returns The usable points, or null when nothing valid remains.
 */
export function boundChartData(
  raw: unknown,
  allowNegative = true,
  hints: ChartRowHints = {},
): BoundedChartData | null {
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
    const datum = normalizeRow(entry as Record<string, unknown>, hints);
    // A non-finite value is refused, never passed on as NaN/Infinity.
    if (datum === null || (!allowNegative && datum.value < 0)) {
      truncated = true;
      continue;
    }
    points.push(datum);
  }
  return points.length === 0 ? null : { data: points, truncated };
}
