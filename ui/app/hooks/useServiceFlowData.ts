import { useMemo, useState } from "react";
import type { Timeframe } from "@dynatrace/strato-components/core";
import { useDql } from "@dynatrace-sdk/react-hooks";
import { affectedEntitiesQuery, resolveTimeframe, serviceHealthQuery, type ResolvedTimeframe } from "./useTopologyData";
import { strings, text } from "../problemAnalysis";

type DqlRecord = Record<string, unknown>;

export type FlowQueryKey = "services" | "frontends" | "health" | "problems";

export type FlowService = { id: string; name: string; type: string; calls: string[] };
export type FlowApp = { id: string; name: string; entries: string[] };
export type FlowHealth = { requests: number; failureRate: number; p50: number | null; p95: number | null };

const QUERY_LIMITS = { maxResultRecords: 25000, maxResultBytes: 50_000_000 } as const;
/** A result sitting on its cap was cut off - the same silent-truncation rule as the other pages. */
export const FLOW_CAPS: Record<FlowQueryKey, number> = { services: 25000, frontends: 5000, health: 25000, problems: 25000 };

const timeWindow = (timeframe: ResolvedTimeframe) => `from: "${timeframe.from}", to: "${timeframe.to}"`;

/**
 * Who calls whom, from the classic entity model.
 *
 * Smartscape does have `SERVICE calls SERVICE` edges, but on three tenants every one of them was
 * also in the classic `calls` list, which held 1.3x to 20x as many (tenant D: 48 against 408,
 * tenant E: 11 against 217). The classic-only edges are real traffic: their callees include the
 * database and external services Smartscape does not model as SERVICE, and service pairs it has no
 * edge for. So this is the one source. It covers OneAgent services only - an OTLP-only service
 * shows no callees and the flow stops at it.
 */
const servicesQuery = (timeframe: ResolvedTimeframe) => `fetch dt.entity.service, ${timeWindow(timeframe)}
| fields id, name = entity.name, service_type = serviceType, calls = calls[dt.entity.service]
| limit ${FLOW_CAPS.services}`;

/**
 * RUM applications and the services they call first. Smartscape `SERVICE` ids equal the classic
 * `SERVICE-…` ids, so these targets key straight into the call graph above.
 */
const frontendsQuery = (timeframe: ResolvedTimeframe) => `smartscapeEdges calls, ${timeWindow(timeframe)}
| filter source_type == "FRONTEND" and target_type == "SERVICE"
| fields app = toString(source_id), svc = toString(target_id)
| lookup [
    smartscapeNodes FRONTEND, ${timeWindow(timeframe)}
    | fields app = toString(id), app_name = name
  ], sourceField: app, lookupField: app, fields: { app_name }
| limit ${FLOW_CAPS.frontends}`;

const records = (data: { records?: unknown[] } | undefined): DqlRecord[] =>
  data && Array.isArray(data.records) ? data.records.filter((record): record is DqlRecord => Boolean(record && typeof record === "object")) : [];
const numberOf = (record: DqlRecord, field: string): number | null => {
  const value = record[field];
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * The last result a query gave, held while the next one loads and when it fails. A relative
 * timeframe makes a new query on every refresh, and a new query starts without data: the whole
 * graph would blank out each time.
 */
const useLastResult = <T>(data: T | undefined): T | undefined => {
  const [last, setLast] = useState(data);
  if (data !== undefined && data !== last) setLast(data);
  return data ?? last;
};

/**
 * The call graph is the whole picture, so segments do not narrow it: a segment would cut services
 * out of the middle of a flow and draw a chain that is not there.
 */
export const useServiceFlowData = (timeframe: Timeframe, refreshedAt: number) => {
  const resolved = useMemo(() => resolveTimeframe(timeframe, refreshedAt), [timeframe, refreshedAt]);
  const queries = useMemo<Record<FlowQueryKey, string>>(() => ({
    services: servicesQuery(resolved),
    frontends: frontendsQuery(resolved),
    health: serviceHealthQuery(resolved),
    // The map's own query: entities an ACTIVE problem names, for the "open problem" highlight.
    problems: affectedEntitiesQuery(resolved),
  }), [resolved]);
  const services = useDql({ query: queries.services, ...QUERY_LIMITS, filterSegments: [] });
  const frontends = useDql({ query: queries.frontends, ...QUERY_LIMITS, filterSegments: [] });
  const health = useDql({ query: queries.health, ...QUERY_LIMITS, filterSegments: [] });
  const problems = useDql({ query: queries.problems, ...QUERY_LIMITS, filterSegments: [] });

  const servicesData = useLastResult(services.data);
  const frontendsData = useLastResult(frontends.data);
  const healthData = useLastResult(health.data);
  const problemsData = useLastResult(problems.data);

  const serviceMap = useMemo(() => new Map<string, FlowService>(records(servicesData).flatMap((record) => {
    const id = text(record, "id");
    return id ? [[id, { id, name: text(record, "name") || id, type: text(record, "service_type"), calls: strings(record, "calls") }] as const] : [];
  })), [servicesData]);

  const apps = useMemo<FlowApp[]>(() => {
    const byId = new Map<string, FlowApp>();
    for (const record of records(frontendsData)) {
      const id = text(record, "app");
      const serviceId = text(record, "svc");
      if (!id || !serviceId) continue;
      const app = byId.get(id) ?? { id, name: text(record, "app_name") || id, entries: [] };
      if (!app.entries.includes(serviceId)) app.entries.push(serviceId);
      byId.set(id, app);
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [frontendsData]);

  const healthMap = useMemo(() => new Map<string, FlowHealth>(records(healthData).flatMap((record) => {
    const id = text(record, "entity_id");
    return id ? [[id, { requests: numberOf(record, "requests") ?? 0, failureRate: numberOf(record, "failure_rate") ?? 0, p50: numberOf(record, "p50"), p95: numberOf(record, "p95") }] as const] : [];
  })), [healthData]);
  const problemIds = useMemo(() => new Set(records(problemsData).map((record) => text(record, "entity_id")).filter(Boolean)), [problemsData]);

  const counts: Record<FlowQueryKey, number> = { services: records(servicesData).length, frontends: records(frontendsData).length, health: records(healthData).length, problems: records(problemsData).length };
  return {
    queries,
    resolved,
    services: serviceMap,
    apps,
    health: healthMap,
    problemIds,
    /** Nothing to draw yet. A refresh keeps the last graph, and shows as `isFetching` only. */
    isLoading: (services.isLoading && !servicesData) || (frontends.isLoading && !frontendsData),
    isFetching: services.isFetching || frontends.isFetching || health.isFetching || problems.isFetching,
    // Per query: one failure does not blank the others.
    errors: ([["Service call graph", services.error], ["RUM-to-service", frontends.error], ["Service health", health.error], ["Open problems", problems.error]] as const)
      .flatMap(([label, error]) => (error ? [{ label, message: error.message }] : [])),
    truncated: (Object.keys(counts) as FlowQueryKey[]).filter((key) => counts[key] > 0 && counts[key] >= FLOW_CAPS[key]),
    refetch: async () => { await Promise.all([services.refetch(), frontends.refetch(), health.refetch(), problems.refetch()]); },
  };
};
