import {
  CPU_SCALE_DOWN_PERCENT,
  CPU_TARGET_PERCENT,
  POOL_LIMITS,
  SERVICE_META,
  SERVICE_ORDER,
} from "./services";
import type {
  DashboardSnapshot,
  HistoryPoint,
  PoolState,
  ScalingEvent,
  ServiceName,
  SystemPhase,
  Vm,
  VmState,
} from "./types";

export const RUNNING_VM_STATES: ReadonlySet<VmState> = new Set(["healthy", "unhealthy", "draining"]);

export function countRunningVms(vms: Vm[]): number {
  return vms.reduce((count, vm) => count + (RUNNING_VM_STATES.has(vm.state) ? 1 : 0), 0);
}

export type PoolPhase = "healthy" | "scaling-up" | "scaling-down" | "self-healing" | "critical" | "empty";

export interface PoolSummary {
  service: ServiceName;
  label: string;
  role: string;
  pool: PoolState;
  vms: Vm[];
  minVms: number;
  maxVms: number;
  desiredVms: number;
  targetCpuPercent: number;
  scaleDownCpuPercent: number;
  runningCount: number;
  healthyCount: number;
  addingCount: number;
  removingCount: number;
  unhealthyCount: number;
  selfHealingCount: number;
  phase: PoolPhase;
}

function fallbackPool(service: ServiceName, vms: Vm[]): PoolState {
  const limits = POOL_LIMITS[service];
  return {
    service,
    minVms: limits.minVms,
    maxVms: limits.maxVms,
    desiredVms: Math.max(limits.minVms, countRunningVms(vms)),
    cpuPercent: 0,
    targetCpuPercent: CPU_TARGET_PERCENT,
    scaleDownCpuPercent: CPU_SCALE_DOWN_PERCENT,
    requestsPerSec: 0,
  };
}

export function summarizePool(service: ServiceName, pool: PoolState | undefined, vms: Vm[]): PoolSummary {
  const mine = vms.filter((vm) => vm.service === service);
  const normalized = pool ?? fallbackPool(service, mine);
  const healthy = mine.filter((vm) => vm.state === "healthy");
  const unhealthy = mine.filter((vm) => vm.state === "unhealthy");
  const adding = mine.filter((vm) => vm.state === "provisioning" || vm.state === "booting");
  const removing = mine.filter((vm) => vm.state === "draining" || vm.state === "terminating");
  const selfHealingRemoving = removing.filter((vm) => vm.reason === "self-heal");
  const selfHealingCount = unhealthy.length + selfHealingRemoving.length;

  let phase: PoolPhase = "healthy";
  if (healthy.length === 0) {
    phase = mine.length === 0 ? "empty" : "critical";
  } else if (selfHealingCount > 0) {
    phase = "self-healing";
  } else if (adding.length > 0) {
    phase = "scaling-up";
  } else if (removing.length > 0) {
    phase = "scaling-down";
  }

  return {
    service,
    label: SERVICE_META[service].label,
    role: SERVICE_META[service].role,
    pool: normalized,
    vms: mine,
    minVms: normalized.minVms,
    maxVms: normalized.maxVms,
    desiredVms: normalized.desiredVms,
    targetCpuPercent: normalized.targetCpuPercent,
    scaleDownCpuPercent: normalized.scaleDownCpuPercent,
    runningCount: mine.filter((vm) => RUNNING_VM_STATES.has(vm.state)).length,
    healthyCount: healthy.length,
    addingCount: adding.length,
    removingCount: removing.length,
    unhealthyCount: unhealthy.length,
    selfHealingCount,
    phase,
  };
}

export function summarizePools(snapshot: DashboardSnapshot): PoolSummary[] {
  return presentPoolServices(snapshot).map((service) =>
    summarizePool(service, snapshot.pools.find((pool) => pool.service === service), snapshot.vms),
  );
}

/** Services configured for the running topology, in stable display order. Auth may be absent. */
export function presentPoolServices(snapshot: Pick<DashboardSnapshot, "pools">): ServiceName[] {
  const present = new Set(snapshot.pools.map((pool) => pool.service));
  return SERVICE_ORDER.filter((service) => present.has(service));
}

