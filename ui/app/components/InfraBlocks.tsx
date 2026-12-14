import React, { useMemo, useState } from "react";
import { ACTIVE, STATUS, TIER, VIRTUAL } from "../theme/colors";
import { useFlowViewport, type FlowZoom } from "../hooks/useFlowViewport";
import type { InfraHost } from "../hooks/useInfraMapData";
import { nameInside, nameLines, zoomedText } from "./blockText";

/**
 * Every server as a block, inside a box for the cluster, host group, zone or tag it belongs to.
 *
 * Not by call depth like the service flow: on tenant A (2026-12-14) 50 hosts call each other in one
 * cycle, so they have no depth, and two shared hosts are each called by 184 of the 221.
 */

/** What draws a server red. Every threshold is kept, so switching back restores the one the user set. */
export type InfraRule = { kind: "cpu" | "memory" | "disk" | "problem"; cpu: number; memory: number; disk: number };
export const DEFAULT_INFRA_RULE: InfraRule = { kind: "cpu", cpu: 80, memory: 90, disk: 90 };
export const RULE_NAMES: Record<InfraRule["kind"], string> = { cpu: "CPU", memory: "Memory", disk: "Disk", problem: "Open problem" };
export const infraRuleLabel = (rule: InfraRule) => (rule.kind === "problem" ? "with an open problem" : `${RULE_NAMES[rule.kind]} ≥ ${rule[rule.kind]}%`);
/** In a sentence: "3 with disk ≥ 90%". */
export const infraRulePhrase = (rule: InfraRule) => (rule.kind === "problem" ? infraRuleLabel(rule) : `with ${infraRuleLabel(rule)}`);
export const isRed = (rule: InfraRule, server: InfraHost) => (rule.kind === "problem" ? server.problems > 0 : (server[rule.kind] ?? -1) >= rule[rule.kind]);
export const formatPercent = (value: number | null) => (value === null ? "no data" : `${value.toFixed(value >= 10 ? 0 : 1)}%`);
/** Under the problem rule the bar shows CPU: an empty block would say less. */
const meterOf = (rule: InfraRule) => (rule.kind === "problem" ? "cpu" : rule.kind);

export type InfraGroup = { key: string; label: string; kubernetes: boolean; servers: InfraHost[] };

const PAD = 16;
const GROUP_GAP = 14;
const BOX_PAD = 8;
const BOX_HEADER = 24;
const BLOCK_GAP = 4;
/** A box is never narrower than this, so its heading has room. */
const MIN_BOX = 112;
type Size = { width: number; height: number };
/** Drawn when no size fits: named blocks that scroll beat bare ones that scroll a little less. */
const SCROLLING_SIZE: Size = { width: 92, height: 54 };
/**
 * Block sizes, gap included, best first: a name over two lines with bar and value, then less. Two
 * lines come before width: host names share their start and their end, and differ in the middle,
 * which is what one line has to leave out.
 */
const SIZES: Size[] = [{ width: 172, height: 50 }, { width: 138, height: 52 }, { width: 112, height: 54 }, SCROLLING_SIZE, { width: 112, height: 42 }, { width: 76, height: 42 }, { width: 92, height: 38 }, { width: 76, height: 31 }, { width: 76, height: 22 }, { width: 50, height: 18 }, { width: 30, height: 14 }];
const ROW_CHOICES = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 26, 34, 44];
/** Taller than the overview's: below this the 212 servers of tenant A only fit with their names cut to a few letters. */
const TARGET_HEIGHT = 720;
const MIN_FILL_HEIGHT = 240;

type Box = { group: InfraGroup; x: number; y: number; width: number; height: number; columns: number };

/** Boxes left to right in shelves of `rows` blocks, small ones stacked while the shelf has room under the last. */
const pack = (groups: InfraGroup[], width: number, size: Size, rows: number) => {
  const widest = Math.max(1, Math.floor((width - PAD * 2 - BOX_PAD * 2 + BLOCK_GAP) / size.width));
  const boxHeight = (blocks: number) => BOX_HEADER + blocks * size.height - BLOCK_GAP + BOX_PAD;
  const shelf = boxHeight(rows);
  const boxes: Box[] = [];
  let x = PAD;
  let top = 0;
  let bottom = 0;
  let stack: { x: number; width: number; y: number } | null = null;
  for (const group of groups) {
    const columns = Math.min(widest, Math.max(1, Math.ceil(group.servers.length / rows)));
    const ownWidth = Math.max(MIN_BOX, columns * size.width - BLOCK_GAP + BOX_PAD * 2);
    const ownHeight = boxHeight(Math.ceil(group.servers.length / columns));
    if (stack && ownWidth <= stack.width && stack.y + ownHeight <= top + shelf) {
      boxes.push({ group, columns, x: stack.x, y: stack.y, width: stack.width, height: ownHeight });
      stack.y += ownHeight + GROUP_GAP;
      bottom = Math.max(bottom, stack.y);
      continue;
    }
    if (stack && x + ownWidth > width - PAD) {
      x = PAD;
      top = bottom;
    }
    boxes.push({ group, columns, x, y: top, width: ownWidth, height: ownHeight });
    stack = { x, width: ownWidth, y: top + ownHeight + GROUP_GAP };
    bottom = Math.max(bottom, stack.y);
    x += ownWidth + GROUP_GAP;
  }
  return { boxes, size, height: bottom - GROUP_GAP + PAD, width: Math.max(...boxes.map((box) => box.x + box.width)) + PAD };
};

