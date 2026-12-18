/**
 * "Analyze with Assist" for one node of the topology - a service, host, process group, Kubernetes
 * workload or RUM application flagged red on the traffic map, the service flow or the infra map.
 *
 * Blast radius analyzes a Davis problem; most red nodes here have none: they cross a failure-rate,
 * response-time or resource rule. So the app gathers the evidence itself when the button is pressed,
 * and Assist starts from it. Two limits shape this (see the notes, "Node analysis"):
 *
 * - Assist stops at its tool-call limit with no answer at all, so asking it to "look at every log,
 *   trace and metric" loses answers. The app runs the broad queries - metrics against the previous
 *   window, endpoints, failed spans grouped, error-log counts, resources, events, problems - and
 *   Assist spends its calls on the drill-down: one trace, the log lines, the callee.
 * - Assist rejects a whole prompt it suspects of personal data (an IP address, a URL parameter), so
 *   only counts, ids, Kubernetes names and code locations go in - never log lines, span messages or
 *   headers. Assist reads those itself; data it queries is not blocked.
 *
 * No SDK imports: `scripts`-side checks can build the queries and the prompt in Node.
 */
import { answerLanguageLine, isoMinute, utcOffset } from "./problemAnalysis";

type DqlRecord = Record<string, unknown>;

export type AnalysisTarget =
  | { kind: "service"; id: string; name: string }
  | { kind: "host"; id: string; name: string }
  | { kind: "processGroup"; id: string; name: string }
  | { kind: "workload"; namespace: string; workload: string; name: string }
  | { kind: "rum"; id: string; name: string };

/** Why the node is red, as the view decided it. `focus` picks the metric the analysis leads with. */
export type FlagReason = { focus: "failure" | "p50" | "p95" | "problem" | "cpu" | "memory" | "disk" | "pods" | null; text: string };

/** The view's timeframe in epoch milliseconds. */
export type AnalysisWindow = { from: number; to: number };

/** A neighbour in the view - a caller or callee - with its state, for the prompt. */
export type Neighbour = { relation: "calls" | "called by"; id: string; state: string };

/** One query the app runs, and how its result is read. */
type Step = { key: string; label: string; query: string };

/** Spans are scanned for at most this long: around the worst bucket when the timeframe is longer. */
export const SPAN_WINDOW_MS = 2 * 60 * 60_000;
/** Problems are listed for this long, so recurrence is in the evidence rather than a query of Assist's. */
const PROBLEM_DAYS = 7;

const iso = (time: number) => new Date(time).toISOString();
const between = (from: number, to: number) => `from: "${iso(from)}", to: "${iso(to)}"`;
const dqlString = (value: string) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
/**
 * The fullest disk from bytes, for hosts that send no `dt.host.disk.used.percent`: OneAgent in
 * Discovery mode sends `dt.host.disk.used` and `.avail` only. used / (used + avail) is the percent
 * the host page shows; on hosts that send both it matches within 0.02 points.
 * Adds `disk_bytes`, the highest percent of any disk in any bucket, to records keyed by `dt.entity.host`.
 */
export const fullestDiskLookup = (window: string, filter = "") => `| lookup [
    timeseries { used = avg(dt.host.disk.used), avail = avg(dt.host.disk.avail) }, by: { dt.entity.host, dt.entity.disk }${filter ? `, filter: ${filter}` : ""}, ${window}
    | fieldsAdd pct = 100 * used[] / (used[] + avail[])
    | fieldsAdd pct = arrayMax(pct)
    | summarize disk_bytes = max(pct), by: { dt.entity.host }
  ], sourceField: dt.entity.host, lookupField: dt.entity.host, fields: { disk_bytes }`;

const dqlArray = (values: string[]) => `array(${[...new Set(values)].filter(Boolean).slice(0, 20).map(dqlString).join(", ")})`;
/** The previous window of the same length, for "is this new?". */
const previousOf = (window: AnalysisWindow): AnalysisWindow => ({ from: window.from - (window.to - window.from), to: window.from });
/** About 240 buckets at most, never under 5 minutes - bucket times are where the worst moment is read. */
export const bucketMinutes = (window: AnalysisWindow) => Math.max(5, Math.ceil((window.to - window.from) / 60_000 / 240 / 5) * 5);

const ERROR_LEVELS = `array("ERROR", "SEVERE", "CRITICAL", "ALERT", "EMERGENCY")`;
/** The same error rule as the problem prompt and the GitHub issue's logs. */
const ERROR_LINES = `in(loglevel, ${ERROR_LEVELS}) or matchesPhrase(content, "exception") or matchesPhrase(content, "error") or matchesPhrase(content, "failed") or matchesPhrase(content, "timeout")`;

