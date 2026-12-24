import type { HttpEdgeName, ServiceName, VmSpecs } from "./types";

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
    role: "Public API gateway · local sidecar",
    description:
      "Public entry point behind the ingress Envoy pair. Routes public requests and calls auth and links directly over the VPC through its local Envoy sidecar on 127.0.0.1:10000.",
  },
  auth: {
    label: "Auth",
    title: "Auth pool",
    role: "Accounts and sessions",
    description:
      "Sign-in, logout, profile, and session validation. Reached directly by gateway sidecars over the VPC; sessions live in Neon Postgres.",
  },
  links: {
    label: "Links",
    title: "Links pool",
    role: "Redirects and link creation",
    description:
      "Resolves short links and creates new links. Reached directly by gateway sidecars over the VPC; data lives in Neon Postgres.",
  },
};

export const POOL_LIMITS: Record<ServiceName, { minVms: number; maxVms: number }> = {
  gateway: { minVms: 1, maxVms: 2 },
  auth: { minVms: 1, maxVms: 2 },
  links: { minVms: 1, maxVms: 2 },
};

export const CPU_TARGET_PERCENT = 60;
export const CPU_SCALE_DOWN_PERCENT = 30;

export const WORKER_MACHINE_TYPE = "e2-standard-2";
export const WORKER_VM_SPECS: VmSpecs = {
  instanceType: WORKER_MACHINE_TYPE,
  vcpu: 2,
  memoryGb: 8,
  diskGb: 20,
};

export interface IngressInstance {
  name: string;
  zone: string;
  machineType: string;
}

export const INGRESS_INSTANCES: readonly IngressInstance[] = [
  { name: "ingress-1", zone: "asia-southeast1-b", machineType: "e2-medium" },
  { name: "ingress-2", zone: "asia-southeast1-c", machineType: "e2-medium" },
];
export const MANAGER_MACHINE_TYPE = "e2-medium";
export const FIXED_INFRA_VM_COUNT = INGRESS_INSTANCES.length + 1;
export const SIDECAR_LISTENER = "127.0.0.1:10000";
export const SIDECAR_ADMIN_PORT = 9902;
export const ANYCAST_NLB_LABEL = "GCP Anycast NLB";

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

export interface HttpEdgeMeta {
  edge: HttpEdgeName;
  label: string;
  path: string;
  colorService: ServiceName;
}

export const HTTP_EDGE_ORDER: readonly HttpEdgeName[] = ["ingress-gateway", "gateway-auth", "gateway-links"];

export const HTTP_EDGE_META: Record<HttpEdgeName, HttpEdgeMeta> = {
  "ingress-gateway": {
    edge: "ingress-gateway",
    label: "Ingress → Gateway",
    path: "public requests · gateway :8080",
    colorService: "gateway",
  },
  "gateway-auth": {
    edge: "gateway-auth",
    label: "Gateway → Auth",
    path: "local sidecar → auth :8081 · direct VPC",
    colorService: "auth",
  },
  "gateway-links": {
    edge: "gateway-links",
    label: "Gateway → Links",
    path: "local sidecar → links :8082 · direct VPC",
    colorService: "links",
  },
};
