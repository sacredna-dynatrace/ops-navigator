import React, { useMemo, useState } from "react";
import { useFlowViewport, type FlowZoom } from "../hooks/useFlowViewport";
import type { FlowApp, FlowService } from "../hooks/useServiceFlowData";
import { ACTIVE, STATUS, TIER, VIRTUAL } from "../theme/colors";

/**
 * Who calls whom, drawn left to right by call depth: the whole tenant, or the flow from one RUM
 * application or one service.
 *
 * Column 0 holds RUM applications, column 1 where calls enter (the services a frontend calls first,
 * and in the whole-tenant view every service no other service calls), and a service's column is the
 * longest call chain that reaches it - so every call points right, sometimes across a column. Only a
 * call that closes a cycle (A calls B calls A) points back, and it is drawn as a dashed arc only for
 * the selected node; the node carries a ↺ count instead.
 *
 * Columns can be capped (the cap also stops the walk: a service left out does not pull in what only
 * it calls). Tenant D's whole-tenant view ran 17 columns deep with 26 services in one column, so
 * the canvas shrinks to the panel's width down to MIN_SCALE and scrolls past that. A flow narrower
 * than the panel is spread to fill it instead: wider nodes, then wider gaps.
 *
 * Edges carry no volume: the call graph says who calls whom, not how often, and the per-edge rate
 * would take a raw span scan this app does not run.
 */

/** Response times are in microseconds, as `dt.service.request.response_time` reports them. */
export type FlowRate = { perMinute: number; failureRate: number; p50: number | null; p95: number | null };

export type FlowNode = {
  id: string;
  name: string;
  kind: "app" | "service";
  type: string;
  depth: number;
  row: number;
  /** Calls to services left out by the column cap or past the last column. */
  hiddenCalls: number;
  /** Not in the classic entity model, so it has no callees to follow (OTLP-only, or gone). */
  unknown: boolean;
};
export type FlowEdge = { source: string; target: string; back: boolean };
export type ServiceFlowLayout = {
  nodes: FlowNode[];
  edges: FlowEdge[];
  /** Per column: services related to the flow that the cap left out. */
  hidden: number[];
  /** Columns there would have been past MAX_DEPTH. */
  deeper: boolean;
  /** Heading per column index; a column without one continues the column before it. */
  columnLabels: Map<number, string>;
  /** Services drawn in the "No service calls" columns (whole-tenant view only). */
  isolatedCount: number;
};

/**
 * Where a flow starts: one RUM application, one service, or the whole tenant - every RUM
 * application and every service, the ones no RUM application reaches included.
 */
export type FlowStart = { kind: "all"; apps: FlowApp[] } | { kind: "app"; app: FlowApp } | { kind: "service"; id: string };

/**
 * Service columns past the entry column. Longest call chains ran 17 deep on tenant D's whole-tenant
 * view; this only guards against a pathological graph.
 */
export const MAX_DEPTH = 30;
/**
 * What draws a service red: a failure share, a slow p50 or p95, or an open Davis problem - the user
 * picks. The default, 5% failed, matches the map's error highlight. Every threshold is kept, so
 * switching back restores the one the user set; p50 has its own, as it sits far below p95.
 */
export type AlertRule = { kind: "failure" | "median" | "slow" | "problem"; percent: number; /** For p50. */ medianMs: number; /** For p95. */ ms: number };
export const DEFAULT_ALERT: AlertRule = { kind: "failure", percent: 5, medianMs: 500, ms: 1000 };
/** The response time rules: which percentile each goes by, and its threshold. Null for the others. */
export const slowRule = (rule: AlertRule) => rule.kind === "median" ? { percentile: "p50" as const, ms: rule.medianMs } : rule.kind === "slow" ? { percentile: "p95" as const, ms: rule.ms } : null;
/** As the legend and the summary line say it: "failing (≥5% failed)". */
export const alertLabel = (rule: AlertRule) => {
  const slow = slowRule(rule);
  if (slow) return `slow (${slow.percentile} ≥ ${slow.ms.toLocaleString()} ms)`;
  return rule.kind === "failure" ? `failing (≥${rule.percent}% failed)` : "with an open problem";
};
/** A service with no requests in the timeframe is never failing or slow; a problem counts regardless. */
export const isAlerted = (rule: AlertRule, rate: FlowRate | undefined, hasProblem: boolean) => {
  if (rule.kind === "problem") return hasProblem;
  if (!rate || rate.perMinute <= 0) return false;
  const slow = slowRule(rule);
  if (!slow) return rate.failureRate >= rule.percent;
  const micros = rate[slow.percentile];
  return micros !== null && micros / 1000 >= slow.ms;
};

