import type { LucideIcon } from "lucide-react";
import {
  ArrowDownToLine,
  CircleCheck,
  CircleX,
  Link2,
  LoaderCircle,
  Network,
  Power,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import type { EffectiveStatus, ServiceName, SystemPhase, VmState } from "./data/types";

export type ToneName = "healthy" | "scaling" | "warning" | "critical" | "muted";

export const VM_TONE: Record<VmState, ToneName> = {
  provisioning: "scaling",
  booting: "scaling",
  healthy: "healthy",
  unhealthy: "critical",
  draining: "warning",
  terminating: "muted",
};

export interface VmStateMeta {
  label: string;
  Icon: LucideIcon;
  description: string;
}

export const VM_STATE_META: Record<VmState, VmStateMeta> = {
  provisioning: { label: "Provisioning", Icon: LoaderCircle, description: "Instance is being provisioned" },
  booting: { label: "Booting", Icon: Power, description: "Instance is booting" },
  healthy: { label: "Healthy", Icon: CircleCheck, description: "Instance is healthy and serving" },
  unhealthy: { label: "Unhealthy", Icon: TriangleAlert, description: "Instance failed health checks" },
  draining: { label: "Draining", Icon: ArrowDownToLine, description: "Connections are draining" },
  terminating: { label: "Terminating", Icon: CircleX, description: "Instance is terminating" },
};

export const VM_STATE_ORDER: VmState[] = [
  "provisioning",
  "booting",
  "healthy",
  "unhealthy",
  "draining",
  "terminating",
];

export const SERVICE_ICONS: Record<ServiceName, LucideIcon> = {
  gateway: Network,
  auth: ShieldCheck,
  links: Link2,
};

export const PHASE_META: Record<SystemPhase, { label: string; tone: ToneName }> = {
  healthy: { label: "Healthy", tone: "healthy" },
  scaling: { label: "Scaling", tone: "scaling" },
  "self-healing": { label: "Self-healing", tone: "warning" },
  critical: { label: "Critical", tone: "critical" },
  empty: { label: "Empty", tone: "muted" },
};

export const EFFECTIVE_STATUS_META: Record<EffectiveStatus, { label: string; tone: "healthy" | "warning" | "critical" | "muted" | "scaling" }> = {
  live: { label: "Live", tone: "healthy" },
  connecting: { label: "Connecting", tone: "muted" },
  reconnecting: { label: "Reconnecting", tone: "warning" },
  disconnected: { label: "Disconnected", tone: "critical" },
  stale: { label: "Stale", tone: "warning" },
  paused: { label: "Paused", tone: "warning" },
};
