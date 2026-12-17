import React, { useEffect, useMemo, useState } from "react";
import { NodeAnalyze } from "./NodeAnalyze";
import type { FlagReason } from "../nodeAnalysis";
import type { Timeframe } from "@dynatrace/strato-components/core";
import { Select } from "@dynatrace/strato-components/forms";
import { Text } from "@dynatrace/strato-components/typography";
import { ExternalLinkIcon } from "@dynatrace/strato-icons";
import { useInfraMapData, useServerContents, type InfraHost, type InfraQueryKey } from "../hooks/useInfraMapData";
import { workloadKey } from "../hooks/useInfraWorkloads";
import type { ResolvedTimeframe } from "../hooks/useTopologyData";
import { CONTAINER_TASK, STATUS, TIER, VIRTUAL } from "../theme/colors";
import type { InfraBlock, InfraGroup } from "./InfraBlocks";
import { useSegmentMembers, segmentServersQuery } from "../hooks/useSegmentMembers";
import { hasAnyTag } from "../hooks/useInfraTags";
import { useTagFilter } from "./SharedFilters";
import { Details, InfraPanel, RuleControl, filterNothing, filterPhrase, Section, formatPercent, readPercentRule, recall, remember, times, useRefetchOnRefresh, type FullScreen, type PercentRule } from "./InfraPanel";
import type { RefreshControlProps } from "./RefreshControl";
import { buildEntityLink } from "./TileLinks";

const QUERY_LABELS: Record<InfraQueryKey, string> = { hosts: "Hosts", nodes: "Kubernetes nodes", nodeUsage: "Kubernetes node usage", tasks: "Container tasks", problems: "Open problems" };

/** What draws a server red, and what groups the ones outside Kubernetes - remembered per browser. */
type ServerRuleKind = "cpu" | "memory" | "disk" | "problem";
type ServerRule = PercentRule<ServerRuleKind>;
const RULE_KEY = "ops-navigator.infra.servers.highlight";
const GROUP_KEY = "ops-navigator.infra.group";
const RULE_NAMES: Record<ServerRuleKind, string> = { cpu: "CPU", memory: "Memory", disk: "Disk", problem: "Open problem" };
const DEFAULT_RULE: ServerRule = { kind: "cpu", thresholds: { cpu: 80, memory: 90, disk: 90 } };
const ruleLabel = (rule: ServerRule) => (rule.kind === "problem" ? "with an open problem" : `${RULE_NAMES[rule.kind]} ≥ ${rule.thresholds[rule.kind] ?? 0}%`);
/** In a sentence: "3 with Disk ≥ 90%". */
const rulePhrase = (rule: ServerRule) => (rule.kind === "problem" ? ruleLabel(rule) : `with ${ruleLabel(rule)}`);
const overThreshold = (rule: ServerRule, kind: "cpu" | "memory" | "disk", server: InfraHost) => (server[kind] ?? -1) >= (rule.thresholds[kind] ?? 101);
const isRed = (rule: ServerRule, server: InfraHost) => (rule.kind === "problem" ? server.problems > 0 : overThreshold(rule, rule.kind, server));

type Grouping = { value: string; label: string; none: string; of: (server: InfraHost) => string | null };
type TagGrouping = Grouping & { groups: number };
const BASE_GROUPINGS: Grouping[] = [
  { value: "hostGroup", label: "Host group", none: "No host group", of: (server) => server.hostGroup },
  { value: "zone", label: "Availability zone", none: "No zone", of: (server) => server.zone },
  { value: "os", label: "Operating system", none: "Unknown", of: (server) => server.os },
];
/**
 * Tags that split the servers into groups. One that names each server (a name, an ARN, an IP) or
 * covers only a handful would draw a box per server, or one big leftover box.
 */