/** One trip of a particle along a highlighted call, in seconds. */
const PARTICLE_SECONDS = 1.8;
/**
 * How long one dash cycle of a call line takes: busier callees stream faster. A callee with no
 * requests in the timeframe gets no stream at all, so a still line reads "nothing flows here".
 */
const streamSeconds = (rate: FlowRate | undefined) => {
  if (!rate || rate.perMinute <= 0) return null;
  const seconds = 2.6 - Math.log10(rate.perMinute + 1) * 0.5;
  return Math.round(Math.min(2.6, Math.max(0.5, seconds)) * 100) / 100;
};

/** Callees other than the service itself: a self-call is not a step in the flow. */
const calleesOf = (services: Map<string, FlowService>, id: string) => (services.get(id)?.calls ?? []).filter((callee) => callee !== id);

/**
 * Where the whole-tenant view starts: every service a RUM application calls first, and every service
 * no other service calls. What that leaves unreached sits in a cycle nothing outside calls into (A
 * calls B calls A), so the busiest of each such group starts one more walk. Services that neither
 * call nor are called by another service are returned apart, for a column of their own.
 */
const tenantRoots = (apps: FlowApp[], services: Map<string, FlowService>, rates: Map<string, FlowRate>) => {
  const called = new Set<string>();
  for (const service of services.values()) for (const callee of calleesOf(services, service.id)) called.add(callee);
  const entries = new Set(apps.flatMap((app) => app.entries));
  const isolated = [...services.keys()].filter((id) => !entries.has(id) && !called.has(id) && calleesOf(services, id).length === 0);
  const isolatedSet = new Set(isolated);
  const roots = [...entries, ...[...services.keys()].filter((id) => !entries.has(id) && !called.has(id) && !isolatedSet.has(id))];
  const reached = new Set<string>();
  const walk = (from: string[]) => {
    let frontier = from.filter((id) => !reached.has(id));
    for (const id of frontier) reached.add(id);
    while (frontier.length > 0) {
      const next: string[] = [];
      for (const id of frontier) for (const callee of calleesOf(services, id)) if (!reached.has(callee)) { reached.add(callee); next.push(callee); }
      frontier = next;
    }
  };
  walk(roots);
  const busiestFirst = (a: string, b: string) => (rates.get(b)?.perMinute ?? 0) - (rates.get(a)?.perMinute ?? 0) || a.localeCompare(b);
  for (const id of [...services.keys()].filter((key) => !reached.has(key) && !isolatedSet.has(key)).sort(busiestFirst)) {
    if (reached.has(id)) continue;
    roots.push(id);
    walk([id]);
  }
  return { roots, isolated };
};

/**
 * Builds the columns for one flow. Pure, so the page can show the counts the graph will draw.
 * `perColumn` 0 draws every service.
 */
