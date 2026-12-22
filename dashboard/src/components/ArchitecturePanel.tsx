import { useCallback, useEffect, useMemo, useRef } from "react";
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
import type { Vm, VmState } from "../data/types";
import { formatInteger } from "../lib/utils";
import { VM_STATE_META, VM_TONE, type ToneName } from "../stateMeta";

type EndpointKind = "users" | "lb" | "db" | "cache";

interface EndpointData extends Record<string, unknown> {
  kind: EndpointKind;
  title: string;
  detail: string;
}

type EndpointFlowNode = Node<EndpointData, "endpoint">;

interface VmNodeData extends Record<string, unknown> {
  vm: Vm;
  tone: ToneName;
}

type VmFlowNode = Node<VmNodeData, "vm">;

interface FlowData extends Record<string, unknown> {
  color: string;
  active: boolean;
  speed: number;
  dashed: boolean;
  failed: boolean;
}

type FleetFlowEdge = Edge<FlowData, "flow">;

const ENDPOINT_ICONS: Record<EndpointKind, LucideIcon> = {
  users: Users,
  lb: Waypoints,
  db: Database,
  cache: Boxes,
};

function EndpointNode({ data }: NodeProps<EndpointFlowNode>) {
  const Icon = ENDPOINT_ICONS[data.kind];
  const hasTarget = data.kind !== "users";
  const hasSource = data.kind === "users" || data.kind === "lb";
  return (
    <div className={"flow-node endpoint-node endpoint-" + data.kind}>
      {hasTarget ? <Handle type="target" position={Position.Left} className="flow-handle" isConnectable={false} /> : null}
      <span className="flow-node-icon">
        <Icon size={14} strokeWidth={1.8} aria-hidden="true" />
      </span>
      <span className="flow-node-copy">
        <span className="flow-node-title">{data.title}</span>
        <span className="flow-node-detail">{data.detail}</span>
      </span>
      {hasSource ? <Handle type="source" position={Position.Right} className="flow-handle" isConnectable={false} /> : null}
    </div>
  );
}

function VmNode({ data }: NodeProps<VmFlowNode>) {
  const vm = data.vm;
  const meta = VM_STATE_META[vm.state];
  const Icon = meta.Icon;
  return (
    <div className={"flow-node vm-flow-node tone-" + data.tone}>
      <Handle type="target" position={Position.Left} className="flow-handle" isConnectable={false} />
      <div className="flow-vm-top">
        <span className="flow-vm-name">{vm.name}</span>
        <span className={"flow-vm-state tone-" + data.tone}>
          <Icon size={12} strokeWidth={1.9} aria-hidden="true" />
          <span>{meta.label}</span>
        </span>
      </div>
      <div className="flow-vm-bottom">
        <span>CPU</span>
        <span>{Math.round(vm.cpuPercent)}%</span>
      </div>
      <Handle type="source" position={Position.Right} className="flow-handle" isConnectable={false} />
    </div>
  );
}

