import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SERVICE_ORDER } from "../data/services";
import type { Vm } from "../data/types";

const PRESENCE_MS = 400;

export interface VmPresence {
  displayVms: Vm[];
  enteringIds: ReadonlySet<string>;
  leavingIds: ReadonlySet<string>;
}

export function useVmPresence(activeVms: Vm[] | null): VmPresence {
  const [leaving, setLeaving] = useState<Vm[]>([]);
  const [entering, setEntering] = useState<Set<string>>(() => new Set());
  const previousRef = useRef<Map<string, Vm> | null>(null);
  const leaveTimerRef = useRef<number | null>(null);
  const enterTimerRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    if (activeVms === null) {
      previousRef.current = null;
      return;
    }
    const current = new Map(activeVms.map((vm) => [vm.id, vm]));
    const previous = previousRef.current;
    previousRef.current = current;
    if (previous === null) return;

    const removed = [...previous.values()].filter((vm) => !current.has(vm.id));
    const added = activeVms.filter((vm) => !previous.has(vm.id));

    if (removed.length > 0) {
      const removedIds = new Set(removed.map((vm) => vm.id));
      setLeaving((old) => [...old.filter((vm) => !removedIds.has(vm.id)), ...removed]);
      if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = window.setTimeout(() => {
        leaveTimerRef.current = null;
        setLeaving([]);
      }, PRESENCE_MS);
    }

    if (added.length > 0) {
      setEntering((old) => {
        const next = new Set(old);
        for (const vm of added) next.add(vm.id);
        return next;
      });
      if (enterTimerRef.current !== null) window.clearTimeout(enterTimerRef.current);
      enterTimerRef.current = window.setTimeout(() => {
        enterTimerRef.current = null;
        setEntering(new Set());
      }, PRESENCE_MS);
    }
  }, [activeVms]);

  useEffect(() => {
    return () => {
      if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current);
      if (enterTimerRef.current !== null) window.clearTimeout(enterTimerRef.current);
    };
  }, []);

  const active = activeVms ?? [];
  const activeIds = new Set(active.map((vm) => vm.id));
  const leavingVisible = leaving.filter((vm) => !activeIds.has(vm.id));
  return {
    displayVms: [...active, ...leavingVisible].sort((a, b) => SERVICE_ORDER.indexOf(a.service) - SERVICE_ORDER.indexOf(b.service) || a.slot - b.slot),
    enteringIds: entering,
    leavingIds: new Set(leavingVisible.map((vm) => vm.id)),
  };
}