export const buildServiceFlow = (start: FlowStart, services: Map<string, FlowService>, rates: Map<string, FlowRate>, perColumn: number, { isolated = true, alerted = new Set<string>() }: { isolated?: boolean; alerted?: Set<string> } = {}): ServiceFlowLayout => {
  const cap = perColumn > 0 ? perColumn : Number.POSITIVE_INFINITY;
  const nodes: FlowNode[] = [];
  const placed = new Map<string, FlowNode>();
  const hidden: number[] = [0];
  const columnLabels = new Map<number, string>();
  let isolatedCount = 0;
  const nameOf = (id: string) => services.get(id)?.name ?? id;
  const serviceNode = (id: string, depth: number): FlowNode => {
    const service = services.get(id);
    return { id, name: nameOf(id), kind: "service", type: service?.type ?? "", depth, row: 0, hiddenCalls: 0, unknown: !service };
  };
  // What fills the slots: highlighted services first, so the cap never hides the one that is broken,
  // then the busiest.
  const rank = (ids: string[]) => [...ids].sort((a, b) => Number(alerted.has(b)) - Number(alerted.has(a))
    || (rates.get(b)?.perMinute ?? 0) - (rates.get(a)?.perMinute ?? 0)
    || nameOf(a).localeCompare(nameOf(b)));

  const apps = start.kind === "all" ? start.apps : start.kind === "app" ? [start.app] : [];
  const tenant = start.kind === "all" ? tenantRoots(apps, services, rates) : null;
  const roots = [...new Set(tenant ? tenant.roots : start.kind === "app" ? start.app.entries : start.kind === "service" ? [start.id] : [])];
  const appEntries = new Map<string, string[]>();
  apps.forEach((app, row) => {
    const node: FlowNode = { id: `app:${app.id}`, name: app.name, kind: "app", type: "RUM application", depth: 0, row, hiddenCalls: 0, unknown: false };
    nodes.push(node);
    placed.set(node.id, node);
    appEntries.set(node.id, app.entries);
  });
  if (apps.length > 0) columnLabels.set(0, apps.length === 1 ? "RUM application" : "RUM applications");
  columnLabels.set(1, start.kind === "service" ? "Selected service" : start.kind === "all" ? "Entry points" : "Entry services");

  // Everything reachable, and which of its calls close a cycle: a depth-first walk from the roots
  // marks a call to a service still on the walk's stack. Those are the only calls drawn backwards.
  const state = new Map<string, "open" | "done">();
  const cycleCalls = new Set<string>();
  const callKey = (from: string, to: string) => `${from}>${to}`;
  for (const root of roots) {
    if (state.has(root)) continue;
    const stack: { id: string; next: number }[] = [{ id: root, next: 0 }];
    state.set(root, "open");
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const callees = calleesOf(services, top.id);
      if (top.next >= callees.length) { state.set(top.id, "done"); stack.pop(); continue; }
      const callee = callees[top.next];
      top.next += 1;
      const seen = state.get(callee);
      if (seen === "open") cycleCalls.add(callKey(top.id, callee));
      else if (!seen) { state.set(callee, "open"); stack.push({ id: callee, next: 0 }); }
    }
  }
  const reachable = [...state.keys()];
  const forwardCallees = (id: string) => calleesOf(services, id).filter((callee) => state.has(callee) && !cycleCalls.has(callKey(id, callee)));

  /**
   * Depth is the longest call chain from a root, not the shortest. With the shortest, a database
   * that one service reaches in two hops and another in four sat in column 2, and the second
   * service's call to it pointed backwards - 228 of 414 calls on tenant D's whole-tenant view. With
   * the longest every call that is not part of a cycle points right, sometimes across a column.
   */
  const indegree = new Map(reachable.map((id) => [id, 0]));
  for (const id of reachable) for (const callee of forwardCallees(id)) indegree.set(callee, (indegree.get(callee) ?? 0) + 1);
  const depthOf = new Map<string, number>(reachable.map((id) => [id, 1]));
  const queue = reachable.filter((id) => (indegree.get(id) ?? 0) === 0);
  while (queue.length > 0) {
    const id = queue.shift() as string;
    for (const callee of forwardCallees(id)) {
      depthOf.set(callee, Math.max(depthOf.get(callee) ?? 1, (depthOf.get(id) ?? 1) + 1));
      const left = (indegree.get(callee) ?? 1) - 1;
      indegree.set(callee, left);
      if (left === 0) queue.push(callee);
    }
  }
  const callersOf = new Map<string, string[]>();
  for (const id of reachable) for (const callee of forwardCallees(id)) callersOf.set(callee, [...(callersOf.get(callee) ?? []), id]);
  for (const [appId, entries] of appEntries) for (const entry of entries) callersOf.set(entry, [...(callersOf.get(entry) ?? []), appId]);

  // Column by column: a service is drawn when a root, or when something drawn calls it - a service
  // the cap left out does not pull in what only it calls, as no drawn line would lead there.
  const deepest = Math.max(0, ...depthOf.values());
  const deeper = deepest > MAX_DEPTH + 1;
  const rootSet = new Set(roots);
  for (let depth = 1; depth <= Math.min(deepest, MAX_DEPTH + 1); depth += 1) {
    if (depth > 1) columnLabels.set(depth, `Call depth ${depth}`);
    const candidates = reachable.filter((id) => depthOf.get(id) === depth && (rootSet.has(id) || (callersOf.get(id) ?? []).some((caller) => placed.has(caller))));
    const ranked = rank(candidates);
    const kept = ranked.slice(0, cap);
    hidden[depth] = ranked.length - kept.length;
    // Where they sit: next to the callers already drawn, so lines run mostly straight.
    const meanCallerRow = (id: string) => {
      const callers = (callersOf.get(id) ?? []).flatMap((caller) => { const node = placed.get(caller); return node ? [node.row] : []; });
      return callers.length > 0 ? callers.reduce((sum, row) => sum + row, 0) / callers.length : Number.POSITIVE_INFINITY;
    };
    const ordered = kept.map((id) => ({ id, at: meanCallerRow(id) })).sort((a, b) => a.at - b.at || nameOf(a.id).localeCompare(nameOf(b.id)));
    ordered.forEach(({ id }, row) => { const node = { ...serviceNode(id, depth), row }; nodes.push(node); placed.set(id, node); });
  }

  // Services with no calls either way: one column after the flow, wrapped into as many columns as it
  // takes to stay no taller than the flow, so a long list does not stretch the canvas downwards.
  if (isolated && tenant && tenant.isolated.length > 0) {
    const ranked = rank(tenant.isolated);
    const kept = ranked.slice(0, cap);
    const first = Math.max(0, ...nodes.map((node) => node.depth)) + 1;
    const perWrap = Math.max(6, ...nodes.map((node) => node.row + 1));
    kept.forEach((id, index) => {
      const node = { ...serviceNode(id, first + Math.floor(index / perWrap)), row: index % perWrap };
      nodes.push(node);
      placed.set(id, node);
    });
    columnLabels.set(first, "No service calls");
    hidden[first] = ranked.length - kept.length;
    isolatedCount = kept.length;
  }

  const edges: FlowEdge[] = [];
  for (const node of nodes) {
    const targets = node.kind === "app" ? appEntries.get(node.id) ?? [] : calleesOf(services, node.id);
    for (const target of new Set(targets)) {
      const other = placed.get(target);
      if (!other) { node.hiddenCalls += 1; continue; }
      edges.push({ source: node.id, target, back: other.depth <= node.depth });
    }
  }
  return { nodes, edges, hidden, deeper, columnLabels, isolatedCount };
};

