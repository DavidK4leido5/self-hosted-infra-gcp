import type { CSSProperties } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { ArrowDown, ArrowUp, RefreshCw } from "lucide-react";
import type { DashboardSnapshot, HistoryPoint, ScalingEvent, ServiceName } from "../data/types";
import { eventActionLabel, findVmIdentity, labelList, presentPoolServices } from "../data/selectors";
import { CPU_SCALE_DOWN_PERCENT, CPU_TARGET_PERCENT, SERVICE_META } from "../data/services";
import {
  makeGrid,
  makeMarkLine,
  makeThresholdItem,
  makeTooltip,
  makeXAxis,
  makeYAxis,
  poolColor,
  type ChartContext,
} from "../charts/chartSupport";
import { EChart } from "../charts/EChart";
import { formatClock, formatDecimal, formatInteger } from "../lib/utils";

const CHART_HEIGHT = 128;

const ACTION_ICON = {
  "scale-up": ArrowUp,
  "scale-down": ArrowDown,
  "self-heal": RefreshCw,
} as const;

const ACTION_TONE = {
  "scale-up": "scaling",
  "scale-down": "muted",
  "self-heal": "warning",
} as const;

interface SelectedVm {
  vmId: string;
  name: string;
  service: ServiceName;
}

function cpuThresholds(ctx: ChartContext, target: number, scaleDown: number): Record<string, unknown>[] {
  return [
    makeThresholdItem(ctx, target, "target " + target + "%", ctx.tokens.warning, "insideEndTop"),
    makeThresholdItem(ctx, scaleDown, "scale-in " + scaleDown + "%", ctx.tokens.muted, "insideEndBottom"),
  ];
}

function buildCpuOption(
  ctx: ChartContext,
  points: HistoryPoint[],
  selected: SelectedVm | null,
  target: number | null,
  scaleDown: number | null,
  services: readonly ServiceName[],
): EChartsCoreOption | null {
  if (points.length === 0) return null;
  const { tokens } = ctx;
  const series: Record<string, unknown>[] = [];

  if (selected) {
    const data = points.map((point) => {
      const sample = point.vms.find((item) => item.vmId === selected.vmId);
      return [point.timestamp, sample ? sample.cpuPercent : null] as [number, number | null];
    });
    if (!data.some(([, value]) => value !== null)) return null;
    const color = poolColor(tokens, selected.service);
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
      const data = points.map((point) => {
        const pool = point.pools.find((item) => item.service === service);
        return [point.timestamp, pool ? pool.cpuPercent : null] as [number, number | null];
      });
      if (!data.some(([, value]) => value !== null)) continue;
      const color = poolColor(tokens, service);
      series.push({
        name: SERVICE_META[service].label,
        type: "line",
        showSymbol: false,
        connectNulls: false,
        lineStyle: { width: 1.8, color },
        itemStyle: { color },
        emphasis: { scale: false },
        data,
      });
    }
    if (series.length === 0) return null;
  }

  const markLine = target === null || scaleDown === null ? undefined : makeMarkLine(ctx, cpuThresholds(ctx, target, scaleDown));
  if (markLine) series[0].markLine = markLine;

  return {
    animation: false,
    backgroundColor: "transparent",
    grid: makeGrid({ left: 48, right: 18, top: 22, bottom: 26 }),
    tooltip: makeTooltip(ctx, (value) => formatDecimal(value, 1) + "%"),
    xAxis: makeXAxis(ctx),
    yAxis: makeYAxis(ctx, { unit: "%", min: 0, max: 100, interval: 25 }),
    series,
  } as EChartsCoreOption;
}

