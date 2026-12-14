import React, { useMemo, useState } from "react";
import { useFlowViewport, type FlowZoom } from "../hooks/useFlowViewport";
import { ACTIVE, STATUS } from "../theme/colors";
import { accent, describeRate, pathThrough, serviceTypeLabel, type AlertRule, type FlowNode, type FlowRate, type ServiceFlowLayout } from "./ServiceFlowGraph";

/**
 * The whole flow on one screen, for tenants with too many services to read node by node. Tenant A
 * has 467 services, 246 of them in the entry column alone; at full size that is a canvas 15,000px
 * tall, and shrinking it to the panel's width still left it thousands of pixels tall.
 *
 * Each service is a small block in its tier colour (red when failing). A call depth with many
 * services wraps into several narrow sub-columns, and the number of rows is the smallest that lets
 * every depth fit the panel's width - so the picture is about as tall as it is wide. Names show
 * inside the blocks once they are wide enough, or zoomed in to; otherwise the hover title carries them.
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
/** From this cell width on, a name on one line is worth a taller block; on two lines, from TALL_CELL. */
const LABEL_CELL = 84;
const TALL_CELL = 58;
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
const TALL_STEP = 28 + GAP_Y;
const PLAIN_STEP = 10 + GAP_Y;

/** Many call depths leave less between them, so the blocks keep the width. */
const gapFor = (groups: Group[]) => (groups.length > 10 ? 18 : GROUP_GAP);

/**
 * As many rows as fit the target height - more rows means fewer sub-columns, so wider blocks - and named
 * blocks when that makes them wide enough. Height nothing else needs goes to blocks of two lines: a deep,
 * thin flow (18 depths of a few services) has narrow blocks over an empty lower half. Tenant A (467
 * services) gets plain blocks about 56px wide; a tenant with a third as many gets named ones. Only when
 * even that leaves blocks under MIN_CELL do the rows grow past the target, and the canvas scrolls.
 */
const fitRows = (groups: Group[], width: number, targetHeight: number) => {
  const room = width - PAD * 2 - (groups.length - 1) * gapFor(groups);
  const tallest = Math.max(1, ...groups.map((group) => group.nodes.length));
  const cellFor = (rows: number) => room / groups.reduce((sum, group) => sum + Math.ceil(group.nodes.length / rows), 0);
  const rowsFor = (step: number) => Math.min(tallest, Math.max(1, Math.floor(targetHeight / step)));
  const oneLine = cellFor(rowsFor(LABELLED_STEP));
  const twoLines = cellFor(rowsFor(TALL_STEP));
  // Two lines when they cost no width, or when they are what makes a name readable at all.
  if (twoLines >= TALL_CELL && twoLines < MAX_CELL && (twoLines >= oneLine || oneLine < LABEL_CELL)) return { rows: rowsFor(TALL_STEP), cell: twoLines, rowStep: TALL_STEP };
  if (oneLine >= LABEL_CELL) return { rows: rowsFor(LABELLED_STEP), cell: Math.min(MAX_CELL, oneLine), rowStep: LABELLED_STEP };
  let rows = rowsFor(PLAIN_STEP);
  while (rows < tallest && cellFor(rows) < MIN_CELL) rows += 1;
  return { rows, cell: Math.max(MIN_CELL, Math.min(MAX_CELL, cellFor(rows))), rowStep: PLAIN_STEP };
};

/** Smallest block, on screen, that carries a name. */
const NAME_WIDTH = 46;
const NAME_HEIGHT = 12.5;
const MAX_NAME_LINES = 3;

/**
 * Text size on screen for a zoom. Text grows slower than the blocks, so zooming in shows more of a
 * name and not only larger letters.
 */
const zoomedText = (base: number, zoom: number) => base * Math.pow(zoom, 0.35);

