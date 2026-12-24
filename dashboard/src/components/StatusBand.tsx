import type { LucideIcon } from "lucide-react";
import { ArrowUpDown, CircleAlert, CircleCheck, CircleDashed, RefreshCw } from "lucide-react";
import type { DashboardSnapshot, HistoryPoint, SystemPhase } from "../data/types";
import type { SystemSummary } from "../data/selectors";
import { FIXED_INFRA_VM_COUNT, WORKER_MACHINE_TYPE } from "../data/services";
import { formatDecimal, formatInteger } from "../lib/utils";
import { Sparkline } from "./Sparkline";

const PHASE_ICONS: Record<SystemPhase, LucideIcon> = {
  healthy: CircleCheck,
  scaling: ArrowUpDown,
  "self-healing": RefreshCw,
  critical: CircleAlert,
  empty: CircleDashed,
};

const PHASE_TONE: Record<SystemPhase, string> = {
  healthy: "healthy",
  scaling: "scaling",
  "self-healing": "warning",
  critical: "critical",
  empty: "muted",
};

function sparkValues(history: HistoryPoint[], timestamp: number, key: "requestsPerSec" | "p95LatencyMs" | "errorRatePercent" | "peakPoolCpuPercent"): number[] {
  const since = timestamp - 60000;
  return history.filter((point) => point.timestamp >= since).map((point) => point[key]);
}

export interface StatusBandProps {
  snapshot: DashboardSnapshot;
  summary: SystemSummary;
}

export function StatusBand({ snapshot, summary }: StatusBandProps) {
  const { metrics, history } = snapshot;
  const PhaseIcon = PHASE_ICONS[summary.phase];
  const phaseTone = PHASE_TONE[summary.phase];
  const rpsValues = sparkValues(history, snapshot.timestamp, "requestsPerSec");
  const cpuValues = sparkValues(history, snapshot.timestamp, "peakPoolCpuPercent");
  const p95Values = sparkValues(history, snapshot.timestamp, "p95LatencyMs");
  const errorValues = sparkValues(history, snapshot.timestamp, "errorRatePercent");
  const errorTone = metrics.errorRatePercent >= 1 ? "critical" : "neutral";
  const cpuHot = metrics.peakPoolCpuPercent > summary.targetCpuPercent;

  return (
    <section className="status-band" aria-labelledby="status-heading">
      <div className="status-main">
        <div className="count-block">
          <p className="eyebrow" id="status-heading">Worker VMs</p>
          <div className="count-line" aria-label={summary.runningCount + " of " + summary.maxVms + " worker VMs running"}>
            <span className="count-big">{summary.runningCount}</span>
            <span className="count-of">of {summary.maxVms}</span>
          </div>
        </div>
        <div className="status-copy">
          <div className="status-state-row">
            <span className={"phase-badge tone-" + phaseTone}>
              <PhaseIcon size={18} strokeWidth={1.9} aria-hidden="true" />
              <span>{summary.stateLabel}</span>
            </span>
            <span className="policy-note">
              target {summary.targetCpuPercent}% CPU · scale-in &lt;{summary.scaleDownCpuPercent}% · {WORKER_MACHINE_TYPE} workers · +{FIXED_INFRA_VM_COUNT} fixed infra
            </span>
          </div>
          <p className="status-sentence">{summary.sentence}</p>
        </div>
      </div>

      <div className="headline-metrics" aria-label="Headline metrics over the last 60 seconds">
        <div className="headline-metric">
          <p className="eyebrow">Requests / sec</p>
          <div className="headline-value-row">
            <span className="headline-value">{formatDecimal(metrics.requestsPerSec, 1)}</span>
          </div>
          <Sparkline values={rpsValues} tone="neutral" label={"Requests per second, last 60 seconds. Current " + formatDecimal(metrics.requestsPerSec, 1) + "."} />
        </div>
        <div className="headline-metric">
          <p className="eyebrow">Peak pool CPU</p>
          <div className="headline-value-row">
            <span className={"headline-value " + (cpuHot ? "is-hot" : "")}>{formatDecimal(metrics.peakPoolCpuPercent, 1)}</span>
            <span className="headline-unit">%</span>
          </div>
          <Sparkline values={cpuValues} tone="neutral" label={"Highest pool CPU in percent, last 60 seconds. Current " + formatDecimal(metrics.peakPoolCpuPercent, 1) + " percent against a " + summary.targetCpuPercent + " percent target."} />
        </div>
        <div className="headline-metric">
          <p className="eyebrow">p95 latency</p>
          <div className="headline-value-row">
            <span className="headline-value">{formatInteger(Math.round(metrics.p95LatencyMs))}</span>
            <span className="headline-unit">ms</span>
          </div>
          <Sparkline values={p95Values} tone="neutral" label={"p95 latency in milliseconds, last 60 seconds. Current " + Math.round(metrics.p95LatencyMs) + " milliseconds."} />
        </div>
        <div className="headline-metric">
          <p className="eyebrow">Error rate</p>
          <div className="headline-value-row">
            <span className={"headline-value " + (errorTone === "critical" ? "is-critical" : "")}>{formatDecimal(metrics.errorRatePercent, 2)}</span>
            <span className="headline-unit">%</span>
          </div>
          <Sparkline values={errorValues} tone={errorTone === "critical" ? "critical" : "neutral"} label={"Error rate in percent, last 60 seconds. Current " + formatDecimal(metrics.errorRatePercent, 2) + " percent."} />
        </div>
      </div>
    </section>
  );
}