function buildWorkersOption(
  ctx: ChartContext,
  points: HistoryPoint[],
  snapshot: DashboardSnapshot,
  services: readonly ServiceName[],
): EChartsCoreOption | null {
  if (points.length === 0) return null;
  const { tokens } = ctx;
  const series: Record<string, unknown>[] = [];
  for (const service of services) {
    const data = points.map((point) => {
      const pool = point.pools.find((item) => item.service === service);
      return [point.timestamp, pool ? pool.runningVms : null] as [number, number | null];
    });
    if (!data.some(([, value]) => value !== null)) continue;
    const color = poolColor(tokens, service);
    series.push({
      name: SERVICE_META[service].label,
      type: "line",
      step: "end",
      showSymbol: false,
      connectNulls: false,
      lineStyle: { width: 2, color },
      itemStyle: { color },
      emphasis: { scale: false },
      data,
    });
  }
  if (series.length === 0) return null;
  const maxWorkers = Math.max(1, ...snapshot.pools.map((pool) => pool.maxVms));
  const markLine = makeMarkLine(ctx, []);
  if (markLine) series[0].markLine = markLine;

  return {
    animation: false,
    backgroundColor: "transparent",
    grid: makeGrid({ left: 48, right: 18, top: 22, bottom: 26 }),
    tooltip: makeTooltip(ctx, (value) => formatInteger(value) + " workers"),
    xAxis: makeXAxis(ctx),
    yAxis: makeYAxis(ctx, { unit: "workers", min: 0, max: maxWorkers, interval: 1 }),
    series,
  } as EChartsCoreOption;
}

