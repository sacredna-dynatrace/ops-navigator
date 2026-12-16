import { useMemo } from "react";
import { useDql } from "@dynatrace-sdk/react-hooks";
import { useSegments } from "@dynatrace/strato-components/filters";
import { timeWindow, type ResolvedTimeframe } from "./useTopologyData";
import { QUERY_LIMITS, records } from "./useInfraMapData";
import { useLastResultFor } from "./useLastResult";
import { text } from "../problemAnalysis";

/**
 * Which entities the selected segments keep, for the views that draw a whole picture - the service
 * flow and the infra map. Applying a segment to their own queries would cut services out of the middle
 * of a call chain, or drop a server's name with its lookup. So their queries stay outside the segment,
 * and one small metric query per view runs inside it (SegmentQueryScope adds the segments) and says
 * which entities are in. The view then narrows to those.
 *
 * A segment only narrows the data types it has conditions for. One without conditions on these
 * metrics returns every entity, so nothing is narrowed - which is what that segment means here.
 *
 * Returns null when no segment is selected. Each query returns one field, `key`.
 */
export const useSegmentMembers = (query: string) => {
  const { segments } = useSegments();
  const active = segments.length > 0;
  const result = useDql({ query, ...QUERY_LIMITS }, { enabled: active });
  // The last answer for these segments, held through a refresh; another segment's never stands in.
  const data = useLastResultFor(result.data, JSON.stringify(segments));
  const members = useMemo(() => (active && data ? new Set(records(data).map((record) => text(record, "key")).filter(Boolean)) : null), [active, data]);
  return {
    active,
    /** Null with no segment, and while the first answer for this one loads. */
    members,
    isLoading: active && !data,
    error: active ? result.error?.message ?? null : null,
    truncated: Boolean(data && records(data).length >= QUERY_LIMITS.maxResultRecords),
  };
};

const LIMIT = `| dedup key\n| limit ${QUERY_LIMITS.maxResultRecords}`;

/** Services with requests in the segment. */
export const segmentServicesQuery = (timeframe: ResolvedTimeframe) => `timeseries n = sum(dt.service.request.count), by: { dt.entity.service }, ${timeWindow(timeframe)}
| fields key = dt.entity.service
${LIMIT}`;

/**
 * Servers in the segment: hosts by their own metrics, container tasks by their processes' (they have
 * no host metrics), Kubernetes nodes as `cluster/node` by their containers'.
 */
export const segmentServersQuery = (timeframe: ResolvedTimeframe) => `timeseries n = avg(dt.host.cpu.usage), by: { dt.entity.host }, ${timeWindow(timeframe)}
| fields key = dt.entity.host
| append [
    timeseries n = avg(dt.process.cpu.usage), by: { dt.entity.host }, ${timeWindow(timeframe)}
    | fields key = dt.entity.host
  ]
| append [
    timeseries n = sum(dt.kubernetes.container.cpu_usage), by: { k8s.cluster.name, k8s.node.name }, ${timeWindow(timeframe)}
    | fields key = concat(k8s.cluster.name, "/", k8s.node.name)
  ]
${LIMIT}`;

/** Workloads in the segment, keyed as `workloadKey` keys them; the pod counts take in ones without container metrics. */
export const segmentWorkloadsQuery = (timeframe: ResolvedTimeframe) => {
  const key = `concat(k8s.cluster.name, "/", k8s.namespace.name, "/", k8s.workload.kind, "/", k8s.workload.name)`;
  const by = "{ k8s.cluster.name, k8s.namespace.name, k8s.workload.kind, k8s.workload.name }";
  return `timeseries n = sum(dt.kubernetes.container.cpu_usage), by: ${by}, ${timeWindow(timeframe)}
| fields key = ${key}
| append [
    timeseries n = sum(dt.kubernetes.pods), by: ${by}, ${timeWindow(timeframe)}
    | fields key = ${key}
  ]
${LIMIT}`;
};

/** Process groups in the segment. OneAgent in Discovery mode reports no process metrics, so its groups are never in one. */
export const segmentProcessGroupsQuery = (timeframe: ResolvedTimeframe) => `timeseries n = avg(dt.process.cpu.usage), by: { dt.entity.process_group }, ${timeWindow(timeframe)}
| fields key = dt.entity.process_group
${LIMIT}`;