/** Where a node's logs are: Kubernetes names, else process groups, else hosts - one scope, as in the problem prompt. */
export type LogScopeFilter = { where: string; label: string } | null;
export const logScopeFilter = (scope: { namespaces: string[]; workloads: string[]; processGroups: string[]; hosts: string[] }): LogScopeFilter => {
  if (scope.namespaces.length > 0) {
    const where = [`in(k8s.namespace.name, ${dqlArray(scope.namespaces)})`, scope.workloads.length > 0 ? `in(k8s.workload.name, ${dqlArray(scope.workloads)})` : ""].filter(Boolean).join(" and ");
    return { where, label: `k8s.namespace.name in (${scope.namespaces.join(", ")})${scope.workloads.length > 0 ? ` and k8s.workload.name in (${scope.workloads.join(", ")})` : ""}` };
  }
  if (scope.processGroups.length > 0) return { where: `in(dt.entity.process_group, ${dqlArray(scope.processGroups)})`, label: `dt.entity.process_group in (${scope.processGroups.join(", ")})` };
  if (scope.hosts.length > 0) return { where: `in(dt.entity.host, ${dqlArray(scope.hosts)})`, label: `dt.entity.host in (${scope.hosts.join(", ")})` };
  return null;
};

/** Error-log lines in the scope, this window against the previous one. */
const logsQuery = (scope: NonNullable<LogScopeFilter>, window: AnalysisWindow) => {
  const previous = previousOf(window);
  return `fetch logs, ${between(previous.from, window.to)}
| filter ${scope.where}
| filter ${ERROR_LINES}
| fieldsAdd period = if(timestamp >= toTimestamp("${iso(window.from)}"), "current", else: "previous")
| summarize { lines = count(), first = min(timestamp), last = max(timestamp) }, by: { period, loglevel }
| sort period asc, lines desc
| limit 20`;
};

/**
 * Davis events on the node, its process groups and hosts - restarts, deployments, configuration
 * changes, the alerts behind a problem. A Kubernetes workload is matched by name: events carry
 * `k8s.workload.name`, and the workload has no classic id here.
 */
const eventsQuery = (ids: string[], window: AnalysisWindow, workload?: { namespace: string; workload: string }) => `fetch dt.davis.events, ${between(window.from, window.to)}
| fieldsAdd ids = arrayConcat(array(toString(dt.source_entity)), coalesce(affected_entity_ids, array()))
| fieldsAdd hit = iAny(in(toString(ids[]), ${dqlArray(ids.length > 0 ? ids : ["-"])}))${workload ? ` or (k8s.namespace.name == ${dqlString(workload.namespace)} and k8s.workload.name == ${dqlString(workload.workload)})` : ""}
| filter hit
| summarize { events = countDistinct(event.id), first = min(event.start), last = max(event.start) }, by: { event.type, event.name }
| sort first asc
| limit 15`;

/** Davis problems on these entities over the last week, so recurrence is already in hand. */
const problemsQuery = (ids: string[], window: AnalysisWindow) => `fetch dt.davis.problems, ${between(window.to - PROBLEM_DAYS * 86_400_000, window.to)}
| filter dt.davis.is_duplicate == false
| fieldsAdd ids = arrayConcat(coalesce(affected_entity_ids, array()), coalesce(dt.entity.host, array()))
| expand ids
| filter in(toString(ids), ${dqlArray(ids.length > 0 ? ids : ["-"])})
| summarize { status = takeLast(event.status), name = takeLast(event.name), start = takeFirst(event.start), end = takeLast(event.end) }, by: { display_id }
| sort start desc
| limit 10`;

const hostResourcesQuery = (hosts: string[], window: AnalysisWindow) => `timeseries { cpu = avg(dt.host.cpu.usage), memory = avg(dt.host.memory.usage), disk = max(dt.host.disk.used.percent) }, by: { dt.entity.host }, filter: in(dt.entity.host, ${dqlArray(hosts)}), ${between(window.from, window.to)}, interval: ${bucketMinutes(window)}m, union: true
${fullestDiskLookup(between(window.from, window.to), `in(dt.entity.host, ${dqlArray(hosts)})`)}
| fields host = dt.entity.host, cpu_avg = arrayAvg(cpu), cpu_peak = arrayMax(cpu), memory_avg = arrayAvg(memory), memory_peak = arrayMax(memory), disk_peak = coalesce(arrayMax(disk), disk_bytes)
| limit 10`;

// ---- Services ------------------------------------------------------------------------------------

const serviceFigures = (id: string, window: AnalysisWindow) => `{ requests = sum(dt.service.request.count, scalar: true), failures = sum(dt.service.request.failure_count, scalar: true), p50 = percentile(dt.service.request.response_time, 50, scalar: true), p95 = percentile(dt.service.request.response_time, 95, scalar: true) }, filter: dt.entity.service == ${dqlString(id)}, ${between(window.from, window.to)}`;

/** The service against the previous window of the same length. Percentiles are histogram estimates. */
const serviceMetricsQuery = (id: string, window: AnalysisWindow) => {
  const previous = previousOf(window);
  return `timeseries ${serviceFigures(id, window)}
| fieldsAdd period = "current"
| append [
    timeseries ${serviceFigures(id, previous)}
    | fieldsAdd period = "previous"
  ]
| fields period, requests, failures, p50, p95`;
};