const tagGroupings = (servers: InfraHost[]): TagGrouping[] => {
  const keys = new Map<string, { servers: Set<string>; values: Set<string> }>();
  for (const server of servers) {
    for (const { key, value } of server.tags) {
      if (value === "") continue;
      const entry = keys.get(key) ?? { servers: new Set<string>(), values: new Set<string>() };
      entry.servers.add(server.id);
      entry.values.add(value);
      keys.set(key, entry);
    }
  }
  return [...keys]
    .filter(([, entry]) => entry.values.size >= 2 && entry.values.size <= entry.servers.size * 0.6 && entry.servers.size >= servers.length * 0.1)
    .sort(([a, x], [b, y]) => y.servers.size - x.servers.size || a.localeCompare(b))
    .map(([key, entry]) => ({ value: `tag:${key}`, label: key, none: "Not tagged", groups: entry.values.size, of: (server) => server.tags.find((tag) => tag.key === key && tag.value !== "")?.value ?? null }));
};

/** What these servers can be grouped by. An attribute none of them has would put them all in one leftover box. */
export const serverGroupings = (servers: InfraHost[]) => {
  const useful = BASE_GROUPINGS.filter((option) => servers.some((server) => option.of(server) !== null));
  return { base: useful.length > 0 ? useful : BASE_GROUPINGS.slice(-1), tags: tagGroupings(servers) };
};

/** The domain is the same for all of them and the block is small; the title has the whole name. */
export const shortName = (name: string) => (/^[\d.]+$/.test(name) ? name : name.split(".")[0] || name);

const typeOf = (server: InfraHost) => server.taskType ?? (server.kind === "node" ? "Kubernetes node" : "Host");
/** The tasks of one family share its name; the end of their address tells them apart. */
const taskLabel = (server: InfraHost) => [server.name, server.hostName?.split("-").slice(-2).join("-")].filter(Boolean).join(" ");

const toBlock = (server: InfraHost, rule: ServerRule): InfraBlock => {
  // Under the problem rule the bar shows CPU: an empty block would say less.
  const meterKind = rule.kind === "problem" ? "cpu" : rule.kind;
  const meter = server[meterKind];
  const said = rule.kind === "problem" ? (server.problems > 0 ? `${server.problems} open problem${server.problems === 1 ? "" : "s"}` : "no open problem") : `${RULE_NAMES[rule.kind]} ${formatPercent(meter)}`;
  return {
    id: server.id, name: server.kind === "task" ? taskLabel(server) : server.name, label: server.kind === "task" ? taskLabel(server) : shortName(server.name), about: `${typeOf(server)} · ${said}`,
    color: meter === null && rule.kind !== "problem" ? VIRTUAL.stroke : server.nodeId ? TIER.paas : server.kind === "task" ? CONTAINER_TASK : TIER.infrastructure,
    red: isRed(rule, server), meter, value: formatPercent(meter, `no ${RULE_NAMES[meterKind]} data`),
  };
};

const byName = (a: InfraBlock, b: InfraBlock) => a.name.localeCompare(b.name, undefined, { numeric: true });
/** Clusters first, then the other groups, larger before smaller, the leftovers last. Red servers lead their group. */
const buildGroups = (servers: InfraHost[], grouping: Grouping, rule: ServerRule): InfraGroup[] => {
  const groups = new Map<string, InfraGroup & { rank: number }>();
  for (const server of servers) {
    const own = server.cluster ?? grouping.of(server);
    const key = server.cluster ? `cluster:${server.cluster}` : own ? `group:${own}` : "none";
    const group = groups.get(key) ?? { key, label: own ?? grouping.none, rank: server.cluster ? 0 : own ? 1 : 2, blocks: [] };
    group.blocks.push(toBlock(server, rule));
    groups.set(key, group);
  }
  for (const group of groups.values()) group.blocks.sort((a, b) => Number(b.red) - Number(a.red) || byName(a, b));
  return [...groups.values()].sort((a, b) => a.rank - b.rank || b.blocks.length - a.blocks.length || a.label.localeCompare(b.label));
};

