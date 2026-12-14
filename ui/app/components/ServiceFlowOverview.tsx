import React, { useEffect, useMemo, useRef, useState } from "react";
import { ACTIVE, STATUS } from "../theme/colors";
import { accent, describeRate, pathThrough, serviceTypeLabel, type FlowNode, type FlowRate, type ServiceFlowLayout } from "./ServiceFlowGraph";

/**
 * The whole flow on one screen, for tenants with too many services to read node by node. Tenant A
 * has 467 services, 246 of them in the entry column alone; at full size that is a canvas 15,000px
 * tall, and shrinking it to the panel's width still left it thousands of pixels tall.
 *
 * Each service is a small block in its tier colour (red when failing). A call depth with many
 * services wraps into several narrow sub-columns, and the number of rows is the smallest that lets
 * every depth fit the panel's width - so the picture is about as tall as it is wide. Names show
 * inside the blocks once they are wide enough; otherwise the hover title carries them.
 *
 * All calls are drawn faintly, to show where traffic goes in bulk. Hovering or selecting a service
 * lights up everything upstream and downstream of it and dims the rest; the panel above the graph
 * then names what it calls and what calls it.
 */

const PAD = 16;
const HEADER = 40;
const GROUP_GAP = 28;
const GAP_X = 4;
const GAP_Y = 3;
/** Narrowest a block may get before the canvas scrolls instead. */
const MIN_CELL = 26;
/** Widest a block gets: past this a small flow reads better in the other views. */
const MAX_CELL = 190;
/** From this cell width on, a block is tall enough to carry its name. */
const LABEL_CELL = 84;
/** Lit calls drawn one by one; past this only the selected service's own calls are drawn. */
const MAX_LIT_EDGES = 600;

type Group = { label: string; short: string; nodes: FlowNode[] };

const shortLabel = (label: string) => label === "Entry points" || label === "Entry services" ? "Entry"
  : label === "No service calls" ? "No calls"
  : label.startsWith("RUM application") ? "RUM"
  : label === "Selected service" ? "Start"
  : label.replace("Call depth ", "Depth ");

/** Consecutive layout columns under one heading are one group: the "No service calls" column already wraps. */
const groupsOf = (layout: ServiceFlowLayout): Group[] => {
  const byDepth = new Map<number, FlowNode[]>();
  for (const node of layout.nodes) byDepth.set(node.depth, [...(byDepth.get(node.depth) ?? []), node]);
  const groups: Group[] = [];
  for (const depth of [...byDepth.keys()].sort((a, b) => a - b)) {
    const nodes = [...(byDepth.get(depth) ?? [])].sort((a, b) => a.row - b.row);
    const label = layout.columnLabels.get(depth);
    if (label !== undefined || groups.length === 0) groups.push({ label: label ?? "", short: shortLabel(label ?? ""), nodes });
    else groups[groups.length - 1].nodes.push(...nodes);
  }
  return groups;
};

/** Height the blocks may fill before the canvas scrolls: about a screen, under the panels above it. */
const TARGET_HEIGHT = 560;
/** On a very short screen the canvas scrolls rather than flatten into slivers. */
const MIN_FILL_HEIGHT = 240;
const LABELLED_STEP = 18 + GAP_Y;
const PLAIN_STEP = 10 + GAP_Y;

/**
 * As many rows as fit the target height - more rows means fewer sub-columns, so wider blocks - and named
 * blocks when that makes them wide enough. Tenant A (467 services) gets plain blocks about 56px wide;
 * a tenant with a third as many gets named ones. Only when even that leaves blocks under MIN_CELL do
 * the rows grow past the target, and the canvas scrolls.
 */
const fitRows = (groups: Group[], width: number, targetHeight: number) => {
  const room = width - PAD * 2 - (groups.length - 1) * GROUP_GAP;
  const tallest = Math.max(1, ...groups.map((group) => group.nodes.length));
  const cellFor = (rows: number) => room / groups.reduce((sum, group) => sum + Math.ceil(group.nodes.length / rows), 0);
  const labelledRows = Math.min(tallest, Math.max(1, Math.floor(targetHeight / LABELLED_STEP)));
  if (cellFor(labelledRows) >= LABEL_CELL) return { rows: labelledRows, cell: Math.min(MAX_CELL, cellFor(labelledRows)), labelled: true };
  let rows = Math.min(tallest, Math.max(1, Math.floor(targetHeight / PLAIN_STEP)));
  while (rows < tallest && cellFor(rows) < MIN_CELL) rows += 1;
  return { rows, cell: Math.max(MIN_CELL, Math.min(MAX_CELL, cellFor(rows))), labelled: false };
};

type ServiceFlowOverviewProps = {
  layout: ServiceFlowLayout;
  rates: Map<string, FlowRate>;
  /** Services drawn red, by the highlight rule the user picked. */
  alerted: Set<string>;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Full screen: fill the height the canvas has instead of TARGET_HEIGHT. */
  fill: boolean;
};

