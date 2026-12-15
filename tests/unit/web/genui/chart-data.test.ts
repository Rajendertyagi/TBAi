/** Chart data bounds: untrusted model output is validated before Recharts. */
import { describe, expect, it } from "bun:test";
import { boundChartData } from "@web/features/genui/charts/chartData.ts";
import { GENUI_MAX_CHART_POINTS } from "@web/config/markdown.ts";

describe("boundChartData", () => {
  it("keeps valid points", () => {
    const bounded = boundChartData([
      { label: "A", value: 12 },
      { label: "B", value: 3.5 },
    ]);
    expect(bounded?.data).toEqual([
      { label: "A", value: 12 },
      { label: "B", value: 3.5 },
    ]);
    expect(bounded?.truncated).toBe(false);
  });

  it("refuses non-finite values and empty labels", () => {
    const bounded = boundChartData([
      { label: "ok", value: 1 },
      { label: "nan", value: Number.NaN },
      { label: "inf", value: Number.POSITIVE_INFINITY },
      { label: "  ", value: 2 },
    ]);
    expect(bounded?.data).toEqual([{ label: "ok", value: 1 }]);
    expect(bounded?.truncated).toBe(true);
  });

  it("caps the number of points", () => {
    const many = Array.from({ length: GENUI_MAX_CHART_POINTS + 5 }, (_, index) => ({
      label: `p${index}`,
      value: index,
    }));
    const bounded = boundChartData(many);
    expect(bounded?.data).toHaveLength(GENUI_MAX_CHART_POINTS);
    expect(bounded?.truncated).toBe(true);
  });

  it("keeps negative values by default but drops them when disallowed (Pie)", () => {
    const data = [
      { label: "delta", value: -4 },
      { label: "ok", value: 2 },
    ];
    expect(boundChartData(data)?.data).toEqual(data);
    const pie = boundChartData(data, false);
    expect(pie?.data).toEqual([{ label: "ok", value: 2 }]);
    expect(pie?.truncated).toBe(true);
    expect(boundChartData([{ label: "neg", value: -1 }], false)).toBeNull();
  });

  it("returns null when nothing is usable", () => {
    expect(boundChartData("nope")).toBeNull();
    expect(boundChartData([{ label: "x", value: Number.NaN }])).toBeNull();
    expect(boundChartData([])).toBeNull();
  });
});