/** Buckets, to find the worst moment: the span scan is centred on it when the timeframe is long. */
const serviceSeriesQuery = (id: string, window: AnalysisWindow) => `timeseries { requests = sum(dt.service.request.count), failures = sum(dt.service.request.failure_count), p95 = percentile(dt.service.request.response_time, 95) }, filter: dt.entity.service == ${dqlString(id)}, ${between(window.from, window.to)}, interval: ${bucketMinutes(window)}m`;

const endpointsQuery = (id: string, window: AnalysisWindow) => `timeseries { requests = sum(dt.service.request.count, scalar: true), failures = sum(dt.service.request.failure_count, scalar: true) }, by: { endpoint.name }, filter: dt.entity.service == ${dqlString(id)}, ${between(window.from, window.to)}
| sort failures desc, requests desc
| limit 5
| fields endpoint.name, requests, failures`;

/** Where the service runs, from its own request metric: Kubernetes names and process groups. */
const serviceScopeQuery = (id: string, window: AnalysisWindow) => `timeseries requests = sum(dt.service.request.count, scalar: true), by: { k8s.namespace.name, k8s.workload.name, dt.entity.process_group }, filter: dt.entity.service == ${dqlString(id)}, ${between(window.from, window.to)}
| sort requests desc
| limit 10`;

/** Its hosts, from the classic model: the request metric carries no host for Kubernetes services. */
const serviceHostsQuery = (id: string) => `fetch dt.entity.service
| filter id == ${dqlString(id)}
| fields hosts = runs_on[dt.entity.host]`;

/** What the service calls, with their own failures - a callee failing at the same time points away from this node. */
const calleesQuery = (ids: string[], window: AnalysisWindow) => `timeseries { requests = sum(dt.service.request.count, scalar: true), failures = sum(dt.service.request.failure_count, scalar: true) }, by: { dt.entity.service }, filter: in(dt.entity.service, ${dqlArray(ids)}), ${between(window.from, window.to)}
| sort failures desc
| limit 10
| fields service = dt.entity.service, requests, failures`;

/**
 * Failed spans, grouped - the one raw-record scan here, deliberately: one service, at most two hours,
 * summarized, and only on a click. Grouped over the whole span window rather than sampled: a limited
 * sample missed the 1,547 failed calls that decided P-2611388. Server spans give the status and the
 * exception site; client spans give the downstream address that failed. Exception messages are left
 * out - they carry user data - and the code location stands in for them.
 */
const failedSpansQuery = (id: string, window: AnalysisWindow) => `fetch spans, ${between(window.from, window.to)}
| filter dt.entity.service == ${dqlString(id)}
| filter request.is_failed == true or span.status_code == "error"
| fieldsAdd ev = span.events[0]
| fieldsAdd exception = coalesce(ev[\`exception.type\`], if(isNotNull(ev[\`exception.file.full\`]), concat(ev[\`exception.file.full\`], ":", ev[\`exception.line_number\`])))
| summarize { spans = count(), first = min(start_time), last = max(start_time) }, by: { kind = span.kind, status = http.response.status_code, exception, target = server.address }
| sort spans desc
| limit 15`;

// ---- Hosts, process groups, workloads, RUM ------------------------------------------------------

const hostSeriesQuery = (id: string, window: AnalysisWindow) => {
  const previous = previousOf(window);
  return `timeseries { cpu = avg(dt.host.cpu.usage), memory = avg(dt.host.memory.usage), disk = max(dt.host.disk.used.percent) }, filter: dt.entity.host == ${dqlString(id)}, ${between(previous.from, window.to)}, interval: ${bucketMinutes(window)}m, union: true`;
};

/** Each disk's percent from bytes over the same buckets, for a host without the percent metric (Discovery mode). */
const hostDisksQuery = (id: string, window: AnalysisWindow) => {
  const previous = previousOf(window);
  return `timeseries { used = avg(dt.host.disk.used), avail = avg(dt.host.disk.avail) }, by: { dt.entity.disk }, filter: dt.entity.host == ${dqlString(id)}, ${between(previous.from, window.to)}, interval: ${bucketMinutes(window)}m
| fieldsAdd disk = 100 * used[] / (used[] + avail[])
| fields disk
| limit 50`;
};

const hostProcessesQuery = (id: string, window: AnalysisWindow) => `timeseries { cpu = avg(dt.process.cpu.usage), memory = avg(dt.process.memory.working_set_size) }, by: { dt.entity.process_group }, filter: dt.entity.host == ${dqlString(id)}, ${between(window.from, window.to)}, interval: ${bucketMinutes(window)}m
| fieldsAdd cpu_avg = arrayAvg(cpu), cpu_peak = arrayMax(cpu), memory_peak = arrayMax(memory)
| sort cpu_avg desc
| limit 5
| fields process_group = dt.entity.process_group, cpu_avg, cpu_peak, memory_peak`;

const processGroupQuery = (id: string, window: AnalysisWindow) => `timeseries { cpu = avg(dt.process.cpu.usage), memory = avg(dt.process.memory.working_set_size) }, by: { dt.entity.host }, filter: dt.entity.process_group == ${dqlString(id)}, ${between(window.from, window.to)}, interval: ${bucketMinutes(window)}m
| fieldsAdd cpu_avg = arrayAvg(cpu), cpu_peak = arrayMax(cpu), memory_peak = arrayMax(memory)
| sort cpu_peak desc
| limit 10
| fields host = dt.entity.host, cpu_avg, cpu_peak, memory_peak`;

