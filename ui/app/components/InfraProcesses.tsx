import React, { useMemo, useState } from "react";
import { NodeAnalyze } from "./NodeAnalyze";
import type { FlagReason } from "../nodeAnalysis";
import type { Timeframe } from "@dynatrace/strato-components/core";
import { Switch } from "@dynatrace/strato-components/forms";
import { Button } from "@dynatrace/strato-components/buttons";
import { ExternalLinkIcon, XmarkIcon } from "@dynatrace/strato-icons";
import { useInfraMapData, type InfraHost } from "../hooks/useInfraMapData";
import { useInfraProcesses, useProcessServices, type InfraProcess, type ProcessPlace, type ProcessQueryKey } from "../hooks/useInfraProcesses";
import type { ResolvedTimeframe } from "../hooks/useTopologyData";
import { PROCESS_GROUP, STATUS, VIRTUAL } from "../theme/colors";
import type { InfraBlock, InfraGroup } from "./InfraBlocks";
import { useSegmentMembers, segmentProcessGroupsQuery } from "../hooks/useSegmentMembers";
import { hasAnyTag } from "../hooks/useInfraTags";
import { useTagFilter } from "./SharedFilters";
import { Details, InfraPanel, RuleControl, filterNothing, filterPhrase, Section, formatPercent, readPercentRule, recall, remember, times, useRefetchOnRefresh, type FullScreen, type PercentRule } from "./InfraPanel";
import { GroupControl, serverGroupings, shortName, type ServerRef } from "./InfraServers";
import { processLabel, processTechnology } from "./processTechnology";
import type { RefreshControlProps } from "./RefreshControl";
import { buildProcessLink } from "./TileLinks";

const QUERY_LABELS: Record<ProcessQueryKey, string> = { inventory: "Processes", usage: "Process usage", groups: "Process groups", problems: "Open problems" };

/** What draws a process group red, and what groups them - remembered per browser. */
type ProcessRuleKind = "cpu" | "memory" | "problem";
type ProcessRule = PercentRule<ProcessRuleKind>;
const RULE_KEY = "ops-navigator.infra.processes.highlight";
const GROUP_KEY = "ops-navigator.infra.processes.group";
const RULE_NAMES: Record<ProcessRuleKind, string> = { cpu: "CPU", memory: "Memory", problem: "Open problem" };
const DEFAULT_RULE: ProcessRule = { kind: "cpu", thresholds: { cpu: 50, memory: 50 } };
const ruleLabel = (rule: ProcessRule) => (rule.kind === "problem" ? "with an open problem" : `${rule.kind === "cpu" ? "CPU" : "memory"} ≥ ${rule.thresholds[rule.kind] ?? 0}% of its server`);
const rulePhrase = (rule: ProcessRule) => (rule.kind === "problem" ? ruleLabel(rule) : `with ${ruleLabel(rule)}`);
const over = (rule: ProcessRule, kind: "cpu" | "memory", value: number | null) => (value ?? -1) >= (rule.thresholds[kind] ?? 101);

const highest = (process: InfraProcess, kind: "cpu" | "memory") => process.places.reduce<number | null>((top, place) => (place[kind] === null ? top : Math.max(top ?? 0, place[kind])), null);
const isRed = (rule: ProcessRule, process: InfraProcess) => (rule.kind === "problem" ? process.problems > 0 : over(rule, rule.kind, highest(process, rule.kind)));

/** The operating system, what the cloud, Kubernetes and Dynatrace install, and endpoint security. */
const SYSTEM_PROCESS = /^(OneAgent|Linux System|Windows System|AIX System|Short-lived processes|Dynatrace|Windows Service Host|systemd|init$|kubelet|kube-proxy|containerd|dockerd|docker-proxy|crio|podman|conmon|aardvark-dns|netavark|ssm-|amazon-ssm|amazon-cloudwatch|google_|waagent|hv_|walinuxagent|agetty|atd$|auditd|chronyd|ntpd|crond?$|dbus|irqbalance|iscsid|lsmd|multipathd|ModemManager|networkd|NetworkManager|node-problem-detector|log-counter|device_policy_manager|polkitd|rngd|rpc\.|rpcbind|rsyslogd|snapd|snmpd|sshd|sssd|tuned|udisksd|unattended-upgrade|ds_agent|dsa-connect|tm_netagent|Deep Security|s1-|SentinelOne|falcon|CrowdStrike)/i;
/** An agent is also what runs on this share of the servers, whatever it is called; on a handful of them that proves nothing. */
const WIDESPREAD = 0.4;
const WIDESPREAD_FROM = 10;

