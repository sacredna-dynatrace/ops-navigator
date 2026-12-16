import { useMemo } from "react";
import { useDql } from "@dynatrace-sdk/react-hooks";
import { timeWindow, type ResolvedTimeframe } from "./useTopologyData";
import { QUERY_LIMITS, records } from "./useInfraMapData";
import { useLastResultFor } from "./useLastResult";
import { tagArrayCondition } from "../components/SharedFilters";
import { strings, text } from "../problemAnalysis";

/**
 * The infra map's tag filter goes by the tags of the infrastructure itself, not of the services on it:
 * on tenant A only 22 of 157 service tags are on any host and 44 on any process group. Hosts (219 of
 * 219 tagged there), Kubernetes nodes (34 of 34) and process groups (144 of 496) carry tags; Kubernetes
 * workloads, namespaces and clusters carry none, so a workload goes by the nodes it runs on.
 *
 * The selection is the one every page shares. A service tag picked on the traffic map usually matches
 * no infrastructure, and the layers say so instead of drawing nothing without a word.
 */

/** Tags of hosts, Kubernetes nodes and process groups, with how many carry each, most used first. Outside any segment, as the service tag list. */
export const useInfraTagOptions = () => {
  const result = useDql({
    query: `fetch dt.entity.host
| fields tags
| append [fetch dt.entity.kubernetes_node | fields tags]
| append [fetch dt.entity.process_group | fields tags]
| filter isNotNull(tags)
| limit 25000`,
    ...QUERY_LIMITS,
    filterSegments: [],
  });
  return useMemo(() => {
    const counts = new Map<string, number>();
    for (const record of records(result.data)) for (const tag of new Set(strings(record, "tags"))) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }, [result.data]);
};

/** Whether an entity's own tags hold any of the selected ones (OR, as on the other pages). */
export const hasAnyTag = (own: readonly string[], selected: readonly string[]) => selected.some((tag) => own.includes(tag));

/**
 * Workloads with a pod on a node that carries one of the tags - on the node itself, or on the host
 * under it. Tenant A, one tag on 6 nodes: 45 workloads.
 */
const taggedWorkloadsQuery = (tags: string[], timeframe: ResolvedTimeframe) => `smartscapeEdges runs_on, ${timeWindow(timeframe)}
| filter source_type == "K8S_POD" and target_type == "K8S_NODE"
| fields pod = source_id, node = target_id
| lookup [
    smartscapeNodes K8S_POD, ${timeWindow(timeframe)}
    | fields id, cluster = k8s.cluster.name, namespace = k8s.namespace.name, kind = k8s.workload.kind, name = k8s.workload.name
  ], sourceField: pod, lookupField: id, fields: { cluster, namespace, kind, name }
| filter isNotNull(name)
| lookup [smartscapeNodes K8S_NODE, ${timeWindow(timeframe)} | fields id, classic = toString(id_classic)], sourceField: node, lookupField: id, fields: { classic }
| lookup [fetch dt.entity.kubernetes_node, ${timeWindow(timeframe)} | fields id, node_tags = tags], sourceField: classic, lookupField: id, fields: { node_tags }
| lookup [
    smartscapeEdges runs_on, ${timeWindow(timeframe)}
    | filter source_type == "K8S_NODE" and target_type == "HOST"
    | fields from_node = source_id, host = toString(target_id)
  ], sourceField: node, lookupField: from_node, fields: { host }
| lookup [fetch dt.entity.host, ${timeWindow(timeframe)} | fields id, host_tags = tags], sourceField: host, lookupField: id, fields: { host_tags }
| filter coalesce(${tagArrayCondition("node_tags", tags)}, false) or coalesce(${tagArrayCondition("host_tags", tags)}, false)
| summarize pods = count(), by: { cluster, namespace, kind, name }
| fields key = concat(cluster, "/", namespace, "/", kind, "/", name)
| limit ${QUERY_LIMITS.maxResultRecords}`;

/** Keys of the workloads on tagged nodes; null with no tag selected, and while the first answer loads. */
export const useTaggedWorkloads = (tags: string[], timeframe: ResolvedTimeframe) => {
  const active = tags.length > 0;
  const result = useDql({ query: taggedWorkloadsQuery(active ? tags : ["-"], timeframe), ...QUERY_LIMITS, filterSegments: [] }, { enabled: active });
  const data = useLastResultFor(result.data, tags.join("\n"));
  const keys = useMemo(() => (active && data ? new Set(records(data).map((record) => text(record, "key")).filter(Boolean)) : null), [active, data]);
  return { keys, isLoading: active && !data, error: active ? result.error?.message ?? null : null };
};
