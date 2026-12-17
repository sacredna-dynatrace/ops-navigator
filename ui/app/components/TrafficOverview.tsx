import React, { useMemo } from "react";
import { PROCESS_GROUP, STATUS, TIER, VIRTUAL } from "../theme/colors";
import type { FlowZoom } from "../hooks/useFlowViewport";
import { DEFAULT_ALERT, ServiceFlowGraph, pathThrough, type FlowEdge, type FlowNode, type FlowRate, type ServiceFlowLayout } from "./ServiceFlowGraph";
import { ServiceFlowOverview } from "./ServiceFlowOverview";
import { formatNodeValue, type TopologyEdge, type TopologyNode } from "./TopologyGraph";

/**
 * The traffic map's overview: every node its queries returned, as small blocks in the map's four
 * columns, instead of the top few per column. Hovering or selecting one lights its whole path across
 * the tiers - which RUM applications and services a host carries, which hosts a service runs on.
 *
 * The blocks and the tracing are the service flow's overview; this only turns the map's nodes and
 * edges into its layout. Edges point from RUM applications to services to workloads to hosts, so
 * the service flow's "forward" is the map's left to right.
 */

const COLUMNS: Record<TopologyNode["kind"], number> = { rum: 0, service: 1, paas: 2, infrastructure: 3 };
const LABELS = new Map([[0, "RUM applications"], [1, "Services"], [2, "Workloads / processes"], [3, "Infrastructure"]]);

const colorOf = (node: TopologyNode) => (node.virtual ? VIRTUAL.stroke : node.processes ? PROCESS_GROUP : TIER[node.kind]);

/** Which nodes the overview draws and the layout it draws them in. */
/** `perColumn` (0 for all) is for "Fit to width", where a column of 600 services runs long; the overview draws every node. */
export const trafficOverviewLayout = (nodes: TopologyNode[], edges: TopologyEdge[], { serviceFilter, unconnected, perColumn = 0 }: { serviceFilter: ReadonlySet<string> | null; unconnected: boolean; perColumn?: number }) => {
  const known = new Set(nodes.map((node) => node.id));
  const links: FlowEdge[] = edges.filter((edge) => known.has(edge.source) && known.has(edge.target) && edge.source !== edge.target).map((edge) => ({ source: edge.source, target: edge.target, back: false }));
  let kept = nodes;
  // With a tag filter, its services and what they reach in either direction, as the map anchors on them.
  if (serviceFilter) {
    const reached = new Set<string>();
    for (const node of nodes) if (node.kind === "service" && serviceFilter.has(node.id)) for (const id of pathThrough(node.id, links)) reached.add(id);
    kept = kept.filter((node) => reached.has(node.id));
  }
  if (!unconnected) {
    const linked = new Set(links.flatMap((edge) => [edge.source, edge.target]));
    kept = kept.filter((node) => linked.has(node.id));
  }
  // Within a column, the ones with open problems first, then the busiest: the order the map ranks in.
  const ordered = [...kept].sort((a, b) => COLUMNS[a.kind] - COLUMNS[b.kind] || Number(Boolean(b.virtual)) - Number(Boolean(a.virtual)) || (b.problems ?? 0) - (a.problems ?? 0) || b.value - a.value || a.name.localeCompare(b.name));
  const rows = new Map<number, number>();
  const hidden: number[] = [];
  const flowNodes: FlowNode[] = ordered.flatMap((node) => {
    const depth = COLUMNS[node.kind];
    const row = rows.get(depth) ?? 0;
    // The ones with problems and the busiest stay: they come first.
    if (perColumn > 0 && row >= perColumn) { hidden[depth] = (hidden[depth] ?? 0) + 1; return []; }
    rows.set(depth, row + 1);
    return [{ id: node.id, name: node.name, kind: node.kind === "rum" ? "app" : "service", type: node.subtitle, depth, row, hiddenCalls: 0, unknown: Boolean(node.virtual) }];
  });
  const ids = new Set(flowNodes.map((node) => node.id));
  const layout: ServiceFlowLayout = {
    nodes: flowNodes, edges: links.filter((edge) => ids.has(edge.source) && ids.has(edge.target)),
    hidden, deeper: false, columnLabels: new Map([...LABELS].filter(([depth]) => rows.has(depth))), isolatedCount: 0,
  };
  // Each heading counts what the tile above it counts: a column showing fewer says "352 / 377".
  const columnCounts = new Map<number, string>();
  for (const depth of rows.keys()) {
    const total = nodes.filter((node) => !node.virtual && COLUMNS[node.kind] === depth).length;
    const shown = kept.filter((node) => !node.virtual && COLUMNS[node.kind] === depth).length;
    if (shown < total) columnCounts.set(depth, `${shown.toLocaleString()} / ${total.toLocaleString()}`);
  }
  return { layout, columnCounts, hiddenUnconnected: (serviceFilter ? nodes.filter((node) => !node.virtual).length : nodes.length) - kept.length };
};