/** The largest blocks that fit the height, in the flattest arrangement. */
const fitBoxes = (groups: InfraGroup[], width: number, targetHeight: number) => {
  const largest = Math.max(...groups.map((group) => group.servers.length));
  const choices = ROW_CHOICES.filter((_, index) => index === 0 || ROW_CHOICES[index - 1] < largest);
  const flattest = (size: Size) => choices.map((rows) => pack(groups, width, size, rows)).reduce((best, next) => (next.height < best.height ? next : best));
  for (const size of SIZES) {
    const packed = flattest(size);
    if (packed.height <= targetHeight) return packed;
  }
  return flattest(SCROLLING_SIZE);
};

/** The domain is the same for all of them and the block is small; the title has the whole name. */
const shortName = (name: string) => (/^[\d.]+$/.test(name) ? name : name.split(".")[0] || name);

/**
 * What most of these names start with, in whole parts: `ec2-`, or `ip-10-196-`. A block too small for
 * the name leaves it out first, because it says nothing about which server this is.
 */
const sharedStart = (names: string[]) => {
  let prefix = "";
  if (names.length < 3) return prefix;
  for (;;) {
    const counts = new Map<string, number>();
    for (const name of names) {
      const end = name.startsWith(prefix) ? name.indexOf("-", prefix.length) + 1 : 0;
      // Two parts are left at least: `ap-01` still names a server, `01` does not.
      if (end > 0 && name.slice(end).includes("-")) counts.set(name.slice(0, end), (counts.get(name.slice(0, end)) ?? 0) + 1);
    }
    const next = [...counts].find(([, count]) => count >= names.length * 0.6)?.[0];
    if (next === undefined) return prefix;
    prefix = next;
  }
};
const withoutStart = (name: string, starts: string[]) => {
  const start = starts.filter((candidate) => candidate !== "" && name.startsWith(candidate)).sort((a, b) => b.length - a.length)[0];
  return start ? name.slice(start.length) : name;
};

type InfraBlocksProps = {
  groups: InfraGroup[];
  red: Set<string>;
  rule: InfraRule;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Full screen: fill the height the canvas has instead of TARGET_HEIGHT. */
  fill: boolean;
  view: FlowZoom;
};