/** About how wide a character is, in ems: `will` and `WILL` are both four characters. */
const charWidth = (char: string) => (/[iljtf.,:;|!'()[\] \-/]/.test(char) ? 0.34 : /[MW@mw]/.test(char) ? 0.88 : /[A-Z]/.test(char) ? 0.67 : char.charCodeAt(0) > 0x2e80 ? 1 : 0.57);
/** How many characters from the start fit `room` ems. */
const fitting = (text: string, room: number) => {
  let used = 0;
  for (let index = 0; index < text.length; index += 1) {
    used += charWidth(text[index]);
    if (used > room) return index;
  }
  return text.length;
};

/** A name over as many lines as the block holds, broken after a separator or between CamelCase words where it can be. */
const nameLines = (name: string, room: number, lines: number): string[] => {
  const out: string[] = [];
  let rest = name;
  for (;;) {
    const chars = Math.max(1, fitting(rest, room));
    if (chars >= rest.length) return [...out, rest];
    if (out.length >= lines - 1) return [...out, `${rest.slice(0, Math.max(1, fitting(rest, room - 0.8)))}…`];
    // One character further, to see a word that starts right after the cut.
    const breaks = [...rest.slice(0, chars + 1).matchAll(/[ ._\-/:]|[a-z0-9](?=[A-Z])/g)].map((match) => match.index + 1).filter((at) => at <= chars);
    const last = breaks.length > 0 ? breaks[breaks.length - 1] : 0;
    const cut = last >= chars / 2 ? last : chars;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
};

type ServiceFlowOverviewProps = {
  layout: ServiceFlowLayout;
  rates: Map<string, FlowRate>;
  /** Services drawn red, by the highlight rule the user picked. */
  alerted: Set<string>;
  /** That rule: the number shown beside a service is the one it goes by. */
  rule: AlertRule;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Full screen: fill the height the canvas has instead of TARGET_HEIGHT. */
  fill: boolean;
  view: FlowZoom;
};

export const ServiceFlowOverview = ({ layout, rates, alerted, rule, selectedId, onSelect, fill, view }: ServiceFlowOverviewProps) => {
  const { size, frameRef, frameProps } = useFlowViewport(view);
  const { width: available, height: availableHeight } = size;
  const { zoom } = view;
  const [hoverId, setHoverId] = useState<string | null>(null);

  const groups = useMemo(() => groupsOf(layout), [layout]);
  // Only full screen goes by the measured height: there the panel sets it. Elsewhere the canvas sets
  // the panel's height, and following it would feed back on itself.
  const targetHeight = fill ? Math.max(MIN_FILL_HEIGHT, availableHeight - HEADER - PAD) : TARGET_HEIGHT;
  const { rows, cell, rowStep } = useMemo(() => fitRows(groups, Math.max(available - 2, 320), targetHeight), [available, groups, targetHeight]);
  const blockHeight = rowStep - GAP_Y;

  const { position, groupX, width } = useMemo(() => {
    const at = new Map<string, { x: number; y: number }>();
    const starts: number[] = [];
    const gap = gapFor(groups);
    let x = PAD;
    for (const group of groups) {
      starts.push(x);
      group.nodes.forEach((node, index) => at.set(node.id, { x: x + Math.floor(index / rows) * cell, y: HEADER + (index % rows) * rowStep }));
      x += Math.ceil(group.nodes.length / rows) * cell + gap;
    }
    return { position: at, groupX: starts, width: x - gap + PAD };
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
  // What a block measures on screen decides whether it is named, and over how many lines.
  const nameSize = zoomedText(9.5, zoom);
  const named = blockWidth * zoom >= NAME_WIDTH && blockHeight * zoom >= NAME_HEIGHT;
  const nameRoom = (blockWidth * zoom - 7) / nameSize;
  const maxLines = Math.min(MAX_NAME_LINES, Math.max(1, Math.floor((blockHeight * zoom - 2) / (nameSize * 1.25))));
  const lineHeight = (nameSize * 1.25) / zoom;
  const headingSize = zoomedText(10.5, zoom) / zoom;

  return (
    <div {...frameProps} ref={frameRef}>
      {/* Nothing until the panel is measured: a first pass at a guessed width would lay out wrong. */}
      {available > 0 && <svg className="flow-canvas flow-overview" width={Math.round(width * zoom)} height={Math.round(height * zoom)} viewBox={`0 0 ${Math.round(width)} ${Math.round(height)}`} role="img" aria-label="Service call flow overview" onClick={() => onSelect(null)}>
        {groups.map((group, index) => {
          const span = Math.ceil(group.nodes.length / rows) * cell - GAP_X;
          const wide = span >= 96 || span * zoom >= 160;
          return <g key={`${group.label}-${index}`}>
            <text className="flow-column-label" x={groupX[index]} y={14} style={{ fontSize: headingSize, letterSpacing: 0.6 / zoom }}>{wide ? group.label : group.short}</text>
            <text className="flow-overview-count" x={groupX[index]} y={28} style={{ fontSize: headingSize }}>{group.nodes.length}</text>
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
          const name = named ? nameLines(node.name, nameRoom, maxLines) : [];
          return <g key={node.id} className={`flow-block${dimmed ? " is-dimmed" : ""}${selected ? " is-selected" : ""}`} transform={`translate(${at.x} ${at.y})`}
            tabIndex={0} role="button" aria-label={node.name} onClick={select} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(event); } }}
            onMouseEnter={() => setHoverId(node.id)} onMouseLeave={() => setHoverId((current) => (current === node.id ? null : current))}>
            <title>{`${node.name}\n${node.kind === "app" ? "RUM application" : `${serviceTypeLabel(node.type)} · ${describeRate(rate, rule, failing)}`}`}</title>
            <rect width={blockWidth} height={blockHeight} rx={2} fill={failing ? STATUS.problem : accent(node)} stroke={selected ? ACTIVE : undefined} strokeWidth={selected ? 2 : 0} />
            {name.length > 0 && <text className="flow-block-name" style={{ fontSize: nameSize / zoom }}>{name.map((line, index) => <tspan key={index} x={4 / zoom} y={blockHeight / 2 + (index - (name.length - 1) / 2) * lineHeight + (nameSize * 0.35) / zoom}>{line}</tspan>)}</text>}
          </g>;
        })}
      </svg>}
    </div>
  );
};
