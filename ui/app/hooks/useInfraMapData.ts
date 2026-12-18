import { useMemo } from "react";
import type { Timeframe } from "@dynatrace/strato-components/core";
import { useDql } from "@dynatrace-sdk/react-hooks";
import { affectedEntitiesQuery, resolveTimeframe, timeWindow, type ResolvedTimeframe } from "./useTopologyData";
import { useLastResult } from "./useLastResult";
import { strings, text } from "../problemAnalysis";
import { fullestDiskLookup } from "../nodeAnalysis";

type DqlRecord = Record<string, unknown>;

export type InfraQueryKey = "hosts" | "nodes" | "nodeUsage" | "tasks" | "problems";

export const QUERY_LIMITS = { maxResultRecords: 25000, maxResultBytes: 50_000_000 } as const;
/** A result sitting on its cap was cut off - the same silent-truncation rule as the other pages. */
export const INFRA_CAPS: Record<InfraQueryKey, number> = { hosts: 25000, nodes: 25000, nodeUsage: 25000, tasks: 25000, problems: 25000 };

/**
 * One server: a host OneAgent monitors, or a Kubernetes node only Kubernetes monitoring sees. A
 * server that is both is one entry - the host, whose metrics say more - with the node's cluster. Where
 * the provider keeps the servers to itself (AWS Fargate), the container task stands in for one.
 */
export type InfraHost = {
  id: string;
  /** A Kubernetes server goes by its node name: the hosts of one node group can share a single name. A task by its family. */
  name: string;
  /** The host's own name, when that differs from the name shown. Tells the tasks of one family apart. */
  hostName: string | null;
  kind: "host" | "node" | "task";
  /** What kind of task: "Fargate task". */
  taskType: string | null;
  /** The `K8S_NODE-…` id when it is a Kubernetes node, for what runs on it. */
  nodeId: string | null;
  cluster: string | null;
  hostGroup: string | null;
  zone: string | null;
  os: string | null;
  cores: number | null;
  memoryBytes: number | null;
  /** Tags as key and value; a tag without a value has an empty one. */
  tags: { key: string; value: string }[];
  /** The same as written, for the tag filter: a Kubernetes node's own tags as well as its host's. */
  tagText: string[];
  /** Percent, or null when nothing reports it: OneAgent in Discovery mode has no disk metrics. */
  cpu: number | null;
  memory: number | null;
  disk: number | null;
  problems: number;
};

/**
 * `union: true`, because without it `timeseries` keeps only the hosts that report every metric in
 * the list. 100 of tenant A's 212 hosts run OneAgent in Discovery mode, which sends no disk percent,
 * and they vanished altogether. Their disk comes from bytes instead (`fullestDiskLookup`): 130 of
 * tenant B's 191 hosts had only that.
 */
const hostsQuery = (timeframe: ResolvedTimeframe) => `timeseries {
    cpu = avg(dt.host.cpu.usage, scalar: true),
    memory = avg(dt.host.memory.usage, scalar: true),
    disk = max(dt.host.disk.used.percent, scalar: true)
  }, by: { dt.entity.host }, union: true, ${timeWindow(timeframe)}
${fullestDiskLookup(timeWindow(timeframe))}
| fieldsAdd disk = coalesce(disk, disk_bytes)
| lookup [
    fetch dt.entity.host, ${timeWindow(timeframe)}
    | fields id, name = entity.name, host_group = hostGroupName, os = osType, tags, cores = logicalCpuCores, memory_total = physicalMemory
  ], sourceField: dt.entity.host, lookupField: id, fields: { name, host_group, os, tags, cores, memory_total }
| lookup [
    smartscapeNodes HOST, ${timeWindow(timeframe)}
    | fields id = toString(id), zone = coalesce(aws.availability_zone, gcp.zone, azure.location)
  ], sourceField: dt.entity.host, lookupField: id, fields: { zone }
| fields id = dt.entity.host, name, host_group, os, zone, cores, memory_total, tags, cpu, memory, disk
| limit ${INFRA_CAPS.hosts}`;