export const ServiceFlowOverview = ({ layout, rates, alerted, selectedId, onSelect, fill }: ServiceFlowOverviewProps) => {
  const frame = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  const [availableHeight, setAvailableHeight] = useState(0);
  const [hoverId, setHoverId] = useState<string | null>(null);
  useEffect(() => {
    const element = frame.current;
    if (!element) return undefined;
    const observer = new ResizeObserver(([entry]) => { setAvailable(entry.contentRect.width); setAvailableHeight(entry.contentRect.height); });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const groups = useMemo(() => groupsOf(layout), [layout]);
  // Only full screen goes by the measured height: there the panel sets it. Elsewhere the canvas sets
  // the panel's height, and following it would feed back on itself.
  const targetHeight = fill ? Math.max(MIN_FILL_HEIGHT, availableHeight - HEADER - PAD) : TARGET_HEIGHT;
  const { rows, cell, labelled } = useMemo(() => fitRows(groups, Math.max(available - 2, 320), targetHeight), [available, groups, targetHeight]);
  const rowStep = labelled ? LABELLED_STEP : PLAIN_STEP;
  const blockHeight = rowStep - GAP_Y;

  const { position, groupX, width } = useMemo(() => {
    const at = new Map<string, { x: number; y: number }>();
    const starts: number[] = [];
    let x = PAD;
    for (const group of groups) {
      starts.push(x);
      group.nodes.forEach((node, index) => at.set(node.id, { x: x + Math.floor(index / rows) * cell, y: HEADER + (index % rows) * rowStep }));
      x += Math.ceil(group.nodes.length / rows) * cell + GROUP_GAP;
    }
    return { position: at, groupX: starts, width: x - GROUP_GAP + PAD };
  }, [cell, groups, rowStep, rows]);
  const height = HEADER + Math.min(rows, Math.max(1, ...groups.map((group) => group.nodes.length))) * rowStep + PAD;
  const blockWidth = cell - GAP_X;

  const focusId = hoverId ?? selectedId;
  const forward = useMemo(() => layout.edges.filter((edge) => !edge.back), [layout.edges]);
  const lit = useMemo(() => (focusId && position.has(focusId) ? pathThrough(focusId, forward) : null), [focusId, forward, position]);
  const litEdges = useMemo(() => {
    if (!lit || !focusId) return [];
    const along = layout.edges.filter((edge) => (!edge.back && lit.has(edge.source) && lit.has(edge.target)) || (edge.back && (edge.source === focusId || edge.target === focusId)));
    return along.length <= MAX_LIT_EDGES ? along : layout.edges.filter((edge) => edge.source === focusId || edge.target === focusId);
  }, [focusId, layout.edges, lit]);

  const curve = (source: string, target: string, back: boolean) => {
    const from = position.get(source);
    const to = position.get(target);
    if (!from || !to) return null;
    const y1 = from.y + blockHeight / 2;
    const y2 = to.y + blockHeight / 2;
    if (back) {
      const x1 = from.x + blockWidth / 2;
      const x2 = to.x + blockWidth / 2;
      const dip = Math.max(y1, y2) + 24;
      return `M ${x1} ${y1} C ${x1} ${dip}, ${x2} ${dip}, ${x2} ${y2}`;
    }
    const x1 = from.x + blockWidth;
    const x2 = to.x;
    const mid = (x1 + x2) / 2;
    return `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`;
  };
  const nameChars = Math.floor((blockWidth - 8) / 5.4);

  return (
    <div className="flow-scroll" ref={frame}>
      {/* Nothing until the panel is measured: a first pass at a guessed width would lay out wrong. */}
      {available > 0 && <svg className="flow-canvas flow-overview" width={Math.round(width)} height={Math.round(height)} viewBox={`0 0 ${Math.round(width)} ${Math.round(height)}`} role="img" aria-label="Service call flow overview" onClick={() => onSelect(null)}>
        {groups.map((group, index) => {
          const span = Math.ceil(group.nodes.length / rows) * cell - GAP_X;
          const wide = span >= 96;
          return <g key={`${group.label}-${index}`}>
            <text className="flow-column-label" x={groupX[index]} y={14}>{wide ? group.label : group.short}</text>
            <text className="flow-overview-count" x={groupX[index]} y={28}>{group.nodes.length}</text>
          </g>;
        })}
        {/* Every call, faint: where traffic goes in bulk. Hidden while a path is lit. */}
        {!lit && <g className="flow-overview-edges">{forward.map((edge) => {
          const d = curve(edge.source, edge.target, false);
          return d ? <path key={`${edge.source}>${edge.target}`} d={d} /> : null;
        })}</g>}
        {lit && <g className="flow-overview-edges is-lit">{litEdges.map((edge) => {
          const d = curve(edge.source, edge.target, edge.back);
          const failing = alerted.has(edge.target);
          return d ? <path key={`${edge.source}>${edge.target}`} d={d} className={`${edge.back ? "is-back" : ""}${failing ? " is-failing" : ""}`} /> : null;
        })}</g>}
        {layout.nodes.map((node) => {
          const at = position.get(node.id);
          if (!at) return null;
          const rate = rates.get(node.id);
          const failing = alerted.has(node.id);
          const selected = node.id === selectedId;
          const dimmed = lit !== null && !lit.has(node.id);
          const select = (event: React.SyntheticEvent) => { event.stopPropagation(); onSelect(selected ? null : node.id); };
          return <g key={node.id} className={`flow-block${dimmed ? " is-dimmed" : ""}${selected ? " is-selected" : ""}`} transform={`translate(${at.x} ${at.y})`}
            tabIndex={0} role="button" aria-label={node.name} onClick={select} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(event); } }}
            onMouseEnter={() => setHoverId(node.id)} onMouseLeave={() => setHoverId((current) => (current === node.id ? null : current))}>
            <title>{`${node.name}\n${node.kind === "app" ? "RUM application" : `${serviceTypeLabel(node.type)} · ${describeRate(rate)}`}`}</title>
            <rect width={blockWidth} height={blockHeight} rx={2} fill={failing ? STATUS.problem : accent(node)} stroke={selected ? ACTIVE : undefined} strokeWidth={selected ? 2 : 0} />
            {labelled && <text className="flow-block-name" x={4} y={12.5}>{node.name.length > nameChars ? `${node.name.slice(0, Math.max(1, nameChars - 1))}…` : node.name}</text>}
          </g>;
        })}
      </svg>}
    </div>
  );
};