function FlowEdge({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data }: EdgeProps<FleetFlowEdge>) {
  const [path] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 14,
    offset: 18,
  });
  const edgeData: FlowData = data ?? {
    color: "var(--flow)",
    active: false,
    speed: 2,
    dashed: true,
    failed: false,
  };
  return (
    <g className="flow-edge-group">
      <path
        d={path}
        className="flow-edge-base"
        style={{
          stroke: edgeData.color,
          opacity: edgeData.active ? 0.8 : 0.58,
          strokeDasharray: edgeData.active ? undefined : "3 5",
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

const nodeTypes: NodeTypes = { endpoint: EndpointNode, vm: VmNode };
const edgeTypes: EdgeTypes = { flow: FlowEdge };

function linkTone(state: VmState, rps: number, speed: number): FlowData {
  if (state === "healthy") {
    return { color: "var(--flow)", active: rps > 0, speed, dashed: false, failed: false };
  }
  if (state === "unhealthy") {
    return { color: "var(--critical)", active: false, speed, dashed: false, failed: true };
  }
  if (state === "draining") {
    return { color: "var(--warning)", active: false, speed, dashed: true, failed: false };
  }
  if (state === "terminating") {
    return { color: "var(--muted)", active: false, speed, dashed: true, failed: false };
  }
  return { color: "var(--flow)", active: false, speed, dashed: true, failed: false };
}

interface FlowCanvasProps {
  vms: Vm[];
  enteringIds: ReadonlySet<string>;
  leavingIds: ReadonlySet<string>;
  rps: number;
  onSelectVm: (id: string) => void;
}

function FlowCanvas({ vms, enteringIds, leavingIds, rps, onSelectVm }: FlowCanvasProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const { fitView } = useReactFlow();

  const speed = Math.max(0.45, Math.min(2.6, 3 / (1 + rps / 80)));
  const vmCount = vms.length;
  const vmHeight = 44;
  const vmGap = 14;
  const stackHeight = vmCount > 0 ? vmCount * vmHeight + (vmCount - 1) * vmGap : 0;
  const centerY = stackHeight / 2;

  const nodes = useMemo(() => {
    const endpointNodes: Array<EndpointFlowNode | VmFlowNode> = [
      {
        id: "users",
        type: "endpoint",
        position: { x: 0, y: centerY - 28 },
        data: { kind: "users", title: "Visitors", detail: "Public traffic" },
        style: { width: 126 },
        draggable: false,
        selectable: false,
        connectable: false,
        focusable: false,
      },
      {
        id: "lb",
        type: "endpoint",
        position: { x: 154, y: centerY - 28 },
        data: { kind: "lb", title: "Load balancer", detail: "Envoy :443" },
        style: { width: 136 },
        draggable: false,
        selectable: false,
        connectable: false,
        focusable: false,
      },
      {
        id: "database",
        type: "endpoint",
        position: { x: 620, y: centerY - 64 },
        data: { kind: "db", title: "Postgres", detail: "primary" },
        style: { width: 118 },
        draggable: false,
        selectable: false,
        connectable: false,
        focusable: false,
      },
      {
        id: "cache",
        type: "endpoint",
        position: { x: 620, y: centerY + 10 },
        data: { kind: "cache", title: "Cache", detail: "sessions" },
        style: { width: 118 },
        draggable: false,
        selectable: false,
        connectable: false,
        focusable: false,
      },
    ];

    const vmNodes: VmFlowNode[] = vms.map((vm, index) => {
      const className = [
        "fleet-diagram-node",
        enteringIds.has(vm.id) ? "is-entering" : "",
        leavingIds.has(vm.id) ? "is-leaving" : "",
      ]
        .filter(Boolean)
        .join(" ");
      return {
        id: vm.id,
        type: "vm",
        position: { x: 366, y: index * (vmHeight + vmGap) },
        data: { vm, tone: VM_TONE[vm.state] },
        style: { width: 168 },
        className,
        draggable: false,
        selectable: false,
        connectable: false,
        focusable: false,
      };
    });

    return [...endpointNodes, ...vmNodes];
  }, [vms, centerY, enteringIds, leavingIds]);

  const edges = useMemo(() => {
    const list: FleetFlowEdge[] = [
      {
        id: "users-lb",
        source: "users",
        target: "lb",
        type: "flow",
        data: { color: "var(--flow)", active: rps > 0, speed, dashed: false, failed: false },
      },
    ];

    for (const vm of vms) {
      const link = linkTone(vm.state, rps, speed);
      const edgeClass = [
        "fleet-diagram-edge",
        enteringIds.has(vm.id) ? "is-entering" : "",
        leavingIds.has(vm.id) ? "is-leaving" : "",
      ]
        .filter(Boolean)
        .join(" ");
      list.push({
        id: "lb-" + vm.id,
        source: "lb",
        target: vm.id,
        type: "flow",
        className: edgeClass,
        data: link,
      });
      list.push({
        id: vm.id + "-database",
        source: vm.id,
        target: "database",
        type: "flow",
        className: edgeClass,
        data: link,
      });
      list.push({
        id: vm.id + "-cache",
        source: vm.id,
        target: "cache",
        type: "flow",
        className: edgeClass,
        data: link,
      });
    }
    return list;
  }, [vms, rps, speed, enteringIds, leavingIds]);

  const fitKey = vms.map((vm) => vm.id + "@" + vm.slot).join("|");
  const refit = useCallback(() => {
    fitView({ padding: 0.08, maxZoom: 1, minZoom: 0.55, duration: 0 });
  }, [fitView]);

  useEffect(() => {
    const id = window.setTimeout(refit, 60);
    return () => window.clearTimeout(id);
  }, [fitKey, refit]);

  useEffect(() => {
    const element = wrapperRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      window.requestAnimationFrame(refit);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [refit]);

  return (
    <div ref={wrapperRef} className="flow-canvas">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={{ padding: 0.08, maxZoom: 1, minZoom: 0.55 }}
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
        onNodeClick={(_, node) => {
          if (node.type === "vm") {
            const data = node.data as unknown as VmNodeData;
            onSelectVm(data.vm.id);
          }
        }}
      />
    </div>
  );
}

export interface ArchitecturePanelProps {
  vms: Vm[];
  enteringIds: ReadonlySet<string>;
  leavingIds: ReadonlySet<string>;
  rps: number;
  onSelectVm: (id: string) => void;
}

export function ArchitecturePanel({ vms, enteringIds, leavingIds, rps, onSelectVm }: ArchitecturePanelProps) {
  return (
    <section className="panel architecture-panel" aria-labelledby="architecture-heading">
      <div className="panel-head">
        <div>
          <p className="eyebrow">Traffic path</p>
          <h2 id="architecture-heading">Architecture</h2>
        </div>
        <p className="panel-note">Line speed follows request rate.</p>
      </div>

      <ReactFlowProvider>
        <FlowCanvas vms={vms} enteringIds={enteringIds} leavingIds={leavingIds} rps={rps} onSelectVm={onSelectVm} />
      </ReactFlowProvider>

      <div className="flow-footer">
        {vms.length > 0 ? (
          <span>
            Flow speed <strong>{formatInteger(rps)} req/s</strong>
          </span>
        ) : (
          <span>No VMs attached yet.</span>
        )}
        <span className="flow-legend">
          <span className="flow-legend-item">
            <span className="legend-line legend-flow" aria-hidden="true" /> Serving
          </span>
          <span className="flow-legend-item">
            <span className="legend-line legend-warning" aria-hidden="true" /> Draining
          </span>
          <span className="flow-legend-item">
            <span className="legend-line legend-critical" aria-hidden="true" /> Unhealthy
          </span>
        </span>
      </div>
    </section>
  );
}
