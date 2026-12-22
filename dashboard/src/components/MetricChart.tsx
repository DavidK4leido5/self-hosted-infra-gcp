import type { EChartsCoreOption } from "echarts/core";
import type { HistoryPoint, VmSample } from "../data/types";
import {
  makeGrid,
  makeMarkLine,
  makeTooltip,
  makeXAxis,
  makeYAxis,
  type ChartContext,
  type VmMeta,
} from "../charts/chartSupport";
import { EChart } from "../charts/EChart";
import { formatDecimal, formatInteger } from "../lib/utils";

export type MetricKey = "cpuPercent" | "memoryPercent" | "networkMbps" | "latencyMs";

export interface MetricDefinition {
  key: MetricKey;
  title: string;
  unit: string;
  avgKey: "avgCpuPercent" | "avgMemoryPercent" | "avgNetworkMbps" | "avgLatencyMs";
  min?: number;
  max?: number;
  interval?: number;
  format: (value: number) => string;
}

export const METRIC_DEFINITIONS: MetricDefinition[] = [
  {
    key: "cpuPercent",
    title: "CPU",
    unit: "%",
    avgKey: "avgCpuPercent",
    min: 0,
    max: 100,
    interval: 25,
    format: (value) => formatDecimal(value, 1) + "%",
  },
  {
    key: "memoryPercent",
    title: "Memory",
    unit: "%",
    avgKey: "avgMemoryPercent",
    min: 0,
    max: 100,
    interval: 25,
    format: (value) => formatDecimal(value, 1) + "%",
  },
  {
    key: "networkMbps",
    title: "Network",
    unit: "Mbps",
    avgKey: "avgNetworkMbps",
    min: 0,
    format: (value) => formatDecimal(value, 2) + " Mbps",
  },
  {
    key: "latencyMs",
    title: "Latency",
    unit: "ms",
    avgKey: "avgLatencyMs",
    min: 0,
    format: (value) => formatInteger(Math.round(value)) + " ms",
  },
];

function sampleValue(sample: VmSample, key: MetricKey): number {
  return sample[key];
}

function buildMetricOption(
  ctx: ChartContext,
  points: HistoryPoint[],
  definition: MetricDefinition,
  metas: VmMeta[],
  showAverage: boolean,
): { option: EChartsCoreOption; hasData: boolean } {
  const { tokens } = ctx;
  const series: Record<string, unknown>[] = [];

  if (points.length === 0) {
    return {
      option: { animation: false, backgroundColor: "transparent", series: [] },
      hasData: false,
    };
  }

  for (const meta of metas) {
    const data = points.map((point) => {
      const sample = point.vms.find((item) => item.vmId === meta.vmId);
      return [point.timestamp, sample ? sampleValue(sample, definition.key) : null] as [number, number | null];
    });
    if (!data.some(([, value]) => value !== null)) continue;
    series.push({
      name: meta.name,
      type: "line",
      showSymbol: false,
      connectNulls: false,
      lineStyle: { width: 1.5, color: meta.color },
      itemStyle: { color: meta.color },
      emphasis: { scale: false },
      data,
    });
  }

  if (showAverage) {
    const averageData = points.map((point) => [point.timestamp, point[definition.avgKey]] as [number, number]);
    series.push({
      name: "Average",
      type: "line",
      showSymbol: false,
      connectNulls: true,
      lineStyle: { width: 2, color: tokens.average, type: [5, 4] },
      itemStyle: { color: tokens.average },
      emphasis: { scale: false },
      data: averageData,
    });
  }

  if (series.length === 0) {
    return {
      option: { animation: false, backgroundColor: "transparent", series: [] },
      hasData: false,
    };
  }

  const markLine = makeMarkLine(ctx, []);
  if (markLine) series[0].markLine = markLine;

  const option = {
    animation: false,
    backgroundColor: "transparent",
    grid: makeGrid({ left: 48, right: 16, top: 22, bottom: 26 }),
    tooltip: makeTooltip(ctx, definition.format),
    xAxis: makeXAxis(ctx),
    yAxis: makeYAxis(ctx, {
      unit: definition.unit,
      min: definition.min,
      max: definition.max,
      interval: definition.interval,
      formatter: definition.key === "networkMbps" ? (value) => formatDecimal(value, 1) : undefined,
    }),
    series,
  } as EChartsCoreOption;
  return { option, hasData: true };
}

export interface MetricChartProps {
  ctx: ChartContext;
  points: HistoryPoint[];
  definition: MetricDefinition;
  metas: VmMeta[];
  showAverage: boolean;
  height?: number;
  selectedVmName?: string | null;
}

export function MetricChart({
  ctx,
  points,
  definition,
  metas,
  showAverage,
  height = 164,
  selectedVmName,
}: MetricChartProps) {
  const { option, hasData } = buildMetricOption(ctx, points, definition, metas, showAverage);
  const rangeLabel = ctx.rangeSeconds === 60 ? "last minute" : ctx.rangeSeconds === 180 ? "last 3 minutes" : "last 5 minutes";
  const scope = selectedVmName ? selectedVmName : "fleet average and one line per VM";
  return (
    <div className="metric-chart">
      <div className="chart-head metric-chart-head">
        <h3 className="chart-title">
          {definition.title}
          <span className="chart-unit"> ({definition.unit})</span>
        </h3>
      </div>
      {hasData ? (
        <EChart
          option={option}
          height={height}
          ariaLabel={definition.title + " in " + definition.unit + " over the " + rangeLabel + ". Shows " + scope + "."}
        />
      ) : (
        <div className="chart-empty" style={{ height: height + "px" }}>
          {selectedVmName
            ? "No " + definition.title.toLowerCase() + " samples for this VM in this window yet."
            : "No " + definition.title.toLowerCase() + " samples in this window yet."}
        </div>
      )}
    </div>
  );
}
