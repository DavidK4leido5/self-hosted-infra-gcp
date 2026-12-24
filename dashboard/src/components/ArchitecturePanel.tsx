import { useEffect, useMemo, useRef } from "react";
import {
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  getSmoothStepPath,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type EdgeTypes,
  type Node,
  type NodeProps,
  type NodeTypes,
} from "@xyflow/react";
import type { LucideIcon } from "lucide-react";
import { Boxes, Cloud, Database, Route, Users, Waypoints } from "lucide-react";
import { labelList, type PoolSummary } from "../data/selectors";
import {
  ANYCAST_NLB_LABEL,
  INGRESS_INSTANCES,
  MANAGER_MACHINE_TYPE,
  SERVICE_META,
  SIDECAR_LISTENER,
} from "../data/services";
import { SERVICE_ICONS } from "../stateMeta";
import { formatDecimal, formatInteger } from "../lib/utils";

type EndpointKind = "visitors" | "nlb" | "ingress" | "manager" | "database";

interface EndpointData extends Record<string, unknown> {
  kind: EndpointKind;
  title: string;
  lines: string[];
}

type EndpointFlowNode = Node<EndpointData, "endpoint">;

interface PoolNodeData extends Record<string, unknown> {
  summary: PoolSummary;
}

type PoolFlowNode = Node<PoolNodeData, "pool">;

interface FlowData extends Record<string, unknown> {
  color: string;
  active: boolean;
  speed: number;
  dashed: boolean;
  control?: boolean;
}

type InfrastructureEdge = Edge<FlowData, "flow">;

const ENDPOINT_ICONS: Record<EndpointKind, LucideIcon> = {
  visitors: Users,
  nlb: Cloud,
  ingress: Waypoints,
  manager: Boxes,
  database: Database,
};

const INGRESS_ONE = INGRESS_INSTANCES[0];
const INGRESS_TWO = INGRESS_INSTANCES[1];

function zoneLetter(zone: string): string {
  return zone.split("-").pop() ?? zone;
}

function EndpointNode({ data }: NodeProps<EndpointFlowNode>) {
  const Icon = ENDPOINT_ICONS[data.kind];
  const receivesTraffic = data.kind === "nlb" || data.kind === "ingress" || data.kind === "database";
  return (
    <div className={"flow-node endpoint-node endpoint-" + data.kind}>
      {receivesTraffic ? (
        <Handle type="target" id="in" position={Position.Left} className="flow-handle" isConnectable={false} />
      ) : null}
      {data.kind === "database" ? (
        <Handle type="target" id="in-top" position={Position.Top} className="flow-handle" isConnectable={false} />
      ) : null}
      {data.kind === "ingress" ? (
        <Handle type="target" id="control" position={Position.Bottom} className="flow-handle" style={{ left: "50%" }} isConnectable={false} />
      ) : null}
      {data.kind === "manager" ? (
        <>
          <Handle type="source" id="to-ingress" position={Position.Top} className="flow-handle" style={{ left: "30%" }} isConnectable={false} />
          <Handle type="source" id="to-gateway" position={Position.Top} className="flow-handle" style={{ left: "72%" }} isConnectable={false} />
          <Handle type="source" id="right" position={Position.Right} className="flow-handle" isConnectable={false} />
          <Handle type="source" id="bottom" position={Position.Bottom} className="flow-handle" style={{ left: "50%" }} isConnectable={false} />
        </>
      ) : null}
      <span className="flow-node-icon">
        <Icon size={15} strokeWidth={1.8} aria-hidden="true" />
      </span>
      <span className="flow-node-copy">
        <span className="flow-node-title">{data.title}</span>
        {data.lines.map((line) => (
          <span className="flow-node-detail" key={line}>{line}</span>
        ))}
      </span>
      {data.kind === "visitors" || data.kind === "nlb" || data.kind === "ingress" ? (
        <Handle type="source" id="out" position={Position.Right} className="flow-handle" isConnectable={false} />
      ) : null}
    </div>
  );
}