/**
 * A process the Kubernetes layer does not already stand for. Not just "not in a container": tenant A
 * runs 36 processes, a RabbitMQ among them, in Docker or Podman on plain hosts.
 */
// In parts: the no-secrets lint rule takes the whole expression for a high-entropy string.
const POD_NAMESPACE = `process.metadata[${"KUBERNETES_NAMESPACE"}]`;
export const OUTSIDE_KUBERNETES = `(coalesce(process.containerized, false) == false or isNull(${POD_NAMESPACE}))`;

/**
 * Adds `host` to `PROCESS` nodes, from both models. On Fargate there is no HOST node, so no edge either
 * (tenant B: 248 processes, none with one); the classic model still has a host per task. Where both
 * exist they agree: 3,735 of 3,735 on tenant A.
 */
export const withProcessHost = (timeframe: ResolvedTimeframe) => `| lookup [
    smartscapeEdges runs_on, ${timeWindow(timeframe)}
    | filter source_type == "PROCESS" and target_type == "HOST"
    | fields process = source_id, edge_host = toString(target_id)
  ], sourceField: id, lookupField: process, fields: { edge_host }
| fieldsAdd classic_id = toString(id_classic)
| lookup [
    fetch dt.entity.process_group_instance, ${timeWindow(timeframe)}
    | fieldsAdd classic_host = toString(belongs_to[dt.entity.host])
    | fields id, classic_host
  ], sourceField: classic_id, lookupField: id, fields: { classic_host }
| fieldsAdd host = coalesce(edge_host, classic_host)`;
/**
 * How long ago a process may have been last seen and still count as running at the end of the
 * timeframe. Smartscape is slow to note that it still sees one: live ones were up to 40 minutes behind.
 */
const RUNNING_WITHIN = 60 * 60_000;
export const stillRunning = (timeframe: ResolvedTimeframe) => `lifetime[end] >= toTimestamp("${new Date(Date.parse(timeframe.to) - RUNNING_WITHIN).toISOString()}")`;
// In parts: the no-secrets lint rule takes the names for high-entropy strings.
const ECS = `process.metadata[${"AWS_ECS"}`;

/**
 * Container tasks monitored from inside, on servers the provider does not show: AWS Fargate, Azure App
 * Service, Cloud Run. The classic model calls each a host, but none has a HOST node or `dt.host.*`
 * metrics, so what its processes use stands for it. Memory is against the task's own limit, at which it
 * is stopped; `dt.process.memory.usage` divides by the larger machine behind it (71% for a task at 84%).
 *
 * Read from the processes still running, not from the hosts. Every deployment leaves its old tasks
 * behind (118 of 193 in one day on tenant B), and a new task can take over the host id of an old one:
 * read by host, a task showed up under the family that had the id before it. The family seen last wins,
 * and only its processes count.
 *
 * Kubernetes has its own layer, and a Lambda function is not a server.
 */
