import { X } from "lucide-react";
import type { DashboardSnapshot, HistoryPoint } from "../data/types";
import type { ChartContext, VmMeta } from "../charts/chartSupport";
import { collectVmMeta } from "../charts/chartSupport";
import { METRIC_DEFINITIONS, MetricChart } from "./MetricChart";

export interface MetricsPanelProps {
  ctx: ChartContext;
  snapshot: DashboardSnapshot;
  points: HistoryPoint[];
  selectedVmId: string | null;
  onClearVmFilter: () => void;
}

export function MetricsPanel({ ctx, snapshot, points, selectedVmId, onClearVmFilter }: MetricsPanelProps) {
  const allMetas = collectVmMeta(points, snapshot.vms, ctx.tokens);
  const selectedVm = snapshot.vms.find((vm) => vm.id === selectedVmId) ?? null;
  const selectedMeta: VmMeta | null = selectedVm
    ? {
        vmId: selectedVm.id,
        name: selectedVm.name,
        slot: selectedVm.slot,
        color: ctx.tokens.series[selectedVm.slot % ctx.tokens.series.length],
      }
    : (allMetas.find((meta) => meta.vmId === selectedVmId) ?? null);
  const visibleMetas = selectedVmId ? (selectedMeta ? [selectedMeta] : []) : allMetas;
  const showAverage = !selectedVmId;
  const selectedName = selectedMeta?.name ?? selectedVmId;

  return (
    <section className="panel metrics-panel" aria-labelledby="metrics-heading">
      <div className="panel-head metrics-head">
        <div>
          <p className="eyebrow">Telemetry</p>
          <h2 id="metrics-heading">Metrics</h2>
        </div>
        <div className="metrics-head-tools">
          {selectedName ? (
            <button type="button" className="filter-chip" onClick={onClearVmFilter} aria-label={"Clear VM filter for " + selectedName}>
              <span>Filtering <strong>{selectedName}</strong></span>
              <X size={13} aria-hidden="true" />
            </button>
          ) : (
            <span className="panel-note">Shared crosshair · event markers follow the selection</span>
          )}
        </div>
      </div>

      <div className="metrics-legend" aria-label="Metric series legend">
        {visibleMetas.map((meta) => (
          <span key={meta.vmId} className="legend-item">
            <span className="legend-swatch" style={{ backgroundColor: meta.color }} aria-hidden="true" />
            {meta.name}
          </span>
        ))}
        {showAverage ? (
          <span className="legend-item legend-average">
            <span className="legend-swatch legend-dashed-text" aria-hidden="true" />
            Average
          </span>
        ) : null}
        {visibleMetas.length === 0 && !showAverage ? (
          <span className="legend-empty">No metric series in this window.</span>
        ) : null}
      </div>

      <div className="metrics-grid">
        {METRIC_DEFINITIONS.map((definition) => (
          <div key={definition.key} className="metrics-cell">
            <MetricChart
              ctx={ctx}
              points={points}
              definition={definition}
              metas={visibleMetas}
              showAverage={showAverage}
              height={164}
              selectedVmName={selectedName}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