export const InfraBlocks = ({ groups, red, rule, selectedId, onSelect, fill, view }: InfraBlocksProps) => {
  const { size: frame, frameRef, frameProps } = useFlowViewport(view);
  const { zoom } = view;
  const [hoverId, setHoverId] = useState<string | null>(null);
  const targetHeight = fill ? Math.max(MIN_FILL_HEIGHT, frame.height) : TARGET_HEIGHT;
  const { boxes, size, width, height } = useMemo(() => fitBoxes(groups, Math.max(frame.width - 2, 320), targetHeight), [frame.width, groups, targetHeight]);
  const starts = useMemo(() => {
    const namesOf = (servers: InfraHost[]) => servers.map((server) => shortName(server.name));
    return { all: sharedStart(namesOf(groups.flatMap((group) => group.servers))), byGroup: new Map(groups.map((group) => [group.key, sharedStart(namesOf(group.servers))])) };
  }, [groups]);
  const blockWidth = size.width - BLOCK_GAP;
  const blockHeight = size.height - BLOCK_GAP;

  // What a block measures on screen decides what it carries.
  const nameSize = zoomedText(10.5, zoom);
  const valueSize = nameSize * 0.92;
  const headingSize = zoomedText(11.5, zoom);
  const screenWidth = blockWidth * zoom;
  const screenHeight = blockHeight * zoom;
  const hasValue = screenWidth >= 80 && screenHeight >= 32;
  // A low block has room for its name or the bar: the name, unless it is too narrow for one.
  const barHeight = screenHeight >= 26 || screenWidth < 44 ? zoomedText(4, zoom) : 0;
  const footer = hasValue ? nameSize * 1.35 : barHeight > 0 ? barHeight + 4 : 0;
  const named = screenWidth >= 44 && screenHeight - footer >= 12;
  const lineHeight = nameSize * 1.22;
  const nameLinesShown = Math.min(3, Math.max(1, Math.floor((screenHeight - footer - 3) / lineHeight)));
  const nameRoom = (screenWidth - 10) / nameSize;
  const meter = meterOf(rule);
  const inset = 5 / zoom;
  const barWidth = blockWidth - inset * 2 - (hasValue ? (valueSize * 2.6) / zoom : 0);
  const barY = blockHeight - (hasValue ? valueSize * 0.35 + 5 + barHeight / 2 : barHeight + 3) / zoom;

  return (
    <div {...frameProps} ref={frameRef}>
      {/* Nothing until the panel is measured: a first pass at a guessed width would lay out wrong. */}
      {frame.width > 0 && <svg className="flow-canvas" width={Math.round(width * zoom)} height={Math.round(height * zoom)} viewBox={`0 0 ${Math.round(width)} ${Math.round(height)}`} role="img" aria-label="Infrastructure map" onClick={() => onSelect(null)}>
        {boxes.map((box) => {
          const { group, columns } = box;
          const redCount = group.servers.filter((server) => red.has(server.id)).length;
          const count = `${redCount > 0 ? `${redCount}/` : ""}${group.servers.length}`;
          const headingRoom = (box.width * zoom - 24) / headingSize - count.length * 0.6;
          return <g key={group.key} transform={`translate(${box.x} ${box.y})`}>
            <title>{`${group.label}\n${group.servers.length} server${group.servers.length === 1 ? "" : "s"}${redCount > 0 ? `, ${redCount} ${infraRulePhrase(rule)}` : ""}`}</title>
            <rect className="infra-box" width={box.width} height={box.height} rx={5} />
            <text className="infra-heading" x={BOX_PAD} y={16} style={{ fontSize: headingSize / zoom }}>{nameInside(group.label, headingRoom, 1)[0]}<tspan className={redCount > 0 ? "infra-count is-red" : "infra-count"} dx={6 / zoom}>{count}</tspan></text>
            {group.servers.map((server, index) => {
              const value = server[meter];
              const selected = server.id === selectedId;
              const hovered = server.id === hoverId;
              const select = (event: React.SyntheticEvent) => { event.stopPropagation(); onSelect(selected ? null : server.id); };
              const name = shortName(server.name);
              const whole = named ? nameLines(name, nameRoom, nameLinesShown) : [];
              const lines = whole.some((line) => line.endsWith("…")) ? nameInside(withoutStart(name, [starts.all, starts.byGroup.get(group.key) ?? ""]), nameRoom, nameLinesShown) : whole;
              const said = rule.kind === "problem" ? (server.problems > 0 ? `${server.problems} open problem${server.problems === 1 ? "" : "s"}` : "no open problem") : `${RULE_NAMES[rule.kind]} ${formatPercent(value)}`;
              const fill = red.has(server.id) ? STATUS.problem : value === null && rule.kind !== "problem" ? VIRTUAL.stroke : server.nodeId ? TIER.paas : TIER.infrastructure;
              return <g key={server.id} className="flow-block" transform={`translate(${BOX_PAD + (index % columns) * size.width} ${BOX_HEADER + Math.floor(index / columns) * size.height})`}
                tabIndex={0} role="button" aria-label={`${server.name}, ${said}`} onClick={select} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(event); } }}
                onMouseEnter={() => setHoverId(server.id)} onMouseLeave={() => setHoverId((current) => (current === server.id ? null : current))}>
                <title>{`${server.name}\n${server.kind === "node" ? "Kubernetes node" : "Host"} · ${said}`}</title>
                <rect width={blockWidth} height={blockHeight} rx={3} fill={fill} stroke={selected ? ACTIVE : hovered ? "#fff" : undefined} strokeWidth={(selected ? 3 : hovered ? 1 : 0) / Math.sqrt(zoom)} />
                {lines.length > 0 && <text className="flow-block-name" style={{ fontSize: nameSize / zoom }}>{lines.map((line, at) => <tspan key={at} x={inset} y={(nameSize * 1.08 + 2 + at * lineHeight) / zoom}>{line}</tspan>)}</text>}
                {barHeight > 0 && value !== null && <>
                  <rect className="infra-track" x={inset} y={barY} width={barWidth} height={barHeight / zoom} rx={1.5 / zoom} />
                  <rect className="infra-fill" x={inset} y={barY} width={(barWidth * Math.min(100, Math.max(0, value))) / 100} height={barHeight / zoom} rx={1.5 / zoom} />
                </>}
                {hasValue && <text className="flow-block-name infra-value" textAnchor={value === null ? "start" : "end"} x={value === null ? inset : blockWidth - inset} y={blockHeight - 5 / zoom} style={{ fontSize: valueSize / zoom }}>{value === null ? `no ${RULE_NAMES[meter]} data` : formatPercent(value)}</text>}
              </g>;
            })}
          </g>;
        })}
      </svg>}
    </div>
  );
};
