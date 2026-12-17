import React, { useMemo, useState } from "react";
import { NodeAnalyze } from "./NodeAnalyze";
import type { FlagReason } from "../nodeAnalysis";
import type { Timeframe } from "@dynatrace/strato-components/core";
import { Select, Switch } from "@dynatrace/strato-components/forms";
import { Button } from "@dynatrace/strato-components/buttons";
import { Text } from "@dynatrace/strato-components/typography";
import { ExternalLinkIcon, XmarkIcon } from "@dynatrace/strato-icons";
import { useNodeWorkloads } from "../hooks/useInfraMapData";
import { useInfraWorkloads, useWorkloadContents, workloadKey, type ContainerUse, type InfraWorkload, type WorkloadQueryKey } from "../hooks/useInfraWorkloads";
import type { ResolvedTimeframe } from "../hooks/useTopologyData";
import { STATUS, TIER, VIRTUAL } from "../theme/colors";
import type { InfraBlock, InfraGroup } from "./InfraBlocks";
import { useSegmentMembers, segmentWorkloadsQuery } from "../hooks/useSegmentMembers";
import { useTaggedWorkloads } from "../hooks/useInfraTags";
import { useTagFilter } from "./SharedFilters";
import { Details, InfraPanel, RuleControl, filterNothing, filterPhrase, Section, formatPercent, readPercentRule, recall, remember, times, useRefetchOnRefresh, type FullScreen, type PercentRule } from "./InfraPanel";
import type { ServerRef } from "./InfraServers";
import { WORKLOAD_BY_NAME } from "./InfraMapView";
import type { RefreshControlProps } from "./RefreshControl";
import { buildWorkloadLink } from "./TileLinks";

const QUERY_LABELS: Record<WorkloadQueryKey, string> = { usage: "Workload usage", pods: "Pod counts", entities: "Workload entities", problems: "Open problems" };

/** What draws a workload red, and what groups them - remembered per browser. */
type WorkloadRuleKind = "memory" | "cpu" | "pods" | "problem";
type WorkloadRule = PercentRule<WorkloadRuleKind>;
const RULE_KEY = "ops-navigator.infra.workloads.highlight";
const GROUP_KEY = "ops-navigator.infra.workloads.group";
const RULE_NAMES: Record<WorkloadRuleKind, string> = { memory: "Memory / limit", cpu: "CPU / limit", pods: "Missing pods", problem: "Open problem" };
const DEFAULT_RULE: WorkloadRule = { kind: "memory", thresholds: { memory: 90, cpu: 90 } };
const ruleLabel = (rule: WorkloadRule) => (rule.kind === "pods" ? "with missing pods" : rule.kind === "problem" ? "with an open problem" : `${rule.kind === "cpu" ? "CPU" : "memory"} ≥ ${rule.thresholds[rule.kind] ?? 0}% of its limit`);
const rulePhrase = (rule: WorkloadRule) => (rule.kind === "pods" || rule.kind === "problem" ? ruleLabel(rule) : `with ${ruleLabel(rule)}`);
const overThreshold = (rule: WorkloadRule, kind: "cpu" | "memory", workload: InfraWorkload) => (workload[kind] ?? -1) >= (rule.thresholds[kind] ?? 101);
const isRed = (rule: WorkloadRule, workload: InfraWorkload) => (rule.kind === "pods" ? workload.missing > 0 : rule.kind === "problem" ? workload.problems > 0 : overThreshold(rule, rule.kind, workload));

const KINDS: Record<string, string> = { deployment: "Deployment", statefulset: "StatefulSet", daemonset: "DaemonSet", replicaset: "ReplicaSet", cronjob: "CronJob", job: "Job", pod: "Pod without a controller", staticpod: "Static pod" };
const kindLabel = (kind: string) => KINDS[kind] ?? kind;
/** `2/3`: running out of desired. A pod without a controller has no desired count. */
const podsLabel = (workload: InfraWorkload) => (workload.desired === null ? null : `${workload.desired - workload.missing}/${workload.desired}`);

/** Run by the provider or by Dynatrace, not by whoever opened this map. */
const SYSTEM_NAMESPACE = /^(kube-.*|gke-.*|gmp-.*|amazon-.*|aws-.*|azure-.*|dynatrace)$/;

const GROUPINGS = [
  { value: "namespace", label: "Namespace", of: (workload: InfraWorkload) => ({ key: `${workload.cluster}/${workload.namespace}`, label: workload.namespace, sub: workload.cluster }) },
  { value: "cluster", label: "Cluster", of: (workload: InfraWorkload) => ({ key: workload.cluster, label: workload.cluster, sub: undefined }) },
  { value: "kind", label: "Kind", of: (workload: InfraWorkload) => ({ key: workload.kind, label: kindLabel(workload.kind), sub: undefined }) },
] as const;
type Grouping = (typeof GROUPINGS)[number];

