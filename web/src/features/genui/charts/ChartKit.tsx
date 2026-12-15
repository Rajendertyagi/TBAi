/**
 * The chart implementations - imported ONLY through the nested lazy boundary
 * in `registry.tsx`, so Recharts never reaches the outer GenUI chunk.
 *
 * Theming is by TBAi tokens (there are no `--chart-*` variables): the primary
 * series uses `--primary`, the palette steps through the semantic colours, and
 * axes/grid use `--border` / `--muted-foreground`.
 */
import {
  Area as RArea,
  AreaChart,
  Bar as RBar,
  BarChart,
  CartesianGrid,
  Cell,
  Line as RLine,
  LineChart,
  Pie as RPie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { ChartDatum } from "./chartData";

export type ChartKind = "Bar" | "Line" | "Area" | "Pie";

export interface ChartViewProps {
  readonly kind: ChartKind;
  readonly data: readonly ChartDatum[];
  readonly series: string | null;
  readonly height: number | null;
  readonly truncated: boolean;
}

const PALETTE = [
  "var(--primary)",
  "var(--success)",
  "var(--warning)",
  "var(--destructive)",
  "var(--link)",
  "var(--muted-foreground)",
];

const axis = {
  stroke: "var(--border)",
  tick: { fill: "var(--muted-foreground)", fontSize: 11 },
} as const;

const tooltipStyle = {
  background: "var(--popover)",
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-md)",
  color: "var(--popover-foreground)",
  fontSize: 12,
} as const;

function chartHeight(height: number | null): number {
  if (typeof height !== "number" || !Number.isFinite(height) || height <= 0) return 220;
  return Math.min(height, 480);
}

/** One chart, by kind. Default export so the lazy import is one module. */
export default function ChartView({ kind, data, series, height, truncated }: ChartViewProps) {
  const rows = [...data];
  const name = series ?? "value";
  const h = chartHeight(height);
  // Pie labels are not unique, so keys are made unique by occurrence order
  // (first "A" stays "A", the next becomes "A-1") before rendering.
  const labelCounts = new Map<string, number>();
  const pieSlices = rows.map((point, index) => {
    const occurrence = labelCounts.get(point.label) ?? 0;
    labelCounts.set(point.label, occurrence + 1);
    return {
      key: occurrence === 0 ? point.label : `${point.label}-${occurrence}`,
      fill: PALETTE[index % PALETTE.length],
    };
  });
  return (
    <div data-genui-chart={kind} className="m-1 min-w-0">
      <div
        role="img"
        aria-label={`${kind} chart: ${rows.map((p) => `${p.label} ${p.value}`).join(", ")}`}
      >
        <ResponsiveContainer width="100%" height={h}>
          {kind === "Bar" ? (
            <BarChart data={rows}>
              <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
              <XAxis
                dataKey="label"
                {...axis}
                label={{
                  value: "label",
                  position: "insideBottom",
                  fill: "var(--muted-foreground)",
                  fontSize: 11,
                }}
              />
              <YAxis
                {...axis}
                label={{
                  value: name,
                  angle: -90,
                  position: "insideLeft",
                  fill: "var(--muted-foreground)",
                  fontSize: 11,
                }}
              />
              <Tooltip contentStyle={tooltipStyle} />
              <RBar dataKey="value" name={name} fill="var(--primary)" radius={[4, 4, 0, 0]} />
            </BarChart>
          ) : kind === "Line" ? (
            <LineChart data={rows}>
              <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
              <XAxis
                dataKey="label"
                {...axis}
                label={{
                  value: "label",
                  position: "insideBottom",
                  fill: "var(--muted-foreground)",
                  fontSize: 11,
                }}
              />
              <YAxis
                {...axis}
                label={{
                  value: name,
                  angle: -90,
                  position: "insideLeft",
                  fill: "var(--muted-foreground)",
                  fontSize: 11,
                }}
              />
              <Tooltip contentStyle={tooltipStyle} />
              <RLine
                type="monotone"
                dataKey="value"
                name={name}
                stroke="var(--primary)"
                dot={false}
              />
            </LineChart>
          ) : kind === "Area" ? (
            <AreaChart data={rows}>
              <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
              <XAxis
                dataKey="label"
                {...axis}
                label={{
                  value: "label",
                  position: "insideBottom",
                  fill: "var(--muted-foreground)",
                  fontSize: 11,
                }}
              />
              <YAxis
                {...axis}
                label={{
                  value: name,
                  angle: -90,
                  position: "insideLeft",
                  fill: "var(--muted-foreground)",
                  fontSize: 11,
                }}
              />
              <Tooltip contentStyle={tooltipStyle} />
              <RArea
                type="monotone"
                dataKey="value"
                name={name}
                stroke="var(--primary)"
                fill="var(--primary)"
                fillOpacity={0.18}
              />
            </AreaChart>
          ) : (
            <PieChart>
              <Tooltip contentStyle={tooltipStyle} />
              <RPie data={rows} dataKey="value" nameKey="label" outerRadius="80%">
                {pieSlices.map((slice) => (
                  <Cell key={slice.key} fill={slice.fill} />
                ))}
              </RPie>
            </PieChart>
          )}
        </ResponsiveContainer>
      </div>
      {truncated ? (
        <p className="text-muted-foreground text-2xs">Some points were dropped for display.</p>
      ) : null}
    </div>
  );
}
