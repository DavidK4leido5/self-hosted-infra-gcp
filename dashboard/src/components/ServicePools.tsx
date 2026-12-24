import type { CSSProperties } from "react";
import type { LucideIcon } from "lucide-react";
import {
  ArrowDown,
  ArrowUp,
  CircleCheck,
  CircleDashed,
  Plus,
  RefreshCw,
  TriangleAlert,
  X,
} from "lucide-react";
import type { PoolPhase, PoolSummary } from "../data/selectors";
import { FIXED_INFRA_VM_COUNT, INGRESS_INSTANCES, MANAGER_MACHINE_TYPE, WORKER_MACHINE_TYPE } from "../data/services";
import { SERVICE_ICONS, VM_STATE_META, VM_TONE, type ToneName } from "../stateMeta";
import type { Vm } from "../data/types";
import { clamp, formatDecimal, formatUptime } from "../lib/utils";

const POOL_PHASE_META: Record<PoolPhase, { label: string; Icon: LucideIcon; tone: ToneName; note: string }> = {
  healthy: { label: "Healthy", Icon: CircleCheck, tone: "healthy", note: "steady" },
  "scaling-up": { label: "Scaling up", Icon: ArrowUp, tone: "scaling", note: "creating VM" },
  "scaling-down": { label: "Scaling down", Icon: ArrowDown, tone: "scaling", note: "draining VM" },
  "self-healing": { label: "Self-healing", Icon: RefreshCw, tone: "warning", note: "replacing VM" },
  critical: { label: "Critical", Icon: TriangleAlert, tone: "critical", note: "no healthy workers" },
  empty: { label: "Empty", Icon: CircleDashed, tone: "muted", note: "awaiting controller" },
};

export interface ServicePoolsProps {
  pools: PoolSummary[];
  vms: Vm[];
  enteringIds: ReadonlySet<string>;
  leavingIds: ReadonlySet<string>;
  selectedVmId: string | null;
  onSelectVm: (id: string) => void;
  onClearSelection: () => void;
  snapshotTimestamp: number;
}