function PoolLegend({ ctx, services }: { ctx: ChartContext; services: readonly ServiceName[] }) {
  return (
    <>
      {services.map((service) => (
        <span className="legend-item" key={service}>
          <span className="legend-swatch" style={{ backgroundColor: poolColor(ctx.tokens, service) }} aria-hidden="true" />
          {SERVICE_META[service].label}
        </span>
      ))}
    </>
  );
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
  const identity = findVmIdentity(points, snapshot.vms, selectedVmId);
  const selected: SelectedVm | null = selectedVmId && identity ? { vmId: selectedVmId, ...identity } : null;
  const selectedPool = selected ? snapshot.pools.find((pool) => pool.service === selected.service) : undefined;
  const mixedTargets = new Set(snapshot.pools.map((pool) => pool.targetCpuPercent)).size > 1;
  const target = selectedPool?.targetCpuPercent ?? (mixedTargets ? null : snapshot.pools[0]?.targetCpuPercent ?? CPU_TARGET_PERCENT);
  const scaleDown = selectedPool?.scaleDownCpuPercent ?? (mixedTargets ? null : snapshot.pools[0]?.scaleDownCpuPercent ?? CPU_SCALE_DOWN_PERCENT);
  const services = presentPoolServices(snapshot);
  const cpuOption = buildCpuOption(ctx, points, selected, target, scaleDown, services);
  const workersOption = buildWorkersOption(ctx, points, snapshot, services);
  const orderedEvents = [...events].sort((a, b) => b.timestamp - a.timestamp);
  const rangeLabel = ctx.rangeSeconds === 60 ? "last minute" : ctx.rangeSeconds === 180 ? "last 3 minutes" : "last 5 minutes";

  return (
    <section className="panel scaling-panel" aria-labelledby="scaling-heading">
      <div className="panel-head">
        <div>
          <p className="eyebrow">Autoscaling</p>
          <h2 id="scaling-heading">Pool scaling</h2>
        </div>
        <p className="panel-note">
          {target === null || scaleDown === null
            ? "Per-pool targets · " + rangeLabel
            : "Step lines · " + rangeLabel + " · up >" + target + "% · down <" + scaleDown + "%"}
        </p>
      </div>

      <div className="chart-block">
        <div className="chart-head">
          <h3 className="chart-title">{selected ? selected.name + " CPU vs thresholds" : "Pool CPU vs thresholds"}</h3>
          <div className="chart-legend" aria-label="Legend">
            {selected ? (
              <span className="legend-item">
                <span className="legend-swatch" style={{ backgroundColor: poolColor(ctx.tokens, selected.service) }} aria-hidden="true" />
                {SERVICE_META[selected.service].label}
              </span>
            ) : (
              <PoolLegend ctx={ctx} services={services} />
            )}
            {target === null || scaleDown === null ? (
              <span className="legend-item"><span className="legend-swatch legend-dashed-warning" aria-hidden="true" />Targets vary by pool</span>
            ) : (
              <span className="legend-item"><span className="legend-swatch legend-dashed-warning" aria-hidden="true" />Target {target}%</span>
            )}
            {scaleDown === null ? (
              <span className="legend-item"><span className="legend-swatch legend-dashed-muted" aria-hidden="true" />Scale-in at half target</span>
            ) : (
              <span className="legend-item"><span className="legend-swatch legend-dashed-muted" aria-hidden="true" />Scale-in {scaleDown}%</span>
            )}
          </div>
        </div>
        {cpuOption ? (
          <EChart
            option={cpuOption}
            height={CHART_HEIGHT}
            ariaLabel={(selected ? selected.name : labelList(services.map((service) => SERVICE_META[service].label)) + " pools") + (target === null || scaleDown === null ? " CPU percent with per-pool scale-up targets and half-target scale-in thresholds over the " + rangeLabel + "." : " CPU percent versus the " + target + " percent scale-up target and " + scaleDown + " percent scale-in threshold over the " + rangeLabel + ".")}
          />
        ) : (
          <div className="chart-empty" style={{ height: CHART_HEIGHT + "px" }}>
            {selected ? "No CPU samples for this worker in this window yet." : "No CPU samples in this window yet."}
          </div>
        )}
      </div>

      <div className="chart-block">
        <div className="chart-head">
          <h3 className="chart-title">Running workers per pool</h3>
          <div className="chart-legend" aria-label="Legend">
            <PoolLegend ctx={ctx} services={services} />
          </div>
        </div>
        {workersOption ? (
          <EChart
            option={workersOption}
            height={CHART_HEIGHT}
            ariaLabel={"Running worker VMs per service pool over the " + rangeLabel + ": " + labelList(services.map((service) => SERVICE_META[service].label.toLowerCase())) + "."}
          />
        ) : (
          <div className="chart-empty" style={{ height: CHART_HEIGHT + "px" }}>No worker-count samples in this window yet.</div>
        )}
      </div>

      <div className="events-block">
        <div className="events-head">
          <h3 className="chart-title">Pool events</h3>
          <span className="events-hint">{orderedEvents.length > 0 ? "Select a row to mark that moment on every chart." : "Scaling and self-heal actions will appear here."}</span>
        </div>
        {orderedEvents.length > 0 ? (
          <div className="events-list">
            <div className="event-row event-header" aria-hidden="true">
              <span>Time</span>
              <span>Pool</span>
              <span>Action</span>
              <span>Reason</span>
              <span>To healthy</span>
            </div>
            {orderedEvents.map((event) => {
              const Icon = ACTION_ICON[event.action];
              const tone = ACTION_TONE[event.action];
              const selectedRow = selectedEventId === event.id;
              const poolLabel = SERVICE_META[event.service].label;
              return (
                <button
                  key={event.id}
                  type="button"
                  className={"event-row event-button " + (selectedRow ? "is-selected" : "")}
                  aria-pressed={selectedRow}
                  aria-label={formatClock(event.timestamp) + ", " + poolLabel + " pool, " + eventActionLabel(event.action) + ", " + event.reason + ", " + event.durationSec + " seconds to healthy."}
                  onClick={() => onSelectEvent(selectedRow ? null : event.id)}
                >
                  <span className="event-time">{formatClock(event.timestamp)}</span>
                  <span className="event-pool" style={{ "--pool-color": poolColor(ctx.tokens, event.service) } as CSSProperties}>
                    <span className="event-pool-dot" aria-hidden="true" />
                    <span>{poolLabel}</span>
                  </span>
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
          <div className="events-empty">No pool events in this window yet.</div>
        )}
      </div>
    </section>
  );
}
