export type VmState =
  | "provisioning"
  | "booting"
  | "healthy"
  | "unhealthy"
  | "draining"
  | "terminating";

export interface VmSpecs {
  instanceType: string;
  vcpu: number;
  memoryGb: number;
  diskGb: number;
}

export interface Vm {
  id: string;
  name: string;
  slot: number;
  state: VmState;
  cpuPercent: number;
  memoryPercent: number;
  networkMbps: number;
  latencyMs: number;
  ipAddress: string;
  zone: string;
  specs: VmSpecs;
  startedAt: number;
}

export interface VmSample {
  vmId: string;
  name: string;
  slot: number;
  cpuPercent: number;
  memoryPercent: number;
  networkMbps: number;
  latencyMs: number;
}

export interface HistoryPoint {
  timestamp: number;
  runningVms: number;
  targetVms: number;
  requestsPerSec: number;
  p95LatencyMs: number;
  errorRatePercent: number;
  avgCpuPercent: number;
  avgMemoryPercent: number;
  avgLatencyMs: number;
  avgNetworkMbps: number;
  vms: VmSample[];
}

export interface GlobalMetrics {
  requestsPerSec: number;
  p95LatencyMs: number;
  errorRatePercent: number;
  avgCpuPercent: number;
  avgMemoryPercent: number;
  avgLatencyMs: number;
  avgNetworkMbps: number;
}

export interface ScalingState {
  minVms: number;
  maxVms: number;
  targetCpuPercent: number;
  desiredVms: number;
}

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  id: string;
  timestamp: number;
  vmId: string | null;
  vmName: string;
  level: LogLevel;
  message: string;
  fields: Record<string, unknown>;
}

export type ScalingEventAction = "scale-up" | "scale-down" | "replace";

export interface ScalingEvent {
  id: string;
  timestamp: number;
  action: ScalingEventAction;
  reason: string;
  durationSec: number;
  vmName?: string;
  fromVms?: number;
  toVms?: number;
}

export interface DashboardSnapshot {
  timestamp: number;
  vms: Vm[];
  scaling: ScalingState;
  metrics: GlobalMetrics;
  history: HistoryPoint[];
  events: ScalingEvent[];
  logs: LogEntry[];
}

export type ConnectionState = "connecting" | "live" | "reconnecting" | "disconnected";

export type EffectiveStatus =
  | "connecting"
  | "live"
  | "reconnecting"
  | "disconnected"
  | "stale"
  | "paused";

export interface DashboardSourceListener {
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  onConnection: (state: ConnectionState) => void;
}

export interface DashboardSource {
  kind: "mock" | "api";
  label: string;
  connect: (listener: DashboardSourceListener) => () => void;
}

export type SystemPhase = "healthy" | "scaling" | "degraded" | "critical" | "empty";