type Grouping = { value: string; label: string; of: (process: InfraProcess) => { key: string; label: string; rank: number } };
const TECHNOLOGY: Grouping = { value: "technology", label: "Technology", of: (process) => { const label = processTechnology(process.name, process.technologies); return { key: label, label, rank: label === "Other" ? 2 : 0 }; } };

const toBlock = (process: InfraProcess, rule: ProcessRule, servers: Map<string, InfraHost>, sharesName: boolean): InfraBlock => {
  const meterKind = rule.kind === "memory" ? "memory" : "cpu";
  const meter = highest(process, meterKind);
  const hosts = process.places.length;
  const first = servers.get(process.places[0]?.hostId ?? "");
  const where = hosts === 1 ? first?.name ?? "1 server" : `${hosts} servers`;
  const unmeasured = `no ${RULE_NAMES[meterKind]} data`;
  const said = rule.kind === "problem" ? (process.problems > 0 ? `${process.problems} open problem${process.problems === 1 ? "" : "s"}` : "no open problem")
    : meter === null ? unmeasured : `${RULE_NAMES[meterKind]} ${formatPercent(meter)} of its server${hosts > 1 ? " at most" : ""}`;
  return {
    // Several groups are called `apache-tomcat-*`; the server tells them apart.
    id: process.id, name: process.name, label: sharesName && first ? `${processLabel(process.name)} ${shortName(first.name)}` : processLabel(process.name),
    about: `${processTechnology(process.name, process.technologies)} on ${where} · ${said}`,
    color: meter === null && rule.kind !== "problem" ? VIRTUAL.stroke : PROCESS_GROUP, red: isRed(rule, process), meter,
    value: [hosts > 1 ? `× ${hosts}` : null, formatPercent(meter, unmeasured)].filter(Boolean).join(" · "), brief: formatPercent(meter, "no data"),
  };
};

const buildGroups = (processes: InfraProcess[], grouping: Grouping, rule: ProcessRule, servers: Map<string, InfraHost>): InfraGroup[] => {
  const named = new Map<string, number>();
  for (const process of processes) named.set(processLabel(process.name), (named.get(processLabel(process.name)) ?? 0) + 1);
  const groups = new Map<string, InfraGroup & { rank: number }>();
  for (const process of processes) {
    const { key, label, rank } = grouping.of(process);
    const group = groups.get(key) ?? { key, label, rank, blocks: [] };
    group.blocks.push(toBlock(process, rule, servers, (named.get(processLabel(process.name)) ?? 0) > 1));
    groups.set(key, group);
  }
  for (const group of groups.values()) group.blocks.sort((a, b) => Number(b.red) - Number(a.red) || a.label.localeCompare(b.label, undefined, { numeric: true }));
  return [...groups.values()].sort((a, b) => a.rank - b.rank || b.blocks.length - a.blocks.length || a.label.localeCompare(b.label));
};

const PlaceLine = ({ place, server, timeframe, onOpenServer }: { place: ProcessPlace; server: InfraHost | undefined; timeframe: Timeframe; onOpenServer: (server: ServerRef) => void }) => {
  const link = place.instances.map((instance) => buildProcessLink(instance, timeframe)).find((href) => href !== null);
  return <li>
    {server ? <button type="button" title="Show this server" onClick={() => onOpenServer({ id: server.id, nodeId: server.nodeId, name: server.name, cluster: server.cluster })}>{server.name}</button> : place.hostId} {times(place.count)}
    <span className="infra-container-use">CPU {formatPercent(place.cpu)} · Memory {formatPercent(place.memory)}{link ? <> · <a href={link} target="_blank" rel="noopener noreferrer">Open process<ExternalLinkIcon /></a></> : null}</span>
  </li>;
};

