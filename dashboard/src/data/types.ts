export type ServiceName = "gateway" | "auth" | "links";

export type VmState =
  | "provisioning"
  | "booting"
  | "healthy"
  | "unhealthy"
  | "draining"
  | "terminating";

export type VmDrainReason = "scale-down" | "self-heal";

export interface VmSpecs {
  instanceType: string;
  vcpu: number;
  memoryGb: number;
  diskGb: number;
}

export interface Vm {
  id: string;
  name: string;
  service: ServiceName;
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
  reason?: VmDrainReason;
}

export interface VmSample {
  vmId: string;
  name: string;
  service: ServiceName;
  slot: number;
  cpuPercent: number;
  memoryPercent: number;
  networkMbps: number;
  latencyMs: number;
}

export interface PoolState {
  service: ServiceName;
  minVms: number;
  maxVms: number;
  desiredVms: number;
  cpuPercent: number;
  targetCpuPercent: number;
  scaleDownCpuPercent: number;
  requestsPerSec: number;
}

export interface PoolHistoryPoint {
  service: ServiceName;
  runningVms: number;
  healthyVms: number;
  desiredVms: number;
  cpuPercent: number;
  memoryPercent: number;
  networkMbps: number;
  latencyMs: number;
  requestsPerSec: number;
}

export type HttpEdgeName = "ingress-gateway" | "gateway-auth" | "gateway-links";

export interface HttpEdgeSample {
  edge: HttpEdgeName;
  requestsPerSec: number;
  p95LatencyMs: number;
  errorRatePercent: number;
}

export interface HistoryPoint {
  timestamp: number;
  requestsPerSec: number;
  p95LatencyMs: number;
  errorRatePercent: number;
  peakPoolCpuPercent: number;
  pools: PoolHistoryPoint[];
  vms: VmSample[];
  httpEdges?: HttpEdgeSample[];
}

export interface GlobalMetrics {
  requestsPerSec: number;
  p95LatencyMs: number;
  errorRatePercent: number;
  peakPoolCpuPercent: number;
  avgCpuPercent: number;
  avgMemoryPercent: number;
  avgLatencyMs: number;
  avgNetworkMbps: number;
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

export type ScalingEventAction = "scale-up" | "scale-down" | "self-heal";

export interface ScalingEvent {
  id: string;
  timestamp: number;
  service: ServiceName;
  action: ScalingEventAction;
  reason: string;
  durationSec: number;
  vmName?: string;
  replacement?: string;
  fromVms?: number;
  toVms?: number;
}

export interface DashboardSnapshot {
  timestamp: number;
  /** Pools configured for the running topology. Auth is optional; gateway and links may be the only entries. */
  pools: PoolState[];
  vms: Vm[];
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

export type SystemPhase = "healthy" | "scaling" | "self-healing" | "critical" | "empty";
