import type { DashboardSnapshot, DashboardSource, DashboardSourceListener } from "./types";
import { isServiceName } from "./services";

export interface ApiSourceOptions {
  url: string;
  pollIntervalMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isHttpEdgeSample(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.edge !== "ingress-gateway" && value.edge !== "gateway-auth" && value.edge !== "gateway-links") return false;
  return (
    typeof value.requestsPerSec === "number" &&
    Number.isFinite(value.requestsPerSec) &&
    typeof value.p95LatencyMs === "number" &&
    Number.isFinite(value.p95LatencyMs) &&
    typeof value.errorRatePercent === "number" &&
    Number.isFinite(value.errorRatePercent)
  );
}

export function isDashboardSnapshot(value: unknown): value is DashboardSnapshot {
  if (!isRecord(value)) return false;
  if (typeof value.timestamp !== "number") return false;
  if (!Array.isArray(value.pools) || !Array.isArray(value.vms) || !Array.isArray(value.history) || !Array.isArray(value.events)) return false;
  if (!Array.isArray(value.logs) || !isRecord(value.metrics)) return false;
  if (!value.pools.every((pool) => isRecord(pool) && isServiceName(pool.service) && typeof pool.maxVms === "number")) return false;
  if (
    !value.history.every(
      (point) =>
        isRecord(point) &&
        (point.pools === undefined ||
          (Array.isArray(point.pools) && point.pools.every((pool) => isRecord(pool) && isServiceName(pool.service)))) &&
        (point.httpEdges === undefined || (Array.isArray(point.httpEdges) && point.httpEdges.every(isHttpEdgeSample))),
    )
  ) {
    return false;
  }
  return true;
}

export function createApiSource(options: ApiSourceOptions): DashboardSource {
  const { url, pollIntervalMs = 2000 } = options;
  return {
    kind: "api",
    label: "API",
    connect(listener: DashboardSourceListener): () => void {
      let stopped = false;
      let timer: number | null = null;
      let failures = 0;
      let activeController: AbortController | null = null;

      listener.onConnection("connecting");

      const attempt = async () => {
        if (stopped) return;
        activeController = new AbortController();
        const timeout = window.setTimeout(() => activeController?.abort(), 8000);
        try {
          const response = await fetch(url, {
            method: "GET",
            headers: { Accept: "application/json" },
            cache: "no-store",
            signal: activeController.signal,
          });
          if (!response.ok) throw new Error("HTTP " + response.status);
          const payload: unknown = await response.json();
          if (!isDashboardSnapshot(payload)) throw new Error("Invalid dashboard snapshot");
          if (stopped) return;
          failures = 0;
          listener.onSnapshot(payload);
          listener.onConnection("live");
        } catch {
          if (stopped) return;
          failures += 1;
          listener.onConnection(failures >= 3 ? "disconnected" : "reconnecting");
        } finally {
          window.clearTimeout(timeout);
          if (!stopped) timer = window.setTimeout(attempt, pollIntervalMs);
        }
      };

      void attempt();

      return () => {
        stopped = true;
        if (timer !== null) window.clearTimeout(timer);
        activeController?.abort();
      };
    },
  };
}
