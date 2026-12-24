import type { CSSProperties } from "react";
import type { LucideIcon } from "lucide-react";
import { Clock3, LoaderCircle, Pause, RefreshCw, WifiOff } from "lucide-react";
import type { EffectiveStatus, ServiceName } from "../data/types";
import { POOL_LIMITS } from "../data/services";
import { formatAge } from "../lib/utils";

// API topology is unknown until the first snapshot lands; the deployed reduced topology is gateway + links.
const API_LOADING_SERVICES: readonly ServiceName[] = ["gateway", "links"];

export function LoadingDashboard({ services = API_LOADING_SERVICES }: { services?: readonly ServiceName[] }) {
  const lanes = services.map((service) => ({ service, max: POOL_LIMITS[service].maxVms }));
  return (
    <div className="page-shell" aria-busy="true">
      <p className="sr-only" role="status">Loading dashboard data.</p>
      <section className="status-band loading-band" aria-label="Loading status">
        <div className="status-main">
          <div className="count-block">
            <p className="eyebrow">Worker VMs</p>
            <div className="skeleton sk-count" aria-hidden="true" />
          </div>
          <div className="status-copy">
            <span className="loading-pill"><LoaderCircle size={15} strokeWidth={1.9} aria-hidden="true" />Connecting to telemetry</span>
            <div className="skeleton sk-line sk-wide" aria-hidden="true" />
            <div className="skeleton sk-line sk-mid" aria-hidden="true" />
          </div>
        </div>
        <div className="headline-metrics" aria-hidden="true">
          {[0, 1, 2, 3].map((item) => (
            <div className="headline-metric" key={item}>
              <div className="skeleton sk-label" />
              <div className="skeleton sk-value" />
              <div className="skeleton sk-spark" />
            </div>
          ))}
        </div>
      </section>

      <section className="fleet-band pools-band" aria-label="Loading service pools">
        <div className="section-head">
          <div>
            <p className="eyebrow">Worker pools</p>
            <h2>Service pools</h2>
          </div>
          <span className="section-hint">Waiting for the first worker snapshot.</span>
        </div>
        <div className="pools-list">
          {lanes.map((lane) => (
            <div className="pool-lane" key={lane.service} data-service={lane.service}>
              <div className="pool-head">
                <div className="skeleton sk-pool-title" />
                <div className="skeleton sk-pool-line" />
                <div className="skeleton sk-pool-meter" />
                <div className="skeleton sk-pool-line sk-pool-line-short" />
              </div>
              <div className="pool-slots" style={{ "--pool-max": lane.max } as CSSProperties}>
                {Array.from({ length: Math.min(2, lane.max) }, (_, slot) => (
                  <div key={slot} className="fleet-slot fleet-slot-empty fleet-slot-loading" aria-hidden="true">
                    <div className="skeleton sk-slot-line" />
                    <div className="skeleton sk-slot-bar" />
                    <div className="skeleton sk-slot-bar" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      <div className="main-grid row-one" aria-hidden="true">
        <section className="panel loading-panel">
          <div className="panel-head"><div><div className="skeleton sk-label" /><div className="skeleton sk-heading" /></div></div>
          <div className="skeleton sk-canvas" />
        </section>
        <section className="panel loading-panel">
          <div className="panel-head"><div><div className="skeleton sk-label" /><div className="skeleton sk-heading" /></div></div>
          <div className="skeleton sk-chart" />
          <div className="skeleton sk-chart" />
        </section>
      </div>
      <div className="main-grid row-two" aria-hidden="true">
        <section className="panel loading-panel">
          <div className="panel-head"><div><div className="skeleton sk-label" /><div className="skeleton sk-heading" /></div></div>
          <div className="loading-grid">
            <div className="skeleton sk-chart" />
            <div className="skeleton sk-chart" />
            <div className="skeleton sk-chart" />
            <div className="skeleton sk-chart" />
          </div>
        </section>
        <section className="panel loading-panel">
          <div className="panel-head"><div><div className="skeleton sk-label" /><div className="skeleton sk-heading" /></div></div>
          {[0, 1, 2, 3, 4, 5, 6].map((row) => <div className="skeleton sk-log-line" key={row} />)}
        </section>
      </div>
    </div>
  );
}

export interface ConnectionFallbackProps {
  status: "disconnected" | "reconnecting";
  presentation: boolean;
  onReload: () => void;
}

export function ConnectionFallback({ status, presentation, onReload }: ConnectionFallbackProps) {
  const isDisconnected = status === "disconnected";
  const Icon: LucideIcon = isDisconnected ? WifiOff : RefreshCw;
  return (
    <div className="page-shell">
      <section className={"connection-fallback panel tone-" + (isDisconnected ? "critical" : "warning")} role={isDisconnected ? "alert" : "status"}>
        <span className="fallback-icon" aria-hidden="true"><Icon size={26} strokeWidth={1.7} /></span>
        <p className="eyebrow">Telemetry source</p>
        <h2>{isDisconnected ? "No connection to telemetry" : "Reconnecting to telemetry"}</h2>
        <p className="fallback-copy">
          {isDisconnected
            ? "The dashboard cannot reach its data source. No live values are being shown."
            : "The connection was interrupted. The dashboard will resume when the source responds."}
        </p>
        <button type="button" className={"control-button " + (presentation ? "hide-present" : "")} onClick={onReload}>
          <RefreshCw size={14} aria-hidden="true" />
          Reload dashboard
        </button>
      </section>
    </div>
  );
}

export interface ConnectionBannerProps {
  status: Extract<EffectiveStatus, "stale" | "paused" | "reconnecting" | "disconnected">;
  ageMs: number | null;
  onResume: () => void;
}

export function ConnectionBanner({ status, ageMs, onResume }: ConnectionBannerProps) {
  const isPaused = status === "paused";
  const isDisconnected = status === "disconnected";
  const Icon: LucideIcon = status === "paused" ? Pause : status === "reconnecting" ? RefreshCw : status === "stale" ? Clock3 : WifiOff;
  const tone = isDisconnected ? "critical" : "warning";
  const title = isPaused ? "Live feed paused." : status === "stale" ? "Data is stale." : status === "reconnecting" ? "Reconnecting to telemetry." : "Disconnected from telemetry.";
  const ageText = ageMs === null ? "Last update unknown." : "Last update " + formatAge(ageMs) + " ago.";
  const suffix = isPaused ? "Values below are frozen." : "Values below are not live.";
  return (
    <div className={"connection-banner tone-" + tone} role="group" aria-label={title + " " + ageText + " " + suffix}>
      <Icon size={16} strokeWidth={1.9} aria-hidden="true" />
      <p><strong>{title}</strong> <span>{ageText} {suffix}</span></p>
      {isPaused ? (
        <button type="button" className="control-button hide-present" onClick={onResume}>
          <RefreshCw size={14} aria-hidden="true" />
          Resume feed
        </button>
      ) : null}
    </div>
  );
}