export interface SystemSummary {
  phase: SystemPhase;
  stateLabel: string;
  sentence: string;
  pools: PoolSummary[];
  runningCount: number;
  maxVms: number;
  healthyCount: number;
  addingCount: number;
  removingCount: number;
  unhealthyCount: number;
  selfHealingCount: number;
  targetCpuPercent: number;
  scaleDownCpuPercent: number;
  policyNote: string;
}

export function labelList(labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? "";
  if (labels.length === 2) return labels[0] + " and " + labels[1];
  return labels.slice(0, -1).join(", ") + ", and " + labels[labels.length - 1];
}

function namesOf(vms: Vm[]): string {
  return labelList(vms.map((vm) => vm.name));
}

const STATE_LABELS: Record<SystemPhase, string> = {
  healthy: "Healthy",
  scaling: "Scaling",
  "self-healing": "Self-healing",
  critical: "Critical",
  empty: "Empty",
};

export function summarizeSystem(snapshot: DashboardSnapshot): SystemSummary {
  const pools = summarizePools(snapshot);
  const runningCount = pools.reduce((total, pool) => total + pool.runningCount, 0);
  const maxVms = pools.reduce((total, pool) => total + pool.maxVms, 0);
  const healthyCount = pools.reduce((total, pool) => total + pool.healthyCount, 0);
  const addingCount = pools.reduce((total, pool) => total + pool.addingCount, 0);
  const removingCount = pools.reduce((total, pool) => total + pool.removingCount, 0);
  const unhealthyCount = pools.reduce((total, pool) => total + pool.unhealthyCount, 0);
  const selfHealingCount = pools.reduce((total, pool) => total + pool.selfHealingCount, 0);
  const targetCpuPercent = pools[0]?.pool.targetCpuPercent ?? CPU_TARGET_PERCENT;
  const scaleDownCpuPercent = pools[0]?.pool.scaleDownCpuPercent ?? CPU_SCALE_DOWN_PERCENT;
  const policyNote =
    new Set(pools.map((pool) => pool.targetCpuPercent)).size > 1
      ? "targets " + labelList(pools.map((pool) => pool.label.toLowerCase() + " " + pool.targetCpuPercent + "%")) + " / scale-in at half target"
      : "target " + targetCpuPercent + "% CPU / scale-in <" + scaleDownCpuPercent + "%";

  let phase: SystemPhase = "healthy";
  if (snapshot.vms.length === 0) {
    phase = "empty";
  } else if (pools.some((pool) => pool.healthyCount === 0)) {
    phase = "critical";
  } else if (selfHealingCount > 0) {
    phase = "self-healing";
  } else if (addingCount > 0 || removingCount > 0) {
    phase = "scaling";
  }

  let sentence: string;
  if (phase === "empty") {
    sentence = "No worker VMs are reporting. Waiting for the controller to create the first pool members.";
  } else if (phase === "critical") {
    const missing = pools.find((pool) => pool.healthyCount === 0);
    sentence = (missing?.label ?? "A") + " pool has no healthy workers. Controller is replacing capacity.";
  } else if (phase === "self-healing") {
    const affected = pools.filter((pool) => pool.selfHealingCount > 0);
    const labels = labelList(affected.map((pool) => pool.label.toLowerCase()));
    if (affected.length > 1) {
      sentence = "Self-healing " + labels + ": controller is replacing workers.";
    } else {
      const pool = affected[0];
      const unhealthy = pool.vms.filter((vm) => vm.state === "unhealthy");
      const adding = pool.vms.filter((vm) => vm.state === "provisioning" || vm.state === "booting");
      const selfDraining = pool.vms.filter(
        (vm) => (vm.state === "draining" || vm.state === "terminating") && vm.reason === "self-heal",
      );
      if (adding.length > 0 && selfDraining.length > 0) {
        const verb = adding[0].state === "provisioning" ? "is provisioning" : "is booting";
        sentence = "Self-healing " + labels + ": " + selfDraining[0].name + " is draining while replacement " + adding[0].name + " " + verb + ".";
      } else if (unhealthy.length > 0) {
        sentence = "Self-healing " + labels + ": " + unhealthy[0].name + " failed health checks. Controller is replacing it.";
      } else if (selfDraining.length > 0) {
        sentence = "Self-healing " + labels + ": " + selfDraining[0].name + " is terminating after replacement.";
      } else {
        sentence = "Self-healing " + labels + ": controller is replacing a worker.";
      }
    }
  } else if (phase === "scaling") {
    const addingPools = pools.filter((pool) => pool.addingCount > 0 && pool.selfHealingCount === 0);
    const removingPools = pools.filter(
      (pool) => pool.removingCount > 0 && pool.addingCount === 0 && pool.selfHealingCount === 0,
    );
    const addingVms = addingPools.flatMap((pool) => pool.vms.filter((vm) => vm.state === "provisioning" || vm.state === "booting"));
    const removingVms = removingPools.flatMap((pool) => pool.vms.filter((vm) => vm.state === "draining" || vm.state === "terminating"));
    const addLabels = addingPools.map((pool) => pool.label.toLowerCase());
    const remLabels = removingPools.map((pool) => pool.label.toLowerCase());
    if (addingPools.length > 0 && removingPools.length > 0) {
      sentence = "Scaling " + labelList(addLabels) + " up and " + labelList(remLabels) + " down. Adding " + namesOf(addingVms) + "; draining " + namesOf(removingVms) + ".";
    } else if (addingPools.length > 0) {
      const lead = addingPools[0];
      const cpu = Math.round(lead.pool.cpuPercent);
      if (addingPools.length === 1) {
        sentence =
          cpu >= lead.targetCpuPercent
            ? "Scaling " + labelList(addLabels) + ": CPU is " + cpu + "%, above the " + lead.targetCpuPercent + "% target. Adding " + namesOf(addingVms) + "."
            : "Scaling " + labelList(addLabels) + ": adding " + namesOf(addingVms) + " to the pool.";
      } else {
        sentence = "Scaling " + labelList(addLabels) + ": CPU is above the " + lead.targetCpuPercent + "% target. Adding " + namesOf(addingVms) + ".";
      }
    } else {
      const lead = removingPools[0];
      const draining = removingVms.find((vm) => vm.state === "draining");
      const tail = removingVms.length > 0 ? " " + namesOf(removingVms) + (draining ? " is draining." : " is terminating.") : "";
      if (removingPools.length === 1) {
        sentence = "Scaling down " + labelList(remLabels) + ": CPU held below the " + lead.scaleDownCpuPercent + "% scale-in threshold." + tail;
      } else {
        sentence = "Scaling down " + labelList(remLabels) + ": CPU held below the " + lead.scaleDownCpuPercent + "% scale-in threshold.";
      }
    }
  } else {
    const hottest = [...pools].sort((a, b) => b.pool.cpuPercent - a.pool.cpuPercent)[0];
    sentence = "All pools healthy. Highest CPU is " + Math.round(hottest?.pool.cpuPercent ?? 0) + "% in " + (hottest?.label.toLowerCase() ?? "the fleet") + ", target " + (hottest?.targetCpuPercent ?? targetCpuPercent) + "%.";
  }

  return {
    phase,
    stateLabel: STATE_LABELS[phase],
    sentence,
    pools,
    runningCount,
    maxVms,
    healthyCount,
    addingCount,
    removingCount,
    unhealthyCount,
    selfHealingCount,
    targetCpuPercent,
    scaleDownCpuPercent,
    policyNote,
  };
}

export interface VmIdentity {
  name: string;
  service: ServiceName;
}

export function findVmIdentity(points: HistoryPoint[], vms: Vm[], vmId: string | null): VmIdentity | null {
  if (!vmId) return null;
  const vm = vms.find((item) => item.id === vmId);
  if (vm) return { name: vm.name, service: vm.service };
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const sample = points[index].vms.find((item) => item.vmId === vmId);
    if (sample) return { name: sample.name, service: sample.service };
  }
  return null;
}

export function eventsInWindow(events: ScalingEvent[], start: number, end: number): ScalingEvent[] {
  return events.filter((event) => event.timestamp >= start && event.timestamp <= end);
}

export function eventActionLabel(action: ScalingEvent["action"]): string {
  if (action === "scale-up") return "Scale up";
  if (action === "scale-down") return "Scale down";
  return "Self-heal";
}