/**
 * Only what a node's flow touches: everything upstream and downstream of it over the forward calls,
 * plus its own calls that close a cycle. Rows close up and empty columns drop out, so the path is
 * drawn as compactly as a flow of its own; each column keeps its heading, so "Call depth 4" next to
 * "Call depth 2" still says how deep it sits in the whole flow.
 */
export const relatedOnly = (layout: ServiceFlowLayout, id: string): ServiceFlowLayout => relatedTo(layout, new Set([id]));

/**
 * The same for several nodes at once - the services a segment or tag picked: every path through any of
 * them, the rest dropped. A chain is never cut in the middle, so what is drawn did happen.
 */
export const relatedTo = (layout: ServiceFlowLayout, ids: ReadonlySet<string>): ServiceFlowLayout => {
  const keep = pathThroughAll(ids, layout.edges.filter((edge) => !edge.back));
  const isPicked = (edge: FlowEdge) => ids.has(edge.source) || ids.has(edge.target);
  for (const edge of layout.edges) if (edge.back && isPicked(edge)) { keep.add(edge.source); keep.add(edge.target); }
  const kept = layout.nodes.filter((node) => keep.has(node.id));
  const depths = [...new Set(kept.map((node) => node.depth))].sort((a, b) => a - b);
  const newDepth = new Map(depths.map((depth, index) => [depth, index]));
  const labelOf = (depth: number) => {
    for (let at = depth; at >= 0; at -= 1) { const label = layout.columnLabels.get(at); if (label !== undefined) return label; }
    return "";
  };
  const columnLabels = new Map<number, string>();
  depths.forEach((depth, index) => { const label = labelOf(depth); if (index === 0 || label !== labelOf(depths[index - 1])) columnLabels.set(index, label); });
  const rowIn = new Map<number, number>();
  const nodes = [...kept].sort((a, b) => a.depth - b.depth || a.row - b.row).map((node) => {
    const depth = newDepth.get(node.depth) ?? 0;
    const row = rowIn.get(depth) ?? 0;
    rowIn.set(depth, row + 1);
    return { ...node, depth, row };
  });
  const edges = layout.edges.filter((edge) => keep.has(edge.source) && keep.has(edge.target) && (!edge.back || isPicked(edge)));
  const isolatedCount = kept.filter((node) => labelOf(node.depth) === "No service calls").length;
  return { nodes, edges, hidden: [], deeper: false, columnLabels, isolatedCount };
};