type GroupOption = { value: string; label: string };
export const GroupControl = ({ label, base, tags, value, onChange }: { label: string; base: GroupOption[]; tags: (GroupOption & { groups: number })[]; value: GroupOption; onChange: (value: string) => void }) => (
  <Select name="infra-group" aria-label={label} value={value.value} onChange={(next) => { if (typeof next === "string") onChange(next); }}>
    <Select.Trigger><Select.DisplayValue><Text as="p">Group by: {value.label}</Text></Select.DisplayValue></Select.Trigger>
    <Select.Content width="360px">
      <Select.EmptyState>No attribute or tag matches.</Select.EmptyState>
      <Select.Filter />
      {base.map((option) => <Select.Option key={option.value} value={option.value} textValue={option.label}>{option.label}</Select.Option>)}
      {tags.length > 0 && <Select.Group>
        <Select.GroupLabel>Tags ({tags.length})</Select.GroupLabel>
        {tags.map((option) => <Select.Option key={option.value} value={option.value} textValue={option.label}>{option.label} <span className="flow-start-meta">{option.groups} values</span></Select.Option>)}
      </Select.Group>}
    </Select.Content>
  </Select>
);

const formatMemory = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(bytes >= 10 * 1024 ** 3 ? 0 : 1)} GiB`;
/** On every host, and never what someone opens a host for. */
const SYSTEM_PROCESS = /^(OneAgent|Linux System|Windows System|AIX System|Short-lived processes|Dynatrace)/i;

/** Why a server is red under the chosen rule, in figures, for the Assist analysis. */
const serverFlag = (rule: ServerRule, server: InfraHost): FlagReason => {
  const figures = `CPU ${formatPercent(server.cpu)}, memory ${formatPercent(server.memory)}, fullest disk ${formatPercent(server.disk)}, ${server.problems} open problem${server.problems === 1 ? "" : "s"}`;
  if (!isRed(rule, server)) return { focus: server.problems > 0 ? "problem" : null, text: `not red under "${RULE_NAMES[rule.kind]}" · ${figures}` };
  if (rule.kind === "problem") return { focus: "problem", text: `${server.problems} open Davis problem${server.problems === 1 ? "" : "s"} · ${figures}` };
  return { focus: rule.kind, text: `${RULE_NAMES[rule.kind]} ${formatPercent(server[rule.kind])} ≥ ${rule.thresholds[rule.kind] ?? "?"}% · ${figures}` };
};

const ServerDetails = ({ server, rule, resolved, timeframe, onClose, onOpenService, onOpenWorkload, onOpenProcess }: {
  server: InfraHost; rule: ServerRule; resolved: ResolvedTimeframe; timeframe: Timeframe; onClose: () => void; onOpenService: (id: string) => void; onOpenWorkload: (key: string) => void; onOpenProcess: (id: string) => void;
}) => {
  const { processes, workloads, services } = useServerContents(server, resolved);
  const ownProcesses = processes.items.filter((item) => !SYSTEM_PROCESS.test(item.name));
  const facts = [
    server.kind === "host" && server.nodeId ? "Host · Kubernetes node" : typeOf(server), server.os,
    server.cores === null ? null : `${Number(server.cores.toFixed(1))} cores`, server.memoryBytes === null ? null : formatMemory(server.memoryBytes),
  ].filter(Boolean).join(" · ");
  return <Details name={server.name} facts={facts} onClose={onClose}>
    <div>
      <div className="health-grid">
        {(["cpu", "memory", "disk"] as const).map((kind) => <div key={kind}><span>{kind === "disk" ? "Fullest disk" : RULE_NAMES[kind]}</span><b className={overThreshold(rule, kind, server) ? "is-critical" : undefined}>{formatPercent(server[kind])}</b></div>)}
        <div><span>Open problems</span><b className={server.problems > 0 ? "is-critical" : undefined}>{server.problems}</b></div>
      </div>
      {server.hostName && <span className="flow-detail-sub">Host name {server.hostName}</span>}
      {server.cluster && <span className="flow-detail-sub">Cluster {server.cluster}</span>}
      {server.hostGroup && <span className="flow-detail-sub">Host group {server.hostGroup}</span>}
      {server.zone && <span className="flow-detail-sub">{server.zone}</span>}
      {server.kind === "host" && <a className="entity-link" href={buildEntityLink("infrastructure", server.id, timeframe)} target="_blank" rel="noopener noreferrer">Open host in Dynatrace<ExternalLinkIcon /></a>}
      {server.kind === "task" && <p className="virtual-note">The provider keeps the server behind this task to itself. CPU and memory are those of the task’s processes, memory against the task’s limit; there are no disk data.</p>}
      {server.kind === "node" && <p className="virtual-note">No OneAgent host behind this node. CPU and memory are what its containers use of the allocatable amount; there are no disk or process data.</p>}
    </div>
    {server.kind === "host" && <NodeAnalyze target={{ kind: "host", id: server.id, name: server.name }} reason={serverFlag(rule, server)} window={{ from: Date.parse(resolved.from), to: Date.parse(resolved.to) }} />}
    {server.nodeId && <Section title="Workloads" {...workloads} empty="No pods in this timeframe." items={workloads.items.map((item) => <li key={`${item.namespace}/${item.kind}/${item.name}`}><button type="button" title="Show this workload" onClick={() => onOpenWorkload(workloadKey(server.cluster ?? "", item.namespace, item.kind, item.name))}>{item.name}</button> {times(item.count)} <span className="flow-start-meta">{item.namespace}</span></li>)} />}
    <Section title="Services" {...services} empty="No monitored services." items={services.items.map((item) => <li key={item.id}><button type="button" title="Show the service flow from here" onClick={() => onOpenService(item.id)}>{item.name}</button></li>)} />
    {server.kind !== "node" && <Section title={server.nodeId ? "Processes outside Kubernetes" : "Processes"} {...processes} empty="None besides the operating system and OneAgent." items={ownProcesses.map((item) => <li key={item.id}><button type="button" title="Show this process group" onClick={() => onOpenProcess(item.id)}>{item.name}</button> {times(item.count)}</li>)} />}
  </Details>;
};

/** A server as the layers hand it to each other. `id` may be its node id, when it was picked from a workload. */
export type ServerRef = { id: string; nodeId: string | null; name: string; cluster: string | null };

type InfraServersProps = {
  timeframe: Timeframe; refresh: RefreshControlProps; full: FullScreen; layerSwitch: React.ReactNode; filters: React.ReactNode;
  selected: ServerRef | null; onSelect: (server: ServerRef | null) => void; onOpenService: (id: string) => void; onOpenWorkload: (key: string) => void; onOpenProcess: (id: string) => void;
};

/** Every monitored host and Kubernetes node, grouped by where it belongs. */
export const InfraServers = ({ timeframe, refresh, full, layerSwitch, filters, selected: picked, onSelect, onOpenService, onOpenWorkload, onOpenProcess }: InfraServersProps) => {
  const [rule, setRule] = useState(() => readPercentRule(RULE_KEY, DEFAULT_RULE, Object.keys(RULE_NAMES) as ServerRuleKind[]));
  const [groupChoice, setGroupChoice] = useState(() => recall(GROUP_KEY));
  const [redOnly, setRedOnly] = useState(false);
  const { servers: all, resolved, refetch, truncated, ...state } = useInfraMapData(timeframe, refresh.refreshedAt);
  useRefetchOnRefresh(timeframe, refresh.refreshedAt, refetch);
  const { tags: tagFilter } = useTagFilter();
  const segment = useSegmentMembers(segmentServersQuery(resolved));
  const filtering = { segment: segment.active, tags: tagFilter.length > 0 };
  // A Kubernetes node is in a segment by its cluster and node name; the others by id.
  const servers = useMemo(() => all.filter((server) => (!segment.members || segment.members.has(server.id) || (server.cluster !== null && segment.members.has(`${server.cluster}/${server.name}`)))
    && (tagFilter.length === 0 || hasAnyTag(server.tagText, tagFilter))), [all, segment.members, tagFilter]);

  // The groupings go by every server, so a filter does not change what they can be grouped by.
  const outside = useMemo(() => all.filter((server) => server.cluster === null), [all]);
  const { base, tags } = useMemo(() => serverGroupings(outside), [outside]);
  const grouping = useMemo(() => [...base, ...tags].find((option) => option.value === groupChoice) ?? base[0], [base, groupChoice, tags]);
  const red = useMemo(() => servers.filter((server) => isRed(rule, server)), [rule, servers]);
  const groups = useMemo(() => buildGroups(redOnly ? red : servers, grouping, rule), [grouping, red, redOnly, rule, servers]);
  const selected = picked ? all.find((server) => server.id === picked.id || server.nodeId === picked.id) ?? null : null;
  // A server that came by a link is known by its id only; the other layers need its node and name.
  useEffect(() => {
    if (picked && picked.name === "" && selected) onSelect({ id: selected.id, nodeId: selected.nodeId, name: selected.name, cluster: selected.cluster });
  }, [onSelect, picked, selected]);
  const select = (id: string | null) => {
    const server = all.find((candidate) => candidate.id === id);
    onSelect(server ? { id: server.id, nodeId: server.nodeId, name: server.name, cluster: server.cluster } : null);
  };
  const nodeCount = all.filter((server) => server.nodeId).length;
  const taskCount = all.filter((server) => server.kind === "task").length;

  return <InfraPanel full={full} refresh={refresh} filters={filters} hasData={all.length > 0}
    state={{ ...state, isLoading: state.isLoading || segment.isLoading, errors: segment.error ? [...state.errors, { label: "Servers in the segment", message: segment.error }] : state.errors, truncated: [...truncated.map((key) => QUERY_LABELS[key]), ...(segment.truncated ? ["Servers in the segment"] : [])] }}
    loadingText="Loading hosts and Kubernetes nodes…" emptyText="No monitored host, Kubernetes node or container task in this timeframe." nothingText={servers.length === 0 ? filterNothing(filtering, "server") : `No server ${rulePhrase(rule)} in this timeframe.`}
    picker={<>{layerSwitch}<GroupControl label="Group servers outside Kubernetes by" base={base} tags={tags} value={grouping} onChange={(next) => { remember(GROUP_KEY, next); setGroupChoice(next); }} /></>}
    summary={<>Every monitored host{nodeCount > 0 || taskCount === 0 ? " and Kubernetes node" : ""}{taskCount > 0 ? " and container task" : ""} · {all.length} in total{nodeCount > 0 ? `, ${nodeCount} of them Kubernetes nodes grouped by cluster` : ""}{taskCount > 0 ? `, ${taskCount} container tasks on servers the provider runs` : ""}{filterPhrase(filtering, servers.length, all.length, "servers")}{red.length > 0 ? ` · ${red.length} ${rulePhrase(rule)}` : ""} · click a server for what runs on it</>}
    legend={<>
      <span><b className="flow-swatch" style={{ background: TIER.infrastructure }} />host</span>
      <span><b className="flow-swatch" style={{ background: TIER.paas }} />Kubernetes node</span>
      {taskCount > 0 && <span><b className="flow-swatch" style={{ background: CONTAINER_TASK }} />container task</span>}
      <span><b className="flow-swatch" style={{ background: STATUS.problem }} />{ruleLabel(rule)}</span>
      {rule.kind !== "problem" && <span><b className="flow-swatch" style={{ background: VIRTUAL.stroke }} />no {RULE_NAMES[rule.kind]} data</span>}
      <span className="flow-legend-divider" />
      <span>Bar: {rule.kind === "disk" ? "fullest disk" : rule.kind === "memory" ? "average memory use" : "average CPU use"} in the timeframe</span>
    </>}
    controls={<RuleControl names={RULE_NAMES} value={rule} onChange={(next) => { remember(RULE_KEY, JSON.stringify(next)); setRule(next); }} />}
    redOnly={redOnly} onRedOnly={setRedOnly} groups={groups} pictureKey={`servers|${grouping.value}|${tagFilter.join(",")}|${segment.active}`} selectedId={selected?.id ?? null} onSelect={select}
    // Its own instance per server: the lists of the last one must not show under this one's name.
    details={selected && <ServerDetails key={selected.id} server={selected} rule={rule} resolved={resolved} timeframe={timeframe} onClose={() => onSelect(null)} onOpenService={onOpenService} onOpenWorkload={onOpenWorkload} onOpenProcess={onOpenProcess} />} />;
};
