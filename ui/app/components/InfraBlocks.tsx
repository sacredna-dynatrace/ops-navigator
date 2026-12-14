import React, { useMemo, useState } from "react";
import { ACTIVE, STATUS } from "../theme/colors";
import { useFlowViewport, type FlowZoom } from "../hooks/useFlowViewport";
import { nameInside, nameLines, zoomedText } from "./blockText";

/**
 * The infra map's canvas: every server, or every workload, as a block inside a box for what it
 * belongs to.
 *
 * Not by call depth like the service flow: on tenant A (2026-12-14) 50 hosts call each other in one
 * cycle, so they have no depth, and two shared hosts are each called by 184 of the 221.
 */
export type InfraBlock = {
  id: string;
  /** The whole name, for the hover title. */
  name: string;
  /** The name as the block writes it: a host without its domain. */
  label: string;
  /** What it is and what the red rule says about it: the title's second line. */
  about: string;
  /** Its colour while it is not red. */
  color: string;
  red: boolean;
  /** Length of the bar, percent; null draws none. */
  meter: number | null;
  /** Beside the bar, or in its place. */
  value: string;
  /** For a block too narrow for `value` and a bar that can still be read. */
  brief?: string;
};
/** `sub` is a second heading line: the cluster a namespace is in. */
export type InfraGroup = { key: string; label: string; sub?: string; blocks: InfraBlock[] };

const PAD = 16;
const GROUP_GAP = 14;
const BOX_PAD = 8;
const BOX_HEADER = 24;
/** With the second heading line. */
const BOX_HEADER_SUB = 37;
const headerOf = (groups: InfraGroup[]) => (groups.some((group) => group.sub) ? BOX_HEADER_SUB : BOX_HEADER);
const BLOCK_GAP = 4;
/** A box is never narrower than this, so its heading has room. */
const MIN_BOX = 112;
type Size = { width: number; height: number };
/**
 * Block sizes, gap included, best first: a name over two lines with bar and value, then less. Two
 * lines come before width: host names share their start and their end, and differ in the middle,
 * which is what one line has to leave out.
 */
const SIZES: Size[] = [{ width: 172, height: 50 }, { width: 138, height: 52 }, { width: 112, height: 54 }, { width: 92, height: 54 }, { width: 112, height: 42 }, { width: 76, height: 42 }, { width: 92, height: 38 }, { width: 76, height: 31 }, { width: 76, height: 22 }];
/** Without names, for maps too large to read block by block: colour and place are what is left. */
const BARE_SIZES: Size[] = [{ width: 50, height: 18 }, { width: 30, height: 14 }];
const BARE_FROM = 500;
/** Drawn when no size fits: short names that scroll say more than two letters of each that do not. */
const SCROLLING_SIZE: Size = { width: 92, height: 38 };
const ROW_CHOICES = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 26, 34, 44];
/** Taller than the overview's: below this the 212 servers of tenant A only fit with their names cut to a few letters. */
const TARGET_HEIGHT = 720;
const MIN_FILL_HEIGHT = 240;

type Box = { group: InfraGroup; x: number; y: number; width: number; height: number; columns: number };

/** Boxes left to right in shelves of `rows` blocks, small ones stacked while the shelf has room under the last. */
const pack = (groups: InfraGroup[], width: number, size: Size, rows: number) => {
  const widest = Math.max(1, Math.floor((width - PAD * 2 - BOX_PAD * 2 + BLOCK_GAP) / size.width));
  const header = headerOf(groups);
  const boxHeight = (blocks: number) => header + blocks * size.height - BLOCK_GAP + BOX_PAD;
  const shelf = boxHeight(rows);
  const boxes: Box[] = [];
  let x = PAD;
  let top = 0;
  let bottom = 0;
  let stack: { x: number; width: number; y: number } | null = null;
  for (const group of groups) {
    const columns = Math.min(widest, Math.max(1, Math.ceil(group.blocks.length / rows)));
    const ownWidth = Math.max(MIN_BOX, columns * size.width - BLOCK_GAP + BOX_PAD * 2);
    const ownHeight = boxHeight(Math.ceil(group.blocks.length / columns));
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
  const largest = Math.max(...groups.map((group) => group.blocks.length));
  const choices = ROW_CHOICES.filter((_, index) => index === 0 || ROW_CHOICES[index - 1] < largest);
  const flattest = (size: Size) => choices.map((rows) => pack(groups, width, size, rows)).reduce((best, next) => (next.height < best.height ? next : best));
  const blocks = groups.reduce((sum, group) => sum + group.blocks.length, 0);
  for (const size of blocks >= BARE_FROM ? [...SIZES, ...BARE_SIZES] : SIZES) {
    const packed = flattest(size);
    if (packed.height <= targetHeight) return packed;
  }
  return flattest(SCROLLING_SIZE);
};

/**
 * What most of these names start with, in whole parts: `ec2-`, or `ip-10-196-`. A block too small for
 * the name leaves it out first, because it says nothing about which one this is.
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
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Full screen: fill the height the canvas has instead of TARGET_HEIGHT. */
  fill: boolean;
  view: FlowZoom;
};