const toBlock = (workload: InfraWorkload, rule: WorkloadRule): InfraBlock => {
  const meterKind = rule.kind === "cpu" ? "cpu" : "memory";
  const meter = workload[meterKind];
  const pods = podsLabel(workload);
  const unlimited = `no ${meterKind === "cpu" ? "CPU" : "memory"} limit`;
  const said = rule.kind === "problem" ? (workload.problems > 0 ? `${workload.problems} open problem${workload.problems === 1 ? "" : "s"}` : "no open problem")
    : rule.kind === "pods" && workload.missing > 0 ? `${workload.missing} pod${workload.missing === 1 ? "" : "s"} missing` : meter === null ? unlimited : `${meterKind === "cpu" ? "CPU" : "memory"} at ${formatPercent(meter)} of its limit`;
  return {
    id: workload.key, name: workload.name, label: workload.name, about: [`${kindLabel(workload.kind)} in ${workload.namespace}, ${workload.cluster}`, pods ? `${pods} pods` : null, said].filter(Boolean).join(" · "),
    color: meter === null && (rule.kind === "cpu" || rule.kind === "memory") ? VIRTUAL.stroke : TIER.paas,
    red: isRed(rule, workload), meter, value: [pods, formatPercent(meter, "no limit")].filter(Boolean).join(" · "), brief: rule.kind === "pods" && pods ? pods : formatPercent(meter, "no limit"),
  };
};