/** Services in the process group, with their failures - which of them the red comes from. */
const servicesOfGroupQuery = (filter: string, window: AnalysisWindow) => `timeseries { requests = sum(dt.service.request.count, scalar: true), failures = sum(dt.service.request.failure_count, scalar: true) }, by: { dt.entity.service }, filter: ${filter}, ${between(window.from, window.to)}
| sort failures desc, requests desc
| limit 10
| fields service = dt.entity.service, requests, failures`;

/** CPU in millicores and memory in bytes, against the limits where containers set them. */
const workloadQuery = (namespace: string, workload: string, window: AnalysisWindow) => `timeseries { cpu = sum(dt.kubernetes.container.cpu_usage), cpu_limit = sum(dt.kubernetes.container.limits_cpu), throttled = sum(dt.kubernetes.container.cpu_throttled), memory = sum(dt.kubernetes.container.memory_working_set), memory_limit = sum(dt.kubernetes.container.limits_memory) }, filter: k8s.namespace.name == ${dqlString(namespace)} and k8s.workload.name == ${dqlString(workload)}, ${between(window.from, window.to)}, interval: ${bucketMinutes(window)}m, union: true
| fields cpu_avg = arrayAvg(cpu), cpu_peak = arrayMax(cpu), cpu_limit = arrayMax(cpu_limit), throttled_peak = arrayMax(throttled), memory_peak = arrayMax(memory), memory_limit = arrayMax(memory_limit)`;

/** New-RUM figures; a classic RUM application has none in Grail, which the prompt then says. */
const frontendQuery = (id: string, window: AnalysisWindow) => {
  const previous = previousOf(window);
  const figures = (range: AnalysisWindow) => `{ requests = sum(dt.frontend.request.count, scalar: true), errors = sum(dt.frontend.error.count, scalar: true) }, filter: dt.rum.application.entity == ${dqlString(id)}, ${between(range.from, range.to)}`;
  return `timeseries ${figures(window)}
| fieldsAdd period = "current"
| append [
    timeseries ${figures(previous)}
    | fieldsAdd period = "previous"
  ]
| fields period, requests, errors`;
};

// ---- Reading results -----------------------------------------------------------------------------