const TYPE_LABELS: Record<string, string> = {
  WEB_REQUEST_SERVICE: "Web request", WEB_SERVICE: "Web service", DATABASE_SERVICE: "Database",
  EXTERNAL: "External", MESSAGING_SERVICE: "Messaging", RMI_SERVICE: "RMI", CUSTOM_SERVICE: "Custom",
  QUEUE_LISTENER_SERVICE: "Queue listener", RPC_SERVICE: "RPC", RUM_APPLICATION: "RUM application",
};
export const serviceTypeLabel = (type: string) => TYPE_LABELS[type] ?? (type ? type.toLowerCase().replace(/_/g, " ") : "Service");

const formatRate = (perMinute: number) => perMinute >= 100 ? `${Math.round(perMinute).toLocaleString()}/min` : perMinute >= 1 ? `${perMinute.toFixed(1)}/min` : perMinute > 0 ? `${perMinute.toFixed(2)}/min` : "no requests";
/** A response time metric, microseconds, as milliseconds. */
export const formatMs = (micros: number) => `${(micros / 1000).toLocaleString(undefined, { maximumFractionDigits: micros >= 100_000 ? 0 : 1 })} ms`;
export const formatFailed = (rate: FlowRate) => `${rate.failureRate.toFixed(rate.failureRate >= 10 ? 0 : 1)}% failed`;
/**
 * A service's traffic and the number the red rule goes by. A slow service drawn red beside its
 * failure share read as if the share were what made it red. `alerted` matters for the problem rule
 * only, which has no number.
 */
export const describeRate = (rate: FlowRate | undefined, rule: AlertRule, alerted: boolean) => {
  const problem = rule.kind === "problem" && alerted ? " · open problem" : "";
  if (!rate) return `no request data${problem}`;
  if (rule.kind === "problem" || rate.perMinute <= 0) return formatRate(rate.perMinute) + problem;
  const slow = slowRule(rule);
  if (slow) {
    const micros = rate[slow.percentile];
    return formatRate(rate.perMinute) + (micros === null ? "" : ` · ${slow.percentile} ${formatMs(micros)}`);
  }
  return `${formatRate(rate.perMinute)} · ${formatFailed(rate)}`;
};
/**
 * The same for a node's second line, which has room for about 30 characters. What the red rule goes
 * by must not be cut, so the type gives way to it; a failure share shows only when it matters.
 */
const nodeLine = (type: string, rate: FlowRate | undefined, rule: AlertRule, alerted: boolean) => {
  const label = serviceTypeLabel(type);
  if (rule.kind !== "failure") return `${rate ? describeRate(rate, rule, alerted) : alerted ? "open problem" : "no data"} · ${label}`;
  if (!rate) return `${label} · no data`;
  return `${label} · ${formatRate(rate.perMinute)}${rate.perMinute > 0 && rate.failureRate >= 1 ? ` · ${rate.failureRate.toFixed(0)}% err` : ""}`;
};

const COLUMN_WIDTH = 236;
const NODE_WIDTH = 196;
const NODE_HEIGHT = 46;
const ROW_HEIGHT = 60;
const PAD = 24;
const HEADER = 34;

const truncate = (value: string, length: number) => (value.length > length ? `${value.slice(0, length - 1)}…` : value);

/** The colour of a node's left bar: its tier on the map, so the two pages read alike. */
export const accent = (node: FlowNode) => node.kind === "app" ? TIER.rum : node.type === "DATABASE_SERVICE" ? TIER.paas : node.type === "EXTERNAL" || node.unknown ? VIRTUAL.stroke : TIER.service;