/** By cluster, then larger groups first. Red workloads lead their group. The cluster is named only when there are several. */
const buildGroups = (workloads: InfraWorkload[], grouping: Grouping, rule: WorkloadRule, oneCluster: boolean): InfraGroup[] => {
  const groups = new Map<string, InfraGroup>();
  for (const workload of workloads) {
    const { key, label, sub } = grouping.of(workload);
    const group = groups.get(key) ?? { key, label, sub: oneCluster ? undefined : sub, blocks: [] };
    group.blocks.push(toBlock(workload, rule));
    groups.set(key, group);
  }
  for (const group of groups.values()) group.blocks.sort((a, b) => Number(b.red) - Number(a.red) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  return [...groups.values()].sort((a, b) => (a.sub ?? "").localeCompare(b.sub ?? "") || b.blocks.length - a.blocks.length || a.label.localeCompare(b.label));
};

const formatBytes = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GiB` : `${Math.round(bytes / 1024 ** 2)} MiB`);
const formatCores = (millicores: number) => (millicores >= 1000 ? `${(millicores / 1000).toFixed(1)} cores` : `${millicores < 10 ? millicores.toFixed(1) : Math.round(millicores)} mCPU`);
const share = (used: number | null, limit: number | null, format: (value: number) => string) => (used === null ? "no data" : limit === null ? `${format(used)}, no limit` : `${format(used)} of ${format(limit)} (${formatPercent((100 * used) / limit)})`);
const ContainerLine = ({ container }: { container: ContainerUse }) => <li>{container.name}
  <span className="infra-container-use">Memory {share(container.memoryUsed, container.memoryLimit, formatBytes)}</span>
  <span className="infra-container-use">CPU {share(container.cpuUsed, container.cpuLimit, formatCores)}</span></li>;

/** Why a workload is red under the chosen rule, in figures, for the Assist analysis. */
const workloadFlag = (rule: WorkloadRule, workload: InfraWorkload): FlagReason => {
  const figures = `memory ${formatPercent(workload.memory, "no limit")} of its limit, CPU ${formatPercent(workload.cpu, "no limit")} of its limit, ${workload.missing} pod${workload.missing === 1 ? "" : "s"} missing, ${workload.problems} open problem${workload.problems === 1 ? "" : "s"}`;
  if (!isRed(rule, workload)) return { focus: workload.problems > 0 ? "problem" : null, text: `not red under "${RULE_NAMES[rule.kind]}" · ${figures}` };
  if (rule.kind === "problem") return { focus: "problem", text: `${workload.problems} open Davis problem${workload.problems === 1 ? "" : "s"} · ${figures}` };
  if (rule.kind === "pods") return { focus: "pods", text: `${workload.missing} pod${workload.missing === 1 ? "" : "s"} missing for the last 15 minutes · ${figures}` };
  return { focus: rule.kind, text: `${RULE_NAMES[rule.kind]} ${formatPercent(workload[rule.kind])} ≥ ${rule.thresholds[rule.kind] ?? "?"}% · ${figures}` };
};

const WorkloadDetails = ({ workload, rule, resolved, timeframe, onClose, onOpenService, onOpenServer }: {
  workload: InfraWorkload; rule: WorkloadRule; resolved: ResolvedTimeframe; timeframe: Timeframe; onClose: () => void; onOpenService: (id: string) => void; onOpenServer: (server: ServerRef) => void;
}) => {
  const { containers, nodes, services } = useWorkloadContents(workload, resolved);
  return <Details name={workload.name} facts={`${kindLabel(workload.kind)} · ${workload.namespace}`} onClose={onClose}>
    <div>
      <div className="health-grid">
        <div><span>Memory / limit</span><b className={overThreshold(rule, "memory", workload) ? "is-critical" : undefined}>{formatPercent(workload.memory, "no limit")}</b></div>
        <div><span>CPU / limit</span><b className={overThreshold(rule, "cpu", workload) ? "is-critical" : undefined}>{formatPercent(workload.cpu, "no limit")}</b></div>
        <div><span>Pods running</span><b className={workload.missing > 0 ? "is-critical" : undefined}>{podsLabel(workload) ?? "no data"}</b></div>
        <div><span>Open problems</span><b className={workload.problems > 0 ? "is-critical" : undefined}>{workload.problems}</b></div>
      </div>
      <span className="flow-detail-sub">Cluster {workload.cluster}</span>
      {workload.entityId && <a className="entity-link" href={buildWorkloadLink(workload.entityId, timeframe)} target="_blank" rel="noopener noreferrer">Open workload in Dynatrace<ExternalLinkIcon /></a>}
    </div>
    <NodeAnalyze target={{ kind: "workload", namespace: workload.namespace, workload: workload.name, name: workload.name }} reason={workloadFlag(rule, workload)} window={{ from: Date.parse(resolved.from), to: Date.parse(resolved.to) }} />
    <Section title="Containers, average per pod" {...containers} empty="No container data." items={containers.items.map((item) => <ContainerLine key={item.name} container={item} />)} />
    <Section title="Nodes" {...nodes} empty="No pods in this timeframe." items={nodes.items.map((item) => <li key={item.id}><button type="button" title="Show this server" onClick={() => onOpenServer({ id: item.id, nodeId: item.id, name: item.name, cluster: workload.cluster })}>{item.name}</button> {times(item.count)}</li>)} />
    <Section title="Services" {...services} empty="No monitored services." items={services.items.map((item) => <li key={item.id}><button type="button" title="Show the service flow from here" onClick={() => onOpenService(item.id)}>{item.name}</button></li>)} />
  </Details>;
};

type InfraWorkloadsProps = {
  timeframe: Timeframe; refresh: RefreshControlProps; full: FullScreen; layerSwitch: React.ReactNode; filters: React.ReactNode;
  /** Only what runs on this server; it was selected when the layer was switched to. */
  server: ServerRef | null; onClearServer: () => void;
  selectedKey: string | null; onSelect: (key: string | null) => void; onOpenService: (id: string) => void; onOpenServer: (server: ServerRef) => void;
};

/** Every Kubernetes workload with a pod in the timeframe, against its own limits. */
export const InfraWorkloads = ({ timeframe, refresh, full, layerSwitch, filters, server, onClearServer, selectedKey, onSelect, onOpenService, onOpenServer }: InfraWorkloadsProps) => {
  const [rule, setRule] = useState(() => readPercentRule(RULE_KEY, DEFAULT_RULE, Object.keys(RULE_NAMES) as WorkloadRuleKind[]));
  const [groupChoice, setGroupChoice] = useState(() => recall(GROUP_KEY));
  const [redOnly, setRedOnly] = useState(false);
  const [hideSystem, setHideSystem] = useState(false);
  const { workloads, scaledToZero, resolved, refetch, truncated, ...state } = useInfraWorkloads(timeframe, refresh.refreshedAt);
  useRefetchOnRefresh(timeframe, refresh.refreshedAt, refetch);
  const onServer = useNodeWorkloads(server?.nodeId ?? null, resolved);
  const { tags } = useTagFilter();
  const segment = useSegmentMembers(segmentWorkloadsQuery(resolved));
  // Workloads carry no tags of their own: they go by the nodes they run on.
  const tagged = useTaggedWorkloads(tags, resolved);
  const filtering = { segment: segment.active, tags: tags.length > 0 };
  const matching = useMemo(() => workloads.filter((workload) => (!segment.members || segment.members.has(workload.key)) && (!tagged.keys || tagged.keys.has(workload.key))), [segment.members, tagged.keys, workloads]);

  const grouping = GROUPINGS.find((option) => option.value === groupChoice) ?? GROUPINGS[0];
  const shown = useMemo(() => {
    const here = server && onServer.items ? new Set(onServer.items.map((item) => workloadKey(server.cluster ?? "", item.namespace, item.kind, item.name))) : null;
    return matching.filter((workload) => (!here || here.has(workload.key)) && (!hideSystem || !SYSTEM_NAMESPACE.test(workload.namespace)));
  }, [hideSystem, matching, onServer.items, server]);
  const red = useMemo(() => shown.filter((workload) => isRed(rule, workload)), [rule, shown]);
  const clusters = useMemo(() => new Set(workloads.map((workload) => workload.cluster)).size, [workloads]);
  const groups = useMemo(() => buildGroups(redOnly ? red : shown, grouping, rule, clusters === 1), [clusters, grouping, red, redOnly, rule, shown]);
  const selected = workloads.find((workload) => workload.key === selectedKey)
    // From the traffic map, which knows a pod's namespace and workload but not its cluster or kind.
    ?? (selectedKey?.startsWith(WORKLOAD_BY_NAME) ? workloads.find((workload) => `${workload.namespace}/${workload.name}` === selectedKey.slice(WORKLOAD_BY_NAME.length)) : undefined)
    ?? null;
  // Until the server's list is there, everything would flash up first.
  const isLoading = state.isLoading || onServer.isLoading || segment.isLoading || tagged.isLoading;
  const errors = [...state.errors, ...([["Workloads on the server", onServer.error], ["Workloads in the segment", segment.error], ["Workloads on tagged nodes", tagged.error]] as const).flatMap(([label, message]) => (message ? [{ label, message }] : []))];

  return <InfraPanel full={full} refresh={refresh} filters={filters} state={{ ...state, isLoading, errors, truncated: [...truncated.map((key) => QUERY_LABELS[key]), ...(segment.truncated ? ["Workloads in the segment"] : [])] }} hasData={workloads.length > 0}
    loadingText="Loading Kubernetes workloads…" emptyText="No Kubernetes workload in this timeframe. Containers outside Kubernetes, such as ECS tasks, are under Servers." nothingText={matching.length === 0 ? filterNothing(filtering, "workload") : redOnly && shown.length > 0 ? `No workload ${rulePhrase(rule)} in this timeframe.` : "No workload is left to show."}
    picker={<>{layerSwitch}<Select name="infra-workload-group" aria-label="Group workloads by" value={grouping.value} onChange={(next) => { if (typeof next === "string") { remember(GROUP_KEY, next); setGroupChoice(next); } }}>
      <Select.Trigger><Select.DisplayValue><Text as="p">Group by: {grouping.label}</Text></Select.DisplayValue></Select.Trigger>
      <Select.Content width="220px">{GROUPINGS.map((option) => <Select.Option key={option.value} value={option.value}>{option.label}</Select.Option>)}</Select.Content>
    </Select></>}
    summary={<>{server ? <>Workloads on <b>{server.name}</b></> : "Every Kubernetes workload"} · {shown.length} workload{shown.length === 1 ? "" : "s"}{server ? "" : ` in ${clusters} cluster${clusters === 1 ? "" : "s"}`}{filterPhrase(filtering, matching.length, workloads.length, "workloads")}{red.length > 0 ? ` · ${red.length} ${rulePhrase(rule)}` : ""}{scaledToZero > 0 && !server ? ` · ${scaledToZero} scaled to zero, not shown` : ""} · click a workload for where it runs</>}
    legend={<>
      <span><b className="flow-swatch" style={{ background: TIER.paas }} />workload</span>
      <span><b className="flow-swatch" style={{ background: STATUS.problem }} />{ruleLabel(rule)}</span>
      {(rule.kind === "memory" || rule.kind === "cpu") && <span><b className="flow-swatch" style={{ background: VIRTUAL.stroke }} />no {rule.kind === "cpu" ? "CPU" : "memory"} limit set</span>}
      <span className="flow-legend-divider" />
      <span>Bar: average {rule.kind === "cpu" ? "CPU" : "memory"} use of the container closest to its limit · 2/3: running of desired pods</span>
    </>}
    controls={<>
      <RuleControl names={RULE_NAMES} value={rule} onChange={(next) => { remember(RULE_KEY, JSON.stringify(next)); setRule(next); }} />
      <Switch value={hideSystem} onChange={setHideSystem}>Hide system namespaces</Switch>
      {server && <Button onClick={onClearServer}><Button.Prefix><XmarkIcon /></Button.Prefix>Show all servers’ workloads</Button>}
    </>}
    redOnly={redOnly} onRedOnly={setRedOnly} groups={groups} pictureKey={["workloads", grouping.value, hideSystem, server?.id ?? "", tags.join(","), segment.active].join("|")} selectedId={selected?.key ?? null} onSelect={onSelect}
    // Its own instance per workload: the lists of the last one must not show under this one's name.
    details={selected && <WorkloadDetails key={selected.key} workload={selected} rule={rule} resolved={resolved} timeframe={timeframe} onClose={() => onSelect(null)} onOpenService={onOpenService} onOpenServer={onOpenServer} />} />;
};
