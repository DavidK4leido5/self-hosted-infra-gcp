import type { EChartsCoreOption } from "echarts/core";
import { ArrowDown, ArrowUp, RefreshCw } from "lucide-react";
import type { DashboardSnapshot, HistoryPoint, ScalingEvent } from "../data/types";
import { eventActionLabel } from "../data/selectors";
import {
  collectVmMeta,
  makeGrid,
  makeMarkLine,
  makeThresholdItem,
  makeTooltip,
  makeXAxis,
  makeYAxis,
  type ChartContext,
} from "../charts/chartSupport";
import { EChart } from "../charts/EChart";
import { formatClock, formatDecimal, formatInteger } from "../lib/utils";

const CHART_HEIGHT = 128;

const ACTION_ICON = {
  "scale-up": ArrowUp,
  "scale-down": ArrowDown,
  replace: RefreshCw,
} as const;

const ACTION_TONE = {
  "scale-up": "scaling",
  "scale-down": "muted",
  replace: "warning",
} as const;

function buildScalingOption(ctx: ChartContext, points: HistoryPoint[], snapshot: DashboardSnapshot): EChartsCoreOption {
  const { tokens, scaling } = { tokens: ctx.tokens, scaling: snapshot.scaling };
  const bounds = [
    makeThresholdItem(ctx, scaling.minVms, "min " + scaling.minVms, tokens.muted, "insideEndBottom"),
    makeThresholdItem(ctx, scaling.maxVms, "max " + scaling.maxVms, tokens.muted, "insideEndTop"),
  ];
  return {
    animation: false,
    backgroundColor: "transparent",
    grid: makeGrid({ left: 48, right: 18, top: 22, bottom: 26 }),
    tooltip: makeTooltip(ctx, (value) => formatInteger(value) + " VMs"),
    xAxis: makeXAxis(ctx),
    yAxis: makeYAxis(ctx, { unit: "VMs", min: 0, max: scaling.maxVms + 1, interval: 2 }),
    series: [
      {
        name: "Running",
        type: "line",
        step: "end",
        showSymbol: false,
        connectNulls: true,
        lineStyle: { width: 2, color: tokens.text },
        itemStyle: { color: tokens.text },
        emphasis: { scale: false },
        data: points.map((point) => [point.timestamp, point.runningVms]),
        markLine: makeMarkLine(ctx, bounds),
      },
      {
        name: "Target",
        type: "line",
        step: "end",
        showSymbol: false,
        connectNulls: true,
        lineStyle: { width: 1.5, color: tokens.scaling, type: [5, 4] },
        itemStyle: { color: tokens.scaling },
        emphasis: { scale: false },
        data: points.map((point) => [point.timestamp, point.targetVms]),
      },
    ],
  } as EChartsCoreOption;
}

interface CpuSeries {
  name: string;
  color: string;
  data: Array<[number, number | null]>;
}

function buildCpuSeries(ctx: ChartContext, points: HistoryPoint[], snapshot: DashboardSnapshot, selectedVmId: string | null): CpuSeries | null {
  if (points.length === 0) return null;
  if (selectedVmId) {
    const meta = collectVmMeta(points, snapshot.vms, ctx.tokens).find((item) => item.vmId === selectedVmId);
    const data = points.map((point) => {
      const sample = point.vms.find((item) => item.vmId === selectedVmId);
      return [point.timestamp, sample ? sample.cpuPercent : null] as [number, number | null];
    });
    if (!data.some(([, value]) => value !== null)) return null;
    return { name: meta?.name ?? selectedVmId, color: meta?.color ?? ctx.tokens.text, data };
  }
  return {
    name: "Fleet average",
    color: ctx.tokens.text,
    data: points.map((point) => [point.timestamp, point.avgCpuPercent] as [number, number]),
  };
}

function buildCpuOption(ctx: ChartContext, snapshot: DashboardSnapshot, series: CpuSeries): EChartsCoreOption {
  const threshold = makeThresholdItem(
    ctx,
    snapshot.scaling.targetCpuPercent,
    "target " + snapshot.scaling.targetCpuPercent + "%",
    ctx.tokens.warning,
    "insideEndTop",
  );
  return {
    animation: false,
    backgroundColor: "transparent",
    grid: makeGrid({ left: 48, right: 18, top: 22, bottom: 26 }),
    tooltip: makeTooltip(ctx, (value) => formatDecimal(value, 1) + "%"),
    xAxis: makeXAxis(ctx),
    yAxis: makeYAxis(ctx, { unit: "%", min: 0, max: 100, interval: 25 }),
    series: [
      {
        name: series.name,
        type: "line",
        showSymbol: false,
        connectNulls: false,
        lineStyle: { width: 2, color: series.color },
        itemStyle: { color: series.color },
        emphasis: { scale: false },
        data: series.data,
        markLine: makeMarkLine(ctx, [threshold]),
      },
    ],
  } as EChartsCoreOption;
}

export interface ScalingPanelProps {
  ctx: ChartContext;
  snapshot: DashboardSnapshot;
  points: HistoryPoint[];
  events: ScalingEvent[];
  selectedEventId: string | null;
  onSelectEvent: (id: string | null) => void;
  selectedVmId: string | null;
}

