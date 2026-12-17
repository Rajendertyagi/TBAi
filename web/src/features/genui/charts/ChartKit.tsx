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
  Legend,
  Line as RLine,
  LineChart,
  Pie as RPie,
  PieChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { ChartDatum } from "./chartData";

export type ChartKind = "BarChart" | "LineChart" | "AreaChart" | "PieChart";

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
  return (
    <div data-genui-chart={kind} className="my-1 w-full min-w-0">
      {series ? <p className="text-muted-foreground mb-1 text-2xs">{series}</p> : null}
      <div
        role="img"
        aria-label={`${kind} chart: ${rows.map((p) => `${p.label} ${p.value}`).join(", ")}`}
      >
        {kind === "BarChart" ? (
          <BarChart data={rows} responsive style={{ width: "100%", height: h }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
            <XAxis dataKey="label" {...axis} />
            <YAxis {...axis} />
            <Tooltip contentStyle={tooltipStyle} />
            <RBar dataKey="value" name={name} fill="var(--primary)" radius={[4, 4, 0, 0]} />
          </BarChart>
        ) : kind === "LineChart" ? (
          <LineChart data={rows} responsive style={{ width: "100%", height: h }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
            <XAxis dataKey="label" {...axis} />
            <YAxis {...axis} />
            <Tooltip contentStyle={tooltipStyle} />
            <RLine
              type="monotone"
              dataKey="value"
              name={name}
              stroke="var(--primary)"
              dot={false}
            />
          </LineChart>
        ) : kind === "AreaChart" ? (
          <AreaChart data={rows} responsive style={{ width: "100%", height: h }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
            <XAxis dataKey="label" {...axis} />
            <YAxis {...axis} />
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
          <PieChart responsive style={{ width: "100%", height: h }}>
            <Tooltip contentStyle={tooltipStyle} />
            {/* Data order: the default itemSorter:'value' alphabetizes the legend
                by label while <Pie> draws sectors in data order. */}
            <Legend itemSorter={null} formatter={(value: string) => value} />
            <RPie
              // A per-entry `fill` is the official v3 API: it colors the
              // sectors AND the legend icons from the same data entries.
              data={rows.map((point, index) => ({
                ...point,
                fill: PALETTE[index % PALETTE.length],
              }))}
              dataKey="value"
              nameKey="label"
              outerRadius="80%"
            />
          </PieChart>
        )}
      </div>
      {truncated ? (
        <p className="text-muted-foreground text-2xs">Some points were dropped for display.</p>
      ) : null}
    </div>
  );
}