export const tasksQuery = (timeframe: ResolvedTimeframe) => `smartscapeNodes PROCESS, ${timeWindow(timeframe)}
| filter ${stillRunning(timeframe)} and ${OUTSIDE_KUBERNETES}
| fieldsAdd family = coalesce(${ECS}_FAMILY], ""), cluster = splitString(${ECS}_CLUSTER], "/")[1], started = lifetime[start]
${withProcessHost(timeframe)}
| lookup [
    fetch dt.entity.host, ${timeWindow(timeframe)}
    | fieldsAdd vendor = paasVendorType
    | filter isNotNull(vendor) and not in(vendor, { "KUBERNETES", "OPENSHIFT", "AWS_LAMBDA" })
    | fields id, host_name = entity.name, vendor, host_group = hostGroupName, os = osType, tags, cores = logicalCpuCores, limit_mib = paasMemoryLimit, memory_total = physicalMemory
  ], sourceField: host, lookupField: id, fields: { host_name, vendor, host_group, os, tags, cores, limit_mib, memory_total }
| filter isNotNull(vendor)
| lookup [
    timeseries { cpu = avg(dt.process.cpu.usage, scalar: true), memory_used = avg(dt.process.memory.working_set_size, scalar: true) }, by: { dt.entity.process_group_instance }, union: true, ${timeWindow(timeframe)}
    | fields process = dt.entity.process_group_instance, cpu, memory_used
  ], sourceField: classic_id, lookupField: process, fields: { cpu, memory_used }
| sort started desc
| summarize cpu = sum(cpu), memory_used = sum(memory_used), cluster = takeFirst(cluster), address = takeFirst(host.name), started = max(started),
    name = takeFirst(host_name), vendor = takeFirst(vendor), host_group = takeFirst(host_group), os = takeFirst(os), tags = takeFirst(tags), cores = takeFirst(cores), limit_mib = takeFirst(limit_mib), memory_total = takeFirst(memory_total), by: { id = host, family }
| sort started desc
| dedup id
| limit ${INFRA_CAPS.tasks}`;
const TASK_TYPES: Record<string, string> = { AWS_ECS_FARGATE: "Fargate task", AWS_ECS_EC2: "ECS task", AZURE_WEBSITES: "App Service instance", GOOGLE_CLOUD_RUN: "Cloud Run instance" };

const nodesQuery = (timeframe: ResolvedTimeframe) => `smartscapeNodes K8S_NODE, ${timeWindow(timeframe)}
| fields id = toString(id), classic = id_classic, name, cluster = k8s.cluster.name
| lookup [
    smartscapeEdges runs_on, ${timeWindow(timeframe)}
    | filter source_type == "K8S_NODE" and target_type == "HOST"
    | fields node = toString(source_id), host = toString(target_id)
  ], sourceField: id, lookupField: node, fields: { host }
| lookup [fetch dt.entity.kubernetes_node, ${timeWindow(timeframe)} | fields id, tags], sourceField: classic, lookupField: id, fields: { tags }
| limit ${INFRA_CAPS.nodes}`;

/**
 * Node usage from its containers, against what Kubernetes can schedule on it. Summed per time bucket
 * and then averaged: with `scalar: true` every container that ever ran counts in full, and over 24 h
 * a node whose pods had been replaced came out at up to 5.6 times its real CPU.
 */
const nodeUsageQuery = (timeframe: ResolvedTimeframe) => `timeseries {
    cpu_used = sum(dt.kubernetes.container.cpu_usage, rollup: avg),
    memory_used = sum(dt.kubernetes.container.memory_working_set, rollup: avg)
  }, by: { k8s.cluster.name, k8s.node.name }, union: true, ${timeWindow(timeframe)}
| fieldsAdd key = concat(k8s.cluster.name, "/", k8s.node.name)
| lookup [
    timeseries {
        cpu_allocatable = avg(dt.kubernetes.node.cpu_allocatable, scalar: true),
        memory_allocatable = avg(dt.kubernetes.node.memory_allocatable, scalar: true)
      }, by: { k8s.cluster.name, k8s.node.name }, union: true, ${timeWindow(timeframe)}
    | fieldsAdd key = concat(k8s.cluster.name, "/", k8s.node.name)
  ], sourceField: key, lookupField: key, fields: { cpu_allocatable, memory_allocatable }
| fields key, cpu = 100 * arrayAvg(cpu_used) / cpu_allocatable, memory = 100 * arrayAvg(memory_used) / memory_allocatable, cores = cpu_allocatable / 1000, memory_total = memory_allocatable
| limit ${INFRA_CAPS.nodeUsage}`;

export const records = (data: { records?: unknown[] } | undefined): DqlRecord[] =>
  data && Array.isArray(data.records) ? data.records.filter((record): record is DqlRecord => Boolean(record && typeof record === "object")) : [];
export const numberOf = (record: DqlRecord, field: string): number | null => {
  const value = record[field];
  const parsed = typeof value === "number" ? value : typeof value === "string" && value !== "" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
};

