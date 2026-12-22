import { clamp, lerp, mean, roundTo } from "../lib/utils";
import { countRunningVms } from "./selectors";
import type {
  DashboardSnapshot,
  DashboardSource,
  DashboardSourceListener,
  GlobalMetrics,
  HistoryPoint,
  LogEntry,
  LogLevel,
  ScalingEvent,
  Vm,
  VmSample,
  VmSpecs,
  VmState,
} from "./types";

export type MockPreview = "loading" | "empty" | "disconnected" | "reconnecting" | "stale";

export const MOCK_PREVIEWS: readonly MockPreview[] = [
  "loading",
  "empty",
  "disconnected",
  "reconnecting",
  "stale",
];

const INITIAL_DELAY_MS = 600;
const SAMPLE_MS = 1000;
const MAX_HISTORY = 360;
const MAX_LOGS = 800;
const MIN_VMS = 2;
const MAX_VMS = 6;
const TARGET_CPU = 60;
const ZONE = "asia-southeast1-b";

const SPECS: VmSpecs = {
  instanceType: "e2-medium",
  vcpu: 2,
  memoryGb: 4,
  diskGb: 30,
};

const REQUEST_CODES = ["nugiq57e", "xcjcnavh", "he43pqz2", "ut3ivf43", "xbwdsu3n", "7j4hm4en"];