/** Everything upstream and downstream of a node over the forward calls, for the highlight. Back calls are left out: through a cycle every node is upstream of every other. */
/** `pathThrough` from several nodes: walked from all of them at once, which reaches the same as one walk each. */
export const pathThroughAll = (ids: Iterable<string>, edges: FlowEdge[]) => {
  const walk = (next: (edge: FlowEdge) => [string, string]) => {
    const reached = new Set(ids);
    let frontier = new Set(reached);
    while (frontier.size > 0) {
      const step = new Set<string>();
      for (const edge of edges) {
        const [here, there] = next(edge);
        if (frontier.has(here) && !reached.has(there)) { reached.add(there); step.add(there); }
      }
      frontier = step;
    }
    return reached;
  };
  return new Set([...walk((edge) => [edge.source, edge.target]), ...walk((edge) => [edge.target, edge.source])]);
};

export const pathThrough = (id: string, edges: FlowEdge[]) => {
  const walk = (from: string, next: (edge: FlowEdge) => [string, string]) => {
    const reached = new Set([from]);
    let frontier = [from];
    while (frontier.length > 0) {
      const step: string[] = [];
      for (const edge of edges) {
        const [here, there] = next(edge);
        if (frontier.includes(here) && !reached.has(there)) { reached.add(there); step.push(there); }
      }
      frontier = step;
    }
    return reached;
  };
  const down = walk(id, (edge) => [edge.source, edge.target]);
  const up = walk(id, (edge) => [edge.target, edge.source]);
  return new Set([...down, ...up]);
};

/**
 * From this many calls on, the resting lines are drawn thin, faint and still, and only the hovered
 * or selected node's path streams. With every call streaming, a few hundred lines running into the
 * same databases read as one solid band.
 */
const QUIET_FROM = 150;
export const isQuiet = (layout: ServiceFlowLayout) => layout.edges.filter((edge) => !edge.back).length >= QUIET_FROM;
/** Past this many lit calls the particles are left out: the dashes already show the direction. */
const MAX_PARTICLE_EDGES = 80;

type ServiceFlowGraphProps = {
  layout: ServiceFlowLayout;
  rates: Map<string, FlowRate>;
  /** Services drawn red, by the highlight rule the user picked. */
  alerted: Set<string>;
  /** That rule: the number shown beside a service is the one it goes by. */
  rule: AlertRule;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Shrink the canvas to the panel's width so the whole flow is in view, down to MIN_SCALE. */
  fit: boolean;
  view: FlowZoom;
  /** A node's colour and its second line, for a caller whose nodes are not all services (the traffic map). */
  colorOf?: (node: FlowNode) => string;
  describe?: (node: FlowNode) => string;
};

/**
 * How far "Fit to width" shrinks. Low enough that tenant D's 19 columns fit a 1440px panel - the
 * labels are then too small to read, which is what the hover title and the zoom (up to 4x, so past 100%) are for.
 * "Actual size" was dropped in 1.0.80 for that zoom.
 */
const MIN_SCALE = 0.3;
/**
 * When the flow is narrower than the panel, "Fit to width" spreads it instead of leaving the right
 * side empty: nodes widen first, up to this much, so longer names show; the rest goes to the gaps.
 */
const MAX_NODE_GROWTH = 104;
/** About how wide one character of a node's name is, for cutting names to the node. */
const CHAR_WIDTH = 6.6;

