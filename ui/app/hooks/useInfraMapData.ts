import { useMemo } from "react";
import type { Timeframe } from "@dynatrace/strato-components/core";
import { useDql } from "@dynatrace-sdk/react-hooks";
import { affectedEntitiesQuery, resolveTimeframe, timeWindow, type ResolvedTimeframe } from "./useTopologyData";
import { useLastResult } from "./useLastResult";
import { strings, text } from "../problemAnalysis";

type DqlRecord = Record<string, unknown>;

export type InfraQueryKey = "hosts" | "nodes" | "nodeUsage" | "problems";

const QUERY_LIMITS = { maxResultRecords: 25000, maxResultBytes: 50_000_000 } as const;
/** A result sitting on its cap was cut off - the same silent-truncation rule as the other pages. */
export const INFRA_CAPS: Record<InfraQueryKey, number> = { hosts: 25000, nodes: 25000, nodeUsage: 25000, problems: 25000 };

/**
 * One server: a host OneAgent monitors, or a Kubernetes node only Kubernetes monitoring sees. A
 * server that is both is one entry - the host, whose metrics say more - with the node's cluster.
 */
export type InfraHost = {
  id: string;
  /** A Kubernetes server goes by its node name: the hosts of one node group can share a single name. */
  name: string;
  /** The host's own name, when that differs from the node name shown. */
  hostName: string | null;
  kind: "host" | "node";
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
  /** Percent, or null when nothing reports it: OneAgent in Discovery mode has no disk metrics. */
  cpu: number | null;
  memory: number | null;
  disk: number | null;
  problems: number;
};

/**
 * `union: true`, because without it `timeseries` keeps only the hosts that report every metric in
 * the list. 100 of tenant A's 212 hosts run OneAgent in Discovery mode, which sends no disk metrics,
 * and they vanished altogether.
 */
const hostsQuery = (timeframe: ResolvedTimeframe) => `timeseries {
    cpu = avg(dt.host.cpu.usage, scalar: true),
    memory = avg(dt.host.memory.usage, scalar: true),
    disk = max(dt.host.disk.used.percent, scalar: true)
  }, by: { dt.entity.host }, union: true, ${timeWindow(timeframe)}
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

const nodesQuery = (timeframe: ResolvedTimeframe) => `smartscapeNodes K8S_NODE, ${timeWindow(timeframe)}
| fields id = toString(id), classic = id_classic, name, cluster = k8s.cluster.name
| lookup [
    smartscapeEdges runs_on, ${timeWindow(timeframe)}
    | filter source_type == "K8S_NODE" and target_type == "HOST"
    | fields node = toString(source_id), host = toString(target_id)
  ], sourceField: id, lookupField: node, fields: { host }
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

const records = (data: { records?: unknown[] } | undefined): DqlRecord[] =>
  data && Array.isArray(data.records) ? data.records.filter((record): record is DqlRecord => Boolean(record && typeof record === "object")) : [];