const num = (record: DqlRecord | undefined, field: string): number | null => {
  const value = record?.[field];
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
};
const str = (record: DqlRecord | undefined, field: string): string => {
  const value = record?.[field];
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
};
const strs = (record: DqlRecord | undefined, field: string): string[] => {
  const value = record?.[field];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : typeof value === "string" ? [value] : [];
};
const series = (record: DqlRecord | undefined, field: string): (number | null)[] => {
  const value = record?.[field];
  return Array.isArray(value) ? value.map((item) => (typeof item === "number" && Number.isFinite(item) ? item : null)) : [];
};
const count = (value: number | null) => (value === null ? "no data" : Math.round(value).toLocaleString("en-US"));
const percent = (value: number | null) => (value === null ? "no data" : `${value >= 10 ? value.toFixed(0) : value.toFixed(value >= 1 ? 1 : 2)}%`);
const ms = (micros: number | null) => (micros === null ? "no data" : micros >= 1_000_000 ? `${(micros / 1_000_000).toFixed(2)} s` : `${(micros / 1000).toFixed(micros >= 100_000 ? 0 : 1)} ms`);
const bytes = (value: number | null) => (value === null ? "no data" : value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(1)} GiB` : `${(value / 1024 ** 2).toFixed(0)} MiB`);
const change = (current: number | null, previous: number | null) => {
  if (current === null || previous === null) return "";
  if (previous === 0) return current === 0 ? " (unchanged)" : " (none before)";
  const delta = ((current - previous) / previous) * 100;
  return ` (${delta >= 0 ? "+" : ""}${delta.toFixed(0)}% vs previous)`;
};
/** "1 request", "9 requests". */
const counted = (value: number | null, noun: string) => `${count(value)} ${noun}${value === 1 ? "" : "s"}`;
const minute = (value: string) => (value ? `${value.slice(0, 16).replace("T", " ")} UTC` : "?");

/**
 * Values that Assist's personal-data check has rejected whole prompts over: IP addresses and URL
 * query strings. Host names of services and Kubernetes names have gone through; an address does not.
 */
const IP = /\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{0,4}\b/i;
export const safeValue = (value: string) => {
  if (!value) return value;
  if (IP.test(value)) return "an IP address";
  return value.replace(/[?#].*$/, "").replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, "an email address");
};

/** Index of the worst bucket: the most of `primary`, or of `fallback` when `primary` has nothing. */
export const worstBucket = (primary: (number | null)[], fallback: (number | null)[] = []): number | null => {
  const pick = (values: (number | null)[]) => {
    let best: number | null = null;
    values.forEach((value, index) => { if (value !== null && value > 0 && (best === null || value > (values[best] ?? 0))) best = index; });
    return best;
  };
  return pick(primary) ?? pick(fallback);
};

/** The span window: the timeframe when it is short enough, else two hours around the worst bucket. */
export const spanWindow = (window: AnalysisWindow, worst: number | null): AnalysisWindow => {
  if (window.to - window.from <= SPAN_WINDOW_MS) return window;
  const bucket = bucketMinutes(window) * 60_000;
  const centre = worst === null ? window.to - SPAN_WINDOW_MS / 2 : window.from + worst * bucket + bucket / 2;
  const from = Math.max(window.from, Math.min(centre - SPAN_WINDOW_MS / 2, window.to - SPAN_WINDOW_MS));
  return { from, to: from + SPAN_WINDOW_MS };
};

// ---- The plan ------------------------------------------------------------------------------------

/** What the first stage learned that the second needs. */
export type Discovered = { scope: { namespaces: string[]; workloads: string[]; processGroups: string[]; hosts: string[] }; spans: AnalysisWindow | null; ids: string[] };

/** The first queries: everything that needs only the node itself. */
export const firstStage = (target: AnalysisTarget, window: AnalysisWindow, callees: string[]): Step[] => {
  switch (target.kind) {
    case "service": return [
      { key: "metrics", label: "Service metrics", query: serviceMetricsQuery(target.id, window) },
      { key: "series", label: "Worst moment", query: serviceSeriesQuery(target.id, window) },
      { key: "endpoints", label: "Endpoints", query: endpointsQuery(target.id, window) },
      { key: "scope", label: "Where it runs", query: serviceScopeQuery(target.id, window) },
      { key: "hosts", label: "Hosts", query: serviceHostsQuery(target.id) },
      ...(callees.length > 0 ? [{ key: "callees", label: "Callees", query: calleesQuery(callees, window) }] : []),
    ];
    case "host": return [
      { key: "hostSeries", label: "Host resources", query: hostSeriesQuery(target.id, window) },
      { key: "hostDisks", label: "Disks", query: hostDisksQuery(target.id, window) },
      { key: "processes", label: "Processes", query: hostProcessesQuery(target.id, window) },
      { key: "services", label: "Services", query: servicesOfGroupQuery(`dt.entity.host == ${dqlString(target.id)}`, window) },
    ];
    case "processGroup": return [
      { key: "group", label: "Process resources", query: processGroupQuery(target.id, window) },
      { key: "services", label: "Services", query: servicesOfGroupQuery(`dt.entity.process_group == ${dqlString(target.id)}`, window) },
    ];
    case "workload": return [
      { key: "workload", label: "Containers", query: workloadQuery(target.namespace, target.workload, window) },
      { key: "services", label: "Services", query: servicesOfGroupQuery(`k8s.namespace.name == ${dqlString(target.namespace)} and k8s.workload.name == ${dqlString(target.workload)}`, window) },
    ];
    case "rum": return [
      { key: "frontend", label: "Frontend", query: frontendQuery(target.id, window) },
    ];
  }
};

/** What the first stage tells the second: the log scope, the hosts, the span window, the ids to look up events for. */
export const discover = (target: AnalysisTarget, window: AnalysisWindow, results: Map<string, DqlRecord[]>): Discovered => {
  const scope = { namespaces: [] as string[], workloads: [] as string[], processGroups: [] as string[], hosts: [] as string[] };
  let spans: AnalysisWindow | null = null;
  const ids: string[] = [];
  const add = (list: string[], value: string) => { if (value && !list.includes(value)) list.push(value); };
  if (target.kind === "service") {
    ids.push(target.id);
    for (const record of results.get("scope") ?? []) {
      add(scope.namespaces, str(record, "k8s.namespace.name"));
      add(scope.workloads, str(record, "k8s.workload.name"));
      add(scope.processGroups, str(record, "dt.entity.process_group"));
    }
    for (const record of results.get("hosts") ?? []) for (const host of strs(record, "hosts")) add(scope.hosts, host);
    const series0 = results.get("series")?.[0];
    spans = spanWindow(window, worstBucket(series(series0, "failures"), series(series0, "requests")));
  } else if (target.kind === "host") {
    ids.push(target.id);
    scope.hosts.push(target.id);
  } else if (target.kind === "processGroup") {
    ids.push(target.id);
    scope.processGroups.push(target.id);
    for (const record of results.get("group") ?? []) add(scope.hosts, str(record, "host"));
  } else if (target.kind === "workload") {
    scope.namespaces.push(target.namespace);
    scope.workloads.push(target.workload);
  } else {
    ids.push(target.id);
  }
  for (const id of [...scope.processGroups, ...scope.hosts].slice(0, 12)) add(ids, id);
  return { scope, spans, ids };
};

/** The second queries: logs, spans, host resources, events and problems, which need the first stage. */
export const secondStage = (target: AnalysisTarget, window: AnalysisWindow, found: Discovered): Step[] => {
  const logScope = target.kind === "rum" ? null : logScopeFilter(found.scope);
  const workload = target.kind === "workload" ? { namespace: target.namespace, workload: target.workload } : undefined;
  return [
    ...(target.kind === "service" && found.spans ? [{ key: "spans", label: "Failed spans", query: failedSpansQuery(target.id, found.spans) }] : []),
    ...(logScope ? [{ key: "logs", label: "Error logs", query: logsQuery(logScope, window) }] : []),
    ...((target.kind === "service" || target.kind === "processGroup") && found.scope.hosts.length > 0 ? [{ key: "hostResources", label: "Host resources", query: hostResourcesQuery(found.scope.hosts.slice(0, 10), window) }] : []),
    { key: "events", label: "Davis events", query: eventsQuery(found.ids, window, workload) },
    ...(found.ids.length > 0 ? [{ key: "problems", label: "Problems (7 days)", query: problemsQuery(found.ids, window) }] : []),
  ];
};

// ---- Evidence lines ------------------------------------------------------------------------------

export type Evidence = { title: string; lines: string[] };
const nodeLabel = (target: AnalysisTarget) => (target.kind === "workload" ? `Kubernetes workload ${target.namespace}/${target.workload}` : `${{ service: "service", host: "host", processGroup: "process group", rum: "RUM application" }[target.kind]} ${target.id}`);

/** Reads every result into short lines of figures - ids, counts, Kubernetes names and code locations only. */
export const evidenceOf = (target: AnalysisTarget, window: AnalysisWindow, found: Discovered, results: Map<string, DqlRecord[]>, failed: Map<string, string>): Evidence[] => {
  const sections: Evidence[] = [];
  const bucket = bucketMinutes(window);
  const at = (index: number | null) => (index === null ? "?" : minute(iso(window.from + index * bucket * 60_000)));
  const push = (title: string, lines: string[]) => { if (lines.length > 0) sections.push({ title, lines }); };

  if (target.kind === "service") {
    const current = results.get("metrics")?.find((record) => str(record, "period") === "current");
    const previous = results.get("metrics")?.find((record) => str(record, "period") === "previous");
    const requests = num(current, "requests");
    const failures = num(current, "failures") ?? 0;
    const rate = requests ? (failures * 100) / requests : null;
    const previousRequests = num(previous, "requests");
    const previousRate = previousRequests ? ((num(previous, "failures") ?? 0) * 100) / previousRequests : null;
    // No record for the previous window means no requests in it, not missing data.
    const lines = previous ? [
      `Requests ${count(requests)}${change(requests, previousRequests)}; failed ${count(failures)} (previous ${count(num(previous, "failures"))}); failure rate ${percent(rate)} (previous ${percent(previousRate)}).`,
      `Response time p50 ${ms(num(current, "p50"))}, p95 ${ms(num(current, "p95"))} (previous p50 ${ms(num(previous, "p50"))}, p95 ${ms(num(previous, "p95"))}; histogram estimates).`,
    ] : [
      `Requests ${count(requests)}; failed ${count(failures)}; failure rate ${percent(rate)}. The previous window of the same length had no requests.`,
      `Response time p50 ${ms(num(current, "p50"))}, p95 ${ms(num(current, "p95"))} (histogram estimates).`,
    ];
    const s = results.get("series")?.[0];
    const fails = series(s, "failures");
    const worstFail = worstBucket(fails);
    if (worstFail !== null) lines.push(`Most failures in one ${bucket}-minute bucket: ${count(fails[worstFail])} at ${at(worstFail)}; failures in ${fails.filter((value) => (value ?? 0) > 0).length} of ${fails.length} buckets.`);
    const p95 = series(s, "p95");
    const worstSlow = worstBucket(p95);
    if (worstSlow !== null) lines.push(`Slowest bucket p95 ${ms(p95[worstSlow])} at ${at(worstSlow)}.`);
    push("Service metrics (dt.service.request.*)", lines);
    push("Endpoints by failures", (results.get("endpoints") ?? []).map((record) => `${safeValue(str(record, "endpoint.name")) || "(no endpoint)"}: ${counted(num(record, "requests"), "request")}, ${count(num(record, "failures"))} failed.`));
    push("Callees in the flow (their own requests and failures)", (results.get("callees") ?? []).map((record) => `${str(record, "service")}: ${counted(num(record, "requests"), "request")}, ${count(num(record, "failures"))} failed.`));
    const spans = results.get("spans");
    if (spans && found.spans) {
      push(`Failed spans, ${minute(iso(found.spans.from))} to ${minute(iso(found.spans.to))} (spans are sampled - volumes come from the metrics)`,
        spans.length === 0 ? ["0 failed spans in this window."] : spans.map((record) => `${str(record, "kind") || "?"} span, status ${str(record, "status") || "none"}${str(record, "exception") ? `, exception at ${safeValue(str(record, "exception"))}` : ""}${str(record, "target") ? `, server.address ${safeValue(str(record, "target"))}` : ""}: ${counted(num(record, "spans"), "span")}, ${minute(str(record, "first"))} to ${minute(str(record, "last"))}.`));
    }
  }
  if (target.kind === "host") {
    const s = results.get("hostSeries")?.[0];
    const half = (values: (number | null)[]) => [values.slice(0, Math.floor(values.length / 2)), values.slice(Math.floor(values.length / 2))] as const;
    const stat = (values: (number | null)[]) => {
      const real = values.filter((value): value is number => value !== null);
      return real.length === 0 ? { avg: null, peak: null } : { avg: real.reduce((sum, value) => sum + value, 0) / real.length, peak: Math.max(...real) };
    };
    // Discovery mode has no disk percent: the fullest disk per bucket from the per-disk bytes instead.
    const disks = (results.get("hostDisks") ?? []).map((record) => series(record, "disk"));
    const fromBytes = disks.length === 0 ? [] : disks[0].map((_, index) => {
      const values = disks.map((disk) => disk[index]).filter((value): value is number => value !== null && value !== undefined);
      return values.length === 0 ? null : Math.max(...values);
    });
    const seriesOf = (metric: "cpu" | "memory" | "disk") => {
      const values = series(s, metric);
      return metric === "disk" && values.every((value) => value === null) ? fromBytes : values;
    };
    const lines = (["cpu", "memory", "disk"] as const).map((metric) => {
      const [before, now] = half(seriesOf(metric));
      const a = stat(now); const b = stat(before);
      const worst = worstBucket(now);
      return `${metric === "disk" ? "Fullest disk" : metric.toUpperCase() === "CPU" ? "CPU" : "Memory"}: average ${percent(a.avg)}, peak ${percent(a.peak)}${worst !== null ? ` at ${at(worst)}` : ""} (previous window average ${percent(b.avg)}, peak ${percent(b.peak)}).`;
    });
    push("Host resources (dt.host.*)", lines);
    push("Process groups on the host by CPU", (results.get("processes") ?? []).map((record) => `${str(record, "process_group")}: CPU average ${percent(num(record, "cpu_avg"))}, peak ${percent(num(record, "cpu_peak"))}, memory peak ${bytes(num(record, "memory_peak"))}.`));
  }
  if (target.kind === "processGroup") {
    push("Process resources per host (dt.process.*)", (results.get("group") ?? []).map((record) => `${str(record, "host")}: CPU average ${percent(num(record, "cpu_avg"))}, peak ${percent(num(record, "cpu_peak"))}, memory peak ${bytes(num(record, "memory_peak"))}.`));
  }
  if (target.kind === "workload") {
    const record = results.get("workload")?.[0];
    const cpuLimit = num(record, "cpu_limit"); const memoryLimit = num(record, "memory_limit");
    push("Containers (dt.kubernetes.container.*, summed over the workload)", record ? [
      `CPU average ${count(num(record, "cpu_avg"))} mcores, peak ${count(num(record, "cpu_peak"))} mcores${cpuLimit ? ` of a ${count(cpuLimit)} mcore limit` : ", no CPU limit"}; throttled peak ${count(num(record, "throttled_peak"))}.`,
      `Memory peak ${bytes(num(record, "memory_peak"))}${memoryLimit ? ` of a ${bytes(memoryLimit)} limit` : ", no memory limit"}.`,
    ] : ["No container metrics - the workload is not monitored as Kubernetes here."]);
  }
  if (target.kind === "host" || target.kind === "processGroup" || target.kind === "workload") {
    push("Services here by failures", (results.get("services") ?? []).map((record) => `${str(record, "service")}: ${counted(num(record, "requests"), "request")}, ${count(num(record, "failures"))} failed.`));
  }
  if (target.kind === "rum") {
    const current = results.get("frontend")?.find((record) => str(record, "period") === "current");
    const previous = results.get("frontend")?.find((record) => str(record, "period") === "previous");
    push("Frontend (dt.frontend.*)", num(current, "requests") === null
      ? ["No new-RUM metrics: a classic RUM application, whose figures are not in Grail. Its backend services are in the flow."]
      : [`Requests ${count(num(current, "requests"))}${change(num(current, "requests"), num(previous, "requests"))}; frontend errors ${count(num(current, "errors"))} (previous ${count(num(previous, "errors"))}).`]);
  }
  if (target.kind === "service" || target.kind === "processGroup") {
    push("Hosts it runs on", (results.get("hostResources") ?? []).map((record) => `${str(record, "host")}: CPU average ${percent(num(record, "cpu_avg"))}, peak ${percent(num(record, "cpu_peak"))}; memory peak ${percent(num(record, "memory_peak"))}; fullest disk ${percent(num(record, "disk_peak"))}.`));
  }
  const logScope = target.kind === "rum" ? null : logScopeFilter(found.scope);
  if (logScope) {
    const logs = results.get("logs") ?? [];
    const lines = (period: string) => logs.filter((record) => str(record, "period") === period);
    const total = (period: string) => lines(period).reduce((sum, record) => sum + (num(record, "lines") ?? 0), 0);
    push(`Error logs, filtered by ${logScope.label}`, failed.has("logs") ? [`Not counted: ${failed.get("logs") ?? ""}`] : total("current") + total("previous") === 0
      ? ["0 error lines in this window and the previous one - logs are not collected for this scope or show no errors; do not search further."]
      : [`${count(total("current"))} error lines (previous window ${count(total("previous"))}).`, ...lines("current").map((record) => `${str(record, "loglevel") || "no level"}: ${count(num(record, "lines"))}, ${minute(str(record, "first"))} to ${minute(str(record, "last"))}.`)]);
  }
  const events = results.get("events");
  if (events && events.length === 0) push("Davis events in the window", ["None - no restart, deployment, configuration change or alert on it or its hosts."]);
  else push("Davis events in the window", (events ?? []).map((record) => `${str(record, "event.type")} "${safeValue(str(record, "event.name"))}": ${count(num(record, "events"))}, ${minute(str(record, "first"))} to ${minute(str(record, "last"))}.`));
  const problems = results.get("problems");
  if (problems) push(`Davis problems on it, last ${PROBLEM_DAYS} days`, problems.length === 0 ? ["None."] : problems.map((record) => `${str(record, "display_id")} "${safeValue(str(record, "name"))}" ${str(record, "status")}, ${minute(str(record, "start"))}${str(record, "end") ? ` to ${minute(str(record, "end"))}` : ""}.`));
  for (const [key, message] of failed) if (key !== "logs") sections.push({ title: `Not collected: ${key}`, lines: [message.slice(0, 200)] });
  return sections;
};

/** Open problems among the evidence, for the Blast radius link. */
export const openProblems = (results: Map<string, DqlRecord[]>): string[] => (results.get("problems") ?? []).filter((record) => str(record, "status") === "ACTIVE").map((record) => str(record, "display_id")).filter(Boolean);

// ---- The prompt ----------------------------------------------------------------------------------

/** The drill-down asked of Assist, by node kind: what the app could not do with counts alone. */
const DRILL: Record<AnalysisTarget["kind"], string> = {
  service: "Take the largest failed-span group: fetch a few of those spans (same service, window, status and exception), read their span events and the downstream calls in the same traces, and say where the failure starts.",
  host: "Find what drove the resource: the process groups above over time, and whether the services here slowed or failed at the same moment.",
  processGroup: "Find whether the process itself or its hosts are the cause: its resources over time, restarts or crashes in the events, and its services' failures at the same moment.",
  workload: "Find whether the containers are short of CPU or memory (throttling, the limit, restarts in the events) and whether the services in the workload failed at the same moment.",
  rum: "With new-RUM figures above, use user.events for this application (time field start_time) to find the failing pages or requests, then the backend services they call. A classic RUM application has no user data in Grail: analyze the backend services it calls instead.",
};

/**
 * The question for Assist: the flag, the evidence in figures, then a short drill-down with the same
 * answer shape and rules as the problem prompt - significance first, evidence with record counts, a
 * confidence, times in the user's zone, the whole answer as one message.
 */
export const nodePrompt = (target: AnalysisTarget, reason: FlagReason, window: AnalysisWindow, evidence: Evidence[], neighbours: Neighbour[], language: string | null, zone: string | null): string => {
  const offset = zone ? utcOffset(window.from, zone) : null;
  const around = neighbours.slice(0, 8).map((neighbour) => `${neighbour.relation} ${neighbour.id} (${neighbour.state})`);
  return [
    `Analyze why ${nodeLabel(target)} is flagged on the Ops Navigator topology, ${isoMinute(window.from)} to ${isoMinute(window.to)}.`,
    `Flag: ${reason.text}.`,
    around.length > 0 ? `In the flow it ${around.join("; ")}.` : "",
    "The app has already run these queries; do not repeat them - query only to verify a figure or to drill down:",
    ...evidence.flatMap((section) => [`${section.title}:`, ...section.lines.map((line) => `- ${line}`)]),
    "Steps, about 8 queries in all; when calls run low, answer with what you have:",
    "1) Is it significant? Weigh the request volume and the previous window. With only a handful of failures or requests, say it is not a meaningful anomaly unless other evidence agrees.",
    `2) ${DRILL[target.kind]}`,
    "3) If the error-log count above is not 0, or it was not counted, read the error lines in that scope around the worst moment yourself.",
    "4) Decide where the cause is: this node, something it calls (failing client spans, a failing callee), its infrastructure (CPU, memory, disk), or a change (deployment, restart or configuration events).",
    "Rules: every claim cites the query behind it and its record count, 0 included. A wrong field name returns 0 rows without an error - check the name before treating 0 as evidence. Do not conclude beyond the data; if the evidence disagrees, say so. Entities by their ids as given.",
    "Answer: start with a one-sentence Verdict (is there a real problem, what, where, since when); then significance; timeline from the earliest anomaly; cause with evidence and DQL; impact; what to do now; confidence (high, medium or low) and why.",
    "Write the whole answer as one final message: it is read on its own, so never refer to an earlier message, and add no closing summary after it.",
    zone ? `Give every time in ${zone}${offset ? ` (${offset})` : ""} with its zone label. Query results are in UTC: convert each one before labelling it${offset ? ` (add ${offset.replace("UTC", "")})` : ""}.` : "",
    answerLanguageLine(language),
  ].filter(Boolean).join("\n");
};