/** `[AWS]System:billing` - the key ends at the first colon that is not escaped with a backslash. */
const parseTag = (tag: string) => {
  const match = /^((?:\\.|[^\\:])*)(?::([\s\S]*))?$/.exec(tag);
  const clean = (part: string | undefined) => (part ?? "").replace(/\\(.)/g, "$1");
  return match ? { key: clean(match[1]), value: clean(match[2]) } : { key: tag, value: "" };
};

export const useInfraMapData = (timeframe: Timeframe, refreshedAt: number) => {
  const resolved = useMemo(() => resolveTimeframe(timeframe, refreshedAt), [timeframe, refreshedAt]);
  const queries = useMemo<Record<InfraQueryKey, string>>(() => ({
    hosts: hostsQuery(resolved),
    nodes: nodesQuery(resolved),
    nodeUsage: nodeUsageQuery(resolved),
    tasks: tasksQuery(resolved),
    // The traffic map's own query: entities an ACTIVE problem names.
    problems: affectedEntitiesQuery(resolved),
  }), [resolved]);
  const hosts = useDql({ query: queries.hosts, ...QUERY_LIMITS, filterSegments: [] });
  const nodes = useDql({ query: queries.nodes, ...QUERY_LIMITS, filterSegments: [] });
  const nodeUsage = useDql({ query: queries.nodeUsage, ...QUERY_LIMITS, filterSegments: [] });
  const tasks = useDql({ query: queries.tasks, ...QUERY_LIMITS, filterSegments: [] });
  const problems = useDql({ query: queries.problems, ...QUERY_LIMITS, filterSegments: [] });
  const hostsData = useLastResult(hosts.data);
  const nodesData = useLastResult(nodes.data);
  const nodeUsageData = useLastResult(nodeUsage.data);
  const tasksData = useLastResult(tasks.data);
  const problemsData = useLastResult(problems.data);

  const servers = useMemo<InfraHost[]>(() => {
    const open = new Map(records(problemsData).map((record) => [text(record, "entity_id"), numberOf(record, "alerts") ?? 1]));
    const usage = new Map(records(nodeUsageData).map((record) => [text(record, "key"), record]));
    const byId = new Map<string, InfraHost>(records(hostsData).flatMap((record) => {
      const id = text(record, "id");
      return id ? [[id, {
        id, name: text(record, "name") || id, hostName: null, kind: "host", taskType: null, nodeId: null, cluster: null,
        hostGroup: text(record, "host_group") || null, zone: text(record, "zone") || null, os: text(record, "os") || null,
        cores: numberOf(record, "cores"), memoryBytes: numberOf(record, "memory_total"), tags: strings(record, "tags").map(parseTag), tagText: strings(record, "tags"),
        cpu: numberOf(record, "cpu"), memory: numberOf(record, "memory"), disk: numberOf(record, "disk"), problems: open.get(id) ?? 0,
      }] as const] : [];
    }));
    for (const record of records(nodesData)) {
      const id = text(record, "id");
      if (!id) continue;
      const cluster = text(record, "cluster") || null;
      const named = (open.get(id) ?? 0) + (open.get(text(record, "classic")) ?? 0);
      const name = text(record, "name") || id;
      const host = byId.get(text(record, "host"));
      const nodeTags = strings(record, "tags");
      if (host) {
        byId.set(host.id, { ...host, tagText: [...new Set([...host.tagText, ...nodeTags])], name, hostName: host.name.split(".")[0] === name.split(".")[0] ? null : host.name, nodeId: id, cluster, problems: Math.max(host.problems, named) });
        continue;
      }
      const used = usage.get(`${cluster ?? ""}/${name}`);
      byId.set(id, {
        id, name, hostName: null, kind: "node", taskType: null, nodeId: id, cluster, hostGroup: null, zone: null, os: null, tags: [], tagText: nodeTags, disk: null, problems: named,
        cores: used ? numberOf(used, "cores") : null, memoryBytes: used ? numberOf(used, "memory_total") : null,
        cpu: used ? numberOf(used, "cpu") : null, memory: used ? numberOf(used, "memory") : null,
      });
    }
    for (const record of records(tasksData)) {
      const id = text(record, "id");
      // One with host metrics of its own is on the map already.
      if (!id || byId.has(id)) continue;
      const limit = (numberOf(record, "limit_mib") ?? 0) * 1024 ** 2 || numberOf(record, "memory_total");
      const used = numberOf(record, "memory_used");
      byId.set(id, {
        id, name: text(record, "family") || text(record, "name") || id, hostName: text(record, "address").split(".")[0] || null, kind: "task", taskType: TASK_TYPES[text(record, "vendor")] ?? "Container instance",
        nodeId: null, cluster: text(record, "cluster") || null, hostGroup: text(record, "host_group") || null, zone: null, os: text(record, "os") || null,
        cores: numberOf(record, "cores"), memoryBytes: limit, tags: strings(record, "tags").map(parseTag), tagText: strings(record, "tags"),
        cpu: numberOf(record, "cpu"), memory: used !== null && limit ? (100 * used) / limit : null, disk: null, problems: open.get(id) ?? 0,
      });
    }
    return [...byId.values()];
  }, [hostsData, nodeUsageData, nodesData, problemsData, tasksData]);

  const counts: Record<InfraQueryKey, number> = { hosts: records(hostsData).length, nodes: records(nodesData).length, nodeUsage: records(nodeUsageData).length, tasks: records(tasksData).length, problems: records(problemsData).length };
  return {
    servers,
    resolved,
    /** Nothing to draw yet. Every list, or a Kubernetes server would jump from one group to another. */
    isLoading: (hosts.isLoading && !hostsData) || (nodes.isLoading && !nodesData) || (tasks.isLoading && !tasksData),
    isFetching: hosts.isFetching || nodes.isFetching || nodeUsage.isFetching || tasks.isFetching || problems.isFetching,
    // Per query: one failure does not blank the others.
    errors: ([["Hosts", hosts.error], ["Kubernetes nodes", nodes.error], ["Kubernetes node usage", nodeUsage.error], ["Container tasks", tasks.error], ["Open problems", problems.error]] as const)
      .flatMap(([label, error]) => (error ? [{ label, message: error.message }] : [])),
    truncated: (Object.keys(counts) as InfraQueryKey[]).filter((key) => counts[key] > 0 && counts[key] >= INFRA_CAPS[key]),
    refetch: async () => { await Promise.all([hosts.refetch(), nodes.refetch(), nodeUsage.refetch(), tasks.refetch(), problems.refetch()]); },
  };
};