export const InfraBlocks = ({ groups, selectedId, onSelect, fill, view }: InfraBlocksProps) => {
  const { size: frame, frameRef, frameProps } = useFlowViewport(view);
  const { zoom } = view;
  const [hoverId, setHoverId] = useState<string | null>(null);
  const targetHeight = fill ? Math.max(MIN_FILL_HEIGHT, frame.height) : TARGET_HEIGHT;
  const { boxes, size, width, height } = useMemo(() => fitBoxes(groups, Math.max(frame.width - 2, 320), targetHeight), [frame.width, groups, targetHeight]);
  const starts = useMemo(() => {
    const labelsOf = (blocks: InfraBlock[]) => blocks.map((block) => block.label);
    return { all: sharedStart(labelsOf(groups.flatMap((group) => group.blocks))), byGroup: new Map(groups.map((group) => [group.key, sharedStart(labelsOf(group.blocks))])) };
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
  const barHeight = screenHeight >= 26 || screenWidth < 60 ? zoomedText(4, zoom) : 0;
  const footer = hasValue ? nameSize * 1.35 : barHeight > 0 ? barHeight + 4 : 0;
  const named = screenWidth >= 60 && screenHeight - footer >= 12;
  const lineHeight = nameSize * 1.22;
  const nameLinesShown = Math.min(3, Math.max(1, Math.floor((screenHeight - footer - 3) / lineHeight)));
  const nameRoom = (screenWidth - 10) / nameSize;
  const header = headerOf(groups);
  const inset = 5 / zoom;
  // One width for the whole map, so the bars can be compared.
  const valueOf = (block: InfraBlock) => (screenWidth < 130 ? block.brief ?? block.value : block.value);
  const longest = hasValue ? Math.max(0, ...groups.flatMap((group) => group.blocks.map((block) => (block.meter === null ? 0 : valueOf(block).length)))) : 0;
  const barWidth = blockWidth - inset * 2 - (hasValue ? (valueSize * (0.5 + longest * 0.56)) / zoom : 0);
  const barY = blockHeight - (hasValue ? valueSize * 0.35 + 5 + barHeight / 2 : barHeight + 3) / zoom;

  return (
    <div {...frameProps} ref={frameRef}>
      {/* Nothing until the panel is measured: a first pass at a guessed width would lay out wrong. */}
      {frame.width > 0 && <svg className="flow-canvas" width={Math.round(width * zoom)} height={Math.round(height * zoom)} viewBox={`0 0 ${Math.round(width)} ${Math.round(height)}`} role="img" aria-label="Infrastructure map" onClick={() => onSelect(null)}>
        {boxes.map((box) => {
          const { group, columns } = box;
          const redCount = group.blocks.filter((block) => block.red).length;
          const count = `${redCount > 0 ? `${redCount}/` : ""}${group.blocks.length}`;
          const headingRoom = (box.width * zoom - 24) / headingSize - count.length * 0.6;
          return <g key={group.key} transform={`translate(${box.x} ${box.y})`}>
            <title>{`${group.label}${group.sub ? `\n${group.sub}` : ""}\n${group.blocks.length} shown${redCount > 0 ? `, ${redCount} red` : ""}`}</title>
            <rect className="infra-box" width={box.width} height={box.height} rx={5} />
            <text className="infra-heading" x={BOX_PAD} y={16} style={{ fontSize: headingSize / zoom }}>{nameInside(group.label, headingRoom, 1)[0]}<tspan className={redCount > 0 ? "infra-count is-red" : "infra-count"} dx={6 / zoom}>{count}</tspan></text>
            {group.sub && <text className="infra-count" x={BOX_PAD} y={29} style={{ fontSize: (headingSize * 0.87) / zoom }}>{nameInside(group.sub, (box.width * zoom - 16) / (headingSize * 0.87), 1)[0]}</text>}
            {group.blocks.map((block, index) => {
              const selected = block.id === selectedId;
              const hovered = block.id === hoverId;
              const select = (event: React.SyntheticEvent) => { event.stopPropagation(); onSelect(selected ? null : block.id); };
              const whole = named ? nameLines(block.label, nameRoom, nameLinesShown) : [];
              const lines = whole.some((line) => line.endsWith("…")) ? nameInside(withoutStart(block.label, [starts.all, starts.byGroup.get(group.key) ?? ""]), nameRoom, nameLinesShown) : whole;
              return <g key={block.id} className="flow-block" transform={`translate(${BOX_PAD + (index % columns) * size.width} ${header + Math.floor(index / columns) * size.height})`}
                tabIndex={0} role="button" aria-label={`${block.name}, ${block.about}`} onClick={select} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(event); } }}
                onMouseEnter={() => setHoverId(block.id)} onMouseLeave={() => setHoverId((current) => (current === block.id ? null : current))}>
                <title>{`${block.name}\n${block.about}`}</title>
                <rect width={blockWidth} height={blockHeight} rx={3} fill={block.red ? STATUS.problem : block.color} stroke={selected ? ACTIVE : hovered ? "#fff" : undefined} strokeWidth={(selected ? 3 : hovered ? 1 : 0) / Math.sqrt(zoom)} />
                {lines.length > 0 && <text className="flow-block-name" style={{ fontSize: nameSize / zoom }}>{lines.map((line, at) => <tspan key={at} x={inset} y={(nameSize * 1.08 + 2 + at * lineHeight) / zoom}>{line}</tspan>)}</text>}
                {barHeight > 0 && block.meter !== null && <>
                  <rect className="infra-track" x={inset} y={barY} width={barWidth} height={barHeight / zoom} rx={1.5 / zoom} />
                  <rect className="infra-fill" x={inset} y={barY} width={(barWidth * Math.min(100, Math.max(0, block.meter))) / 100} height={barHeight / zoom} rx={1.5 / zoom} />
                </>}
                {hasValue && <text className="flow-block-name infra-value" textAnchor={block.meter === null ? "start" : "end"} x={block.meter === null ? inset : blockWidth - inset} y={blockHeight - 5 / zoom} style={{ fontSize: valueSize / zoom }}>{valueOf(block)}</text>}
              </g>;
            })}
          </g>;
        })}
      </svg>}
    </div>
  );
};