/** Why a process group is red under the chosen rule, in figures, for the Assist analysis. */
const processFlag = (rule: ProcessRule, process: InfraProcess): FlagReason => {
  const cpu = highest(process, "cpu");
  const memory = highest(process, "memory");
  const figures = `CPU ${formatPercent(cpu)} and memory ${formatPercent(memory)} of the server at the most, on ${process.places.length} server${process.places.length === 1 ? "" : "s"}, ${process.problems} open problem${process.problems === 1 ? "" : "s"}`;
  if (!isRed(rule, process)) return { focus: process.problems > 0 ? "problem" : null, text: `not red under "${RULE_NAMES[rule.kind]}" · ${figures}` };
  if (rule.kind === "problem") return { focus: "problem", text: `${process.problems} open Davis problem${process.problems === 1 ? "" : "s"} · ${figures}` };
  return { focus: rule.kind, text: `${RULE_NAMES[rule.kind]} ${formatPercent(rule.kind === "cpu" ? cpu : memory)} ≥ ${rule.thresholds[rule.kind] ?? "?"}% · ${figures}` };
};

const ProcessDetails = ({ process, rule, resolved, timeframe, servers, onClose, onOpenService, onOpenServer }: {
  process: InfraProcess; rule: ProcessRule; resolved: ResolvedTimeframe; timeframe: Timeframe; servers: Map<string, InfraHost>; onClose: () => void; onOpenService: (id: string) => void; onOpenServer: (server: ServerRef) => void;
}) => {
  const services = useProcessServices(process.id, resolved);
  const cpu = highest(process, "cpu");
  const memory = highest(process, "memory");
  const places = [...process.places].sort((a, b) => (b.cpu ?? -1) - (a.cpu ?? -1) || (servers.get(a.hostId)?.name ?? a.hostId).localeCompare(servers.get(b.hostId)?.name ?? b.hostId));
  return <Details name={process.name} facts={`${processTechnology(process.name, process.technologies)} · process group`} onClose={onClose}>
    <div>
      <div className="health-grid">
        <div><span>CPU, busiest server</span><b className={over(rule, "cpu", cpu) ? "is-critical" : undefined}>{formatPercent(cpu)}</b></div>
        <div><span>Memory, fullest server</span><b className={over(rule, "memory", memory) ? "is-critical" : undefined}>{formatPercent(memory)}</b></div>
        <div><span>Servers</span><b>{process.places.length}</b></div>
        <div><span>Open problems</span><b className={process.problems > 0 ? "is-critical" : undefined}>{process.problems}</b></div>
      </div>
      <span className="flow-detail-sub">CPU and memory are shares of the whole server.</span>
      {cpu === null && memory === null && <p className="virtual-note">No usage data: OneAgent in Discovery mode finds processes but does not measure them.</p>}
    </div>
    <NodeAnalyze target={{ kind: "processGroup", id: process.id, name: process.name }} reason={processFlag(rule, process)} window={{ from: Date.parse(resolved.from), to: Date.parse(resolved.to) }} />
    <Section title="Servers" isLoading={false} error={null} empty="None." items={places.map((place) => <PlaceLine key={place.hostId} place={place} server={servers.get(place.hostId)} timeframe={timeframe} onOpenServer={onOpenServer} />)} />
    <Section title="Services" {...services} empty="No monitored services." items={services.items.map((item) => <li key={item.id}><button type="button" title="Show the service flow from here" onClick={() => onOpenService(item.id)}>{item.name}</button></li>)} />
  </Details>;
};

type InfraProcessesProps = {
  timeframe: Timeframe; refresh: RefreshControlProps; full: FullScreen; layerSwitch: React.ReactNode; filters: React.ReactNode;
  /** Only what runs on this server; it was selected when the layer was switched to. */
  server: ServerRef | null; onClearServer: () => void;
  selectedId: string | null; onSelect: (id: string | null) => void; onOpenService: (id: string) => void; onOpenServer: (server: ServerRef) => void;
};

