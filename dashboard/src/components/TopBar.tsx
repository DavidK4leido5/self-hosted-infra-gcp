import type { LucideIcon } from "lucide-react";
import {
  Activity,
  Clock3,
  FlaskConical,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Moon,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Sun,
  Wifi,
  WifiOff,
} from "lucide-react";
import type { DashboardSource, EffectiveStatus } from "../data/types";
import type { DashboardData } from "../data/useDashboard";
import type { Theme } from "../theme";
import { EFFECTIVE_STATUS_META } from "../stateMeta";

export const TIME_RANGES = [
  { seconds: 60, label: "1m" },
  { seconds: 180, label: "3m" },
  { seconds: 300, label: "5m" },
] as const;

const STATUS_ICONS: Record<EffectiveStatus, LucideIcon> = {
  live: Wifi,
  connecting: LoaderCircle,
  reconnecting: RefreshCw,
  disconnected: WifiOff,
  stale: Clock3,
  paused: Pause,
};

export interface TopBarProps {
  source: DashboardSource;
  data: DashboardData;
  theme: Theme;
  presentation: boolean;
  rangeSeconds: number;
  onRangeChange: (seconds: number) => void;
  onToggleTheme: () => void;
  onTogglePause: () => void;
  onReplay: () => void;
  onTogglePresentation: () => void;
}

function FleetMark() {
  return (
    <svg className="fleet-mark" viewBox="0 0 28 28" width="28" height="28" aria-hidden="true">
      <rect x="2" y="3" width="24" height="22" rx="4" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <rect x="8" y="8" width="3" height="12" rx="1" fill="currentColor" />
      <rect x="13" y="8" width="3" height="12" rx="1" fill="currentColor" opacity="0.62" />
      <rect x="18" y="8" width="3" height="12" rx="1" fill="currentColor" opacity="0.36" />
    </svg>
  );
}

export function TopBar({
  source,
  data,
  theme,
  presentation,
  rangeSeconds,
  onRangeChange,
  onToggleTheme,
  onTogglePause,
  onReplay,
  onTogglePresentation,
}: TopBarProps) {
  const status = data.status;
  const meta = EFFECTIVE_STATUS_META[status];
  const StatusIcon = STATUS_ICONS[status];
  const canPause = data.snapshot !== null && status !== "disconnected";
  const isMock = source.kind === "mock";
  const themeLabel = theme === "dark" ? "Light" : "Dark";
  const ThemeIcon = theme === "dark" ? Sun : Moon;

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="brand-group">
          <div className="brand">
            <FleetMark />
            <div className="brand-copy">
              <h1>Shortener Fleet</h1>
              <p>Anycast ingress · VM pool control room</p>
            </div>
          </div>
          <span className={"source-chip " + (isMock ? "is-mock" : "")} title={isMock ? "Mock data: a scripted 3-minute story with an anycast NLB, Envoy ingress pair, gateway sidecars, CPU autoscaling, and self-heal. Add ?state=loading, empty, disconnected, reconnecting, or stale to preview connection states." : "Snapshot API source"}>
            {isMock ? <FlaskConical size={13} aria-hidden="true" /> : <Activity size={13} aria-hidden="true" />}
            {isMock ? "Mock data" : "API source"}
          </span>
        </div>

        <div className="topbar-controls">
          <span
            className={"conn-pill tone-" + meta.tone}
            title={"Data connection: " + meta.label}
          >
            <StatusIcon size={14} strokeWidth={1.9} aria-hidden="true" />
            <span>{meta.label}</span>
          </span>
          <span className="sr-only" role="status" aria-live="polite">
            {"Data connection: " + meta.label}
          </span>

          {isMock ? (
            <button
              type="button"
              className="icon-text-button hide-present"
              onClick={onReplay}
              title="Replay the mock story"
              aria-label="Replay the mock story"
            >
              <RotateCcw size={14} aria-hidden="true" />
              <span>Replay</span>
            </button>
          ) : null}

          <div className="topbar-divider hide-present" aria-hidden="true" />

          <div className="range-group hide-present" role="group" aria-label="Time range">
            {TIME_RANGES.map((range) => (
              <button
                key={range.seconds}
                type="button"
                className={"range-button " + (rangeSeconds === range.seconds ? "is-active" : "")}
                aria-pressed={rangeSeconds === range.seconds}
                onClick={() => onRangeChange(range.seconds)}
              >
                {range.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={"control-button hide-present " + (data.paused ? "is-paused" : "")}
            onClick={onTogglePause}
            disabled={!canPause}
            aria-pressed={data.paused}
            aria-label={data.paused ? "Resume live feed" : "Pause live feed"}
            title={data.paused ? "Resume live feed" : "Pause live feed"}
          >
            {data.paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
            <span>{data.paused ? "Resume" : "Pause"}</span>
          </button>

          <button
            type="button"
            className="control-button hide-present"
            onClick={onToggleTheme}
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          >
            <ThemeIcon size={14} aria-hidden="true" />
            <span>{themeLabel}</span>
          </button>

          <button
            type="button"
            className={"control-button present-button " + (presentation ? "is-exit" : "hide-present")}
            onClick={onTogglePresentation}
            aria-label={presentation ? "Exit presentation mode (F or Escape)" : "Enter presentation mode (F)"}
            title={presentation ? "Exit presentation mode (F or Escape)" : "Presentation mode (F)"}
          >
            {presentation ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
            <span>{presentation ? "Exit presentation" : "Present"}</span>
            {!presentation ? <kbd>F</kbd> : null}
          </button>
        </div>
      </div>
    </header>
  );
}