type TrafficOverviewProps = {
  nodes: TopologyNode[];
  layout: ServiceFlowLayout;
  selectedId: string | null;
  onSelect: (node: TopologyNode | null) => void;
  view: FlowZoom;
  columnCounts: ReadonlyMap<number, string>;
};

export const TrafficOverview = ({ nodes, layout, selectedId, onSelect, view, columnCounts }: TrafficOverviewProps) => {
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  // Red is what it is on the map: an open problem.
  const alerted = useMemo(() => new Set(nodes.filter((node) => (node.problems ?? 0) > 0).map((node) => node.id)), [nodes]);
  return <ServiceFlowOverview layout={layout} rates={new Map()} alerted={alerted} rule={DEFAULT_ALERT} selectedId={selectedId} fill={false} view={view} columnCounts={columnCounts}
    onSelect={(id) => onSelect(id === null ? null : byId.get(id) ?? null)}
    colorOf={(flowNode) => { const node = byId.get(flowNode.id); return node ? colorOf(node) : VIRTUAL.stroke; }}
    describe={(flowNode) => {
      const node = byId.get(flowNode.id);
      if (!node) return flowNode.name;
      const problems = node.problems ?? 0;
      return `${node.subtitle} · ${formatNodeValue(node)}${problems > 0 ? ` · ${problems} open problem${problems === 1 ? "" : "s"}` : ""}`;
    }} />;
};

/**
 * "Fit to width": the same nodes as the overview, as the service flow's graph draws them - named boxes
 * with their figure, shrunk to the panel's width. Request rates make the calls into a service stream as
 * fast as in the service flow; what other columns carry is not a request rate, so their calls only show.
 */
export const TrafficFit = ({ nodes, layout, selectedId, onSelect, view }: Omit<TrafficOverviewProps, "columnCounts">) => {
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const alerted = useMemo(() => new Set(nodes.filter((node) => (node.problems ?? 0) > 0).map((node) => node.id)), [nodes]);
  const rates = useMemo(() => new Map<string, FlowRate>(nodes.filter((node) => node.kind === "service" && node.unit === "req/min")
    .map((node) => [node.id, { perMinute: node.value, failureRate: 0, p50: null, p95: null }])), [nodes]);
  return <ServiceFlowGraph layout={layout} rates={rates} alerted={alerted} rule={DEFAULT_ALERT} selectedId={selectedId} fit view={view}
    onSelect={(id) => onSelect(id === null ? null : byId.get(id) ?? null)}
    colorOf={(flowNode) => { const node = byId.get(flowNode.id); return node ? colorOf(node) : VIRTUAL.stroke; }}
    describe={(flowNode) => {
      const node = byId.get(flowNode.id);
      if (!node) return flowNode.name;
      const problems = node.problems ?? 0;
      return `${formatNodeValue(node)}${problems > 0 ? ` · ${problems} open problem${problems === 1 ? "" : "s"}` : ` · ${node.subtitle}`}`;
    }} />;
};

/** What a node is, in words: the third column holds Kubernetes workloads and process groups outside Kubernetes alike. */
export const nodeKindLabel = (node: TopologyNode) => node.virtual ? "not a monitored entity"
  : node.processes ? "process group · outside Kubernetes"
  : node.kind === "paas" ? (node.members ? "Kubernetes workload" : "Kubernetes pod")
  : node.kind === "infrastructure" ? "host / Kubernetes node"
  : node.kind === "rum" ? "RUM application" : "service";

/** Overview and Fit to width colour nodes by what they are; without this, a process group's purple reads as a state. */
export const TrafficLegend = () => <div className="flow-legend traffic-legend">
  <span><b className="flow-swatch" style={{ background: TIER.rum }} />RUM application</span>
  <span><b className="flow-swatch" style={{ background: TIER.service }} />service</span>
  <span><b className="flow-swatch" style={{ background: TIER.paas }} />Kubernetes workload</span>
  <span><b className="flow-swatch" style={{ background: PROCESS_GROUP }} />process group (outside Kubernetes)</span>
  <span><b className="flow-swatch" style={{ background: TIER.infrastructure }} />host / Kubernetes node</span>
  <span><b className="flow-swatch is-unknown" style={{ background: VIRTUAL.stroke }} />external callers</span>
  <span><b className="flow-swatch" style={{ background: STATUS.problem }} />has open problems</span>
</div>;