const numberOf = (record: DqlRecord, field: string): number | null => {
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
    // The traffic map's own query: entities an ACTIVE problem names.
    problems: affectedEntitiesQuery(resolved),
  }), [resolved]);
  const hosts = useDql({ query: queries.hosts, ...QUERY_LIMITS, filterSegments: [] });
  const nodes = useDql({ query: queries.nodes, ...QUERY_LIMITS, filterSegments: [] });
  const nodeUsage = useDql({ query: queries.nodeUsage, ...QUERY_LIMITS, filterSegments: [] });
  const problems = useDql({ query: queries.problems, ...QUERY_LIMITS, filterSegments: [] });
  const hostsData = useLastResult(hosts.data);
  const nodesData = useLastResult(nodes.data);
  const nodeUsageData = useLastResult(nodeUsage.data);
  const problemsData = useLastResult(problems.data);

  const servers = useMemo<InfraHost[]>(() => {
    const open = new Map(records(problemsData).map((record) => [text(record, "entity_id"), numberOf(record, "alerts") ?? 1]));
    const usage = new Map(records(nodeUsageData).map((record) => [text(record, "key"), record]));
    const byId = new Map<string, InfraHost>(records(hostsData).flatMap((record) => {
      const id = text(record, "id");
      return id ? [[id, {
        id, name: text(record, "name") || id, hostName: null, kind: "host", nodeId: null, cluster: null,
        hostGroup: text(record, "host_group") || null, zone: text(record, "zone") || null, os: text(record, "os") || null,
        cores: numberOf(record, "cores"), memoryBytes: numberOf(record, "memory_total"), tags: strings(record, "tags").map(parseTag),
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
      if (host) {
        byId.set(host.id, { ...host, name, hostName: host.name.split(".")[0] === name.split(".")[0] ? null : host.name, nodeId: id, cluster, problems: Math.max(host.problems, named) });
        continue;
      }
      const used = usage.get(`${cluster ?? ""}/${name}`);
      byId.set(id, {
        id, name, hostName: null, kind: "node", nodeId: id, cluster, hostGroup: null, zone: null, os: null, tags: [], disk: null, problems: named,
        cores: used ? numberOf(used, "cores") : null, memoryBytes: used ? numberOf(used, "memory_total") : null,
        cpu: used ? numberOf(used, "cpu") : null, memory: used ? numberOf(used, "memory") : null,
      });
    }
    return [...byId.values()];
  }, [hostsData, nodeUsageData, nodesData, problemsData]);

  const counts: Record<InfraQueryKey, number> = { hosts: records(hostsData).length, nodes: records(nodesData).length, nodeUsage: records(nodeUsageData).length, problems: records(problemsData).length };
  return {
    servers,
    resolved,
    /** Nothing to draw yet. Both lists, or a Kubernetes server would jump from one group to another. */
    isLoading: (hosts.isLoading && !hostsData) || (nodes.isLoading && !nodesData),
    isFetching: hosts.isFetching || nodes.isFetching || nodeUsage.isFetching || problems.isFetching,
    // Per query: one failure does not blank the others.
    errors: ([["Hosts", hosts.error], ["Kubernetes nodes", nodes.error], ["Kubernetes node usage", nodeUsage.error], ["Open problems", problems.error]] as const)
      .flatMap(([label, error]) => (error ? [{ label, message: error.message }] : [])),
    truncated: (Object.keys(counts) as InfraQueryKey[]).filter((key) => counts[key] > 0 && counts[key] >= INFRA_CAPS[key]),
    refetch: async () => { await Promise.all([hosts.refetch(), nodes.refetch(), nodeUsage.refetch(), problems.refetch()]); },
  };
};

const CONTENT_LIMIT = 1000;

/** Process groups on a host. Containers are left to the workload list. */
const processesQuery = (hostId: string, timeframe: ResolvedTimeframe) => `smartscapeEdges runs_on, ${timeWindow(timeframe)}
| filter source_type == "PROCESS" and target_type == "HOST" and target_id == toSmartscapeId("${hostId}")
| lookup [
    smartscapeNodes PROCESS, ${timeWindow(timeframe)}
    | fields id, name = dt.process_group.detected_name, containerized = process.containerized
  ], sourceField: source_id, lookupField: id, fields: { name, containerized }
| filter isNotNull(name) and coalesce(containerized, false) == false
| summarize count = count(), by: { name }
| sort name asc
| limit ${CONTENT_LIMIT}`;

const workloadsQuery = (nodeId: string, timeframe: ResolvedTimeframe) => `smartscapeEdges runs_on, ${timeWindow(timeframe)}
| filter source_type == "K8S_POD" and target_type == "K8S_NODE" and target_id == toSmartscapeId("${nodeId}")
| lookup [
    smartscapeNodes K8S_POD, ${timeWindow(timeframe)}
    | fields id, name = k8s.workload.name, namespace = k8s.namespace.name
  ], sourceField: source_id, lookupField: id, fields: { name, namespace }
| filter isNotNull(name)
| summarize count = count(), by: { namespace, name }
| sort namespace asc, name asc
| limit ${CONTENT_LIMIT}`;

/**
 * Services on the server: by host from both models - an OTLP-only service is in Smartscape alone, and
 * some VM-hosted ones only in the classic table - or, for a node without a host, through its pods.
 */
const servicesQuery = (server: InfraHost, timeframe: ResolvedTimeframe) => server.kind === "host"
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
const ENTITY_ID = /^[A-Z0-9_]+-[0-9A-F]+$/;

/** What runs on one server, asked for only while it is selected. */
export const useServerContents = (server: InfraHost, resolved: ResolvedTimeframe) => {
  const valid = ENTITY_ID.test(server.id) && (server.nodeId === null || ENTITY_ID.test(server.nodeId));
  const processes = useDql({ query: processesQuery(server.id, resolved), ...QUERY_LIMITS, filterSegments: [] }, { enabled: valid && server.kind === "host" });
  const workloads = useDql({ query: workloadsQuery(server.nodeId ?? "", resolved), ...QUERY_LIMITS, filterSegments: [] }, { enabled: valid && server.nodeId !== null });
  const services = useDql({ query: servicesQuery(server, resolved), ...QUERY_LIMITS, filterSegments: [] }, { enabled: valid });
  const processesData = useLastResult(processes.data);
  const workloadsData = useLastResult(workloads.data);
  const servicesData = useLastResult(services.data);
  const counted = (data: typeof processesData) => records(data).map((record) => ({ name: text(record, "name"), namespace: text(record, "namespace"), count: numberOf(record, "count") ?? 1 }));
  return {
    processes: { items: counted(processesData), isLoading: processes.isLoading && !processesData, error: processes.error?.message ?? null },
    workloads: { items: counted(workloadsData), isLoading: workloads.isLoading && !workloadsData, error: workloads.error?.message ?? null },
    services: { items: records(servicesData).map((record) => ({ id: text(record, "id"), name: text(record, "name") || text(record, "id") })), isLoading: services.isLoading && !servicesData, error: services.error?.message ?? null },
  };
};
