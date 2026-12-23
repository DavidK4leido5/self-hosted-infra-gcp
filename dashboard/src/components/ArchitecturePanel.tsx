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
import { Boxes, Database, Users, Waypoints } from "lucide-react";
import type { PoolSummary } from "../data/selectors";
import { SERVICE_META } from "../data/services";
import { SERVICE_ICONS } from "../stateMeta";
import { formatDecimal, formatInteger } from "../lib/utils";

type EndpointKind = "visitors" | "lb" | "manager" | "database";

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
  lb: Waypoints,
  manager: Boxes,
  database: Database,
};

function EndpointNode({ data }: NodeProps<EndpointFlowNode>) {
  const Icon = ENDPOINT_ICONS[data.kind];
  return (
    <div className={"flow-node endpoint-node endpoint-" + data.kind}>
      {data.kind === "lb" || data.kind === "database" ? (
        <Handle type="target" id="in" position={Position.Left} className="flow-handle" isConnectable={false} />
      ) : null}
      {data.kind === "lb" ? (
        <Handle type="target" id="xds" position={Position.Bottom} className="flow-handle" isConnectable={false} />
      ) : null}
      {data.kind === "manager" ? (
        <Handle type="source" id="top" position={Position.Top} className="flow-handle" isConnectable={false} />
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
      {data.kind === "visitors" || data.kind === "lb" ? (
        <Handle type="source" id="out" position={Position.Right} className="flow-handle" isConnectable={false} />
      ) : null}
      {data.kind === "manager" ? (
        <Handle type="source" id="control" position={Position.Right} className="flow-handle" isConnectable={false} />
      ) : null}
    </div>
  );
}

function PoolNode({ data }: NodeProps<PoolFlowNode>) {
  const pool = data.summary;
  const Icon = SERVICE_ICONS[pool.service];
  const hot = pool.pool.cpuPercent > pool.targetCpuPercent;
  return (
    <div className="flow-node pool-flow-node" data-service={pool.service} data-phase={pool.phase}>
      <Handle type="target" id="in" position={Position.Left} className="flow-handle" isConnectable={false} />
      <Handle type="target" id="control" position={Position.Bottom} className="flow-handle" isConnectable={false} />
      <Handle type="source" id="out" position={Position.Right} className="flow-handle" isConnectable={false} />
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
      endpoint("visitors", "visitors", "Visitors", ["Public traffic"], { x: 0, y: 26 }, 120),
      endpoint("lb", "lb", "Edge LB VM", ["e2-micro · Envoy", "443 TLS · 80 redirect", "private :10000", "admin :9901"], { x: 140, y: 4 }, 196),
      endpoint("manager", "manager", "Manager VM", ["e2-medium · controller", "xDS :18000 · Prometheus", "HTTP SD + Envoy :9901", "Grafana · Alertmanager"], { x: 72, y: 300 }, 244),
      endpoint("database", "database", "Neon Postgres", ["external · TLS"], { x: 624, y: 132 }, 140),
    ];
    const order = ["gateway", "auth", "links"] as const;
    order.forEach((service, index) => {
      const summary = byService.get(service);
      if (!summary) return;
      items.push({
        id: "pool-" + service,
        type: "pool",
        position: { x: 380, y: index * 118 },
        data: { summary },
        style: { width: 196 },
        draggable: false,
        selectable: false,
        connectable: false,
        focusable: false,
      });
    });
    return items;
  }, [byService]);

  const edges = useMemo(() => {
    const controlColor = "var(--muted)";
    const items: InfrastructureEdge[] = [
      {
        id: "visitors-lb",
        source: "visitors",
        target: "lb",
        sourceHandle: "out",
        targetHandle: "in",
        type: "flow",
        data: { color: "var(--flow)", active: rps > 0, speed: speedForRps(rps), dashed: rps <= 0 },
      },
      {
        id: "manager-lb",
        source: "manager",
        target: "lb",
        sourceHandle: "top",
        targetHandle: "xds",
        type: "flow",
        data: { color: controlColor, active: false, speed: 2, dashed: true, control: true },
      },
    ];
    for (const service of ["gateway", "auth", "links"] as const) {
      const summary = byService.get(service);
      if (!summary) continue;
      items.push({
        id: "lb-" + service,
        source: "lb",
        target: "pool-" + service,
        sourceHandle: "out",
        targetHandle: "in",
        type: "flow",
        data: trafficLink(summary, summary.pool.requestsPerSec),
      });
      items.push({
        id: "manager-" + service,
        source: "manager",
        target: "pool-" + service,
        sourceHandle: "control",
        targetHandle: "control",
        type: "flow",
        data: { color: controlColor, active: false, speed: 2, dashed: true, control: true },
      });
      if (service !== "gateway") {
        items.push({
          id: service + "-database",
          source: "pool-" + service,
          target: "database",
          sourceHandle: "out",
          targetHandle: "in",
          type: "flow",
          data: trafficLink(summary, summary.pool.requestsPerSec),
        });
      }
    }
    return items;
  }, [byService, rps]);

  const refit = () => {
    fitView({ padding: 0.06, maxZoom: 1, minZoom: 0.5, duration: 0 });
  };

  useEffect(() => {
    const element = wrapperRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      window.requestAnimationFrame(refit);
    });
    observer.observe(element);
    const id = window.setTimeout(refit, 80);
    return () => {
      observer.disconnect();
      window.clearTimeout(id);
    };
    // fitView is stable for the provider lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const healthyWorkers = (gateway?.healthyCount ?? 0) + (auth?.healthyCount ?? 0) + (links?.healthyCount ?? 0);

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
          <span>No healthy workers attached to the LB yet.</span>
        )}
        <span className="flow-legend">
          <span className="flow-legend-item">
            <span className="legend-line legend-flow" aria-hidden="true" /> Traffic
          </span>
          <span className="flow-legend-item">
            <span className="legend-line legend-control" aria-hidden="true" /> xDS · lifecycle · scrape
          </span>
          <span className="flow-legend-item">
            <span className="legend-line legend-critical" aria-hidden="true" /> No healthy worker
          </span>
        </span>
      </div>
    </>
  );
}

export interface ArchitecturePanelProps {
  summaries: PoolSummary[];
  rps: number;
}

export function ArchitecturePanel({ summaries, rps }: ArchitecturePanelProps) {
  return (
    <section className="panel architecture-panel" aria-labelledby="architecture-heading">
      <div className="panel-head">
        <div>
          <p className="eyebrow">Traffic path</p>
          <h2 id="architecture-heading">Architecture</h2>
        </div>
        <p className="panel-note">LB :10000 routes gateway to auth and links · manager drives xDS and metrics.</p>
      </div>

      <ReactFlowProvider>
        <FlowCanvas summaries={summaries} rps={rps} />
      </ReactFlowProvider>
    </section>
  );
}
