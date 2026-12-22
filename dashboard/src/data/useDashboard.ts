import { useCallback, useEffect, useRef, useState } from "react";
import type { ConnectionState, DashboardSnapshot, DashboardSource, EffectiveStatus } from "./types";

export interface DashboardData {
  snapshot: DashboardSnapshot | null;
  connection: ConnectionState;
  status: EffectiveStatus;
  ageMs: number | null;
  paused: boolean;
  setPaused: (paused: boolean) => void;
  lastUpdateAt: number | null;
}

export function useDashboardData(source: DashboardSource, staleAfterMs = 5000): DashboardData {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [lastUpdateAt, setLastUpdateAt] = useState<number | null>(null);
  const [paused, setPausedState] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const pausedRef = useRef(false);
  const latestSnapshotRef = useRef<DashboardSnapshot | null>(null);
  const latestReceivedAtRef = useRef<number | null>(null);

  useEffect(() => {
    setSnapshot(null);
    setLastUpdateAt(null);
    setConnection("connecting");
    latestSnapshotRef.current = null;
    latestReceivedAtRef.current = null;
    const stop = source.connect({
      onSnapshot: (next) => {
        const receivedAt = Date.now();
        latestSnapshotRef.current = next;
        latestReceivedAtRef.current = receivedAt;
        if (!pausedRef.current) {
          setSnapshot(next);
          setLastUpdateAt(receivedAt);
          setNow(receivedAt);
        }
      },
      onConnection: (state) => setConnection(state),
    });
    return stop;
  }, [source]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const setPaused = useCallback((next: boolean) => {
    pausedRef.current = next;
    setPausedState(next);
    if (!next && latestSnapshotRef.current) {
      setSnapshot(latestSnapshotRef.current);
      setLastUpdateAt(latestReceivedAtRef.current ?? Date.now());
      setNow(Date.now());
    }
  }, []);

  const ageMs = lastUpdateAt === null ? null : Math.max(0, now - lastUpdateAt);
  let status: EffectiveStatus;
  if (connection === "disconnected") status = "disconnected";
  else if (connection === "reconnecting") status = "reconnecting";
  else if (paused) status = "paused";
  else if (!snapshot) status = "connecting";
  else if (connection === "connecting") status = "connecting";
  else if (ageMs !== null && ageMs > staleAfterMs) status = "stale";
  else status = "live";

  return { snapshot, connection, status, ageMs, paused, setPaused, lastUpdateAt };
}
