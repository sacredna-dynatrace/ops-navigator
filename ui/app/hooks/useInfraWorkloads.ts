import { useMemo } from "react";
import type { Timeframe } from "@dynatrace/strato-components/core";
import { useDql } from "@dynatrace-sdk/react-hooks";
import { affectedEntitiesQuery, resolveTimeframe, timeWindow, type ResolvedTimeframe } from "./useTopologyData";
import { CONTENT_LIMIT, QUERY_LIMITS, numberOf, records } from "./useInfraMapData";
import { useLastResult } from "./useLastResult";
import { text } from "../problemAnalysis";

export type WorkloadQueryKey = "usage" | "pods" | "entities" | "problems";
/** A result sitting on its cap was cut off - the same silent-truncation rule as the other pages. */
export const WORKLOAD_CAPS: Record<WorkloadQueryKey, number> = { usage: 25000, pods: 25000, entities: 25000, problems: 25000 };

export type InfraWorkload = {
  /** `cluster/namespace/kind/name`, see `workloadKey`. */
  key: string;
  cluster: string;
  namespace: string;
  /** As the metrics write it: `deployment`, `daemonset`, `pod`. */
  kind: string;
  name: string;
  /** The Smartscape id, for the link; a pod without a controller has none. */
  entityId: string | null;
  /** Percent of the limit in the container closest to its own; null when no container sets one. */
  cpu: number | null;
  memory: number | null;
  desired: number | null;
  /** Pods short of the desired count for the last 15 minutes. */
  missing: number;
  problems: number;
};

export const workloadKey = (cluster: string, namespace: string, kind: string, name: string) => [cluster, namespace, kind, name].join("/");
const KEY = "concat(k8s.cluster.name, \"/\", k8s.namespace.name, \"/\", k8s.workload.kind, \"/\", k8s.workload.name)";
const BY = "{ k8s.cluster.name, k8s.namespace.name, k8s.workload.kind, k8s.workload.name }";

/**
 * Use against the limit, container by container, and the workload takes its fullest one: a container is
 * killed or throttled at its own limit, whatever the others in the pod leave over.
 *
 * Dividing the sums of a whole workload gave 36 of tenant A's 152 workloads more than 100% of their
 * memory limit. A container without a limit reports none, and what was left was the limit of the
 * init container - a series without a container name, 60 MiB on an ingress controller using 131. So
 * those series are left out, and a container without a limit counts as having none.
 *
 * `gke-system-balloon-*` pods only hold spare capacity on GKE Autopilot.
 */
const usageQuery = (timeframe: ResolvedTimeframe) => `timeseries {
    cpu_used = avg(dt.kubernetes.container.cpu_usage, scalar: true),
    memory_used = avg(dt.kubernetes.container.memory_working_set, scalar: true),
    cpu_limit = avg(dt.kubernetes.container.limits_cpu, scalar: true),
    memory_limit = avg(dt.kubernetes.container.limits_memory, scalar: true)
  }, by: { k8s.cluster.name, k8s.namespace.name, k8s.workload.kind, k8s.workload.name, k8s.pod.name, k8s.container.name }, union: true, ${timeWindow(timeframe)}
| filter isNotNull(k8s.container.name) and isNotNull(k8s.workload.name) and not startsWith(k8s.pod.name, "gke-system-balloon")
| fieldsAdd cpu = if(cpu_limit > 0, 100 * cpu_used / cpu_limit), memory = if(memory_limit > 0, 100 * memory_used / memory_limit)
| summarize cpu = max(cpu), memory = max(memory), by: { cluster = k8s.cluster.name, namespace = k8s.namespace.name, kind = k8s.workload.kind, name = k8s.workload.name }
| limit ${WORKLOAD_CAPS.usage}`;

/** How far back from the end of the timeframe the pod counts are read, in milliseconds. */
const PODS_WINDOW = 30 * 60_000;
/**
 * Desired and running pods at the end of the timeframe. The two metrics do not arrive together: read
 * once at the last value, 15 workloads of tenant A were short of pods, and none a minute later. So a
 * pod is missing only when it was in each of the last three 5-minute buckets.
 *
 * `rollup: avg`, because a plain sum adds up the samples of a bucket as well: one a minute, so a
 * workload of 2 pods read 10.
 */