function WorkerSlot({
  vm,
  selected,
  entering,
  leaving,
  snapshotTimestamp,
  thresholdCpu,
  onSelect,
}: {
  vm: Vm;
  selected: boolean;
  entering: boolean;
  leaving: boolean;
  snapshotTimestamp: number;
  thresholdCpu: number;
  onSelect: () => void;
}) {
  const meta = VM_STATE_META[vm.state];
  const StateIcon = meta.Icon;
  const tone = VM_TONE[vm.state];
  const uptime = Math.max(0, Math.floor((snapshotTimestamp - vm.startedAt) / 1000));
  const cpu = clamp(vm.cpuPercent, 0, 100);
  const memory = clamp(vm.memoryPercent, 0, 100);
  const cpuHot = vm.state === "healthy" && vm.cpuPercent >= thresholdCpu;
  const classes = [
    "fleet-slot",
    "tone-" + tone,
    selected ? "is-selected" : "",
    entering ? "is-entering" : "",
    leaving ? "is-leaving" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const aria = [
    vm.name,
    meta.label,
    "CPU " + Math.round(vm.cpuPercent) + " percent",
    "memory " + Math.round(vm.memoryPercent) + " percent",
    "up " + formatUptime(uptime),
  ].join(", ");

  return (
    <button
      type="button"
      className={classes}
      data-state={vm.state}
      disabled={leaving}
      aria-pressed={selected}
      aria-label={(selected ? "Selected. " : "") + aria}
      onClick={onSelect}
    >
      <span className="slot-top">
        <span className="slot-name">{vm.name}</span>
        <span className={"slot-state tone-" + tone}>
          <StateIcon size={14} strokeWidth={1.9} aria-hidden="true" />
          <span>{meta.label}</span>
        </span>
      </span>

      {vm.state === "provisioning" ? <span className="slot-progress" aria-hidden="true" /> : null}

      <span className="util-row">
        <span className="util-label">CPU</span>
        <span className="util-track" aria-hidden="true">
          <span className={"util-fill " + (cpuHot ? "is-hot" : "")} style={{ width: cpu + "%" }} />
          <span className="util-threshold" style={{ left: thresholdCpu + "%" }} />
        </span>
        <span className={"util-value " + (cpuHot ? "is-hot" : "")}>{Math.round(vm.cpuPercent)}%</span>
      </span>
      <span className="util-row">
        <span className="util-label">Memory</span>
        <span className="util-track" aria-hidden="true">
          <span className="util-fill util-fill-memory" style={{ width: memory + "%" }} />
        </span>
        <span className="util-value">{Math.round(vm.memoryPercent)}%</span>
      </span>

      <span className="slot-bottom">
        <span className="slot-uptime">up {formatUptime(uptime)}</span>
        {selected ? <span className="slot-filtering">Filtering</span> : null}
      </span>
    </button>
  );
}

export function ServicePools({
  pools,
  vms,
  enteringIds,
  leavingIds,
  selectedVmId,
  onSelectVm,
  onClearSelection,
  snapshotTimestamp,
}: ServicePoolsProps) {
  const selectedVm = vms.find((vm) => vm.id === selectedVmId) ?? null;

  return (
    <section className="fleet-band pools-band" aria-labelledby="pools-heading">
      <div className="section-head">
        <div>
          <p className="eyebrow">Worker pools</p>
          <h2 id="pools-heading">Service pools</h2>
        </div>
        <div className="section-tools">
          {selectedVm ? (
            <button
              type="button"
              className="filter-chip"
              onClick={onClearSelection}
              aria-label={"Clear filter for " + selectedVm.name}
            >
              <span>Filtering <strong>{selectedVm.name}</strong></span>
              <X size={13} aria-hidden="true" />
            </button>
          ) : (
            <span className="section-hint">
              {vms.length === 0 ? "No workers reporting yet." : "One service per " + WORKER_MACHINE_TYPE + " VM. Click a worker to inspect."}
            </span>
          )}
        </div>
      </div>

      <p className="fixed-infra-line">
        <span className="fixed-infra-label">Fixed infra · {FIXED_INFRA_VM_COUNT} VMs, not in worker count</span>
        {INGRESS_INSTANCES.map((instance) => (
          <span className="fixed-infra-item" key={instance.name}>
            <strong>{instance.name}</strong> · {instance.machineType} · {instance.zone}
          </span>
        ))}
        <span className="fixed-infra-item"><strong>manager</strong> · {MANAGER_MACHINE_TYPE}</span>
      </p>

      <div className="pools-list">
        {pools.map((pool) => {
          const PoolIcon = SERVICE_ICONS[pool.service];
          const phaseMeta = POOL_PHASE_META[pool.phase];
          const PhaseIcon = phaseMeta.Icon;
          const hot = pool.pool.cpuPercent > pool.pool.targetCpuPercent;
          const bySlot = new Map<number, Vm>();
          for (const vm of vms) {
            if (vm.service === pool.service && !bySlot.has(vm.slot)) bySlot.set(vm.slot, vm);
          }
          const slots = Array.from({ length: pool.maxVms }, (_, index) => index);
          const cpuWidth = clamp(pool.pool.cpuPercent, 0, 100);

          return (
            <div className="pool-lane" data-service={pool.service} key={pool.service}>
              <div className="pool-head">
                <div className="pool-title-row">
                  <span className="pool-icon">
                    <PoolIcon size={18} strokeWidth={1.9} aria-hidden="true" />
                  </span>
                  <h3>{pool.label}</h3>
                  <span className="pool-count" aria-label={pool.runningCount + " of " + pool.maxVms + " workers running"}>
                    <strong>{pool.runningCount}</strong>
                    <span> / {pool.maxVms}</span>
                  </span>
                </div>
                <p className="pool-role">{pool.role} · <span className="nowrap">{WORKER_MACHINE_TYPE}</span></p>
                <div className="pool-cpu-row">
                  <span className={"pool-cpu " + (hot ? "is-hot" : "")}>
                    CPU <strong>{formatDecimal(pool.pool.cpuPercent, 1)}%</strong>
                  </span>
                  <span className="pool-target">target {pool.targetCpuPercent}%</span>
                </div>
                <div
                  className="pool-meter"
                  role="img"
                  aria-label={pool.label + " pool CPU " + formatDecimal(pool.pool.cpuPercent, 1) + " percent, target " + pool.targetCpuPercent + " percent."}
                >
                  <span className="pool-meter-fill" style={{ width: cpuWidth + "%" }} />
                  <span className="pool-meter-tick" style={{ left: pool.scaleDownCpuPercent + "%" }} />
                  <span className="pool-meter-tick is-target" style={{ left: pool.targetCpuPercent + "%" }} />
                </div>
                <div className="pool-foot">
                  <span className={"pool-phase tone-" + phaseMeta.tone}>
                    <PhaseIcon size={12} strokeWidth={2} aria-hidden="true" />
                    <span>{phaseMeta.label}</span>
                  </span>
                  <span className="pool-desired">desired {pool.desiredVms} · {pool.minVms}–{pool.maxVms}</span>
                </div>
              </div>

              <div className="pool-slots" style={{ "--pool-max": pool.maxVms } as CSSProperties}>
                {slots.map((slot) => {
                  const vm = bySlot.get(slot);
                  if (!vm) {
                    return (
                      <div
                        key={"open-" + slot}
                        className="fleet-slot fleet-slot-empty"
                        role="group"
                        aria-label={"Open worker slot " + (slot + 1) + " in " + pool.label + " pool"}
                      >
                        <Plus size={16} strokeWidth={1.8} aria-hidden="true" />
                        <span>Open slot</span>
                      </div>
                    );
                  }
                  return (
                    <WorkerSlot
                      key={vm.id}
                      vm={vm}
                      selected={selectedVmId === vm.id}
                      entering={enteringIds.has(vm.id)}
                      leaving={leavingIds.has(vm.id)}
                      snapshotTimestamp={snapshotTimestamp}
                      thresholdCpu={pool.targetCpuPercent}
                      onSelect={() => onSelectVm(vm.id)}
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