/** Every process group outside Kubernetes. What runs in pods is the Kubernetes layer. */
export const InfraProcesses = ({ timeframe, refresh, full, layerSwitch, filters, server, onClearServer, selectedId, onSelect, onOpenService, onOpenServer }: InfraProcessesProps) => {
  const [rule, setRule] = useState(() => readPercentRule(RULE_KEY, DEFAULT_RULE, Object.keys(RULE_NAMES) as ProcessRuleKind[]));
  const [groupChoice, setGroupChoice] = useState(() => recall(GROUP_KEY));
  const [redOnly, setRedOnly] = useState(false);
  const [hideSystem, setHideSystem] = useState(true);
  const { processes: found, resolved, refetch, truncated, ...state } = useInfraProcesses(timeframe, refresh.refreshedAt);
  // Names and tags of the servers. The servers layer has usually asked for them already.
  const hosts = useInfraMapData(timeframe, refresh.refreshedAt);
  useRefetchOnRefresh(timeframe, refresh.refreshedAt, refetch);

  const servers = useMemo(() => new Map(hosts.servers.map((host) => [host.id, host])), [hosts.servers]);
  const groupings = useMemo(() => serverGroupings(hosts.servers), [hosts.servers]);
  // A container task is stopped at its own limit, not at the size of the machine behind it.
  const processes = useMemo(() => found.map((process) => ({ ...process, places: process.places.map((place) => {
    const server = servers.get(place.hostId);
    return server?.kind === "task" && server.memoryBytes && place.memoryBytes !== null ? { ...place, memory: (100 * place.memoryBytes) / server.memoryBytes } : place;
  }) })), [found, servers]);
  const grouping = useMemo<Grouping>(() => {
    const byServer = [...groupings.base, ...groupings.tags].find((option) => option.value === groupChoice);
    if (!byServer) return TECHNOLOGY;
    return { value: byServer.value, label: byServer.label, of: (process) => {
      const values = new Set(process.places.map((place) => { const host = servers.get(place.hostId); return host ? byServer.of(host) : null; }));
      const [only] = values;
      if (values.size > 1) return { key: "several", label: "Several", rank: 1 };
      return only === null || only === undefined ? { key: "none", label: byServer.none, rank: 2 } : { key: `group:${only}`, label: only, rank: 0 };
    } };
  }, [groupChoice, groupings, servers]);

  /** On most servers under one name, over all its process groups. */
  const widespread = useMemo(() => {
    const places = new Map<string, Set<string>>();
    for (const process of processes) {
      const at = places.get(process.name) ?? new Set<string>();
      process.places.forEach((place) => at.add(place.hostId));
      places.set(process.name, at);
    }
    const total = new Set(processes.flatMap((process) => process.places.map((place) => place.hostId))).size;
    return new Set(total < WIDESPREAD_FROM ? [] : [...places].filter(([, at]) => at.size >= total * WIDESPREAD).map(([name]) => name));
  }, [processes]);

  const { tags } = useTagFilter();
  const segment = useSegmentMembers(segmentProcessGroupsQuery(resolved));
  const filtering = { segment: segment.active, tags: tags.length > 0 };
  // A group with the tag, or on a server with it.
  const matching = useMemo(() => processes.filter((process) => (!segment.members || segment.members.has(process.id))
    && (tags.length === 0 || hasAnyTag(process.tags, tags) || process.places.some((place) => hasAnyTag(servers.get(place.hostId)?.tagText ?? [], tags)))), [processes, segment.members, servers, tags]);
  // A server picked from a workload comes by its node id.
  const hostId = server ? hosts.servers.find((host) => host.id === server.id || (host.nodeId !== null && host.nodeId === server.nodeId))?.id ?? server.id : null;
  const here = useMemo(() => (hostId === null ? matching : matching.flatMap((process) => {
    const places = process.places.filter((place) => place.hostId === hostId);
    return places.length > 0 ? [{ ...process, places }] : [];
  })), [hostId, matching]);
  const shown = useMemo(() => (hideSystem ? here.filter((process) => !SYSTEM_PROCESS.test(process.name) && !widespread.has(process.name)) : here), [here, hideSystem, widespread]);
  const red = useMemo(() => shown.filter((process) => isRed(rule, process)), [rule, shown]);
  const groups = useMemo(() => buildGroups(redOnly ? red : shown, grouping, rule, servers), [grouping, red, redOnly, rule, servers, shown]);
  // The whole group, also when the map shows one server of it.
  const selected = processes.find((process) => process.id === selectedId) ?? null;
  const hiddenCount = here.length - shown.length;
  const unmeasured = shown.filter((process) => highest(process, "cpu") === null).length;

  return <InfraPanel full={full} refresh={refresh} filters={filters} state={{ ...state, isLoading: state.isLoading || hosts.isLoading || segment.isLoading, errors: [...state.errors, ...hosts.errors.filter((error) => error.label !== "Open problems"), ...(segment.error ? [{ label: "Process groups in the segment", message: segment.error }] : [])], truncated: [...truncated.map((key) => QUERY_LABELS[key]), ...(segment.truncated ? ["Process groups in the segment"] : [])] }} hasData={processes.length > 0}
    loadingText="Loading processes…" emptyText="No process running outside Kubernetes at the end of this timeframe."
    nothingText={matching.length === 0 ? filterNothing(filtering, "process group") : redOnly && shown.length > 0 ? `No process group ${rulePhrase(rule)} in this timeframe.` : server && here.length === 0 ? "No process outside Kubernetes on this server." : "No process group is left to show."}
    picker={<>{layerSwitch}<GroupControl label="Group process groups by" base={[TECHNOLOGY, ...groupings.base]} tags={groupings.tags} value={grouping} onChange={(next) => { remember(GROUP_KEY, next); setGroupChoice(next); }} /></>}
    summary={<>{server ? <>Processes on <b>{server.name}</b></> : "Every process running outside Kubernetes"} · {shown.length} process group{shown.length === 1 ? "" : "s"}{filterPhrase(filtering, matching.length, processes.length, "process groups")}{red.length > 0 ? ` · ${red.length} ${rulePhrase(rule)}` : ""}{unmeasured > 0 ? ` · ${unmeasured} without usage data` : ""}{hiddenCount > 0 ? ` · ${hiddenCount} system and agent groups hidden` : ""} · click one for where it runs</>}
    legend={<>
      <span><b className="flow-swatch" style={{ background: PROCESS_GROUP }} />process group</span>
      <span><b className="flow-swatch" style={{ background: STATUS.problem }} />{ruleLabel(rule)}</span>
      {rule.kind !== "problem" && <span><b className="flow-swatch" style={{ background: VIRTUAL.stroke }} />no usage data</span>}
      <span className="flow-legend-divider" />
      <span>Bar: average {rule.kind === "memory" ? "memory" : "CPU"} use as a share of the whole server, where it is highest · × 3: on 3 servers</span>
    </>}
    controls={<>
      <RuleControl names={RULE_NAMES} value={rule} onChange={(next) => { remember(RULE_KEY, JSON.stringify(next)); setRule(next); }} />
      <Switch value={hideSystem} onChange={setHideSystem}>Hide system and agents</Switch>
      {server && <Button onClick={onClearServer}><Button.Prefix><XmarkIcon /></Button.Prefix>Show all servers’ processes</Button>}
    </>}
    redOnly={redOnly} onRedOnly={setRedOnly} groups={groups} pictureKey={["processes", grouping.value, hideSystem, server?.id ?? "", tags.join(","), segment.active].join("|")} selectedId={selected?.id ?? null} onSelect={onSelect}
    // Its own instance per group: the services of the last one must not show under this one's name.
    details={selected && <ProcessDetails key={selected.id} process={selected} rule={rule} resolved={resolved} timeframe={timeframe} servers={servers} onClose={() => onSelect(null)} onOpenService={onOpenService} onOpenServer={onOpenServer} />} />;
};