const podsQuery = (timeframe: ResolvedTimeframe) => {
  const window = `from: "${new Date(Date.parse(timeframe.to) - PODS_WINDOW).toISOString()}", to: "${timeframe.to}", interval: 5m`;
  return `timeseries desired = sum(dt.kubernetes.workload.pods_desired, rollup: avg), by: ${BY}, ${window}
| fieldsAdd key = ${KEY}
| lookup [
    timeseries running = sum(dt.kubernetes.pods, rollup: avg, default: 0, filter: { pod_phase == "Running" }), by: ${BY}, ${window}
    | fields key = ${KEY}, running
  ], sourceField: key, lookupField: key, fields: { running }
| fieldsAdd gap = if(isNull(running), desired, else: desired[] - running[])
| fields cluster = k8s.cluster.name, namespace = k8s.namespace.name, kind = k8s.workload.kind, name = k8s.workload.name,
    desired = round(arrayLast(arrayRemoveNulls(desired))), missing = round(arrayMin(arraySlice(arrayRemoveNulls(gap), from: -3)))
| limit ${WORKLOAD_CAPS.pods}`;
};

/** Smartscape ids for the links, and the classic ones problems name. ReplicaSets are left out: their Deployment stands for them. */
const entitiesQuery = (timeframe: ResolvedTimeframe) => `smartscapeNodes K8S_DEPLOYMENT, K8S_STATEFULSET, K8S_DAEMONSET, K8S_CRONJOB, K8S_JOB, ${timeWindow(timeframe)}
| fields id = toString(id), classic = toString(id_classic), type, cluster = k8s.cluster.name, namespace = k8s.namespace.name, name
| limit ${WORKLOAD_CAPS.entities}`;

export const useInfraWorkloads = (timeframe: Timeframe, refreshedAt: number) => {
  const resolved = useMemo(() => resolveTimeframe(timeframe, refreshedAt), [timeframe, refreshedAt]);
  const queries = useMemo<Record<WorkloadQueryKey, string>>(() => ({ usage: usageQuery(resolved), pods: podsQuery(resolved), entities: entitiesQuery(resolved), problems: affectedEntitiesQuery(resolved) }), [resolved]);
  const usage = useDql({ query: queries.usage, ...QUERY_LIMITS, filterSegments: [] });
  const pods = useDql({ query: queries.pods, ...QUERY_LIMITS, filterSegments: [] });
  const entities = useDql({ query: queries.entities, ...QUERY_LIMITS, filterSegments: [] });
  const problems = useDql({ query: queries.problems, ...QUERY_LIMITS, filterSegments: [] });
  const usageData = useLastResult(usage.data);
  const podsData = useLastResult(pods.data);
  const entitiesData = useLastResult(entities.data);
  const problemsData = useLastResult(problems.data);

  const { workloads, scaledToZero } = useMemo(() => {
    const open = new Map(records(problemsData).map((record) => [text(record, "entity_id"), numberOf(record, "alerts") ?? 1]));
    const keyOf = (record: Record<string, unknown>, kind = text(record, "kind")) => workloadKey(text(record, "cluster"), text(record, "namespace"), kind, text(record, "name"));
    const ids = new Map(records(entitiesData).map((record) => [keyOf(record, text(record, "type").replace(/^K8S_/, "").toLowerCase()), { id: text(record, "id"), classic: text(record, "classic") }]));
    const byKey = new Map<string, InfraWorkload>();
    const entry = (record: Record<string, unknown>) => {
      const key = keyOf(record);
      const entity = ids.get(key);
      return byKey.get(key) ?? {
        key, cluster: text(record, "cluster"), namespace: text(record, "namespace"), kind: text(record, "kind"), name: text(record, "name"),
        entityId: entity?.id ?? null, cpu: null, memory: null, desired: null, missing: 0,
        problems: entity ? (open.get(entity.id) ?? 0) + (open.get(entity.classic) ?? 0) : 0,
      };
    };
    for (const record of records(usageData)) byKey.set(keyOf(record), { ...entry(record), cpu: numberOf(record, "cpu"), memory: numberOf(record, "memory") });
    let zero = 0;
    for (const record of records(podsData)) {
      const desired = numberOf(record, "desired");
      // Scaled to zero, and nothing of it ran in the timeframe either.
      if (!desired && !byKey.has(keyOf(record))) { zero += 1; continue; }
      byKey.set(keyOf(record), { ...entry(record), desired, missing: Math.max(0, numberOf(record, "missing") ?? 0) });
    }
    return { workloads: [...byKey.values()], scaledToZero: zero };
  }, [entitiesData, podsData, problemsData, usageData]);

  const counts: Record<WorkloadQueryKey, number> = { usage: records(usageData).length, pods: records(podsData).length, entities: records(entitiesData).length, problems: records(problemsData).length };
  return {
    workloads,
    scaledToZero,
    resolved,
    isLoading: (usage.isLoading && !usageData) || (pods.isLoading && !podsData),
    isFetching: usage.isFetching || pods.isFetching || entities.isFetching || problems.isFetching,
    // Per query: one failure does not blank the others.
    errors: ([["Workload usage", usage.error], ["Pod counts", pods.error], ["Workload entities", entities.error], ["Open problems", problems.error]] as const)
      .flatMap(([label, error]) => (error ? [{ label, message: error.message }] : [])),
    truncated: (Object.keys(counts) as WorkloadQueryKey[]).filter((key) => counts[key] > 0 && counts[key] >= WORKLOAD_CAPS[key]),
    refetch: async () => { await Promise.all([usage.refetch(), pods.refetch(), entities.refetch(), problems.refetch()]); },
  };
};