function PoolNode({ data }: NodeProps<PoolFlowNode>) {
  const pool = data.summary;
  const Icon = SERVICE_ICONS[pool.service];
  const hot = pool.pool.cpuPercent > pool.targetCpuPercent;
  const isGateway = pool.service === "gateway";
  return (
    <div className="flow-node pool-flow-node" data-service={pool.service} data-phase={pool.phase}>
      <Handle type="target" id="in" position={Position.Left} className="flow-handle" isConnectable={false} />
      <Handle type="target" id="top" position={Position.Top} className="flow-handle" isConnectable={false} />
      <Handle type="source" id="out" position={Position.Right} className="flow-handle" isConnectable={false} />
      {isGateway ? (
        <>
          <Handle type="target" id="control" position={Position.Bottom} className="flow-handle" style={{ left: "12%" }} isConnectable={false} />
          <Handle type="source" id="to-auth" position={Position.Bottom} className="flow-handle" style={{ left: "36%" }} isConnectable={false} />
          <Handle type="source" id="to-links" position={Position.Bottom} className="flow-handle" style={{ left: "78%" }} isConnectable={false} />
        </>
      ) : (
        <>
          <Handle type="target" id="control" position={Position.Bottom} className="flow-handle" style={{ left: "50%" }} isConnectable={false} />
          <Handle type="source" id="db" position={Position.Bottom} className="flow-handle" style={{ left: "50%" }} isConnectable={false} />
        </>
      )}
      <div className="flow-pool-top">
        <span className="flow-pool-icon">
          <Icon size={14} strokeWidth={1.9} aria-hidden="true" />
        </span>
        <span className="flow-pool-title">{SERVICE_META[pool.service].title}</span>
        <span className="flow-pool-count" aria-label={pool.runningCount + " of " + pool.maxVms + " workers"}>
          {pool.runningCount}/{pool.maxVms}
        </span>
      </div>
      <div className="flow-pool-stats">
        <span className={hot ? "is-hot" : ""}>CPU {formatDecimal(pool.pool.cpuPercent, 1)}%</span>
        <span>target {pool.targetCpuPercent}%</span>
      </div>
      {isGateway ? (
        <span className="flow-pool-sidecar" title={"Local Envoy sidecar in each gateway VM; readiness checks admin :9902"}>
          <Route size={11} strokeWidth={1.9} aria-hidden="true" /> sidecar {SIDECAR_LISTENER}
        </span>
      ) : null}
    </div>
  );
}

function FlowEdge({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data }: EdgeProps<InfrastructureEdge>) {
  const [path] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 12,
    offset: 16,
  });
  const edgeData: FlowData = data ?? {
    color: "var(--muted)",
    active: false,
    speed: 2,
    dashed: true,
    control: true,
  };
  const opacity = edgeData.control ? 0.78 : edgeData.active ? 0.85 : 0.7;
  return (
    <g className="flow-edge-group">
      <path
        d={path}
        className="flow-edge-base"
        style={{
          stroke: edgeData.color,
          opacity,
          strokeDasharray: edgeData.dashed ? "3 5" : undefined,
        }}
      />
      {edgeData.active ? (
        <path
          d={path}
          className="flow-edge-motion"
          style={{ stroke: edgeData.color, animationDuration: edgeData.speed + "s" }}
        />
      ) : null}
    </g>
  );
}

const nodeTypes: NodeTypes = { endpoint: EndpointNode, pool: PoolNode };
const edgeTypes: EdgeTypes = { flow: FlowEdge };

const CONTROL_EDGE: FlowData = {
  color: "var(--muted)",
  active: false,
  speed: 2,
  dashed: true,
  control: true,
};

function speedForRps(rps: number): number {
  return Math.max(0.45, Math.min(2.6, 3 / (1 + rps / 80)));
}

function trafficLink(pool: PoolSummary, rps: number): FlowData {
  const speed = speedForRps(rps);
  if (pool.healthyCount > 0) {
    return { color: "var(--flow)", active: rps > 0, speed, dashed: false };
  }
  if (pool.vms.length === 0) {
    return { color: "var(--muted)", active: false, speed, dashed: true };
  }
  return { color: "var(--critical)", active: false, speed, dashed: false };
}

function directLink(gateway: PoolSummary | undefined, target: PoolSummary): FlowData {
  const base = trafficLink(target, target.pool.requestsPerSec);
  if (!gateway || gateway.vms.length === 0) {
    return { ...base, color: "var(--muted)", active: false, dashed: true };
  }
  if (gateway.healthyCount === 0) {
    return { ...base, color: "var(--critical)", active: false, dashed: false };
  }
  return base;
}

function edgeFromRps(rps: number): FlowData {
  return { color: "var(--flow)", active: rps > 0, speed: speedForRps(rps), dashed: rps <= 0 };
}

interface FlowCanvasProps {
  summaries: PoolSummary[];
  rps: number;
}

