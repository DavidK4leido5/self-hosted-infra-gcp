import { useEffect, useRef, useState } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { X } from "lucide-react";
import type { DashboardSnapshot, HistoryPoint, LogEntry, Vm } from "../data/types";
import { CPU_SCALE_DOWN_PERCENT, CPU_TARGET_PERCENT, SERVICE_META, SIDECAR_ADMIN_PORT, SIDECAR_LISTENER, WORKER_MACHINE_TYPE } from "../data/services";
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
import { formatDecimal, formatInteger, formatUptime } from "../lib/utils";
import { VM_STATE_META, VM_TONE } from "../stateMeta";
import { LogRow } from "./LogRow";

interface VmSeriesData {
  cpu: Array<[number, number | null]>;
  memory: Array<[number, number | null]>;
  latency: Array<[number, number | null]>;
  network: Array<[number, number | null]>;
}

function collectVmSeries(points: HistoryPoint[], vmId: string): VmSeriesData | null {
  const data: VmSeriesData = { cpu: [], memory: [], latency: [], network: [] };
  let any = false;
  for (const point of points) {
    const sample = point.vms.find((item) => item.vmId === vmId);
    if (sample) any = true;
    data.cpu.push([point.timestamp, sample ? sample.cpuPercent : null]);
    data.memory.push([point.timestamp, sample ? sample.memoryPercent : null]);
    data.latency.push([point.timestamp, sample ? sample.latencyMs : null]);
    data.network.push([point.timestamp, sample ? sample.networkMbps : null]);
  }
  return any ? data : null;
}

function buildUtilOption(
  ctx: ChartContext,
  vmColor: string,
  target: number,
  scaleDown: number,
  data: VmSeriesData,
): EChartsCoreOption {
  const { tokens } = ctx;
  const thresholds = [
    makeThresholdItem(ctx, target, "target " + target + "%", tokens.warning, "insideEndTop"),
    makeThresholdItem(ctx, scaleDown, "scale-in " + scaleDown + "%", tokens.muted, "insideEndBottom"),
  ];
  return {
    animation: false,
    backgroundColor: "transparent",
    grid: makeGrid({ left: 48, right: 14, top: 22, bottom: 26 }),
    tooltip: makeTooltip(ctx, (value) => formatDecimal(value, 1) + "%"),
    xAxis: makeXAxis(ctx),
    yAxis: makeYAxis(ctx, { unit: "%", min: 0, max: 100, interval: 25 }),
    series: [
      {
        name: "CPU",
        type: "line",
        showSymbol: false,
        connectNulls: false,
        lineStyle: { width: 2, color: vmColor },
        itemStyle: { color: vmColor },
        emphasis: { scale: false },
        data: data.cpu,
        markLine: makeMarkLine(ctx, thresholds),
      },
      {
        name: "Memory",
        type: "line",
        showSymbol: false,
        connectNulls: false,
        lineStyle: { width: 1.5, color: tokens.average, type: [5, 4] },
        itemStyle: { color: tokens.average },
        emphasis: { scale: false },
        data: data.memory,
      },
    ],
  } as EChartsCoreOption;
}

function buildSingleOption(
  ctx: ChartContext,
  vmColor: string,
  data: Array<[number, number | null]>,
  name: string,
  unit: string,
  format: (value: number) => string,
  interval?: number,
  axisFormatter?: (value: number) => string,
): EChartsCoreOption {
  return {
    animation: false,
    backgroundColor: "transparent",
    grid: makeGrid({ left: 48, right: 14, top: 22, bottom: 26 }),
    tooltip: makeTooltip(ctx, format),
    xAxis: makeXAxis(ctx),
    yAxis: makeYAxis(ctx, { unit, min: 0, interval, formatter: axisFormatter }),
    series: [
      {
        name,
        type: "line",
        showSymbol: false,
        connectNulls: false,
        lineStyle: { width: 2, color: vmColor },
        itemStyle: { color: vmColor },
        emphasis: { scale: false },
        data,
        markLine: makeMarkLine(ctx, []),
      },
    ],
  } as EChartsCoreOption;
}