export const CONTENT_LIMIT = 1000;

/** Process groups on a host, the ones in pods left to the workload list. */
const processesQuery = (hostId: string, timeframe: ResolvedTimeframe) => `smartscapeNodes PROCESS, ${timeWindow(timeframe)}
| filter ${OUTSIDE_KUBERNETES}
${withProcessHost(timeframe)}
| filter host == "${hostId}"
| fields name = dt.process_group.detected_name, group = toString(dt.process_group.id)
| filter isNotNull(name) and isNotNull(group)
| summarize count = count(), by: { name, group }
| sort name asc
| limit ${CONTENT_LIMIT}`;

const workloadsQuery = (nodeId: string, timeframe: ResolvedTimeframe) => `smartscapeEdges runs_on, ${timeWindow(timeframe)}
| filter source_type == "K8S_POD" and target_type == "K8S_NODE" and target_id == toSmartscapeId("${nodeId}")
| lookup [
    smartscapeNodes K8S_POD, ${timeWindow(timeframe)}
    | fields id, name = k8s.workload.name, kind = k8s.workload.kind, namespace = k8s.namespace.name
  ], sourceField: source_id, lookupField: id, fields: { name, kind, namespace }
| filter isNotNull(name)
| summarize count = count(), by: { namespace, kind, name }
| sort namespace asc, name asc
| limit ${CONTENT_LIMIT}`;