function FlowCanvas({ summaries, rps }: FlowCanvasProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const { fitView } = useReactFlow();
  const byService = useMemo(() => new Map(summaries.map((summary) => [summary.service, summary])), [summaries]);
  const gateway = byService.get("gateway");
  const auth = byService.get("auth");
  const links = byService.get("links");

  const nodes = useMemo(() => {
    const endpoint = (
      id: string,
      kind: EndpointKind,
      title: string,
      lines: string[],
      position: { x: number; y: number },
      width: number,
    ): EndpointFlowNode => ({
      id,
      type: "endpoint",
      position,
      data: { kind, title, lines },
      style: { width },
      draggable: false,
      selectable: false,
      connectable: false,
      focusable: false,
    });
    const items: Array<EndpointFlowNode | PoolFlowNode> = [
      endpoint("visitors", "visitors", "Visitors", ["Public web"], { x: 0, y: 30 }, 112),
      endpoint("nlb", "nlb", ANYCAST_NLB_LABEL, ["regional passthrough", "TCP 80/443 · managed"], { x: 126, y: 16 }, 188),
      endpoint(
        "ingress",
        "ingress",
        "Ingress Envoy pool",
        [
          "2 fixed × " + INGRESS_ONE.machineType,
          INGRESS_ONE.name + " " + zoneLetter(INGRESS_ONE.zone) + " · " + INGRESS_TWO.name + " " + zoneLetter(INGRESS_TWO.zone),
          "Envoy TLS :443 · :80 redirect",
          "xDS gateway endpoints only",
        ],
        { x: 332, y: 0 },
        218,
      ),
      endpoint(
        "manager",
        "manager",
        "Manager VM",
        [
          MANAGER_MACHINE_TYPE + " · controller",
          "xDS :18000 · Prometheus",
          "scrape workers + ingress",
          "Grafana · Alertmanager",
        ],
        { x: 0, y: 142 },
        244,
      ),
      endpoint("database", "database", "Neon Postgres", ["external · TLS"], { x: 444, y: 272 }, 140),
    ];
    const positions: Record<string, { x: number; y: number; width: number }> = {
      gateway: { x: 566, y: 8, width: 190 },
      auth: { x: 294, y: 160, width: 204 },
      links: { x: 516, y: 160, width: 204 },
    };
    for (const service of ["gateway", "auth", "links"] as const) {
      const summary = byService.get(service);
      if (!summary) continue;
      const place = positions[service];
      items.push({
        id: "pool-" + service,
        type: "pool",
        position: { x: place.x, y: place.y },
        data: { summary },
        style: { width: place.width },
        draggable: false,
        selectable: false,
        connectable: false,
        focusable: false,
      });
    }
    return items;
  }, [byService]);

  const edges = useMemo(() => {
    const items: InfrastructureEdge[] = [
      {
        id: "visitors-nlb",
        source: "visitors",
        target: "nlb",
        sourceHandle: "out",
        targetHandle: "in",
        type: "flow",
        data: edgeFromRps(rps),
      },
      {
        id: "nlb-ingress",
        source: "nlb",
        target: "ingress",
        sourceHandle: "out",
        targetHandle: "in",
        type: "flow",
        data: edgeFromRps(rps),
      },
      {
        id: "manager-ingress",
        source: "manager",
        target: "ingress",
        sourceHandle: "to-ingress",
        targetHandle: "control",
        type: "flow",
        data: { ...CONTROL_EDGE },
      },
    ];
    if (gateway) {
      items.push({
        id: "manager-gateway",
        source: "manager",
        target: "pool-gateway",
        sourceHandle: "to-gateway",
        targetHandle: "control",
        type: "flow",
        data: { ...CONTROL_EDGE },
      });
    }
    if (auth) {
      items.push({
        id: "manager-auth",
        source: "manager",
        target: "pool-auth",
        sourceHandle: "right",
        targetHandle: "in",
        type: "flow",
        data: { ...CONTROL_EDGE },
      });
    }
    if (links) {
      items.push({
        id: "manager-links",
        source: "manager",
        target: "pool-links",
        sourceHandle: "bottom",
        targetHandle: "control",
        type: "flow",
        data: { ...CONTROL_EDGE },
      });
    }
    if (gateway) {
      items.push({
        id: "ingress-gateway",
        source: "ingress",
        target: "pool-gateway",
        sourceHandle: "out",
        targetHandle: "in",
        type: "flow",
        data: trafficLink(gateway, gateway.pool.requestsPerSec || rps),
      });
    }
    if (auth) {
      items.push({
        id: "gateway-auth",
        source: "pool-gateway",
        target: "pool-auth",
        sourceHandle: "to-auth",
        targetHandle: "top",
        type: "flow",
        data: directLink(gateway, auth),
      });
      items.push({
        id: "auth-database",
        source: "pool-auth",
        target: "database",
        sourceHandle: "db",
        targetHandle: "in",
        type: "flow",
        data: trafficLink(auth, auth.pool.requestsPerSec),
      });
    }
    if (links) {
      items.push({
        id: "gateway-links",
        source: "pool-gateway",
        target: "pool-links",
        sourceHandle: "to-links",
        targetHandle: "top",
        type: "flow",
        data: directLink(gateway, links),
      });
      items.push({
        id: "links-database",
        source: "pool-links",
        target: "database",
        sourceHandle: "db",
        targetHandle: "in-top",
        type: "flow",
        data: trafficLink(links, links.pool.requestsPerSec),
      });
    }
    return items;
  }, [byService, gateway, auth, links, rps]);

  // Keep nodes/edges stable across snapshots; positions and topology do not change.
  const fit = () => {
    fitView({ padding: 0.06, maxZoom: 1, minZoom: 0.5, duration: 0 });
  };

  useEffect(() => {
    const element = wrapperRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      window.requestAnimationFrame(fit);
    });
    observer.observe(element);
    const id = window.setTimeout(fit, 80);
    return () => {
      observer.disconnect();
      window.clearTimeout(id);
    };
    // fitView is stable for the provider lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const healthyWorkers = (gateway?.healthyCount ?? 0) + (auth?.healthyCount ?? 0) + (links?.healthyCount ?? 0);
  const directTargets = [auth ? "auth" : null, links ? "links" : null].filter((name): name is string => name !== null);
  const directList = labelList(directTargets);
  const sidecarEndpoints = directTargets.length > 0 ? directTargets.join(" + ") + " endpoints" : "no backend endpoints";

  return (
    <>
      <div ref={wrapperRef} className="flow-canvas">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          fitView
          fitViewOptions={{ padding: 0.06, maxZoom: 1, minZoom: 0.5 }}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          panOnDrag={false}
          zoomOnScroll={false}
          zoomOnPinch={false}
          zoomOnDoubleClick={false}
          preventScrolling={false}
          autoPanOnNodeFocus={false}
          connectOnClick={false}
          proOptions={{ hideAttribution: true }}
        />
      </div>
      <div className="flow-footer">
        {healthyWorkers > 0 ? (
          <span>
            Flow speed <strong>{formatInteger(rps)} req/s</strong>
          </span>
        ) : (
          <span>No healthy workers yet; ingress has no gateway upstream.</span>
        )}
        <span className="flow-legend">
          <span className="flow-legend-item">
            <span className="legend-line legend-flow" aria-hidden="true" /> Traffic
          </span>
          <span className="flow-legend-item">
            <span className="legend-line legend-control" aria-hidden="true" /> xDS / scrape
          </span>
          <span className="flow-legend-item">
            <span className="legend-line legend-critical" aria-hidden="true" /> No healthy worker
          </span>
        </span>
      </div>
      <div className="flow-note">
        <p>
          <strong>Direct path:</strong> each gateway VM calls {directList || "its backend pools"} over the VPC through its local Envoy sidecar on 127.0.0.1:10000. Requests never return through ingress.
        </p>
        <p>
          <strong>Control &amp; scrape:</strong> manager xDS sends gateway endpoints to the ingress Envoy pair, and {sidecarEndpoints} to the gateway sidecars. Prometheus scrapes worker /metrics via HTTP SD and both ingress admins on :9901.
        </p>
      </div>
    </>
  );
}

export interface ArchitecturePanelProps {
  summaries: PoolSummary[];
  rps: number;
}

export function ArchitecturePanel({ summaries, rps }: ArchitecturePanelProps) {
  const directTargets = summaries
    .map((summary) => summary.service)
    .filter((service) => service === "auth" || service === "links");
  const directPath = directTargets.length > 0 ? directTargets.join("/") : "backend pools";
  return (
    <section className="panel architecture-panel" aria-labelledby="architecture-heading">
      <div className="panel-head">
        <div>
          <p className="eyebrow">Traffic path</p>
          <h2 id="architecture-heading">Architecture</h2>
        </div>
        <p className="panel-note">Anycast NLB → ingress Envoy pair → gateway. Gateway calls {directPath} direct via its local sidecar; no hairpin.</p>
      </div>

      <ReactFlowProvider>
        <FlowCanvas summaries={summaries} rps={rps} />
      </ReactFlowProvider>
    </section>
  );
}
