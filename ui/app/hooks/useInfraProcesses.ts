import { useMemo } from "react";
import type { Timeframe } from "@dynatrace/strato-components/core";
import { useDql } from "@dynatrace-sdk/react-hooks";
import { affectedEntitiesQuery, resolveTimeframe, timeWindow, type ResolvedTimeframe } from "./useTopologyData";
import { CONTENT_LIMIT, ENTITY_ID, OUTSIDE_KUBERNETES, QUERY_LIMITS, numberOf, records, stillRunning, withProcessHost } from "./useInfraMapData";
import { useLastResult } from "./useLastResult";
import { strings, text } from "../problemAnalysis";

export type ProcessQueryKey = "inventory" | "usage" | "groups" | "problems";
/** A result sitting on its cap was cut off - the same silent-truncation rule as the other pages. */
export const PROCESS_CAPS: Record<ProcessQueryKey, number> = { inventory: 25000, usage: 25000, groups: 25000, problems: 25000 };

/** A process group on one host. */
export type ProcessPlace = {
  hostId: string;
  /** How many of its processes run there, and their classic ids. */
  count: number;
  instances: string[];
  /** Percent of the whole server, its busiest process here; null when the host does not report it. */
  cpu: number | null;
  memory: number | null;
  /** The same in bytes, for a container task: its limit is not what the percentage is of. */
  memoryBytes: number | null;
};
export type InfraProcess = {
  /** `PROCESS_GROUP-…` */
  id: string;
  name: string;
  /** `JAVA`, `APACHE_TOMCAT` - everything detected in it, client libraries included. */
  technologies: string[];
  places: ProcessPlace[];
  problems: number;
  /** The group's own tags, for the tag filter. */
  tags: string[];
};

/** What still ran at the end of the timeframe. A restarted process is a new one, and its place may be gone. */
const inventoryQuery = (timeframe: ResolvedTimeframe) => `smartscapeNodes PROCESS, ${timeWindow(timeframe)}
| filter isNotNull(dt.process_group.id) and ${OUTSIDE_KUBERNETES} and ${stillRunning(timeframe)}
${withProcessHost(timeframe)}
| filter isNotNull(host)
| summarize name = takeAny(dt.process_group.detected_name), count = count(), instances = collectDistinct(id_classic), by: { group = toString(dt.process_group.id), host }
| limit ${PROCESS_CAPS.inventory}`;

/**
 * Both figures are shares of the whole server, not of one core: on tenant A the processes of a host add
 * up to the host's own CPU figure. OneAgent in Discovery mode reports neither (101 of its 212 hosts).
 */
const usageQuery = (timeframe: ResolvedTimeframe) => `timeseries {
    cpu = avg(dt.process.cpu.usage, scalar: true),
    memory = avg(dt.process.memory.usage, scalar: true),
    memory_bytes = avg(dt.process.memory.working_set_size, scalar: true)
  }, by: { dt.entity.process_group_instance, dt.entity.process_group, dt.entity.host }, union: true, ${timeWindow(timeframe)}
| filter isNotNull(dt.entity.process_group) and isNotNull(dt.entity.host)
| summarize cpu = max(cpu), memory = max(memory), memory_bytes = max(memory_bytes), by: { group = dt.entity.process_group, host = dt.entity.host }
| limit ${PROCESS_CAPS.usage}`;

/** The name someone may have given the group, and what is in it. */
const groupsQuery = (timeframe: ResolvedTimeframe) => `fetch dt.entity.process_group, ${timeWindow(timeframe)}
| fields id, name = entity.name, technologies = softwareTechnologies, tags
| limit ${PROCESS_CAPS.groups}`;

