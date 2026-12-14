import React, { useEffect, useMemo, useRef, useState } from "react";
import type { Timeframe } from "@dynatrace/strato-components/core";
import { NumberInputV2, Select, Switch } from "@dynatrace/strato-components/forms";
import { Button } from "@dynatrace/strato-components/buttons";
import { Text } from "@dynatrace/strato-components/typography";
import { ExternalLinkIcon, MaximizeIcon, MinimizeIcon, XmarkIcon } from "@dynatrace/strato-icons";
import { useFullScreen } from "../hooks/useFullScreen";
import { useInfraMapData, useServerContents, type InfraHost, type InfraQueryKey } from "../hooks/useInfraMapData";
import type { ResolvedTimeframe } from "../hooks/useTopologyData";
import { STATUS, TIER, VIRTUAL } from "../theme/colors";
import { DEFAULT_INFRA_RULE, InfraBlocks, RULE_NAMES, formatPercent, infraRuleLabel, infraRulePhrase, isRed, type InfraGroup, type InfraRule } from "./InfraBlocks";
import { RefreshControl, type RefreshControlProps } from "./RefreshControl";
import { buildEntityLink } from "./TileLinks";
import { ZoomControl, useZoom } from "./ZoomControl";

/** The URL value that opens the Topology page on this view, as in /topology?view=infra. */
export const INFRA_VIEW = "infra";

const QUERY_LABELS: Record<InfraQueryKey, string> = { hosts: "Hosts", nodes: "Kubernetes nodes", nodeUsage: "Kubernetes node usage", problems: "Open problems" };

/** What draws a server red, and what groups the ones outside Kubernetes - remembered per browser. */
const RULE_KEY = "ops-navigator.infra.highlight";
const GROUP_KEY = "ops-navigator.infra.group";
const remember = (key: string, value: string) => { try { window.localStorage.setItem(key, value); } catch { /* the choice just is not remembered */ } };
const readRule = (): InfraRule => {
  try {
    const stored = JSON.parse(window.localStorage.getItem(RULE_KEY) ?? "null") as Partial<InfraRule> | null;
    if (!stored?.kind || !(stored.kind in RULE_NAMES)) return DEFAULT_INFRA_RULE;
    const percent = (value: unknown, fallback: number) => (typeof value === "number" && value > 0 && value <= 100 ? value : fallback);
    return { kind: stored.kind, cpu: percent(stored.cpu, DEFAULT_INFRA_RULE.cpu), memory: percent(stored.memory, DEFAULT_INFRA_RULE.memory), disk: percent(stored.disk, DEFAULT_INFRA_RULE.disk) };
  } catch {
    return DEFAULT_INFRA_RULE;
  }
};
const readGroup = (): string | null => {
  try { return window.localStorage.getItem(GROUP_KEY); } catch { return null; }
};

const RULE_KINDS = Object.keys(RULE_NAMES) as InfraRule["kind"][];
const RuleControl = ({ value, onChange }: { value: InfraRule; onChange: (value: InfraRule) => void }) => {
  const { kind } = value;
  return <div className="flow-alert-control">
    <Select name="infra-highlight" aria-label="Highlight servers by" value={kind} onChange={(next) => {
      const picked = RULE_KINDS.find((candidate) => candidate === next);
      if (picked) onChange({ ...value, kind: picked });
    }}>
      <Select.Trigger><Select.DisplayValue><Text as="p">Red: {RULE_NAMES[kind]}</Text></Select.DisplayValue></Select.Trigger>
      <Select.Content width="220px">
        {RULE_KINDS.map((option) => <Select.Option key={option} value={option}>{RULE_NAMES[option]}</Select.Option>)}
      </Select.Content>
    </Select>
    {kind !== "problem" && <NumberInputV2 key={kind} className="flow-alert-threshold" aria-label={`${RULE_NAMES[kind]} threshold in percent`} value={value[kind]} min={1} max={100} step={5}
      onChange={(next: number | null) => { if (next !== null && next > 0 && next <= 100) onChange({ ...value, [kind]: next }); }}>
      <NumberInputV2.Suffix>%</NumberInputV2.Suffix>
    </NumberInputV2>}
  </div>;
};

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

