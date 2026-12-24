import type { EChartsCoreOption } from "echarts/core";
import type { HistoryPoint, ServiceName, VmSample } from "../data/types";
import { SERVICE_META } from "../data/services";
import { labelList } from "../data/selectors";
import {
  makeGrid,
  makeMarkLine,
  makeTooltip,
  makeXAxis,
  makeYAxis,
  poolColor,
  type ChartContext,
} from "../charts/chartSupport";
import { EChart } from "../charts/EChart";
import { formatDecimal, formatInteger } from "../lib/utils";

export type MetricKey = "cpuPercent" | "memoryPercent" | "networkMbps" | "latencyMs";

export interface MetricDefinition {
  key: MetricKey;
  title: string;
  unit: string;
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
    min: 0,
    max: 100,
    interval: 25,
    format: (value) => formatDecimal(value, 1) + "%",
  },
  {
    key: "memoryPercent",
    title: "Memory",
    unit: "%",
    min: 0,
    max: 100,
    interval: 25,
    format: (value) => formatDecimal(value, 1) + "%",
  },
  {
    key: "networkMbps",
    title: "Network",
    unit: "Mbps",
    min: 0,
    format: (value) => formatDecimal(value, 2) + " Mbps",
  },
  {
    key: "latencyMs",
    title: "Latency",
    unit: "ms",
    min: 0,
    format: (value) => formatInteger(Math.round(value)) + " ms",
  },
];

export interface MetricSelection {
  vmId: string;
  name: string;
  service: ServiceName;
}

function sampleValue(sample: VmSample, key: MetricKey): number {
  return sample[key];
}

function poolValue(point: HistoryPoint, service: ServiceName, key: MetricKey): number | null {
  const pool = point.pools.find((item) => item.service === service);
  return pool ? pool[key] : null;
}

function buildMetricOption(
  ctx: ChartContext,
  points: HistoryPoint[],
  definition: MetricDefinition,
  selected: MetricSelection | null,
  showAverage: boolean,
  services: readonly ServiceName[],
): { option: EChartsCoreOption; hasData: boolean } {
  const { tokens } = ctx;
  const series: Record<string, unknown>[] = [];

  if (points.length === 0) {
    return { option: { animation: false, backgroundColor: "transparent", series: [] }, hasData: false };
  }

  if (selected) {
    const color = poolColor(tokens, selected.service);
    const data = points.map((point) => {
      const sample = point.vms.find((item) => item.vmId === selected.vmId);
      return [point.timestamp, sample ? sampleValue(sample, definition.key) : null] as [number, number | null];
    });
    if (!data.some(([, value]) => value !== null)) {
      return { option: { animation: false, backgroundColor: "transparent", series: [] }, hasData: false };
    }
    series.push({
      name: selected.name,
      type: "line",
      showSymbol: false,
      connectNulls: false,
      lineStyle: { width: 2, color },
      itemStyle: { color },
      emphasis: { scale: false },
      data,
    });
  } else {
    for (const service of services) {
      const color = poolColor(tokens, service);
      const data = points.map((point) => [point.timestamp, poolValue(point, service, definition.key)] as [number, number | null]);
      if (!data.some(([, value]) => value !== null)) continue;
      series.push({
        name: SERVICE_META[service].label,
        type: "line",
        showSymbol: false,
        connectNulls: false,
        lineStyle: { width: 1.7, color },
        itemStyle: { color },
        emphasis: { scale: false },
        data,
      });
    }
    if (showAverage) {
      const averageData = points.map((point) => {
        const samples = point.vms;
        const value = samples.length > 0 ? samples.reduce((sum, sample) => sum + sampleValue(sample, definition.key), 0) / samples.length : null;
        return [point.timestamp, value] as [number, number | null];
      });
      if (averageData.some(([, value]) => value !== null)) {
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
    }
  }

  if (series.length === 0) {
    return { option: { animation: false, backgroundColor: "transparent", series: [] }, hasData: false };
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
  selected: MetricSelection | null;
  showAverage: boolean;
  services: readonly ServiceName[];
  height?: number;
}

export function MetricChart({ ctx, points, definition, selected, showAverage, services, height = 164 }: MetricChartProps) {
  const { option, hasData } = buildMetricOption(ctx, points, definition, selected, showAverage, services);
  const rangeLabel = ctx.rangeSeconds === 60 ? "last minute" : ctx.rangeSeconds === 180 ? "last 3 minutes" : "last 5 minutes";
  const poolLabels = labelList(services.map((service) => SERVICE_META[service].label.toLowerCase()));
  const scope = selected ? selected.name + " worker samples" : (poolLabels ? poolLabels + " pool averages, plus the worker average" : "the worker average");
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
          {selected
            ? "No " + definition.title.toLowerCase() + " samples for this worker in this window yet."
            : "No " + definition.title.toLowerCase() + " samples in this window yet."}
        </div>
      )}
    </div>
  );
}
