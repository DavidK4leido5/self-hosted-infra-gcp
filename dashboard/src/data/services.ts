import type { ServiceName } from "./types";

export const SERVICE_ORDER: readonly ServiceName[] = ["gateway", "auth", "links"];

export interface ServiceMeta {
  label: string;
  title: string;
  role: string;
  description: string;
}

export const SERVICE_META: Record<ServiceName, ServiceMeta> = {
  gateway: {
    label: "Gateway",
    title: "Gateway pool",
    role: "Public API gateway",
    description: "Public entry point. Routes public requests and validates sessions through the internal LB listener.",
  },
  auth: {
    label: "Auth",
    title: "Auth pool",
    role: "Accounts and sessions",
    description: "Sign-in, logout, profile, and session validation. Sessions live in Neon Postgres.",
  },
  links: {
    label: "Links",
    title: "Links pool",
    role: "Redirects and link creation",
    description: "Resolves short links and creates new links against Neon Postgres.",
  },
};

export const POOL_LIMITS: Record<ServiceName, { minVms: number; maxVms: number }> = {
  gateway: { minVms: 1, maxVms: 4 },
  auth: { minVms: 1, maxVms: 3 },
  links: { minVms: 1, maxVms: 4 },
};

export const CPU_TARGET_PERCENT = 60;
export const CPU_SCALE_DOWN_PERCENT = 30;

// Pool identity colours reuse the interface chart palette:
// gateway violet, auth cyan, links pink. Amber stays reserved for warnings.
export const POOL_SERIES_INDEX: Record<ServiceName, number> = {
  gateway: 0,
  auth: 1,
  links: 3,
};

export function isServiceName(value: unknown): value is ServiceName {
  return value === "gateway" || value === "auth" || value === "links";
}
