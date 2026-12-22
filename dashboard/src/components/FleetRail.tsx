import type { CSSProperties } from "react";
import { Plus, X } from "lucide-react";
import type { Vm } from "../data/types";
import { clamp, formatUptime } from "../lib/utils";
import { VM_STATE_META, VM_TONE } from "../stateMeta";

export interface FleetRailProps {
  vms: Vm[];
  enteringIds: ReadonlySet<string>;
  leavingIds: ReadonlySet<string>;
  maxVms: number;
  selectedVmId: string | null;
  onSelectVm: (id: string) => void;
  onClearSelection: () => void;
  snapshotTimestamp: number;
  thresholdCpu: number;
}

export function FleetRail({
  vms,
  enteringIds,
  leavingIds,
  maxVms,
  selectedVmId,
  onSelectVm,
  onClearSelection,
  snapshotTimestamp,
  thresholdCpu,
}: FleetRailProps) {
  const bySlot = new Map<number, Vm>();
  for (const vm of vms) {
    if (!bySlot.has(vm.slot)) bySlot.set(vm.slot, vm);
  }
  const selectedVm = vms.find((vm) => vm.id === selectedVmId) ?? null;
  const slots = Array.from({ length: Math.max(0, maxVms) }, (_, index) => index);

  return (
    <section className="fleet-band" aria-labelledby="fleet-heading">
      <div className="section-head">
        <div>
          <p className="eyebrow">Fleet rail</p>
          <h2 id="fleet-heading">Live slots</h2>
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
            <span className="section-hint">{vms.length === 0 ? "No slots reporting yet." : "Click a VM to filter charts, logs, and open its details."}</span>
          )}
        </div>
      </div>

      <div className="fleet-grid" style={{ "--fleet-max": maxVms } as CSSProperties}>
        {slots.map((index) => {
          const vm = bySlot.get(index);
          if (!vm) {
            return (
              <div key={"empty-" + index} className="fleet-slot fleet-slot-empty" role="group" aria-label={"Empty VM slot " + (index + 1)}>
                <Plus size={16} strokeWidth={1.8} aria-hidden="true" />
                <span>Empty</span>
              </div>
            );
          }
          const meta = VM_STATE_META[vm.state];
          const StateIcon = meta.Icon;
          const tone = VM_TONE[vm.state];
          const isSelected = selectedVmId === vm.id;
          const isEntering = enteringIds.has(vm.id);
          const isLeaving = leavingIds.has(vm.id);
          const uptime = Math.max(0, Math.floor((snapshotTimestamp - vm.startedAt) / 1000));
          const cpu = clamp(vm.cpuPercent, 0, 100);
          const memory = clamp(vm.memoryPercent, 0, 100);
          const cpuHot = vm.state === "healthy" && vm.cpuPercent >= thresholdCpu;
          const classes = [
            "fleet-slot",
            "tone-" + tone,
            isSelected ? "is-selected" : "",
            isEntering ? "is-entering" : "",
            isLeaving ? "is-leaving" : "",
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
              key={vm.id}
              type="button"
              className={classes}
              data-state={vm.state}
              disabled={isLeaving}
              aria-pressed={isSelected}
              aria-label={(isSelected ? "Selected. " : "") + aria}
              onClick={() => onSelectVm(vm.id)}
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
                {isSelected ? <span className="slot-filtering">Filtering</span> : null}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