/** A name as a DQL string literal. */
const literal = (value: string) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
const isWorkload = (workload: InfraWorkload) => [["cluster", workload.cluster], ["namespace", workload.namespace]].map(([field, value]) => `k8s.${field}.name == ${literal(value)}`)
  .concat(`k8s.workload.kind == ${literal(workload.kind)}`, `k8s.workload.name == ${literal(workload.name)}`).join(" and ");

const containersQuery = (workload: InfraWorkload, timeframe: ResolvedTimeframe) => `timeseries {
    cpu_used = avg(dt.kubernetes.container.cpu_usage, scalar: true),
    memory_used = avg(dt.kubernetes.container.memory_working_set, scalar: true),
    cpu_limit = avg(dt.kubernetes.container.limits_cpu, scalar: true),
    memory_limit = avg(dt.kubernetes.container.limits_memory, scalar: true)
  }, by: { k8s.container.name }, union: true, filter: { ${isWorkload(workload)} }, ${timeWindow(timeframe)}
| filter isNotNull(k8s.container.name)
| fields name = k8s.container.name, cpu_used, memory_used, cpu_limit, memory_limit
| sort name asc
| limit ${CONTENT_LIMIT}`;

const nodesQuery = (workload: InfraWorkload, timeframe: ResolvedTimeframe) => `smartscapeNodes K8S_POD, ${timeWindow(timeframe)}
| filter ${isWorkload(workload)}
| lookup [
    smartscapeEdges runs_on, ${timeWindow(timeframe)}
    | filter source_type == "K8S_POD" and target_type == "K8S_NODE"
    | fields pod = source_id, node = target_id
  ], sourceField: id, lookupField: pod, fields: { node }
| filter isNotNull(node)
| summarize count = count(), by: { id = toString(node), name = k8s.node.name }
| sort name asc
| limit ${CONTENT_LIMIT}`;

const servicesQuery = (workload: InfraWorkload, timeframe: ResolvedTimeframe) => `smartscapeEdges runs_on, ${timeWindow(timeframe)}
| filter source_type == "SERVICE" and target_type == "K8S_POD"
| lookup [
    smartscapeNodes K8S_POD, ${timeWindow(timeframe)}
    | filter ${isWorkload(workload)}
    | fields pod = id, mine = true
  ], sourceField: target_id, lookupField: pod, fields: { mine }
| filter mine == true
| lookup [smartscapeNodes SERVICE, ${timeWindow(timeframe)} | fields id, name], sourceField: source_id, lookupField: id, fields: { name }
| summarize name = takeAny(name), by: { id = toString(source_id) }
| sort name asc
| limit ${CONTENT_LIMIT}`;

export type ContainerUse = { name: string; cpuUsed: number | null; memoryUsed: number | null; cpuLimit: number | null; memoryLimit: number | null };

/** Where one workload runs and what it serves, asked for only while it is selected. */
export const useWorkloadContents = (workload: InfraWorkload, resolved: ResolvedTimeframe) => {
  const containers = useDql({ query: containersQuery(workload, resolved), ...QUERY_LIMITS, filterSegments: [] });
  const nodes = useDql({ query: nodesQuery(workload, resolved), ...QUERY_LIMITS, filterSegments: [] });
  const services = useDql({ query: servicesQuery(workload, resolved), ...QUERY_LIMITS, filterSegments: [] });
  const containersData = useLastResult(containers.data);
  const nodesData = useLastResult(nodes.data);
  const servicesData = useLastResult(services.data);
  return {
    containers: { items: records(containersData).map((record): ContainerUse => ({ name: text(record, "name"), cpuUsed: numberOf(record, "cpu_used"), memoryUsed: numberOf(record, "memory_used"), cpuLimit: numberOf(record, "cpu_limit") || null, memoryLimit: numberOf(record, "memory_limit") || null })), isLoading: containers.isLoading && !containersData, error: containers.error?.message ?? null },
    nodes: { items: records(nodesData).map((record) => ({ id: text(record, "id"), name: text(record, "name"), count: numberOf(record, "count") ?? 1 })), isLoading: nodes.isLoading && !nodesData, error: nodes.error?.message ?? null },
    services: { items: records(servicesData).map((record) => ({ id: text(record, "id"), name: text(record, "name") || text(record, "id") })), isLoading: services.isLoading && !servicesData, error: services.error?.message ?? null },
  };
};