const byName = (a: InfraHost, b: InfraHost) => a.name.localeCompare(b.name, undefined, { numeric: true });
/** Clusters first, then the other groups, larger before smaller, the leftovers last. Red servers lead their group. */
const buildGroups = (servers: InfraHost[], grouping: Grouping, red: Set<string>): InfraGroup[] => {
  const groups = new Map<string, InfraGroup & { leftover: boolean }>();
  for (const server of servers) {
    const own = server.cluster ?? grouping.of(server);
    const key = server.cluster ? `cluster:${server.cluster}` : own ? `group:${own}` : "none";
    const group = groups.get(key) ?? { key, label: own ?? grouping.none, kubernetes: server.cluster !== null, leftover: own === null, servers: [] };
    group.servers.push(server);
    groups.set(key, group);
  }
  for (const group of groups.values()) group.servers.sort((a, b) => Number(red.has(b.id)) - Number(red.has(a.id)) || byName(a, b));
  return [...groups.values()].sort((a, b) => Number(b.kubernetes) - Number(a.kubernetes) || Number(a.leftover) - Number(b.leftover) || b.servers.length - a.servers.length || a.label.localeCompare(b.label));
};

const GroupControl = ({ tags, value, onChange }: { tags: TagGrouping[]; value: Grouping; onChange: (value: string) => void }) => (
  <Select name="infra-group" aria-label="Group servers outside Kubernetes by" value={value.value} onChange={(next) => { if (typeof next === "string") onChange(next); }}>
    <Select.Trigger><Select.DisplayValue><Text as="p">Group by: {value.label}</Text></Select.DisplayValue></Select.Trigger>
    <Select.Content width="360px">
      <Select.EmptyState>No attribute or tag matches.</Select.EmptyState>
      <Select.Filter />
      {BASE_GROUPINGS.map((option) => <Select.Option key={option.value} value={option.value} textValue={option.label}>{option.label}</Select.Option>)}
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
const ITEMS_SHOWN = 40;

type ContentSection = { title: string; isLoading: boolean; error: string | null; empty: string; items: React.ReactNode[] };
const Section = ({ title, isLoading, error, empty, items }: ContentSection) => <div>
  <div className="detail-type">{title}{isLoading || error ? "" : ` (${items.length})`}</div>
  <ul className="flow-relations">
    {items.slice(0, ITEMS_SHOWN)}
    {items.length > ITEMS_SHOWN && <li className="flow-start-meta">+ {items.length - ITEMS_SHOWN} more</li>}
    {items.length === 0 && <li>{isLoading ? "Loading…" : error ? `Could not be read: ${error}` : empty}</li>}
  </ul>
</div>;
const times = (count: number) => (count > 1 ? <span className="flow-start-meta">× {count}</span> : null);

const ServerDetails = ({ server, rule, resolved, timeframe, onClose, onOpenService }: {
  server: InfraHost; rule: InfraRule; resolved: ResolvedTimeframe; timeframe: Timeframe; onClose: () => void; onOpenService: (id: string) => void;
}) => {
  const { processes, workloads, services } = useServerContents(server, resolved);
  const ownProcesses = processes.items.filter((item) => !SYSTEM_PROCESS.test(item.name));
  const facts = [
    server.kind === "node" ? "Kubernetes node" : server.nodeId ? "Host · Kubernetes node" : "Host", server.os,
    server.cores === null ? null : `${Number(server.cores.toFixed(1))} cores`, server.memoryBytes === null ? null : formatMemory(server.memoryBytes),
  ].filter(Boolean).join(" · ");
  return <aside className="details-panel flow-details" aria-label={`${server.name} details`}>
    <div className="panel-heading"><div><h2>{server.name}</h2><p>{facts}</p></div>
      <Button size="condensed" variant="default" aria-label="Close details" onClick={onClose}><Button.Prefix><XmarkIcon /></Button.Prefix></Button></div>
    <div className="selected-detail flow-detail-body">
      <div>
        <div className="health-grid">
          {(["cpu", "memory", "disk"] as const).map((kind) => <div key={kind}><span>{kind === "disk" ? "Fullest disk" : RULE_NAMES[kind]}</span><b className={(server[kind] ?? -1) >= rule[kind] ? "is-critical" : undefined}>{formatPercent(server[kind])}</b></div>)}
          <div><span>Open problems</span><b className={server.problems > 0 ? "is-critical" : undefined}>{server.problems}</b></div>
        </div>
        {server.hostName && <span className="flow-detail-sub">Host name {server.hostName}</span>}
        {server.cluster && <span className="flow-detail-sub">Cluster {server.cluster}</span>}
        {server.hostGroup && <span className="flow-detail-sub">Host group {server.hostGroup}</span>}
        {server.zone && <span className="flow-detail-sub">{server.zone}</span>}
        {server.kind === "host" && <a className="entity-link" href={buildEntityLink("infrastructure", server.id, timeframe)} target="_blank" rel="noopener noreferrer">Open host in Dynatrace<ExternalLinkIcon /></a>}
        {server.kind === "node" && <p className="virtual-note">No OneAgent host behind this node. CPU and memory are what its containers use of the allocatable amount; there are no disk or process data.</p>}
      </div>
      {server.nodeId && <Section title="Workloads" isLoading={workloads.isLoading} error={workloads.error} empty="No pods in this timeframe." items={workloads.items.map((item) => <li key={`${item.namespace}/${item.name}`}>{item.name} {times(item.count)} <span className="flow-start-meta">{item.namespace}</span></li>)} />}
      <Section title="Services" isLoading={services.isLoading} error={services.error} empty="No monitored services." items={services.items.map((item) => <li key={item.id}><button type="button" title="Show the service flow from here" onClick={() => onOpenService(item.id)}>{item.name}</button></li>)} />
      {server.kind === "host" && <Section title={server.nodeId ? "Processes outside containers" : "Processes"} isLoading={processes.isLoading} error={processes.error} empty="None besides the operating system and OneAgent." items={ownProcesses.map((item) => <li key={item.name}>{item.name} {times(item.count)}</li>)} />}
    </div>
  </aside>;
};

/**
 * The Topology page's third view: every monitored host and Kubernetes node as a block, grouped by
 * where it belongs. The traffic map draws only the servers its busiest services reach; this is all
 * of them. See "Infra map" in the notes. Mounted only while the view is open. It takes the page's
 * timeframe and refresh, and ignores segments like the service flow.
 */
export const InfraMapView = ({ timeframe, refresh, onOpenService }: { timeframe: Timeframe; refresh: RefreshControlProps; onOpenService: (id: string) => void }) => {
  const { refreshedAt } = refresh;
  const [rule, setRule] = useState(readRule);
  const [groupChoice, setGroupChoice] = useState(readGroup);
  const [redOnly, setRedOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { isFull, toggle: toggleFull } = useFullScreen();
  const { servers, resolved, isLoading, isFetching, errors, truncated, refetch } = useInfraMapData(timeframe, refreshedAt);

  // A relative timeframe resolves to new timestamps on a refresh, which reruns the queries by itself.
  // A fully absolute one resolves to the same window, so it has to be refetched explicitly.
  const isAbsolute = timeframe.from.type === "iso8601" && timeframe.to.type === "iso8601";
  const lastRefresh = useRef(refreshedAt);
  useEffect(() => {
    if (lastRefresh.current === refreshedAt) return;
    lastRefresh.current = refreshedAt;
    if (isAbsolute) void refetch();
  }, [isAbsolute, refetch, refreshedAt]);

  const outside = useMemo(() => servers.filter((server) => server.cluster === null), [servers]);
  const tags = useMemo(() => tagGroupings(outside), [outside]);
  const grouping = useMemo(() => [...BASE_GROUPINGS, ...tags].find((option) => option.value === groupChoice)
    ?? (outside.some((server) => server.hostGroup) ? BASE_GROUPINGS[0] : BASE_GROUPINGS[1]), [groupChoice, outside, tags]);
  const red = useMemo(() => new Set(servers.filter((server) => isRed(rule, server)).map((server) => server.id)), [rule, servers]);
  const groups = useMemo(() => buildGroups(redOnly ? servers.filter((server) => red.has(server.id)) : servers, grouping, red), [grouping, red, redOnly, servers]);
  const selected = servers.find((server) => server.id === selectedId) ?? null;
  const nodeCount = servers.length - outside.length;
  const view = useZoom([grouping.value, isFull, redOnly].join("|"), isFull);

  const fullButton = <Button onClick={toggleFull} aria-pressed={isFull}><Button.Prefix>{isFull ? <MinimizeIcon /> : <MaximizeIcon />}</Button.Prefix>{isFull ? "Exit full screen" : "Full screen"}</Button>;
  // Above the panel, or inside it in full screen, where the panel covers everything else.
  const messages = <>
    {errors.length > 0 && <div className="query-message query-error" role="alert"><div className="query-error-list"><strong>{errors.length} of the infra map’s queries failed.{servers.length > 0 ? " What is drawn may be incomplete, or from the last data that loaded." : ""}</strong>{errors.map((item) => <span key={item.label}><b>{item.label}:</b> {item.message}</span>)}</div></div>}
    {truncated.length > 0 && <div className="query-message" role="status">{truncated.map((key) => QUERY_LABELS[key]).join(", ")} hit the result limit, so the map may be incomplete. Narrow the timeframe.</div>}
    {isLoading && <div className="query-message" role="status">Loading hosts and Kubernetes nodes…</div>}
  </>;

  return <>
    {!isFull && messages}
    <section className={`graph-panel flow-panel${isFull ? " is-full" : ""}`}>
      <div className="flow-title">
        <h2>Infra map</h2>
        <GroupControl tags={tags} value={grouping} onChange={(next) => { remember(GROUP_KEY, next); setGroupChoice(next); }} />
        {groups.length > 0 && <ZoomControl view={view} />}
        {isFull && <div className="flow-refresh"><RefreshControl {...refresh} isRefreshing={refresh.isRefreshing || isFetching} /></div>}
      </div>
      {isFull && messages}
      {servers.length > 0 && !isLoading ? <>
        <div className="panel-heading"><div>
          <p>Every monitored host and Kubernetes node · {servers.length} server{servers.length === 1 ? "" : "s"}{nodeCount > 0 ? `, ${nodeCount} of them Kubernetes nodes grouped by cluster` : ""}{red.size > 0 ? ` · ${red.size} ${infraRulePhrase(rule)}` : ""} · click a server for what runs on it</p>
        </div>
        <div className="flow-panel-tools">
          <div className="flow-legend">
            <span><b className="flow-swatch" style={{ background: TIER.infrastructure }} />host</span>
            <span><b className="flow-swatch" style={{ background: TIER.paas }} />Kubernetes node</span>
            <span><b className="flow-swatch" style={{ background: STATUS.problem }} />{infraRuleLabel(rule)}</span>
            {rule.kind !== "problem" && <span><b className="flow-swatch" style={{ background: VIRTUAL.stroke }} />no {RULE_NAMES[rule.kind]} data</span>}
            <span className="flow-legend-divider" />
            <span>Bar: {rule.kind === "disk" ? "fullest disk" : rule.kind === "memory" ? "average memory use" : "average CPU use"} in the timeframe</span>
          </div>
          <div className="flow-controls">
            <RuleControl value={rule} onChange={(next) => { remember(RULE_KEY, JSON.stringify(next)); setRule(next); }} />
            <Switch value={redOnly} onChange={setRedOnly}>Red only</Switch>
            {fullButton}
          </div>
        </div>
        </div>
        <div className={`flow-stage${selected ? " has-details" : ""}`}>
          <div className="flow-stage-main">
            {groups.length === 0 ? <p className="map-state" role="status">No server {infraRulePhrase(rule)} in this timeframe.</p>
              : <InfraBlocks groups={groups} red={red} rule={rule} selectedId={selectedId} onSelect={setSelectedId} fill={isFull} view={view} />}
          </div>
          {/* Its own instance per server: the lists of the last one must not show under this one's name. */}
          {selected && <ServerDetails key={selected.id} server={selected} rule={rule} resolved={resolved} timeframe={timeframe} onClose={() => setSelectedId(null)} onOpenService={onOpenService} />}
        </div>
      </> : <>
        <p className="map-state" role="status">{isLoading ? "Loading…" : "No monitored host or Kubernetes node in this timeframe."}</p>
        {isFull && <div className="flow-title">{fullButton}</div>}
      </>}
    </section>
  </>;
};