export const ServiceFlowGraph = ({ layout, rates, alerted, rule, selectedId, onSelect, fit, view, colorOf = accent, describe }: ServiceFlowGraphProps) => {
  const { size, frameRef, frameProps } = useFlowViewport(view);
  const available = size.width;
  const [hoverId, setHoverId] = useState<string | null>(null);
  const columns = Math.max(...layout.nodes.map((node) => node.depth)) + 1;
  const firstColumn = Math.min(...layout.nodes.map((node) => node.depth));
  const rows = Math.max(1, ...layout.nodes.map((node) => node.row + 1));
  const backEdges = layout.edges.filter((edge) => edge.back).length;
  const columnCount = columns - firstColumn;
  const naturalWidth = PAD * 2 + (columnCount - 1) * COLUMN_WIDTH + NODE_WIDTH;
  // A pixel short of the panel, so rounding never adds a horizontal scrollbar.
  const room = Math.floor(available) - 2;
  const spread = fit && room > naturalWidth;
  const nodeWidth = spread ? NODE_WIDTH + Math.min(MAX_NODE_GROWTH, (room - naturalWidth) / columnCount) : NODE_WIDTH;
  const columnStep = spread && columnCount > 1 ? (room - PAD * 2 - nodeWidth) / (columnCount - 1) : COLUMN_WIDTH;
  const width = spread ? room : naturalWidth;
  /** Characters a name and a meta line hold, at this node width. */
  const nameChars = 27 + Math.floor((nodeWidth - NODE_WIDTH) / CHAR_WIDTH);
  const metaChars = 33 + Math.floor((nodeWidth - NODE_WIDTH) / (CHAR_WIDTH - 1));
  const height = HEADER + rows * ROW_HEIGHT + 24 + (backEdges > 0 ? 40 : 0);
  const position = useMemo(() => new Map(layout.nodes.map((node) => [node.id, { x: PAD + (node.depth - firstColumn) * columnStep, y: HEADER + node.row * ROW_HEIGHT }])), [columnStep, firstColumn, layout.nodes]);
  const quiet = useMemo(() => isQuiet(layout), [layout]);
  /** Whose path is lit. Hovering counts only among quiet lines, where a path cannot be told apart otherwise. */
  const focusId = quiet && hoverId && position.has(hoverId) ? hoverId : selectedId;
  const lit = useMemo(() => (focusId && position.has(focusId) ? pathThrough(focusId, layout.edges.filter((edge) => !edge.back)) : null), [focusId, layout.edges, position]);
  const drawnEdges = useMemo(() => {
    const isLit = (edge: FlowEdge) => lit !== null && lit.has(edge.source) && lit.has(edge.target);
    const edges = layout.edges.filter((edge) => (edge.back ? edge.source === focusId || edge.target === focusId : !quiet || lit === null || isLit(edge)));
    // Among faint lines the calls into a red service go last, so nothing is drawn over them.
    return quiet ? [...edges].sort((a, b) => Number(alerted.has(a.target)) - Number(alerted.has(b.target))) : edges;
  }, [alerted, focusId, layout.edges, lit, quiet]);
  const particles = !quiet || drawnEdges.length <= MAX_PARTICLE_EDGES;
  const backOut = useMemo(() => {
    const counts = new Map<string, number>();
    for (const edge of layout.edges) if (edge.back) counts.set(edge.source, (counts.get(edge.source) ?? 0) + 1);
    return counts;
  }, [layout.edges]);
  const columnRows = (depth: number) => layout.nodes.filter((node) => node.depth === depth).length;
  const scale = (fit && available > 0 && !spread ? Math.min(1, Math.max(MIN_SCALE, available / width)) : 1) * view.zoom;

  return (
    <div {...frameProps} ref={frameRef}>
      <svg className="flow-canvas" width={Math.round(width * scale)} height={Math.round(height * scale)} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Service call flow" onClick={() => onSelect(null)}>
        <defs>
          <marker id="flow-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L8,4 L0,8 z" fill="var(--ops-edge-quiet)" /></marker>
          <marker id="flow-arrow-active" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L8,4 L0,8 z" fill={ACTIVE} /></marker>
        </defs>
        {Array.from({ length: columns - firstColumn }, (_, index) => {
          const depth = firstColumn + index;
          const x = PAD + index * columnStep;
          return <g key={`column-${depth}`}>
            <text className="flow-column-label" x={x} y={16}>{layout.columnLabels.get(depth) ?? ""}</text>
            {(layout.hidden[depth] ?? 0) > 0 && <text className="flow-hidden" x={x} y={HEADER + columnRows(depth) * ROW_HEIGHT + 4}>+{layout.hidden[depth]} more not drawn</text>}
          </g>;
        })}
        {drawnEdges.map((edge) => {
          const from = position.get(edge.source);
          const to = position.get(edge.target);
          if (!from || !to) return null;
          const active = edge.back || (lit ? lit.has(edge.source) && lit.has(edge.target) : false);
          const dimmed = lit !== null && !active;
          let path: string;
          if (edge.back) {
            // Under the nodes, from the caller's bottom to the callee's bottom.
            const x1 = from.x + nodeWidth / 2;
            const x2 = to.x + nodeWidth / 2 + (x1 === to.x + nodeWidth / 2 ? 18 : 0);
            const y1 = from.y + NODE_HEIGHT;
            const y2 = to.y + NODE_HEIGHT;
            const dip = Math.max(y1, y2) + 18 + Math.min(Math.abs(x1 - x2) / 20, 14);
            path = `M ${x1} ${y1} C ${x1} ${dip}, ${x2} ${dip}, ${x2} ${y2}`;
          } else {
            const x1 = from.x + nodeWidth;
            const y1 = from.y + NODE_HEIGHT / 2;
            const x2 = to.x;
            const y2 = to.y + NODE_HEIGHT / 2;
            const mid = (x1 + x2) / 2;
            path = `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2 - 2} ${y2}`;
          }
          const failing = alerted.has(edge.target);
          if (quiet && !active) return <g key={`${edge.source}>${edge.target}`} className={`flow-edge is-quiet${failing ? " is-failing" : ""}`}><path d={path} /></g>;
          const flowSeconds = streamSeconds(rates.get(edge.target));
          return <g key={`${edge.source}>${edge.target}`} className={`flow-edge${edge.back ? " is-back" : ""}${active ? " is-active" : ""}${dimmed ? " is-dimmed" : ""}${failing ? " is-failing" : ""}`}>
            <path d={path} markerEnd={`url(#${active ? "flow-arrow-active" : "flow-arrow"})`} />
            {!edge.back && flowSeconds !== null && <path className="flow-stream" d={path} style={{ animationDuration: `${flowSeconds}s` }} />}
            {particles && !edge.back && active && flowSeconds !== null && [0, 1].map((index) => <circle key={index} className="flow-particle" r={3.2}>
              <animateMotion dur={`${PARTICLE_SECONDS}s`} begin={`${index * (PARTICLE_SECONDS / 2)}s`} repeatCount="indefinite" path={path} />
            </circle>)}
          </g>;
        })}
        {layout.nodes.map((node) => {
          const at = position.get(node.id);
          if (!at) return null;
          const rate = rates.get(node.id);
          const failing = alerted.has(node.id);
          const selected = node.id === selectedId;
          const dimmed = lit !== null && !lit.has(node.id);
          const select = (event: React.SyntheticEvent) => { event.stopPropagation(); onSelect(selected ? null : node.id); };
          return <g key={node.id} className={`flow-node${selected ? " is-selected" : ""}${dimmed ? " is-dimmed" : ""}${failing ? " is-failing" : ""}${node.unknown ? " is-unknown" : ""}`} transform={`translate(${at.x} ${at.y})`}
            role="button" tabIndex={0} aria-pressed={selected} onClick={select} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") select(event); }}
            onMouseEnter={() => setHoverId(node.id)} onMouseLeave={() => setHoverId((current) => (current === node.id ? null : current))}>
            <rect className="flow-box" width={nodeWidth} height={NODE_HEIGHT} rx={6} stroke={selected ? ACTIVE : failing ? STATUS.problem : undefined} />
            <rect width={4} height={NODE_HEIGHT - 8} x={4} y={4} rx={2} fill={failing ? STATUS.problem : colorOf(node)} />
            <text className="flow-name" x={14} y={19}>{truncate(node.name, (backOut.get(node.id) ?? 0) > 0 || node.hiddenCalls > 0 ? nameChars - 4 : nameChars)}</text>
            <text className="flow-meta" x={14} y={35}>{truncate(describe ? describe(node) : node.kind === "app" ? "RUM application" : nodeLine(node.type, rate, rule, failing), node.hiddenCalls > 0 ? metaChars - 4 : metaChars)}</text>
            {node.hiddenCalls > 0 && <text className="flow-more" x={nodeWidth - 6} y={35}>+{node.hiddenCalls}</text>}
            {(backOut.get(node.id) ?? 0) > 0 && <text className="flow-more" x={nodeWidth - 6} y={19}>↺{backOut.get(node.id)}</text>}
            <title>{`${node.name}\n${describe ? describe(node) : node.kind === "app" ? "RUM application" : `${serviceTypeLabel(node.type)} · ${describeRate(rate, rule, failing)}`}${node.hiddenCalls > 0 ? `\nCalls ${node.hiddenCalls} more service${node.hiddenCalls === 1 ? "" : "s"} not drawn` : ""}${(backOut.get(node.id) ?? 0) > 0 ? `\nCalls back to ${backOut.get(node.id)} service${backOut.get(node.id) === 1 ? "" : "s"} drawn earlier - select it to see them` : ""}${node.unknown ? "\nNot in the classic service model (OTLP-only?): its callees are unknown" : ""}`}</title>
          </g>;
        })}
      </svg>
    </div>
  );
};