export interface VmDrawerProps {
  vm: Vm;
  snapshot: DashboardSnapshot;
  points: HistoryPoint[];
  ctx: ChartContext;
  logs: LogEntry[];
  onClose: () => void;
  presentation: boolean;
}

export function VmDrawer({ vm, snapshot, points, ctx, logs, onClose, presentation }: VmDrawerProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  const meta = VM_STATE_META[vm.state];
  const StateIcon = meta.Icon;
  const tone = VM_TONE[vm.state];
  const uptime = Math.max(0, Math.floor((snapshot.timestamp - vm.startedAt) / 1000));
  const rangeLabel = ctx.rangeSeconds === 60 ? "last minute" : ctx.rangeSeconds === 180 ? "last 3 minutes" : "last 5 minutes";
  const data = collectVmSeries(points, vm.id);
  const vmLogs = logs.filter((log) => log.vmId === vm.id).slice(-12);
  const pool = snapshot.pools.find((item) => item.service === vm.service);
  const target = pool?.targetCpuPercent ?? CPU_TARGET_PERCENT;
  const scaleDown = pool?.scaleDownCpuPercent ?? CPU_SCALE_DOWN_PERCENT;
  const vmColor = poolColor(ctx.tokens, vm.service);
  const serviceLabel = SERVICE_META[vm.service].label;
  const poolLimit = pool ? pool.minVms + "–" + pool.maxVms + " workers" : "controller-managed";

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const root = dialogRef.current;
      if (!root) return;
      const focusable = Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.tabIndex !== -1);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, [onClose]);

  return (
    <div className="drawer-layer">
      <div className="drawer-scrim" aria-hidden="true" onClick={onClose} />
      <aside
        ref={dialogRef}
        className={"vm-drawer " + (presentation ? "is-presentation" : "")}
        role="dialog"
        aria-modal="true"
        aria-labelledby="vm-drawer-title"
      >
        <header className="drawer-head">
          <div className="drawer-title-group">
            <p className="eyebrow">Worker detail</p>
            <div className="drawer-title-row">
              <h2 id="vm-drawer-title">{vm.name}</h2>
              <span className={"drawer-state tone-" + tone}>
                <StateIcon size={15} strokeWidth={1.9} aria-hidden="true" />
                {meta.label}
              </span>
            </div>
            <p className="drawer-subtitle">
              <span className="drawer-pool-dot" style={{ backgroundColor: vmColor }} aria-hidden="true" />
              {serviceLabel} pool · {WORKER_MACHINE_TYPE} worker · {poolLimit}{vm.service === "gateway" ? " · local Envoy sidecar" : ""}
            </p>
          </div>
          <button ref={closeRef} type="button" className="icon-button" onClick={onClose} aria-label="Close worker details" title="Close (Esc)">
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div className="drawer-body">
          <section className="drawer-section" aria-label="Worker instance specs">
            <h3 className="drawer-section-title">Instance</h3>
            <dl className="spec-grid">
              <div><dt>Service</dt><dd>{serviceLabel} pool</dd></div>
              <div><dt>Type</dt><dd>{vm.specs.instanceType}</dd></div>
              <div><dt>Zone</dt><dd>{vm.zone}</dd></div>
              <div><dt>Private IP</dt><dd>{vm.ipAddress}</dd></div>
              <div><dt>vCPU</dt><dd>{vm.specs.vcpu}</dd></div>
              <div><dt>Memory</dt><dd>{vm.specs.memoryGb} GB</dd></div>
              <div><dt>Disk</dt><dd>{vm.specs.diskGb} GB</dd></div>
              <div><dt>Uptime</dt><dd>{formatUptime(uptime)}</dd></div>
              {vm.service === "gateway" ? <div><dt>Sidecar</dt><dd>Envoy · {SIDECAR_LISTENER}</dd></div> : null}
            </dl>
            <p className="drawer-source-note">
              Controller-managed GCE {vm.specs.instanceType} worker · CPU and memory come from Prometheus scraping this VM's /metrics.
              {vm.service === "gateway"
                ? " /readyz also depends on the local Envoy sidecar /ready on :" + SIDECAR_ADMIN_PORT + "."
                : " Reached directly by gateway sidecars over the VPC; no ingress hairpin."}
            </p>
          </section>

          <section className="drawer-section" aria-label="Worker charts">
            <div className="drawer-section-head">
              <h3 className="drawer-section-title">Trends <span className="drawer-section-note">({rangeLabel})</span></h3>
              <div className="chart-legend">
                <span className="legend-item"><span className="legend-swatch" style={{ backgroundColor: vmColor }} aria-hidden="true" />{vm.name}</span>
                <span className="legend-item"><span className="legend-swatch legend-dashed-text" aria-hidden="true" />Memory</span>
                <span className="legend-item"><span className="legend-swatch legend-dashed-warning" aria-hidden="true" />Target {target}%</span>
                <span className="legend-item"><span className="legend-swatch legend-dashed-muted" aria-hidden="true" />Scale-in {scaleDown}%</span>
              </div>
            </div>

            <div className="drawer-chart">
              <div className="chart-head"><h4 className="chart-title">CPU and memory (%)</h4></div>
              {data ? (
                <EChart
                  option={buildUtilOption(ctx, vmColor, target, scaleDown, data)}
                  height={168}
                  ariaLabel={vm.name + " CPU and memory percentages over the " + rangeLabel + ", with the " + target + " percent CPU target and " + scaleDown + " percent scale-in threshold."}
                />
              ) : (
                <div className="chart-empty" style={{ height: "168px" }}>No CPU or memory samples for {vm.name} in this window.</div>
              )}
            </div>

            <div className="drawer-chart">
              <div className="chart-head"><h4 className="chart-title">Latency (ms)</h4></div>
              {data ? (
                <EChart
                  option={buildSingleOption(ctx, vmColor, data.latency, vm.name + " latency", "ms", (value) => formatInteger(Math.round(value)) + " ms")}
                  height={142}
                  ariaLabel={vm.name + " latency in milliseconds over the " + rangeLabel + "."}
                />
              ) : (
                <div className="chart-empty" style={{ height: "142px" }}>No latency samples for {vm.name} in this window.</div>
              )}
            </div>

            <div className="drawer-chart">
              <div className="chart-head"><h4 className="chart-title">Network (Mbps)</h4></div>
              {data ? (
                <EChart
                  option={buildSingleOption(ctx, vmColor, data.network, vm.name + " network", "Mbps", (value) => formatDecimal(value, 2) + " Mbps", undefined, (value) => formatDecimal(value, 1))}
                  height={142}
                  ariaLabel={vm.name + " network throughput in megabits per second over the " + rangeLabel + "."}
                />
              ) : (
                <div className="chart-empty" style={{ height: "142px" }}>No network samples for {vm.name} in this window.</div>
              )}
            </div>
          </section>

          <section className="drawer-section" aria-label="Worker logs">
            <div className="drawer-section-head">
              <h3 className="drawer-section-title">Logs <span className="drawer-section-note">(latest {vmLogs.length})</span></h3>
            </div>
            {vmLogs.length > 0 ? (
              <div className="drawer-logs">
                {vmLogs.map((log) => (
                  <LogRow
                    key={log.id}
                    log={log}
                    expanded={expandedLogId === log.id}
                    onToggle={(id) => setExpandedLogId((current) => (current === id ? null : id))}
                  />
                ))}
              </div>
            ) : (
              <p className="drawer-empty">No log entries for this worker yet.</p>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}