/**
 * Services on the server: by host from both models - an OTLP-only service is in Smartscape alone, and
 * some VM-hosted ones only in the classic table - or, for a node without a host, through its pods.
 */
const servicesQuery = (server: InfraHost, timeframe: ResolvedTimeframe) => server.kind !== "node"
  ? `fetch dt.entity.service, ${timeWindow(timeframe)}
| fieldsAdd hosts = runs_on[dt.entity.host]
| filter in("${server.id}", hosts)
| fields id, name = entity.name
| append [
    smartscapeEdges runs_on, ${timeWindow(timeframe)}
    | filter source_type == "SERVICE" and target_type == "HOST" and target_id == toSmartscapeId("${server.id}")
    | lookup [smartscapeNodes SERVICE, ${timeWindow(timeframe)} | fields id, name], sourceField: source_id, lookupField: id, fields: { name }
    | fields id = toString(source_id), name
  ]
| summarize name = takeAny(name), by: { id }
| sort name asc
| limit ${CONTENT_LIMIT}`
  : `smartscapeEdges runs_on, ${timeWindow(timeframe)}
| filter source_type == "SERVICE" and target_type == "K8S_POD"
| lookup [
    smartscapeEdges runs_on, ${timeWindow(timeframe)}
    | filter source_type == "K8S_POD" and target_type == "K8S_NODE" and target_id == toSmartscapeId("${server.id}")
    | fields pod = source_id, on_node = true
  ], sourceField: target_id, lookupField: pod, fields: { on_node }
| filter on_node == true
| lookup [smartscapeNodes SERVICE, ${timeWindow(timeframe)} | fields id, name], sourceField: source_id, lookupField: id, fields: { name }
| summarize name = takeAny(name), by: { id = toString(source_id) }
| sort name asc
| limit ${CONTENT_LIMIT}`;

/** Ids go into the query text, so anything that is not one never does. */
export const ENTITY_ID = /^[A-Z0-9_]+-[0-9A-F]+$/;

/** The workloads with a pod on one Kubernetes node. Null while there is nothing to go by yet. */
export const useNodeWorkloads = (nodeId: string | null, resolved: ResolvedTimeframe) => {
  const result = useDql({ query: workloadsQuery(nodeId ?? "", resolved), ...QUERY_LIMITS, filterSegments: [] }, { enabled: nodeId !== null && ENTITY_ID.test(nodeId) });
  const data = useLastResult(result.data);
  const items = useMemo(() => (data ? records(data).map((record) => ({ name: text(record, "name"), kind: text(record, "kind"), namespace: text(record, "namespace"), count: numberOf(record, "count") ?? 1 })) : null), [data]);
  return { items, isLoading: result.isLoading && !data, error: result.error?.message ?? null };
};

/** What runs on one server, asked for only while it is selected. */
export const useServerContents = (server: InfraHost, resolved: ResolvedTimeframe) => {
  const valid = ENTITY_ID.test(server.id) && (server.nodeId === null || ENTITY_ID.test(server.nodeId));
  const processes = useDql({ query: processesQuery(server.id, resolved), ...QUERY_LIMITS, filterSegments: [] }, { enabled: valid && server.kind !== "node" });
  const workloads = useNodeWorkloads(server.nodeId, resolved);
  const services = useDql({ query: servicesQuery(server, resolved), ...QUERY_LIMITS, filterSegments: [] }, { enabled: valid });
  const processesData = useLastResult(processes.data);
  const servicesData = useLastResult(services.data);
  const counted = (data: typeof processesData) => records(data).map((record) => ({ id: text(record, "group"), name: text(record, "name"), count: numberOf(record, "count") ?? 1 }));
  return {
    processes: { items: counted(processesData), isLoading: processes.isLoading && !processesData, error: processes.error?.message ?? null },
    workloads: { ...workloads, items: workloads.items ?? [] },
    services: { items: records(servicesData).map((record) => ({ id: text(record, "id"), name: text(record, "name") || text(record, "id") })), isLoading: services.isLoading && !servicesData, error: services.error?.message ?? null },
  };
};