export function ScalingPanel({
  ctx,
  snapshot,
  points,
  events,
  selectedEventId,
  onSelectEvent,
  selectedVmId,
}: ScalingPanelProps) {
  const scalingOption = points.length > 0 ? buildScalingOption(ctx, points, snapshot) : null;
  const cpuSeries = buildCpuSeries(ctx, points, snapshot, selectedVmId);
  const cpuOption = cpuSeries ? buildCpuOption(ctx, snapshot, cpuSeries) : null;
  const orderedEvents = [...events].sort((a, b) => b.timestamp - a.timestamp);
  const rangeLabel = ctx.rangeSeconds === 60 ? "last minute" : ctx.rangeSeconds === 180 ? "last 3 minutes" : "last 5 minutes";
  const selectedVmName = cpuSeries ? cpuSeries.name : null;

  return (
    <section className="panel scaling-panel" aria-labelledby="scaling-heading">
      <div className="panel-head">
        <div>
          <p className="eyebrow">Autoscaling</p>
          <h2 id="scaling-heading">Scaling</h2>
        </div>
        <p className="panel-note">Step lines · {rangeLabel}</p>
      </div>

      <div className="chart-block">
        <div className="chart-head">
          <h3 className="chart-title">Running VMs vs target</h3>
          <div className="chart-legend" aria-label="Legend">
            <span className="legend-item"><span className="legend-swatch legend-solid-text" aria-hidden="true" />Running</span>
            <span className="legend-item"><span className="legend-swatch legend-dashed-scaling" aria-hidden="true" />Target</span>
            <span className="legend-item"><span className="legend-swatch legend-dashed-muted" aria-hidden="true" />Bounds</span>
          </div>
        </div>
        {scalingOption ? (
          <EChart
            option={scalingOption}
            height={CHART_HEIGHT}
            ariaLabel={"Running VMs versus target over the " + rangeLabel + ". Current target " + snapshot.scaling.desiredVms + " VMs."}
          />
        ) : (
          <div className="chart-empty" style={{ height: CHART_HEIGHT + "px" }}>No capacity samples in this window yet.</div>
        )}
      </div>

      <div className="chart-block">
        <div className="chart-head">
          <h3 className="chart-title">{selectedVmName ? selectedVmName + " CPU vs threshold" : "Fleet CPU vs threshold"}</h3>
          <div className="chart-legend" aria-label="Legend">
            <span className="legend-item"><span className="legend-swatch legend-solid-text" aria-hidden="true" />{selectedVmId ? "VM CPU" : "Average"}</span>
            <span className="legend-item"><span className="legend-swatch legend-dashed-warning" aria-hidden="true" />Target {snapshot.scaling.targetCpuPercent}%</span>
          </div>
        </div>
        {cpuOption ? (
          <EChart
            option={cpuOption}
            height={CHART_HEIGHT}
            ariaLabel={(selectedVmName ? selectedVmName : "Fleet average") + " CPU compared with the " + snapshot.scaling.targetCpuPercent + " percent target over the " + rangeLabel + ", currently " + formatDecimal(snapshot.metrics.avgCpuPercent, 1) + " percent fleet average."}
          />
        ) : (
          <div className="chart-empty" style={{ height: CHART_HEIGHT + "px" }}>
            {selectedVmId ? "No CPU samples for this VM in this window yet." : "No CPU samples in this window yet."}
          </div>
        )}
      </div>

      <div className="events-block">
        <div className="events-head">
          <h3 className="chart-title">Events</h3>
          <span className="events-hint">{orderedEvents.length > 0 ? "Select a row to mark that moment on every chart." : "Scaling actions will appear here."}</span>
        </div>
        {orderedEvents.length > 0 ? (
          <div className="events-list">
            <div className="event-row event-header" aria-hidden="true">
              <span>Time</span>
              <span>Action</span>
              <span>Reason</span>
              <span>To healthy</span>
            </div>
            {orderedEvents.map((event) => {
              const Icon = ACTION_ICON[event.action];
              const tone = ACTION_TONE[event.action];
              const selected = selectedEventId === event.id;
              return (
                <button
                  key={event.id}
                  type="button"
                  className={"event-row event-button " + (selected ? "is-selected" : "")}
                  aria-pressed={selected}
                  aria-label={formatClock(event.timestamp) + ", " + eventActionLabel(event.action) + ", " + event.reason + ", " + event.durationSec + " seconds to healthy."}
                  onClick={() => onSelectEvent(selected ? null : event.id)}
                >
                  <span className="event-time">{formatClock(event.timestamp)}</span>
                  <span className={"event-action tone-" + tone}>
                    <Icon size={13} strokeWidth={1.9} aria-hidden="true" />
                    <span>{eventActionLabel(event.action)}</span>
                  </span>
                  <span className="event-reason">{event.reason}</span>
                  <span className="event-duration">{event.durationSec}s</span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="events-empty">No scaling events in this window yet.</div>
        )}
      </div>
    </section>
  );
}