function rpsAtStep(step: number): number {
  if (step < 18) return 20 + 2 * Math.sin(step / 4);
  if (step < 55) return lerp(20, 200, (step - 18) / 37);
  if (step < 100) return 200;
  if (step < 130) return lerp(200, 40, (step - 100) / 30);
  return 40;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function makeVm(id: string, slot: number, state: VmState, startedAt: number): Vm {
  return {
    id,
    name: id,
    slot,
    state,
    cpuPercent: 0,
    memoryPercent: 0,
    networkMbps: 0,
    latencyMs: 0,
    ipAddress: "10.42.0." + (12 + slot),
    zone: ZONE,
    specs: { ...SPECS },
    startedAt,
  };
}

function zeroMetrics(): GlobalMetrics {
  return {
    requestsPerSec: 0,
    p95LatencyMs: 0,
    errorRatePercent: 0,
    avgCpuPercent: 0,
    avgMemoryPercent: 0,
    avgLatencyMs: 0,
    avgNetworkMbps: 0,
  };
}

function emptySnapshot(now: number): DashboardSnapshot {
  return {
    timestamp: now,
    vms: [],
    scaling: { minVms: MIN_VMS, maxVms: MAX_VMS, targetCpuPercent: TARGET_CPU, desiredVms: 2 },
    metrics: zeroMetrics(),
    history: [],
    events: [],
    logs: [],
  };
}

export class MockStory {
  private step = -1;
  private now = Date.now();
  private vms: Vm[] = [];
  private targetVms = 2;
  private history: HistoryPoint[] = [];
  private events: ScalingEvent[] = [];
  private logs: LogEntry[] = [];
  private logSeq = 0;
  private rng = seededRandom(0x5eed1);
  private incidentAt: number | null = null;
  private drainStarts = new Map<string, number>();

  constructor(now = Date.now()) {
    this.now = now;
    this.vms = [
      makeVm("vm-01", 0, "healthy", now - (6 * 60 + 24) * 1000),
      makeVm("vm-02", 1, "healthy", now - (3 * 60 + 12) * 1000),
    ];
  }

  tick(now = Date.now()): DashboardSnapshot {
    this.step += 1;
    this.now = now;
    this.applyTransitions();
    const snapshot = this.buildSnapshot();
    return snapshot;
  }

  private findVm(id: string): Vm | undefined {
    return this.vms.find((vm) => vm.id === id);
  }

  private setState(id: string, state: VmState): Vm | undefined {
    const vm = this.findVm(id);
    if (!vm) return undefined;
    vm.state = state;
    return vm;
  }

  private addLog(
    level: LogLevel,
    vmId: string | null,
    vmName: string,
    message: string,
    fields: Record<string, unknown>,
  ): void {
    this.logs.push({
      id: "log-" + (++this.logSeq),
      timestamp: this.now,
      vmId,
      vmName,
      level,
      message,
      fields,
    });
    if (this.logs.length > MAX_LOGS) this.logs.splice(0, this.logs.length - MAX_LOGS);
  }

  private addAutoscalerLog(message: string, fields: Record<string, unknown>): void {
    this.addLog("info", null, "autoscaler", message, fields);
  }

  private startVm(id: string, slot: number): Vm {
    const vm = makeVm(id, slot, "provisioning", this.now);
    this.vms.push(vm);
    this.addAutoscalerLog("Scale up requested: desired " + this.targetVms, {
      service: "gateway",
      desired: this.targetVms,
      min: MIN_VMS,
      max: MAX_VMS,
    });
    this.addLog("info", vm.id, vm.name, "Provisioning instance", {
      instance_type: SPECS.instanceType,
      zone: ZONE,
      slot: slot + 1,
    });
    return vm;
  }

  private addScaleUpEvent(vm: Vm, durationSec: number, fromVms: number, toVms: number): void {
    this.events.push({
      id: "evt-" + (this.events.length + 1),
      timestamp: vm.startedAt,
      action: "scale-up",
      reason: "CPU above " + TARGET_CPU + "% target; desired " + fromVms + " to " + toVms,
      durationSec,
      vmName: vm.name,
      fromVms,
      toVms,
    });
  }

  private addScaleDownEvent(vmId: string, fromVms: number, toVms: number): void {
    const vm = this.findVm(vmId);
    const timestamp = this.drainStarts.get(vmId) ?? this.now - 4000;
    this.events.push({
      id: "evt-" + (this.events.length + 1),
      timestamp,
      action: "scale-down",
      reason: "CPU below " + TARGET_CPU + "% target; desired " + fromVms + " to " + toVms,
      durationSec: 4,
      vmName: vm?.name ?? vmId,
      fromVms,
      toVms,
    });
  }

  private applyTransitions(): void {
    const step = this.step;
    const now = this.now;

    if (step === 40) {
      this.targetVms = 3;
      this.startVm("vm-03", 2);
    }
    if (step === 44) {
      this.setState("vm-03", "booting");
      this.addLog("info", "vm-03", "vm-03", "Boot complete; waiting for health check", { state: "booting" });
    }
    if (step === 50) {
      const vm = this.setState("vm-03", "healthy");
      if (vm) {
        this.addLog("info", "vm-03", "vm-03", "Instance healthy; added to load balancer pool", {
          state: "healthy",
          pool_members: 3,
        });
        this.addScaleUpEvent(vm, 10, 2, 3);
      }
    }
    if (step === 52) {
      this.targetVms = 4;
      this.startVm("vm-04", 3);
    }
    if (step === 56) {
      this.setState("vm-04", "booting");
      this.addLog("info", "vm-04", "vm-04", "Boot complete; waiting for health check", { state: "booting" });
    }
    if (step === 62) {
      const vm = this.setState("vm-04", "healthy");
      if (vm) {
        this.addLog("info", "vm-04", "vm-04", "Instance healthy; added to load balancer pool", {
          state: "healthy",
          pool_members: 4,
        });
        this.addScaleUpEvent(vm, 10, 3, 4);
      }
    }
    if (step === 78) {
      this.incidentAt = now;
      this.setState("vm-03", "unhealthy");
      this.addLog("error", "vm-03", "vm-03", "Health check failed: timeout after 1500ms", {
        state: "unhealthy",
        consecutive_failures: 3,
        probe: "/readyz",
      });
    }
    if (step === 80) {
      this.setState("vm-03", "draining");
      this.addLog("warn", "vm-03", "vm-03", "Draining connections before termination", {
        state: "draining",
        reason: "unhealthy",
      });
      this.targetVms = 4;
      this.startVm("vm-05", 4);
    }
    if (step === 84) {
      this.setState("vm-05", "booting");
      this.addLog("info", "vm-05", "vm-05", "Boot complete; waiting for health check", { state: "booting" });
    }
    if (step === 90) {
      const replacement = this.setState("vm-05", "healthy");
      const oldVm = this.findVm("vm-03");
      if (replacement) {
        this.addLog("info", "vm-05", "vm-05", "Instance healthy; added to load balancer pool", {
          state: "healthy",
          pool_members: 4,
        });
        this.events.push({
          id: "evt-" + (this.events.length + 1),
          timestamp: this.incidentAt ?? now - 12000,
          action: "replace",
          reason: "Health check failed on vm-03; replaced with vm-05",
          durationSec: 12,
          vmName: "vm-03",
          fromVms: 4,
          toVms: 4,
        });
      }
      if (oldVm) {
        this.setState("vm-03", "terminating");
        this.addLog("warn", "vm-03", "vm-03", "Instance terminating after replacement", {
          state: "terminating",
          replaced_by: "vm-05",
        });
      }
    }
    if (step === 93) {
      this.vms = this.vms.filter((vm) => vm.id !== "vm-03");
      this.addAutoscalerLog("Removed vm-03 from fleet", { vm: "vm-03" });
    }
    if (step === 108) {
      this.targetVms = 3;
      this.drainStarts.set("vm-05", now);
      this.setState("vm-05", "draining");
      this.addAutoscalerLog("Scale down requested: desired 3", {
        service: "gateway",
        desired: 3,
        reason: "CPU below target",
      });
      this.addLog("warn", "vm-05", "vm-05", "Draining connections before termination", {
        state: "draining",
        reason: "scale-down",
      });
    }
    if (step === 110) {
      this.setState("vm-05", "terminating");
      this.addLog("warn", "vm-05", "vm-05", "Instance terminating after drain", { state: "terminating" });
    }
    if (step === 112) {
      this.vms = this.vms.filter((vm) => vm.id !== "vm-05");
      this.addScaleDownEvent("vm-05", 4, 3);
    }
    if (step === 118) {
      this.targetVms = 2;
      this.drainStarts.set("vm-04", now);
      this.setState("vm-04", "draining");
      this.addAutoscalerLog("Scale down requested: desired 2", {
        service: "gateway",
        desired: 2,
        reason: "CPU below target",
      });
      this.addLog("warn", "vm-04", "vm-04", "Draining connections before termination", {
        state: "draining",
        reason: "scale-down",
      });
    }
    if (step === 120) {
      this.setState("vm-04", "terminating");
      this.addLog("warn", "vm-04", "vm-04", "Instance terminating after drain", { state: "terminating" });
    }
    if (step === 122) {
      this.vms = this.vms.filter((vm) => vm.id !== "vm-04");
      this.addScaleDownEvent("vm-04", 3, 2);
    }
    if (step === 180) {
      this.addAutoscalerLog("Mock story complete; holding steady at 2 VMs", {
        desired: 2,
      });
    }
  }

  private buildSnapshot(): DashboardSnapshot {
    const step = this.step;
    const now = this.now;
    const rps = Math.max(1, roundTo(rpsAtStep(step) + (this.rng() - 0.5) * 2.4, 1));
    const healthyBefore = this.vms.filter((vm) => vm.state === "healthy");
    const servingCount = Math.max(1, healthyBefore.length);
    const perVmRps = rps / servingCount;
    const baseCpu = 10 + 0.95 * rps / servingCount;
    const samples: VmSample[] = [];

    this.vms = this.vms.map((vm) => {
      if (vm.state !== "healthy") {
        return { ...vm, cpuPercent: 0, memoryPercent: 0, networkMbps: 0, latencyMs: 0 };
      }
      const wave = Math.sin(step * 0.8 + vm.slot * 1.9);
      const cpu = roundTo(clamp(baseCpu + wave * 2.4 + (this.rng() - 0.5) * 2, 1, 99), 1);
      const mem = roundTo(clamp(58 + wave * 2.2 + (this.rng() - 0.5) * 1.1 + 0.045 * perVmRps, 35, 92), 1);
      const net = roundTo(clamp(0.8 + 0.09 * perVmRps + wave * 0.18 + (this.rng() - 0.5) * 0.14, 0.2, 50), 2);
      const latency = roundTo(
        clamp(24 + 0.32 * cpu + 0.08 * perVmRps + wave * 1.4 + (this.rng() - 0.5) * 2, 15, 400),
        1,
      );
      samples.push({
        vmId: vm.id,
        name: vm.name,
        slot: vm.slot,
        cpuPercent: cpu,
        memoryPercent: mem,
        networkMbps: net,
        latencyMs: latency,
      });
      return { ...vm, cpuPercent: cpu, memoryPercent: mem, networkMbps: net, latencyMs: latency };
    });

    const avgCpuPercent = roundTo(mean(samples.map((s) => s.cpuPercent)), 1);
    const avgMemoryPercent = roundTo(mean(samples.map((s) => s.memoryPercent)), 1);
    const avgLatencyMs = roundTo(mean(samples.map((s) => s.latencyMs)), 1);
    const avgNetworkMbps = roundTo(mean(samples.map((s) => s.networkMbps)), 2);
    const baseError = 0.12 + 0.06 * Math.sin(step / 5) + 0.05 * this.rng();
    const errorSpike = step >= 78 ? 4.7 * Math.exp(-(step - 78) / 4.4) : 0;
    const errorRatePercent = roundTo(Math.max(baseError, errorSpike), 2);
    const latencySpike = step >= 78 ? 170 * Math.exp(-(step - 78) / 5) : 0;
    const p95LatencyMs = roundTo(Math.max(avgLatencyMs * 1.35 + 4, latencySpike), 1);
    const runningVms = countRunningVms(this.vms);
    const metrics: GlobalMetrics = {
      requestsPerSec: rps,
      p95LatencyMs,
      errorRatePercent,
      avgCpuPercent,
      avgMemoryPercent,
      avgLatencyMs,
      avgNetworkMbps,
    };
    const point: HistoryPoint = {
      timestamp: now,
      runningVms,
      targetVms: this.targetVms,
      requestsPerSec: rps,
      p95LatencyMs,
      errorRatePercent,
      avgCpuPercent,
      avgMemoryPercent,
      avgLatencyMs,
      avgNetworkMbps,
      vms: samples,
    };
    this.history.push(point);
    if (this.history.length > MAX_HISTORY) {
      this.history.splice(0, this.history.length - MAX_HISTORY);
    }

    for (const sample of samples) {
      const vm = this.findVm(sample.vmId);
      if (!vm) continue;
      const code = REQUEST_CODES[Math.floor(this.rng() * REQUEST_CODES.length)];
      const path = "/" + code;
      let status = 302;
      let level: LogLevel = "info";
      let message = "GET " + path + " 302";
      if (step >= 78 && step <= 89 && this.rng() < 0.24) {
        status = 502;
        level = "error";
        message = "GET " + path + " 502";
      } else if (sample.latencyMs > 62 && this.rng() < 0.28) {
        level = "warn";
        message = "Slow response: GET " + path + " 302";
      }
      this.addLog(level, vm.id, vm.name, message, {
        request_id: "req-" + step + "-" + vm.id + "-" + Math.floor(this.rng() * 1e6),
        method: "GET",
        path,
        status,
        duration_ms: Math.round(sample.latencyMs),
        state: vm.state,
      });
    }

    return {
      timestamp: now,
      vms: this.vms
        .map((vm) => ({ ...vm, specs: { ...vm.specs } }))
        .sort((a, b) => a.slot - b.slot),
      scaling: {
        minVms: MIN_VMS,
        maxVms: MAX_VMS,
        targetCpuPercent: TARGET_CPU,
        desiredVms: this.targetVms,
      },
      metrics,
      history: this.history.slice(),
      events: this.events.slice(),
      logs: this.logs.slice(),
    };
  }
}

function later(ms: number, fn: () => void): number {
  return window.setTimeout(fn, ms);
}

export interface MockSourceOptions {
  preview?: MockPreview | null;
}

export function createMockSource(options: MockSourceOptions = {}): DashboardSource {
  return {
    kind: "mock",
    label: "Mock data",
    connect(listener: DashboardSourceListener): () => void {
      let stopped = false;
      let intervalId: number | null = null;
      const timeouts: number[] = [];
      const schedule = (ms: number, fn: () => void) => {
        const id = later(ms, () => {
          if (!stopped) fn();
        });
        timeouts.push(id);
      };
      const stop = () => {
        stopped = true;
        if (intervalId !== null) window.clearInterval(intervalId);
        for (const id of timeouts) window.clearTimeout(id);
      };

      listener.onConnection("connecting");
      const preview = options.preview ?? null;

      if (preview === "loading") return stop;

      if (preview === "disconnected") {
        schedule(INITIAL_DELAY_MS, () => listener.onConnection("disconnected"));
        return stop;
      }

      if (preview === "empty") {
        schedule(INITIAL_DELAY_MS, () => {
          listener.onConnection("live");
          listener.onSnapshot(emptySnapshot(Date.now()));
          intervalId = window.setInterval(() => {
            if (!stopped) listener.onSnapshot(emptySnapshot(Date.now()));
          }, SAMPLE_MS);
        });
        return stop;
      }

      const story = new MockStory();

      if (preview === "stale") {
        schedule(INITIAL_DELAY_MS, () => {
          listener.onConnection("live");
          listener.onSnapshot(story.tick());
        });
        return stop;
      }

      if (preview === "reconnecting") {
        schedule(INITIAL_DELAY_MS, () => {
          listener.onConnection("live");
          listener.onSnapshot(story.tick());
          schedule(1200, () => listener.onConnection("reconnecting"));
        });
        return stop;
      }

      schedule(INITIAL_DELAY_MS, () => {
        listener.onConnection("live");
        listener.onSnapshot(story.tick());
        intervalId = window.setInterval(() => {
          if (!stopped) listener.onSnapshot(story.tick());
        }, SAMPLE_MS);
      });
      return stop;
    },
  };
}
