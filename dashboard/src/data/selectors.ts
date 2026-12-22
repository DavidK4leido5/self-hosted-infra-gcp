import type { DashboardSnapshot, ScalingEvent, SystemPhase, Vm, VmState } from "./types";

export const RUNNING_VM_STATES: ReadonlySet<VmState> = new Set(["healthy", "unhealthy", "draining"]);

export function countRunningVms(vms: Vm[]): number {
  return vms.reduce((count, vm) => count + (RUNNING_VM_STATES.has(vm.state) ? 1 : 0), 0);
}

export interface SystemSummary {
  phase: SystemPhase;
  stateLabel: string;
  sentence: string;
  runningCount: number;
  healthyCount: number;
  addingCount: number;
  removingCount: number;
  unhealthyCount: number;
  replacing: boolean;
}

export function summarizeSystem(snapshot: DashboardSnapshot): SystemSummary {
  const { vms, scaling, metrics } = snapshot;
  const healthy = vms.filter((vm) => vm.state === "healthy");
  const unhealthy = vms.filter((vm) => vm.state === "unhealthy");
  const draining = vms.filter((vm) => vm.state === "draining");
  const adding = vms.filter((vm) => vm.state === "provisioning" || vm.state === "booting");
  const removing = vms.filter((vm) => vm.state === "draining" || vm.state === "terminating");
  const runningCount = countRunningVms(vms);
  const cpu = Math.round(metrics.avgCpuPercent);
  const target = scaling.targetCpuPercent;
  const replacing = unhealthy.length > 0 || (draining.length > 0 && adding.length > 0);

  let phase: SystemPhase = "healthy";
  if (vms.length === 0) {
    phase = "empty";
  } else if (healthy.length === 0) {
    phase = "critical";
  } else if (unhealthy.length > 0 || replacing) {
    phase = "degraded";
  } else if (adding.length > 0 || removing.length > 0) {
    phase = "scaling";
  }

  let sentence: string;
  if (vms.length === 0) {
    sentence = "No VMs are reporting. Waiting for the first instance.";
  } else if (healthy.length === 0) {
    sentence = "No healthy VMs are available. Checking the fleet.";
  } else if (unhealthy.length > 0) {
    sentence = "Replacing unhealthy " + unhealthy[0].name + ": CPU is " + cpu + "%, target is " + target + "%.";
  } else if (draining.length > 0 && adding.length > 0) {
    sentence = "Replacing unhealthy " + draining[0].name + ": CPU is " + cpu + "%, target is " + target + "%.";
  } else if (adding.length > 0) {
    sentence = "Adding " + adding.length + (adding.length === 1 ? " VM" : " VMs") + ": CPU is " + cpu + "%, target is " + target + "%.";
  } else if (removing.length > 0) {
    sentence = "Removing " + removing.length + (removing.length === 1 ? " VM" : " VMs") + ": CPU is " + cpu + "%, target is " + target + "%.";
  } else {
    sentence = "All systems healthy. CPU is " + cpu + "%, target is " + target + "%.";
  }

  const stateLabels: Record<SystemPhase, string> = {
    healthy: "Healthy",
    scaling: "Scaling",
    degraded: "Degraded",
    critical: "Critical",
    empty: "Empty",
  };

  return {
    phase,
    stateLabel: stateLabels[phase],
    sentence,
    runningCount,
    healthyCount: healthy.length,
    addingCount: adding.length,
    removingCount: removing.length,
    unhealthyCount: unhealthy.length,
    replacing,
  };
}

export function eventsInWindow(events: ScalingEvent[], start: number, end: number): ScalingEvent[] {
  return events.filter((event) => event.timestamp >= start && event.timestamp <= end);
}

export function eventActionLabel(action: ScalingEvent["action"]): string {
  if (action === "scale-up") return "Scale up";
  if (action === "scale-down") return "Scale down";
  return "Replace";
}
