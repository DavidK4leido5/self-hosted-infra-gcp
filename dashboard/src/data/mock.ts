import { clamp, lerp, mean, roundTo } from "../lib/utils";
import {
  ANYCAST_NLB_LABEL,
  CPU_SCALE_DOWN_PERCENT,
  CPU_TARGET_PERCENT,
  INGRESS_INSTANCES,
  POOL_LIMITS,
  SERVICE_META,
  SERVICE_ORDER,
  SIDECAR_ADMIN_PORT,
  SIDECAR_LISTENER,
  WORKER_MACHINE_TYPE,
  WORKER_VM_SPECS,
} from "./services";
import type {
  DashboardSnapshot,
  DashboardSource,
  DashboardSourceListener,
  GlobalMetrics,
  HistoryPoint,
  HttpEdgeSample,
  LogEntry,
  LogLevel,
  PoolHistoryPoint,
  PoolState,
  ScalingEvent,
  ServiceName,
  Vm,
  VmDrainReason,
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
const ZONE = "asia-southeast1-b";
const STORY_STEPS = 180;
const INCIDENT_STEP = 82;
const READY_DELAY = 7;
const BOOT_AT = 3;
const DRAIN_TICKS = 2;
const TERMINATE_TICKS = 2;
const UP_TICKS = 3;
const DOWN_TICKS = 8;
const COOLDOWN_TICKS = 15;

interface ServiceLoad {
  base: number;
  rate: number;
  share: number;
  memBase: number;
}

const LOAD: Record<ServiceName, ServiceLoad> = {
  gateway: { base: 5, rate: 0.57, share: 1.0, memBase: 46 },
  auth: { base: 14, rate: 0.9, share: 0.3, memBase: 48 },
  links: { base: 4, rate: 0.62, share: 0.86, memBase: 44 },
};

const REQUEST_CODES = ["nugiq57e", "xcjcnavh", "he43pqz2", "ut3ivf43", "xbwdsu3n", "7j4hm4en"];

function rpsAtStep(step: number): number {
  if (step < 20) return 24 + 1.2 * Math.sin(step / 3);
  if (step < 58) return lerp(24, 180, (step - 20) / 38);
  if (step < 104) return 180 + 2.0 * Math.sin((step - 58) / 5);
  if (step < 136) return lerp(180, 36, (step - 104) / 32) + 1.0 * Math.sin(step / 4);
  return 36 + 1.2 * Math.sin(step / 4);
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

function serviceIndex(service: ServiceName): number {
  return SERVICE_ORDER.indexOf(service);
}

interface ControllerPool {
  desiredVms: number;
  highStreak: number;
  lowStreak: number;
  lastActionStep: number;
}

interface SelfHealState {
  oldId: string;
  replacementId: string;
  startStep: number;
  startTs: number;
}

interface Worker {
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
  createdStep: number;
  createdTs: number;
  decisionCpu: number;
  drainStep: number | null;
  drainStartedAt: number;
  terminatingStep: number | null;
  removed: boolean;
}

function zeroMetrics(): GlobalMetrics {
  return {
    requestsPerSec: 0,
    p95LatencyMs: 0,
    errorRatePercent: 0,
    peakPoolCpuPercent: 0,
    avgCpuPercent: 0,
    avgMemoryPercent: 0,
    avgLatencyMs: 0,
    avgNetworkMbps: 0,
  };
}

function emptyPools(): PoolState[] {
  return SERVICE_ORDER.map((service) => ({
    service,
    minVms: POOL_LIMITS[service].minVms,
    maxVms: POOL_LIMITS[service].maxVms,
    desiredVms: POOL_LIMITS[service].minVms,
    cpuPercent: 0,
    targetCpuPercent: CPU_TARGET_PERCENT,
    scaleDownCpuPercent: CPU_SCALE_DOWN_PERCENT,
    requestsPerSec: 0,
  }));
}

function emptySnapshot(now: number): DashboardSnapshot {
  return {
    timestamp: now,
    pools: emptyPools(),
    vms: [],
    metrics: zeroMetrics(),
    history: [],
    events: [],
    logs: [],
  };
}

export class MockStory {
  private step = -1;
  private now = Date.now();
  private rps = 24;
  private workers: Worker[] = [];
  private nameSeq: Record<ServiceName, number> = { gateway: 1, auth: 1, links: 1 };
  private controller: Record<ServiceName, ControllerPool> = {
    gateway: { desiredVms: 1, highStreak: 0, lowStreak: 0, lastActionStep: -999 },
    auth: { desiredVms: 1, highStreak: 0, lowStreak: 0, lastActionStep: -999 },
    links: { desiredVms: 1, highStreak: 0, lowStreak: 0, lastActionStep: -999 },
  };
  private selfHeal: Record<ServiceName, SelfHealState | null> = { gateway: null, auth: null, links: null };
  private history: HistoryPoint[] = [];
  private events: ScalingEvent[] = [];
  private logs: LogEntry[] = [];
  private logSeq = 0;
  private rng = seededRandom(0x5eed1);
  private incidentStep: number | null = null;

  constructor(now = Date.now()) {
    this.now = now;
    const ages: Record<ServiceName, number> = {
      gateway: 6 * 60 + 24,
      auth: 4 * 60 + 12,
      links: 2 * 60 + 38,
    };
    for (const service of SERVICE_ORDER) {
      const worker = this.makeWorker(service, 0, "healthy", now - ages[service] * 1000);
      worker.createdStep = -1000;
      worker.createdTs = worker.startedAt;
      this.workers.push(worker);
    }
  }

  private makeWorker(
    service: ServiceName,
    slot: number,
    state: VmState,
    startedAt: number,
    decisionCpu = 0,
  ): Worker {
    const number = this.nameSeq[service];
    this.nameSeq[service] += 1;
    const name = service + "-" + String(number).padStart(2, "0");
    return {
      id: name,
      name,
      service,
      slot,
      state,
      cpuPercent: 0,
      memoryPercent: 0,
      networkMbps: 0,
      latencyMs: 0,
      ipAddress: "10.42." + (1 + serviceIndex(service)) + "." + (12 + slot),
      zone: ZONE,
      specs: { ...WORKER_VM_SPECS },
      startedAt,
      createdStep: this.step,
      createdTs: startedAt,
      decisionCpu,
      drainStep: null,
      drainStartedAt: 0,
      terminatingStep: null,
      removed: false,
    };
  }

  private addLog(level: LogLevel, source: string, vmId: string | null, message: string, fields: Record<string, unknown> = {}): void {
    this.logSeq += 1;
    this.logs.push({
      id: "log-" + this.logSeq,
      timestamp: this.now,
      vmId,
      vmName: source,
      level,
      message,
      fields: { source, ...fields },
    });
    if (this.logs.length > MAX_LOGS) this.logs.splice(0, this.logs.length - MAX_LOGS);
  }

  private workersOf(service: ServiceName): Worker[] {
    return this.workers.filter((worker) => worker.service === service && !worker.removed);
  }

  private freeSlot(service: ServiceName): number | null {
    const max = POOL_LIMITS[service].maxVms;
    const used = new Set(this.workersOf(service).map((worker) => worker.slot));
    for (let slot = 0; slot < max; slot += 1) {
      if (!used.has(slot)) return slot;
    }
    return null;
  }

  private healthyNames(service: ServiceName): string[] {
    return this.workersOf(service)
      .filter((worker) => worker.state === "healthy")
      .map((worker) => worker.name)
      .sort();
  }

  private gatewayEndpoints(): string[] {
    return this.healthyNames("gateway");
  }

  private sidecarEndpoints(): { auth: string[]; links: string[] } {
    return { auth: this.healthyNames("auth"), links: this.healthyNames("links") };
  }

  private pushIngressXds(detail = ""): void {
    const endpoints = this.gatewayEndpoints();
    const suffix = detail ? "; " + detail : "";
    this.addLog(
      "info",
      "controller",
      null,
      "xDS push → shortener-ingress: gateway endpoints [" + endpoints.join(", ") + "]" + suffix,
      { source: "controller", xds_node: "shortener-ingress", xds_port: 18000, pool: "gateway", endpoints },
    );
    this.addLog(
      "info",
      "ingress-1",
      null,
      "xDS update: gateway endpoints [" + endpoints.join(", ") + "]" + suffix,
      { source: "ingress-1", component: "envoy-ingress", xds_node: "shortener-ingress", endpoints },
    );
  }

  private pushSidecarXds(detail = ""): void {
    const { auth, links } = this.sidecarEndpoints();
    const gatewayWorker = this.workersOf("gateway").find((worker) => worker.state === "healthy") ?? null;
    const suffix = detail ? "; " + detail : "";
    this.addLog(
      "info",
      "controller",
      null,
      "xDS push → shortener-gateway-sidecar: auth [" + auth.join(", ") + "], links [" + links.join(", ") + "]" + suffix,
      { source: "controller", xds_node: "shortener-gateway-sidecar", xds_port: 18000, auth_endpoints: auth, links_endpoints: links, direct_path: true },
    );
    this.addLog(
      "info",
      "sidecar",
      gatewayWorker?.id ?? null,
      "xDS update: auth [" + auth.join(", ") + "], links [" + links.join(", ") + "]; direct VPC" + suffix,
      { source: "sidecar", component: "envoy-sidecar", gateway_vm: gatewayWorker?.name ?? null, listener: SIDECAR_LISTENER, admin_port: SIDECAR_ADMIN_PORT, auth_endpoints: auth, links_endpoints: links, via_ingress: false },
    );
  }

  private pushXdsForService(service: ServiceName, detail = ""): void {
    if (service === "gateway") this.pushIngressXds(detail);
    else this.pushSidecarXds(detail);
  }

  private poolWave(service: ServiceName, step: number): number {
    const idx = serviceIndex(service);
    return 0.8 * Math.sin(step * 0.5 + idx * 1.7) + 0.4 * Math.sin(step * 0.21 + idx);
  }

  private slotWave(service: ServiceName, slot: number, step: number): number {
    const idx = serviceIndex(service);
    return 0.7 * Math.sin(step * 0.61 + slot * 1.9 + idx * 0.7) + 0.3 * Math.sin(step * 0.23 + slot * 0.6 + idx);
  }

  private workerCpu(service: ServiceName, slot: number, healthyCount: number, step: number, rps: number): number {
    if (healthyCount <= 0) return 0;
    const load = LOAD[service];
    const reqPerWorker = (rps * load.share) / healthyCount;
    const value = load.base + load.rate * reqPerWorker + this.poolWave(service, step) + this.slotWave(service, slot, step);
    return clamp(value, 0, 100);
  }

  private workerMetrics(worker: Worker, healthyCount: number, step: number, rps: number): { cpu: number; memory: number; network: number; latency: number } {
    const load = LOAD[worker.service];
    const reqPerWorker = healthyCount > 0 ? (rps * load.share) / healthyCount : 0;
    const cpu = this.workerCpu(worker.service, worker.slot, healthyCount, step, rps);
    const idx = serviceIndex(worker.service);
    const wave = 0.8 * Math.sin(step * 0.37 + worker.slot * 1.3 + idx);
    const memory = clamp(load.memBase + 0.07 * reqPerWorker + wave, 0, 100);
    const network = clamp(0.3 + 0.032 * reqPerWorker + 0.22 * Math.sin(step * 0.45 + worker.slot * 1.1 + idx), 0, 100);
    const latency = clamp(16 + 0.22 * cpu + 0.05 * reqPerWorker + 0.9 * Math.sin(step * 0.33 + worker.slot + idx), 0, 500);
    return { cpu, memory, network, latency };
  }

  private poolCpuFromHealthy(service: ServiceName, healthy: Worker[]): number {
    if (healthy.length === 0) return 0;
    return mean(healthy.map((worker) => this.workerCpu(service, worker.slot, healthy.length, this.step, this.rps)));
  }

  tick(now = Date.now()): DashboardSnapshot {
    this.step += 1;
    this.now = now;
    this.rps = rpsAtStep(this.step);
    if (this.step === 0) {
      this.addLog("info", "controller", null, "Controller started; desired gateway=1, auth=1, links=1; workers " + WORKER_MACHINE_TYPE, { source: "controller", worker_machine_type: WORKER_MACHINE_TYPE });
      this.addLog("info", "controller", null, "xDS :18000 ready; nodes shortener-ingress (gateway endpoints) and shortener-gateway-sidecar (auth + links endpoints)", { source: "controller", xds_port: 18000, xds_nodes: ["shortener-ingress", "shortener-gateway-sidecar"] });
      this.addLog("info", "controller", null, "Prometheus: HTTP SD for worker /metrics; ingress admin targets ingress-1:9901, ingress-2:9901", { source: "controller", http_sd_port: 8080, ingress_admin_targets: ["ingress-1:9901", "ingress-2:9901"] });
      this.addLog("info", "gcp-nlb", null, ANYCAST_NLB_LABEL + " frontend ready: TCP 80/443 → ingress target pool [ingress-1, ingress-2]", { source: "gcp-nlb", kind: "regional external passthrough", listeners: [80, 443], targets: ["ingress-1", "ingress-2"] });
      for (const ingress of INGRESS_INSTANCES) {
        this.addLog("info", ingress.name, null, "Envoy ingress ready: TLS :443, :80 → HTTPS, admin :9901; routing only to gateway pool", {
          source: ingress.name,
          component: "envoy-ingress",
          zone: ingress.zone,
          machine_type: ingress.machineType,
          xds_node: "shortener-ingress",
          admin_port: 9901,
        });
      }
      this.addLog("info", "sidecar", "gateway-01", "Local Envoy sidecar ready on " + SIDECAR_LISTENER + " (admin :" + SIDECAR_ADMIN_PORT + "); auth/links endpoints direct over VPC", { source: "sidecar", component: "envoy-sidecar", gateway_vm: "gateway-01", listener: SIDECAR_LISTENER, admin_port: SIDECAR_ADMIN_PORT, via_ingress: false });
      this.pushIngressXds();
      this.pushSidecarXds();
    }
    this.advanceLifecycles();
    this.maybeInjectIncident();
    this.runController();
    if (this.step === STORY_STEPS) {
      this.addLog("info", "controller", null, "Story complete: 7 pool events, all pools back at min (3 workers); ingress pair and sidecars steady", { source: "controller" });
    }
    return this.buildSnapshot();
  }

  private pushEvent(event: Omit<ScalingEvent, "id">): void {
    this.events.push({ id: "evt-" + (this.events.length + 1), ...event });
  }

  private advanceLifecycles(): void {
    const readyServices = new Set<ServiceName>();
    for (const worker of [...this.workers]) {
      if (worker.removed) continue;
      if (worker.state === "provisioning" && this.step >= worker.createdStep + BOOT_AT) {
        worker.state = "booting";
        const gatewayWorker = worker.service === "gateway";
        this.addLog("info", worker.name, worker.id, gatewayWorker ? "Instance booted; starting gateway service with local Envoy sidecar" : "Instance booted; starting " + worker.service + " service", {
          event: "boot",
          pool: worker.service,
          image: worker.service + "-artifact",
          ...(gatewayWorker ? { sidecar_listener: SIDECAR_LISTENER, sidecar_admin_port: SIDECAR_ADMIN_PORT } : {}),
        });
      }
      if (worker.state === "booting" && this.step >= worker.createdStep + READY_DELAY) {
        worker.state = "healthy";
        readyServices.add(worker.service);
        const gatewayWorker = worker.service === "gateway";
        this.addLog("info", worker.name, worker.id, gatewayWorker ? "/readyz 200 (local sidecar /ready passed); service ready" : "/readyz 200; service ready", {
          event: "ready",
          pool: worker.service,
          probe: "/readyz",
          ...(gatewayWorker ? { sidecar_ready: true, sidecar_listener: SIDECAR_LISTENER, sidecar_admin_url: "http://127.0.0.1:" + SIDECAR_ADMIN_PORT + "/ready" } : {}),
        });
        if (gatewayWorker) {
          this.addLog("info", "sidecar", worker.id, "Local Envoy sidecar ready on " + SIDECAR_LISTENER + "; admin :" + SIDECAR_ADMIN_PORT, {
            source: "sidecar",
            component: "envoy-sidecar",
            gateway_vm: worker.name,
            listener: SIDECAR_LISTENER,
            admin_port: SIDECAR_ADMIN_PORT,
          });
        }
        const heal = this.selfHeal[worker.service];
        if (heal && heal.replacementId === worker.id) {
          const old = this.workers.find((item) => item.id === heal.oldId);
          const desired = this.controller[worker.service].desiredVms;
          if (old) {
            old.state = "terminating";
            old.reason = "self-heal";
            old.terminatingStep = this.step;
            this.addLog("warn", "controller", old.id, old.name + " terminating after replacement by " + worker.name, {
              source: "controller",
              pool: worker.service,
              desired,
              replacement: worker.name,
            });
          }
          this.pushEvent({
            timestamp: heal.startTs,
            service: worker.service,
            action: "self-heal",
            reason: "Gateway sidecar health check failed on " + (old?.name ?? heal.oldId) + "; replaced by " + worker.name,
            durationSec: this.step - heal.startStep,
            vmName: old?.name ?? heal.oldId,
            replacement: worker.name,
          });
          this.addLog("info", "controller", worker.id, "Self-heal complete: " + worker.name + " registered in " + worker.service + " pool", {
            source: "controller",
            pool: worker.service,
            desired,
            duration_s: this.step - heal.startStep,
          });
          this.selfHeal[worker.service] = null;
          this.controller[worker.service].lastActionStep = this.step;
        } else {
          const desired = this.controller[worker.service].desiredVms;
          this.pushEvent({
            timestamp: worker.createdTs,
            service: worker.service,
            action: "scale-up",
            reason: SERVICE_META[worker.service].label + " CPU " + Math.round(worker.decisionCpu) + "% > " + CPU_TARGET_PERCENT + "% target",
            durationSec: this.step - worker.createdStep,
            vmName: worker.name,
            fromVms: desired - 1,
            toVms: desired,
          });
          this.addLog("info", "controller", worker.id, "Registered " + worker.name + " in " + worker.service + " pool; desired " + desired, {
            source: "controller",
            pool: worker.service,
            desired,
          });
          this.controller[worker.service].lastActionStep = this.step;
        }
      }
      if (
        worker.state === "draining" &&
        worker.reason === "scale-down" &&
        worker.drainStep !== null &&
        this.step >= worker.drainStep + DRAIN_TICKS
      ) {
        worker.state = "terminating";
        worker.terminatingStep = this.step;
        this.addLog("info", worker.name, worker.id, "Connections drained; instance terminating", {
          event: "drained",
          pool: worker.service,
        });
      }
      if (worker.state === "terminating" && worker.terminatingStep !== null && this.step >= worker.terminatingStep + TERMINATE_TICKS) {
        worker.removed = true;
        const desired = this.controller[worker.service].desiredVms;
        this.addLog("info", "controller", worker.id, "GCE delete complete: " + worker.name, {
          source: "controller",
          pool: worker.service,
          desired,
        });
        if (worker.reason === "scale-down" && worker.drainStep !== null) {
          this.pushEvent({
            timestamp: worker.drainStartedAt,
            service: worker.service,
            action: "scale-down",
            reason: SERVICE_META[worker.service].label + " CPU held below " + CPU_SCALE_DOWN_PERCENT + "% scale-in threshold",
            durationSec: this.step - worker.drainStep,
            vmName: worker.name,
            fromVms: desired + 1,
            toVms: desired,
          });
        }
      }
    }
    this.workers = this.workers.filter((worker) => !worker.removed);
    for (const service of SERVICE_ORDER) {
      if (readyServices.has(service)) this.pushXdsForService(service);
    }
  }

  private maybeInjectIncident(): void {
    if (this.step !== INCIDENT_STEP) return;
    const links = this.workersOf("links").filter((worker) => worker.state === "healthy");
    if (links.length === 0) return;
    const victim = links.find((worker) => worker.slot === 1) ?? links.find((worker) => worker.slot > 0) ?? links[0];
    victim.state = "unhealthy";
    this.incidentStep = this.step;
    this.addLog("error", victim.name, victim.id, "Health check failed: /readyz returned 503 (3 consecutive probes via gateway sidecar)", {
      event: "health_check_failed",
      pool: "links",
      probe: "/readyz",
      consecutive_failures: 3,
      detected_by: "shortener-gateway-sidecar",
    });
  }

  private runController(): void {
    for (const service of SERVICE_ORDER) {
      const pool = this.controller[service];
      const limits = POOL_LIMITS[service];
      const mine = this.workersOf(service);
      const healthy = mine.filter((worker) => worker.state === "healthy");
      const unhealthy = mine.filter((worker) => worker.state === "unhealthy");
      const adding = mine.filter((worker) => worker.state === "provisioning" || worker.state === "booting");
      const removing = mine.filter((worker) => worker.state === "draining" || worker.state === "terminating");

      if (unhealthy.length > 0 && this.selfHeal[service] === null) {
        const old = unhealthy[0];
        old.state = "draining";
        old.reason = "self-heal";
        old.drainStep = this.step;
        old.drainStartedAt = this.now;
        const slot = this.freeSlot(service);
        if (slot !== null) {
          const replacement = this.makeWorker(service, slot, "provisioning", this.now);
          this.workers.push(replacement);
          this.selfHeal[service] = {
            oldId: old.id,
            replacementId: replacement.id,
            startStep: this.step,
            startTs: this.now,
          };
          const ejectedBy = service === "gateway" ? "ingress-1" : "sidecar";
          this.addLog("warn", ejectedBy, old.id, service === "gateway"
            ? old.name + " ejected from ingress gateway endpoints after /readyz failure"
            : "Ejected " + old.name + " from local " + service + " endpoints after /readyz failure", {
            source: ejectedBy,
            component: service === "gateway" ? "envoy-ingress" : "envoy-sidecar",
            pool: service,
            probe: "/readyz",
            ...(service === "gateway"
              ? { xds_node: "shortener-ingress" }
              : { xds_node: "shortener-gateway-sidecar", listener: SIDECAR_LISTENER, direct_path: true }),
          });
          this.pushXdsForService(service, old.name + " removed");
          this.addLog("warn", "controller", old.id, "Self-heal " + service + ": replacing " + old.name + "; desired stays " + pool.desiredVms + (service === "gateway" ? " (ingress gateway endpoints)" : " (gateway sidecar endpoints)"), {
            source: "controller",
            pool: service,
            reason: "health_check",
            desired: pool.desiredVms,
          });
          this.addLog("info", "controller", replacement.id, "GCE create " + replacement.name + " (" + WORKER_VM_SPECS.instanceType + ") in " + ZONE + "; slot " + (slot + 1), {
            source: "controller",
            pool: service,
            instance_type: WORKER_VM_SPECS.instanceType,
            zone: ZONE,
            slot: slot + 1,
          });
        }
        pool.highStreak = 0;
        pool.lowStreak = 0;
        continue;
      }

      if (
        this.selfHeal[service] !== null ||
        adding.length > 0 ||
        removing.length > 0 ||
        unhealthy.length > 0 ||
        healthy.length === 0
      ) {
        pool.highStreak = 0;
        pool.lowStreak = 0;
        continue;
      }

      const cpu = this.poolCpuFromHealthy(service, healthy);
      if (cpu > CPU_TARGET_PERCENT) {
        pool.highStreak += 1;
        pool.lowStreak = 0;
      } else if (cpu < CPU_SCALE_DOWN_PERCENT) {
        pool.lowStreak += 1;
        pool.highStreak = 0;
      } else {
        pool.highStreak = 0;
        pool.lowStreak = 0;
      }

      if (pool.highStreak >= UP_TICKS && pool.desiredVms < limits.maxVms && this.step - pool.lastActionStep >= COOLDOWN_TICKS) {
        const slot = this.freeSlot(service);
        if (slot === null) continue;
        pool.desiredVms += 1;
        const worker = this.makeWorker(service, slot, "provisioning", this.now, cpu);
        this.workers.push(worker);
        pool.highStreak = 0;
        pool.lowStreak = 0;
        this.addLog("info", "controller", worker.id, "Scale up " + service + ": CPU " + cpu.toFixed(1) + "% > " + CPU_TARGET_PERCENT + "% target for " + UP_TICKS + "s; desired " + (pool.desiredVms - 1) + " → " + pool.desiredVms, {
          source: "controller",
          pool: service,
          cpu_percent: roundTo(cpu, 1),
          target_cpu_percent: CPU_TARGET_PERCENT,
          desired: pool.desiredVms,
          reason: "cpu_above_target",
        });
        this.addLog("info", "controller", worker.id, "GCE create " + worker.name + " (" + WORKER_VM_SPECS.instanceType + ") in " + ZONE + "; slot " + (slot + 1), {
          source: "controller",
          pool: service,
          instance_type: WORKER_VM_SPECS.instanceType,
          zone: ZONE,
          slot: slot + 1,
        });
        continue;
      }

      if (
        pool.lowStreak >= DOWN_TICKS &&
        pool.desiredVms > limits.minVms &&
        healthy.length > 1 &&
        this.step - pool.lastActionStep >= COOLDOWN_TICKS
      ) {
        const victim = [...healthy].sort((a, b) => b.slot - a.slot)[0];
        victim.state = "draining";
        victim.reason = "scale-down";
        victim.drainStep = this.step;
        victim.drainStartedAt = this.now;
        pool.desiredVms -= 1;
        pool.lastActionStep = this.step;
        pool.highStreak = 0;
        pool.lowStreak = 0;
        this.addLog("info", "controller", victim.id, "Scale down " + service + ": CPU " + cpu.toFixed(1) + "% < " + CPU_SCALE_DOWN_PERCENT + "% scale-in threshold for " + DOWN_TICKS + "s; desired " + (pool.desiredVms + 1) + " → " + pool.desiredVms, {
          source: "controller",
          pool: service,
          cpu_percent: roundTo(cpu, 1),
          scale_down_cpu_percent: CPU_SCALE_DOWN_PERCENT,
          desired: pool.desiredVms,
          reason: "cpu_below_scale_in",
        });
        this.addLog("info", "controller", victim.id, "Drain " + victim.name + " before GCE delete; /readyz set to 503; removed from " + (service === "gateway" ? "ingress gateway endpoints" : "gateway sidecar endpoints"), {
          source: "controller",
          pool: service,
          drain_ticks: DRAIN_TICKS,
          removed_from: service === "gateway" ? "shortener-ingress" : "shortener-gateway-sidecar",
        });
        this.pushXdsForService(service, victim.name + " draining");
      }
    }
  }

  private addRequestLogs(samples: VmSample[]): void {
    if (samples.length === 0) return;
    const incidentActive = this.incidentStep !== null && this.step >= this.incidentStep && this.step <= this.incidentStep + 12;
    for (const sample of samples) {
      const roll = this.rng();
      const code = REQUEST_CODES[Math.floor(this.rng() * REQUEST_CODES.length) % REQUEST_CODES.length];
      let method = "GET";
      let path = "/" + code;
      let status = 302;
      let note = "";
      let level: LogLevel = "info";
      if (sample.service === "gateway") {
        if (roll < 0.16) {
          method = "POST";
          path = "/api/links";
          status = 201;
        }
        if (incidentActive && roll > 0.78) {
          status = 502;
          note = " sidecar upstream reset";
          level = "error";
        }
      } else if (sample.service === "auth") {
        if (roll < 0.24) {
          method = "POST";
          path = "/api/auth/login";
          status = 200;
        } else {
          path = "/internal/sessions/validate";
          status = 200;
        }
      } else if (roll < 0.18) {
        method = "POST";
        path = "/api/links";
        status = 201;
      }
      const duration = Math.round(sample.latencyMs + this.rng() * 9);
      this.addLog(level, sample.name, sample.vmId, method + " " + path + " " + status + note, {
        pool: sample.service,
        request_id: "req-" + this.step + "-" + sample.vmId + "-" + Math.floor(this.rng() * 100000),
        method,
        path,
        status,
        duration_ms: duration,
        ...(status >= 500 ? { error: "local sidecar upstream reset while links pool recovers" } : {}),
      });
    }
  }

  private buildSnapshot(): DashboardSnapshot {
    const step = this.step;
    const rps = this.rps;
    const poolHistory: PoolHistoryPoint[] = [];
    const poolStates: PoolState[] = [];
    const samples: VmSample[] = [];

    for (const worker of this.workers) {
      if (worker.state !== "healthy") {
        worker.cpuPercent = 0;
        worker.memoryPercent = 0;
        worker.networkMbps = 0;
        worker.latencyMs = 0;
      }
    }

    for (const service of SERVICE_ORDER) {
      const mine = this.workersOf(service);
      const healthy = mine.filter((worker) => worker.state === "healthy");
      const healthyCount = healthy.length;
      const serviceSamples: VmSample[] = [];
      for (const worker of healthy) {
        const metrics = this.workerMetrics(worker, healthyCount, step, rps);
        worker.cpuPercent = roundTo(metrics.cpu, 1);
        worker.memoryPercent = roundTo(metrics.memory, 1);
        worker.networkMbps = roundTo(metrics.network, 2);
        worker.latencyMs = roundTo(metrics.latency, 1);
        const sample: VmSample = {
          vmId: worker.id,
          name: worker.name,
          service,
          slot: worker.slot,
          cpuPercent: worker.cpuPercent,
          memoryPercent: worker.memoryPercent,
          networkMbps: worker.networkMbps,
          latencyMs: worker.latencyMs,
        };
        serviceSamples.push(sample);
        samples.push(sample);
      }
      const cpu = mean(serviceSamples.map((sample) => sample.cpuPercent));
      const memory = mean(serviceSamples.map((sample) => sample.memoryPercent));
      const network = mean(serviceSamples.map((sample) => sample.networkMbps));
      const latency = mean(serviceSamples.map((sample) => sample.latencyMs));
      const runningVms = mine.filter((worker) => worker.state === "healthy" || worker.state === "unhealthy" || worker.state === "draining").length;
      poolHistory.push({
        service,
        runningVms,
        healthyVms: healthyCount,
        desiredVms: this.controller[service].desiredVms,
        cpuPercent: roundTo(cpu, 1),
        memoryPercent: roundTo(memory, 1),
        networkMbps: roundTo(network, 2),
        latencyMs: roundTo(latency, 1),
        requestsPerSec: roundTo(rps * LOAD[service].share, 1),
      });
      poolStates.push({
        service,
        minVms: POOL_LIMITS[service].minVms,
        maxVms: POOL_LIMITS[service].maxVms,
        desiredVms: this.controller[service].desiredVms,
        cpuPercent: roundTo(cpu, 1),
        targetCpuPercent: CPU_TARGET_PERCENT,
        scaleDownCpuPercent: CPU_SCALE_DOWN_PERCENT,
        requestsPerSec: roundTo(rps * LOAD[service].share, 1),
      });
    }

    this.addRequestLogs(samples);

    const avgCpu = mean(samples.map((sample) => sample.cpuPercent));
    const avgMemory = mean(samples.map((sample) => sample.memoryPercent));
    const avgLatency = mean(samples.map((sample) => sample.latencyMs));
    const avgNetwork = mean(samples.map((sample) => sample.networkMbps));
    const peakPoolCpu = Math.max(0, ...poolHistory.map((pool) => pool.cpuPercent));
    const incidentAge = this.incidentStep !== null ? step - this.incidentStep : 999;
    const incidentDecay = incidentAge >= 0 && incidentAge <= 14 ? Math.exp(-incidentAge / 4.8) : 0;
    const p95 = samples.length > 0 ? clamp(Math.max(...poolHistory.map((pool) => pool.latencyMs)) * 1.3 + 7 + 130 * incidentDecay, 0, 500) : 0;
    const errorRate = samples.length > 0 ? clamp(0.08 + 0.03 * Math.sin(step / 5) + 0.02 * Math.sin(step * 0.37) + 3.1 * incidentDecay, 0, 100) : 0;
    const metrics: GlobalMetrics = {
      requestsPerSec: roundTo(rps, 1),
      p95LatencyMs: Math.round(p95),
      errorRatePercent: roundTo(errorRate, 2),
      peakPoolCpuPercent: roundTo(peakPoolCpu, 1),
      avgCpuPercent: roundTo(avgCpu, 1),
      avgMemoryPercent: roundTo(avgMemory, 1),
      avgLatencyMs: roundTo(avgLatency, 1),
      avgNetworkMbps: roundTo(avgNetwork, 2),
    };

    const authLatency = poolHistory.find((pool) => pool.service === "auth")?.latencyMs ?? 0;
    const linksLatency = poolHistory.find((pool) => pool.service === "links")?.latencyMs ?? 0;
    const linksBaseError = 0.08 + 0.03 * Math.sin(step / 5) + 0.02 * Math.sin(step * 0.37);
    const httpEdges: HttpEdgeSample[] = [
      {
        edge: "ingress-gateway",
        requestsPerSec: roundTo(rps, 1),
        p95LatencyMs: samples.length > 0 ? Math.round(p95) : 0,
        errorRatePercent: roundTo(clamp(0.06 + 0.025 * Math.sin(step / 5) + 0.015 * Math.sin(step * 0.31) + 2.0 * incidentDecay, 0, 100), 2),
      },
      {
        edge: "gateway-auth",
        requestsPerSec: roundTo(rps * LOAD.auth.share, 1),
        p95LatencyMs: samples.length > 0 ? Math.round(clamp(authLatency * 1.24 + 8 + 1.2 * Math.sin(step * 0.31), 0, 500)) : 0,
        errorRatePercent: roundTo(clamp(0.05 + 0.025 * Math.sin(step / 6) + 0.015 * Math.sin(step * 0.29), 0, 100), 2),
      },
      {
        edge: "gateway-links",
        requestsPerSec: roundTo(rps * LOAD.links.share, 1),
        p95LatencyMs: samples.length > 0 ? Math.round(clamp(linksLatency * 1.3 + 9 + 100 * incidentDecay, 0, 500)) : 0,
        errorRatePercent: roundTo(clamp(linksBaseError + 3.2 * incidentDecay, 0, 100), 2),
      },
    ];

    const historyPoint: HistoryPoint = {
      timestamp: this.now,
      requestsPerSec: metrics.requestsPerSec,
      p95LatencyMs: metrics.p95LatencyMs,
      errorRatePercent: metrics.errorRatePercent,
      peakPoolCpuPercent: metrics.peakPoolCpuPercent,
      pools: poolHistory,
      vms: samples,
      httpEdges,
    };
    this.history.push(historyPoint);
    if (this.history.length > MAX_HISTORY) this.history.splice(0, this.history.length - MAX_HISTORY);

    const vms: Vm[] = this.workers
      .filter((worker) => !worker.removed)
      .sort((a, b) => serviceIndex(a.service) - serviceIndex(b.service) || a.slot - b.slot)
      .map((worker) => ({
        id: worker.id,
        name: worker.name,
        service: worker.service,
        slot: worker.slot,
        state: worker.state,
        cpuPercent: worker.cpuPercent,
        memoryPercent: worker.memoryPercent,
        networkMbps: worker.networkMbps,
        latencyMs: worker.latencyMs,
        ipAddress: worker.ipAddress,
        zone: worker.zone,
        specs: { ...worker.specs },
        startedAt: worker.startedAt,
        ...(worker.reason ? { reason: worker.reason } : {}),
      }));

    return {
      timestamp: this.now,
      pools: poolStates,
      vms,
      metrics,
      history: [...this.history],
      events: [...this.events],
      logs: [...this.logs],
    };
  }
}

export function createMockSource(options: { preview?: MockPreview | null } = {}): DashboardSource {
  return {
    kind: "mock",
    label: "Mock data",
    connect(listener: DashboardSourceListener): () => void {
      let stopped = false;
      let intervalId: number | null = null;
      let timerIds: number[] = [];

      const schedule = (delay: number, fn: () => void) => {
        const id = window.setTimeout(() => {
          if (!stopped) fn();
        }, delay);
        timerIds.push(id);
      };
      const stop = () => {
        stopped = true;
        if (intervalId !== null) window.clearInterval(intervalId);
        timerIds.forEach((id) => window.clearTimeout(id));
        timerIds = [];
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
