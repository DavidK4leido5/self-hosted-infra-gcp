import { X } from "lucide-react";
import type { DashboardSnapshot, HistoryPoint } from "../data/types";
import type { ChartContext } from "../charts/chartSupport";
import { poolColor } from "../charts/chartSupport";
import { findVmIdentity, presentPoolServices } from "../data/selectors";
import { SERVICE_META } from "../data/services";
import { METRIC_DEFINITIONS, MetricChart, type MetricSelection } from "./MetricChart";

export interface MetricsPanelProps {
  ctx: ChartContext;
  snapshot: DashboardSnapshot;
  points: HistoryPoint[];
  selectedVmId: string | null;
  onClearVmFilter: () => void;
}

export function MetricsPanel({ ctx, snapshot, points, selectedVmId, onClearVmFilter }: MetricsPanelProps) {
  const identity = findVmIdentity(points, snapshot.vms, selectedVmId);
  const selected: MetricSelection | null = selectedVmId && identity ? { vmId: selectedVmId, ...identity } : null;
  const showAverage = !selected;
  const services = presentPoolServices(snapshot);

  return (
    <section className="panel metrics-panel" aria-labelledby="metrics-heading">
      <div className="panel-head metrics-head">
        <div>
          <p className="eyebrow">Prometheus</p>
          <h2 id="metrics-heading">Metrics</h2>
        </div>
        <div className="metrics-head-tools">
          {selected ? (
            <button type="button" className="filter-chip" onClick={onClearVmFilter} aria-label={"Clear worker filter for " + selected.name}>
              <span>Filtering <strong>{selected.name}</strong></span>
              <X size={13} aria-hidden="true" />
            </button>
          ) : (
            <span className="panel-note">Pool averages · click a worker to isolate its /metrics samples</span>
          )}
        </div>
      </div>

      <div className="metrics-legend" aria-label="Metric series legend">
        {selected ? (
          <span className="legend-item">
            <span className="legend-swatch" style={{ backgroundColor: poolColor(ctx.tokens, selected.service) }} aria-hidden="true" />
            {selected.name}
            <span className="legend-context">· {SERVICE_META[selected.service].label} worker</span>
          </span>
        ) : (
          <>
            {services.map((service) => (
              <span key={service} className="legend-item">
                <span className="legend-swatch" style={{ backgroundColor: poolColor(ctx.tokens, service) }} aria-hidden="true" />
                {SERVICE_META[service].label}
              </span>
            ))}
            {showAverage ? (
              <span className="legend-item legend-average">
                <span className="legend-swatch legend-dashed-text" aria-hidden="true" />
                Average
              </span>
            ) : null}
          </>
        )}
      </div>

      <div className="metrics-grid">
        {METRIC_DEFINITIONS.map((definition) => (
          <div key={definition.key} className="metrics-cell">
            <MetricChart
              ctx={ctx}
              points={points}
              definition={definition}
              selected={selected}
              showAverage={showAverage}
              services={services}
              height={164}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