export const useInfraProcesses = (timeframe: Timeframe, refreshedAt: number) => {
  const resolved = useMemo(() => resolveTimeframe(timeframe, refreshedAt), [timeframe, refreshedAt]);
  const queries = useMemo<Record<ProcessQueryKey, string>>(() => ({ inventory: inventoryQuery(resolved), usage: usageQuery(resolved), groups: groupsQuery(resolved), problems: affectedEntitiesQuery(resolved) }), [resolved]);
  const inventory = useDql({ query: queries.inventory, ...QUERY_LIMITS, filterSegments: [] });
  const usage = useDql({ query: queries.usage, ...QUERY_LIMITS, filterSegments: [] });
  const groups = useDql({ query: queries.groups, ...QUERY_LIMITS, filterSegments: [] });
  const problems = useDql({ query: queries.problems, ...QUERY_LIMITS, filterSegments: [] });
  const inventoryData = useLastResult(inventory.data);
  const usageData = useLastResult(usage.data);
  const groupsData = useLastResult(groups.data);
  const problemsData = useLastResult(problems.data);

  const processes = useMemo<InfraProcess[]>(() => {
    const open = new Map(records(problemsData).map((record) => [text(record, "entity_id"), numberOf(record, "alerts") ?? 1]));
    const used = new Map(records(usageData).map((record) => [`${text(record, "group")}|${text(record, "host")}`, record]));
    const known = new Map(records(groupsData).map((record) => [text(record, "id"), record]));
    const byId = new Map<string, InfraProcess>();
    for (const record of records(inventoryData)) {
      const id = text(record, "group");
      const hostId = text(record, "host");
      const group = known.get(id);
      const process = byId.get(id) ?? {
        id, name: (group && text(group, "name")) || text(record, "name") || id, places: [], problems: open.get(id) ?? 0, tags: group ? strings(group, "tags") : [],
        technologies: [...new Set((group ? strings(group, "technologies") : []).flatMap((item) => /^type:([^,]+)/.exec(item)?.[1] ?? []))],
      };
      const instances = strings(record, "instances");
      const use = used.get(`${id}|${hostId}`);
      process.places.push({ hostId, count: numberOf(record, "count") ?? 1, instances, cpu: use ? numberOf(use, "cpu") : null, memory: use ? numberOf(use, "memory") : null, memoryBytes: use ? numberOf(use, "memory_bytes") : null });
      process.problems += instances.reduce((sum, instance) => sum + (open.get(instance) ?? 0), 0);
      byId.set(id, process);
    }
    return [...byId.values()];
  }, [groupsData, inventoryData, problemsData, usageData]);

  const counts: Record<ProcessQueryKey, number> = { inventory: records(inventoryData).length, usage: records(usageData).length, groups: records(groupsData).length, problems: records(problemsData).length };
  return {
    processes,
    resolved,
    // With the groups, or every name and technology would change a moment after the map is drawn.
    isLoading: (inventory.isLoading && !inventoryData) || (groups.isLoading && !groupsData),
    isFetching: inventory.isFetching || usage.isFetching || groups.isFetching || problems.isFetching,
    // Per query: one failure does not blank the others.
    errors: ([["Processes", inventory.error], ["Process usage", usage.error], ["Process groups", groups.error], ["Open problems", problems.error]] as const)
      .flatMap(([label, error]) => (error ? [{ label, message: error.message }] : [])),
    truncated: (Object.keys(counts) as ProcessQueryKey[]).filter((key) => counts[key] > 0 && counts[key] >= PROCESS_CAPS[key]),
    refetch: async () => { await Promise.all([inventory.refetch(), usage.refetch(), groups.refetch(), problems.refetch()]); },
  };
};

/** From both models, as for a server's services: each has some the other does not. */
const servicesQuery = (groupId: string, timeframe: ResolvedTimeframe) => `fetch dt.entity.service, ${timeWindow(timeframe)}
| fieldsAdd group = runs_on[dt.entity.process_group]
| filter contains(toString(group), "${groupId}")
| fields id, name = entity.name
| append [
    smartscapeEdges runs_on, ${timeWindow(timeframe)}
    | filter source_type == "SERVICE" and target_type == "PROCESS"
    | lookup [smartscapeNodes PROCESS, ${timeWindow(timeframe)} | fields id, group = toString(dt.process_group.id)], sourceField: target_id, lookupField: id, fields: { group }
    | filter group == "${groupId}"
    | lookup [smartscapeNodes SERVICE, ${timeWindow(timeframe)} | fields id, name], sourceField: source_id, lookupField: id, fields: { name }
    | fields id = toString(source_id), name
  ]
| summarize name = takeAny(name), by: { id }
| sort name asc
| limit ${CONTENT_LIMIT}`;

/** The services a process group runs, asked for only while it is selected. */
export const useProcessServices = (groupId: string, resolved: ResolvedTimeframe) => {
  const result = useDql({ query: servicesQuery(groupId, resolved), ...QUERY_LIMITS, filterSegments: [] }, { enabled: ENTITY_ID.test(groupId) });
  const data = useLastResult(result.data);
  return { items: records(data).map((record) => ({ id: text(record, "id"), name: text(record, "name") || text(record, "id") })), isLoading: result.isLoading && !data, error: result.error?.message ?? null };
};
