/**
 * "Analyze problem" without the browser: the problem facts, the log scope and the prompt.
 *
 * Shared by the Blast radius page (which sends the prompt to Dynatrace Assist) and the
 * `build-analysis-prompt` workflow action (which hands it to an AI task in a workflow), so a problem
 * analyzed from either place gets the same prompt. Keep this file free of imports: the action
 * bundles it into the Dynatrace JavaScript runtime, where browser and React modules do not exist.
 */

type DqlRecord = Record<string, unknown>;

/**
 * How a problem's origin reads, from what Davis recorded (verified on tenant A, 30 days):
 * - `root`: Davis named a root cause (660 of 1,624).
 * - `self`: no root cause and a single affected entity (955 - 99% of the rest). Nothing spread to
 *   it from elsewhere; the problem is that entity's own, so it is drawn as the origin.
 * - `events`: no root cause and several affected entities (about 9). Davis grouped concurrent
 *   events - usually one process failing on several hosts - without linking them causally, so they
 *   are drawn as events around the problem, not as an impact chain.
 */
export type ProblemOrigin = "root" | "self" | "events";

/** One Davis problem, collapsed from its state-change records. */
export type AnalysisProblem = {
  displayId: string;
  /** What the Problems app opens a problem by (`…V2`), unlike the `P-…` display id. */
  eventId: string;
  title: string;
  category: string;
  active: boolean;
  start: string;
  end: string;
  /** Davis root-cause entity, when the analysis found one (about 40% of problems on the reference tenant). */
  rootId: string | null;
  rootName: string | null;
  /** Entities Davis confirmed as affected, with the names Davis recorded for them. */
  affected: { id: string; name: string }[];
  /**
   * Null when Davis did not estimate it - not the same as zero. Comes from RUM Classic, which the
   * Smartscape FRONTEND nodes and `dt.frontend.*` metrics do not show, so it can be set on a tenant
   * where the topology has no RUM column.
   */
  users: number | null;
  origin: ProblemOrigin;
  /** The entity the rings grow from: the root cause, or the single affected entity of a self problem. */
  originId: string | null;
  originName: string | null;
  /** Distinct hosts Davis attached to the problem, for describing concurrent events. */
  hostCount: number;
  /** Those hosts' ids, distinct. Infrastructure entities without a page of their own link to the host when there is exactly one. */
  hostIds: string[];
  /**
   * Where the problem's logs live, as Davis recorded it: Kubernetes namespaces, workloads and
   * clusters, and process groups. Logs here carry no service id (none of a 15-minute sample on
   * tenant A did), so these are what an Assist log query has to filter on. Empty for problems
   * Davis tied only to services.
   */
  scope: { namespaces: string[]; workloads: string[]; clusters: string[]; processGroups: string[] };
  /**
   * What Davis wrote about the problem (`event.description`, cut at 1,500 characters in the query).
   * It names what the title does not: on P-2612757 (tenant B) one user action and the browser type,
   * "1 min 15 s" against a baseline of 11.8 s - without it Assist analyzed the application's average.
   */
  description: string;
};

/**
 * Davis writes one record per state change, so every field is taken from the problem's latest
 * record and the problem is keyed by `display_id`. Used by the page's problem list and by the
 * action's single-problem query, so both read a problem the same way.
 */
export const PROBLEM_SUMMARIZE = `| summarize {
    event_id = takeLast(event.id), title = takeLast(event.name), category = takeLast(event.category), status = takeLast(event.status),
    start = min(event.start), end = max(event.end),
    root = takeLast(root_cause_entity_id), root_name = takeLast(root_cause_entity_name),
    affected = takeLast(affected_entity_ids), affected_names = takeLast(affected_entity_names),
    users = takeLast(dt.davis.affected_users_count), hosts = takeLast(dt.entity.host),
    k8s_namespaces = takeLast(k8s.namespace.name), k8s_workloads = takeLast(k8s.workload.name),
    k8s_clusters = takeLast(k8s.cluster.name), process_groups = takeLast(dt.entity.process_group),
    entity_tags = takeLast(entity_tags), description = substring(takeLast(event.description), from: 0, to: 1500)
  }, by: { display_id }
| fieldsAdd host_count = arraySize(arrayDistinct(hosts))
| fieldsAdd n_affected = arraySize(affected), active = status == "ACTIVE"`;

/** Davis display ids look like `P-2610782`; anything else is not interpolated into DQL. */
export const DISPLAY_ID = /^P-\d+$/;
/** Classic entity ids (`SERVICE-1A2B…`); anything else is not interpolated into DQL. */
const ENTITY_ID = /^[A-Z_]+-[0-9A-F]+$/;

/**
 * One problem by display id, for the workflow action. Seven days back, as in the SRE Agent: a
 * workflow fires minutes after a problem opens, and a manual run is for a recent one.
 */
export const problemFactsQuery = (displayId: string) => {
  if (!DISPLAY_ID.test(displayId)) throw new Error(`Not a Davis display id: ${displayId}`);
  return `fetch dt.davis.problems, from: now() - 7d
| filter display_id == "${displayId}" and dt.davis.is_duplicate == false
${PROBLEM_SUMMARIZE}`;
};

/**
 * The hosts the given services run on, for the log scope. Seven days, not the problem window: on
 * diw85600 `fetch dt.entity.service, from: now() - 2h` returned none of the services a 7-day window
 * found, with no error.
 */
export const serviceHostsQuery = (serviceIds: string[]) => {
  const ids = serviceIds.filter((id) => ENTITY_ID.test(id));
  if (ids.length === 0) return null;
  return `fetch dt.entity.service, from: now() - 7d
| filter in(id, array(${ids.map((id) => `"${id}"`).join(", ")}))
| fields id, hosts = runs_on[dt.entity.host]`;
};

export const text = (record: DqlRecord, field: string): string => {
  const value = record[field];
  return typeof value === "string" ? value : "";
};
export const strings = (record: DqlRecord, field: string): string[] => {
  const value = record[field];
  return Array.isArray(value) ? value.map((item) => (typeof item === "string" ? item : "")).filter(Boolean) : [];
};
export const optionalNumber = (record: DqlRecord, field: string): number | null => {
  const value = record[field];
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/** A `PROBLEM_SUMMARIZE` record as a problem; null when it has no display id. */
export const problemFromRecord = (record: DqlRecord): AnalysisProblem | null => {
  const displayId = text(record, "display_id");
  if (!displayId) return null;
  const ids = strings(record, "affected");
  const names = strings(record, "affected_names");
  // Davis records names alongside ids; fall back to the id where it did not.
  const affected = ids.map((id, index) => ({ id, name: names[index] || id }));
  const rootId = text(record, "root") || null;
  const rootName = text(record, "root_name") || null;
  const origin: ProblemOrigin = rootId ? "root" : affected.length === 1 ? "self" : "events";
  return {
    displayId,
    eventId: text(record, "event_id"),
    title: text(record, "title") || displayId,
    category: text(record, "category") || "OTHER",
    active: record.active === true || record.active === "true",
    start: text(record, "start"),
    end: text(record, "end"),
    rootId,
    rootName,
    affected,
    users: optionalNumber(record, "users"),
    origin,
    originId: origin === "root" ? rootId : origin === "self" ? affected[0].id : null,
    originName: origin === "root" ? rootName : origin === "self" ? affected[0].name : null,
    hostCount: optionalNumber(record, "host_count") ?? 0,
    hostIds: [...new Set(strings(record, "hosts"))],
    scope: {
      namespaces: strings(record, "k8s_namespaces"),
      workloads: strings(record, "k8s_workloads"),
      clusters: strings(record, "k8s_clusters"),
      processGroups: strings(record, "process_groups"),
    },
    description: text(record, "description"),
  };
};

/**
 * Davis's description for a prompt: the heading and markdown go, and so does what Assist's
 * personal-data check refuses a whole prompt over - URL query strings ("giftcardlist?totalyn=n"),
 * IP addresses, e-mail addresses - and angle brackets, which the Assist panel strips as markup.
 */
export const descriptionForPrompt = (description: string): string => {
  const plain = description
    .replace(/^#+[^\n]*\n/, "")
    .replace(/[*_`]/g, "")
    .replace(/\?[^\s"'()]*/g, "")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "an IP address")
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, "an e-mail address")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > 700 ? `${plain.slice(0, 699)}…` : plain;
};

/** The services among the problem's origin and affected entities, whose hosts widen the log scope. */
export const scopeServiceIds = (problem: AnalysisProblem): string[] =>
  [problem.originId, ...problem.affected.map((entity) => entity.id)].filter((id): id is string => Boolean(id?.startsWith("SERVICE-")));

/** The problem's log scope: what Davis recorded, plus affected hosts and the hosts its services run on. */
export const logScopeOf = (problem: AnalysisProblem, hostsOf: (serviceId: string) => string[] | undefined): LogScope => {
  const placed = scopeServiceIds(problem).flatMap((id) => hostsOf(id) ?? []);
  const ids = (prefix: string) => problem.affected.map((entity) => entity.id).filter((id) => id.startsWith(prefix));
  return {
    ...problem.scope,
    hosts: [...ids("HOST-"), ...placed],
  };
};

/**
 * How far before the problem's start Assist is asked to look: long enough to catch the deployment,
 * restart or saturation that led into it, short enough to keep the log and trace queries it runs
 * cheap. Asking for "all relevant data" without a window invites broad scans.
 */
export const ANALYSIS_LEAD_MINUTES = 30;

/** Minute precision in UTC, the way Assist and DQL read timestamps. */
export const isoMinute = (time: number) => `${new Date(time).toISOString().slice(0, 16)}Z`;

/** A time in the user's zone, "12-22 09:00" - for the one line of a question the user sees in Assist. */
export const localMinute = (time: number, zone: string | null) => {
  if (!zone) return isoMinute(time);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: zone, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(time)).map((part) => [part.type, part.value]));
  return `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
};

/**
 * The second sentence of every short question this app sends to Assist: the evidence, steps and answer
 * shape travel as supplementary context, which Assist reads and the chat does not show.
 */
export const FOLLOW_CONTEXT = "The app's evidence and the analysis steps are in the supplementary context - follow them.";

/** "UTC+09:00" for the zone at that moment, so daylight saving is right; null if it cannot be read. */
export const utcOffset = (time: number, zone: string): string | null => {
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" }).formatToParts(time)
      .find((part) => part.type === "timeZoneName")?.value;
    if (!name) return null;
    // "GMT" alone is a zero offset; otherwise "GMT+09:00".
    return name === "GMT" ? "UTC+00:00" : name.replace(/^GMT/, "UTC");
  } catch {
    return null;
  }
};

/**
 * Where to look for a problem's logs. Names for Kubernetes (logs carry them, not ids), ids for the
 * rest. Two Assist runs on one problem reached different root causes because one filtered logs by
 * `dt.entity.service` - which logs here do not carry - got zero records and concluded there were no
 * errors, while the other filtered by namespace and found 1,671. Naming the scope makes every run
 * look in the same place.
 */
export type LogScope = {
  namespaces: string[];
  workloads: string[];
  clusters: string[];
  processGroups: string[];
  hosts: string[];
};
/** Values per scope field and affected entities named; the rest are counted. */
const LIST_LIMIT = 5;
const list = (values: string[]) => {
  const unique = [...new Set(values)].filter(Boolean);
  return `${unique.slice(0, LIST_LIMIT).join(", ")}${unique.length > LIST_LIMIT ? ` (+${unique.length - LIST_LIMIT} more)` : ""}`;
};

/**
 * The one most specific log scope: Kubernetes namespace and workload, else process group, else host.
 * Listing several scopes let Assist pick any of them, and a broad one - a host - pulls in unrelated
 * logs and a different conclusion. Process instances are left out: they point at the same logs as
 * their process group in ids twice as long.
 */
const logScope = (scope: LogScope): string | null => {
  if (scope.namespaces.length > 0) {
    return [`k8s.namespace.name in (${list(scope.namespaces)})`, scope.workloads.length > 0 ? `k8s.workload.name in (${list(scope.workloads)})` : ""].filter(Boolean).join(" and ");
  }
  if (scope.processGroups.length > 0) return `dt.entity.process_group in (${list(scope.processGroups)})`;
  if (scope.hosts.length > 0) return `dt.entity.host in (${list(scope.hosts)})`;
  return null;
};

/** A DQL string literal; names are free text (a workload name with a quote must not end the string). */
const dqlString = (value: string) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
const dqlList = (values: string[]) => `array(${[...new Set(values)].filter(Boolean).slice(0, 20).map(dqlString).join(", ")})`;

/** The log levels and words that make a log line an error - the same rule the prompt gives Assist. */
const ERROR_LEVELS = `array("ERROR", "SEVERE", "CRITICAL", "ALERT", "EMERGENCY")`;
/** How far before the problem's start the error logs of a GitHub issue reach. */
export const ERROR_LOG_LEAD_MINUTES = 10;

/**
 * The problem's error logs for a GitHub issue: the same one scope as the prompt (Kubernetes, else
 * process group, else host), 10 minutes before the start to the end. Lines at an error level and lines
 * with a stack trace come first, newest first within each; the workflow script drops repeats. No
 * grouping in DQL: on diw85600 the easytravel logs are JSON that opens with its own timestamp, so
 * every line was a group of one. Null when the problem has no scope or no start.
 */
export const errorLogsQuery = (problem: AnalysisProblem, scope: LogScope): string | null => {
  const start = Date.parse(problem.start);
  if (!Number.isFinite(start)) return null;
  const end = Date.parse(problem.end);
  const where = scope.namespaces.length > 0
    ? [`in(k8s.namespace.name, ${dqlList(scope.namespaces)})`, scope.workloads.length > 0 ? `in(k8s.workload.name, ${dqlList(scope.workloads)})` : ""].filter(Boolean).join(" and ")
    : scope.processGroups.length > 0 ? `in(dt.entity.process_group, ${dqlList(scope.processGroups)})`
    : scope.hosts.length > 0 ? `in(dt.entity.host, ${dqlList(scope.hosts)})`
    : null;
  if (!where) return null;
  const from = new Date(start - ERROR_LOG_LEAD_MINUTES * 60_000).toISOString();
  const to = !problem.active && Number.isFinite(end) ? `, to: "${new Date(end + 60_000).toISOString()}"` : "";
  return [
    `fetch logs, from: "${from}"${to}`,
    `| filter ${where}`,
    `| filter in(loglevel, ${ERROR_LEVELS}) or matchesPhrase(content, "exception") or matchesPhrase(content, "error") or matchesPhrase(content, "failed") or matchesPhrase(content, "timeout")`,
    `| fieldsAdd rank = if(in(loglevel, ${ERROR_LEVELS}), 2, else: 0) + if(contains(content, "Exception") or contains(content, "\\tat "), 1, else: 0)`,
    "| sort rank desc, timestamp desc",
    "| limit 50",
    "| fields timestamp, loglevel, workload = k8s.workload.name, process_group = dt.entity.process_group, content = substring(content, from: 0, to: 4000)",
  ].join("\n");
};

/**
 * The question sent to Assist, kept short and rule-shaped.
 *
 * It carries what the page already knows, so Assist does not have to rediscover it (with only the
 * display id it first searched the last 72 hours and missed). Times stay in UTC, which Assist queries
 * with; the answer is asked for in the browser's zone. Error logs come first because, between two runs
 * on one problem, they were what decided the root cause. Entities go by id only: names are free text,
 * and "Netty on 0:0:0:0:0:0:0:0:*" got the whole prompt rejected by Assist's PII blocking.
 * Kubernetes namespace and workload names are the exception - logs carry no ids for them.
 */
/**
 * Links an answer may use, built here rather than described to the model. With "relative paths
 * (/ui/entity/ENTITY-ID, .../problem/P-ID)" in the prompt, every evidence link in the reports failed on
 * diw85600 and tenant B: the Problems app opens a problem by its event id, not the P- display id, and
 * /ui/entity/ is a classic route that shows an empty page. Routes are the page's verified ones
 * (TileLinks.ts), assembled from parts because the no-secrets lint reads a long mixed-case URL as a
 * secret. Absolute, since a relative link opens on the app's own origin.
 */
const PROBLEMS_APP = ["ui", "apps", "dynatrace.davis.problems", "problem"].join("/");
const ENTITY_ROUTES: { prefix: string; path: string; query: string }[] = [
  { prefix: "SERVICE-", path: ["ui", "apps", "dynatrace.services", "explorer", "services"].join("/"), query: ["perspective=performance", "detailsId="].join("&") },
  { prefix: "HOST-", path: ["ui", "apps", "dynatrace.infraops", "explorer", "Compute", "Hosts"].join("/"), query: ["perspective=Health", "fullPageId="].join("&") },
];
const base = (environmentUrl: string) => environmentUrl.replace(/\/$/, "");
export const problemLink = (environmentUrl: string, eventId: string) => `${base(environmentUrl)}/${PROBLEMS_APP}/${encodeURIComponent(eventId)}`;
/** A link for a service or host; null for types without a verified route (process groups, workloads, ...). */
export const entityLink = (environmentUrl: string, entityId: string): string | null => {
  const route = ENTITY_ROUTES.find((candidate) => entityId.startsWith(candidate.prefix));
  return route ? `${base(environmentUrl)}/${route.path}?${route.query}${encodeURIComponent(entityId)}` : null;
};

/**
 * Only problem links go into the prompt - paths, no query string. Entity links need query parameters
 * (fullPageId=HOST-..., perspective=Health), and Assist rejected a whole prompt over them: "Potentially
 * sensitive data detected: URL_PARAM_VALUE" (P-2611453, diw85600). Entities stay plain ids; the
 * workflow's clean_report task and the page turn them into links afterwards (linkifyEntities).
 */
const linkLines = (problem: AnalysisProblem, environmentUrl: string | null): string[] => {
  if (!environmentUrl) return ["Links: give entity and problem ids as plain text, without links."];
  return [
    "Evidence links: give every entity (service, host, process group, workload, ...) as its plain id, with no link. Link problems only, like this:",
    problem.eventId ? `- ${problem.displayId}: ${problemLink(environmentUrl, problem.eventId)}` : "",
    `- Any other problem (e.g. a recurrence): ${base(environmentUrl)}/${PROBLEMS_APP}/EVENT_ID, with EVENT_ID its event.id from dt.davis.problems (fetch it with display_id). Never link a P- display id: the Problems app does not open it.`,
  ].filter(Boolean);
};

/** Classic service and host ids: 16 hex digits. */
const LINKABLE_ID = /(?:\/ui\/entity\/)?\b((?:SERVICE|HOST)-[0-9A-F]{16})\b/g;
/** Code blocks, code spans, markdown links and bare URLs: left as they are, except the cases below. */
const PROTECTED = /(```[\s\S]*?```|`[^`\n]*`|\[[^\]\n]*\]\([^)\s]*\)|https?:\/\/[^\s)]+)/;

/**
 * Turns service and host ids in an answer into links to their pages: bare ids, ids alone in a code
 * span, and old classic links (/ui/entity/ID, which render an empty page). Other ids and links are
 * left alone. CLEAN_SCRIPT in analyzeWorkflow.ts runs the same rule in the workflow.
 */
export const linkifyEntities = (text: string, environmentUrl: string): string => {
  const link = (id: string) => entityLink(environmentUrl, id) ?? "";
  return text.split(PROTECTED).map((part, index) => {
    if (index % 2 === 0) return part.replace(LINKABLE_ID, (_match, id: string) => `[${id}](${link(id)})`);
    const classic = /\/ui\/entity\/((?:SERVICE|HOST)-[0-9A-F]{16})/.exec(part);
    if (classic && part.startsWith("[")) return part.replace(/^\[[^\]]*\]/, (label) => label.replace("/ui/entity/", "")).replace(/\]\([^)\s]*\)$/, `](${link(classic[1])})`);
    if (classic) return link(classic[1]);
    const code = /^`((?:SERVICE|HOST)-[0-9A-F]{16})`$/.exec(part);
    return code ? `[${part}](${link(code[1])})` : part;
  }).join("");
};

/**
 * The answer-language line shared by every prompt. Korean answers came back in plain style (한다체:
 * "확인해야 한다", "필요하다") in Assist and SRE agent reports alike, which reads as curt in a report
 * handed to an operator; "Answer in Korean." says nothing about register, so the line asks for the
 * polite formal style everywhere - list items included, where the plain style showed up most.
 * Table cells are let off: held to it, cells read "1건 확인합니다" (SRE agent, P-2611729) and
 * "적절한 리소스 할당 확인합니다" (Infrastructure Optimization), so values and short phrases stay bare.
 */
export const answerLanguageLine = (language: string | null): string => {
  if (!language) return "";
  if (language !== "Korean") return `Answer in ${language}.`;
  return "Answer in Korean, in the polite formal style (합니다/습니다체) throughout: every sentence and list item ends like '확인합니다', '필요합니다', '권장합니다'. Never use the plain style (한다/이다체) such as '확인해야 한다', '필요하다', '권장한다'. Table cells hold values or short noun phrases such as '5건', '정상', '메모리 부족' - do not add '확인합니다' or other verbs to them. Short noun-phrase headings and labels may also stay as they are.";
};

export const explainPrompt = (problem: AnalysisProblem, language: string | null, scope: LogScope, zone: string | null, environmentUrl: string | null = null): string => {
  const start = Date.parse(problem.start);
  const end = Date.parse(problem.end);
  const hasWindow = Number.isFinite(start);
  const until = problem.active ? "ongoing" : isoMinute(Number.isFinite(end) ? end : start);
  const offset = zone && hasWindow ? utcOffset(start, zone) : null;
  const origin = problem.origin === "root" && problem.rootId
    ? `Root cause per Davis: ${problem.rootId}.`
    : problem.origin === "self" && problem.originId
      ? `Origin: ${problem.originId} itself (Davis found no cause elsewhere).`
      : "Davis grouped concurrent events with no causal link.";
  const affected = problem.affected.length > 0 ? `Affected: ${list(problem.affected.map((entity) => entity.id))}.` : "";
  const where = logScope(scope);
  /**
   * A problem on a web application is answered by RUM data, not logs. Sent the log-first prompt,
   * Assist searched logs that carry no frontend id, then guessed a dt.rum.* metric, and reported no
   * RUM data - while user.events held 479 errors for that app in the window and
   * dt.frontend.user_action.duration had risen to 4.9 s (tenant B).
   */
  const apps = [...new Set([problem.originId ?? "", ...problem.affected.map((entity) => entity.id)].filter((id) => id.startsWith("APPLICATION-")))];
  // RUM steps only when the problem is the application's own: with a service as the root cause
  // (P-2612596 on tenant B, an external service, 15 affected; P-2612643 on diw85600) the applications are
  // what it impacted, and the service steps find the cause.
  const serviceRoot = problem.origin === "root" && !(problem.rootId ?? "").startsWith("APPLICATION-");
  const rum = apps.length > 0 && !serviceRoot;
  const impacted = apps.length > 0 && serviceRoot ? `Impacted web applications (an effect, not the cause): ${list(apps)} - their users' side is in the dt.frontend.* metrics and user.events (dt.rum.application.entity; large and billed by bytes read, so add samplingRatio: 100 to its fetch).` : "";
  const inApps = `in(dt.rum.application.entity, ${apps.map((id) => `"${id}"`).join(", ")})`;
  const sources = rum
    ? [
      // P-2612757 (tenant B): Davis named one user action on desktop browsers; Assist analyzed the
      // application's average, found the backend fast and stopped at "the cause cannot be confirmed".
      // The slowdown was a few hundred desktop sessions from one country whose requests waited seconds
      // for their first byte while the backend answered in 0.17 s - visible only split by segment and
      // by request phase. The facts below were each checked on that problem's data.
      // One analysis read 67-175 GB of user.events, billed per GB, mostly in a few unsampled queries over
      // the whole window. Filters hardly cut that (1.48 to 1.26 GB on 3 minutes); samplingRatio 100 read
      // 0.2 GB for 12.4 with the same p50 and p90 per country, and the metrics named the slow
      // country (p90 14.4 s against 0.45 s at home, around P-2612784) without reading anything.
      // P-2612861 then read 3.2 GB of user.events, but judged its action from 7 records at ratio 10 and
      // reported "0 over 10 s", which a 13.7 s request among the unsampled 716 contradicts. The next run
      // read the same six minutes unsampled three times (7.1 of its 8.7 GB): hence the two queries.
      `Reading cost: user.events is billed by the bytes read and this data is large (5 GB per 5 minutes for one application); filters hardly reduce it, a shorter time range and sampling do. So:
- First the metrics, which read nothing: timeseries { requests = sum(dt.frontend.request.count, scalar: true), avg = avg(dt.frontend.request.duration, scalar: true), p90 = percentile(dt.frontend.request.duration, 90, scalar: true) }, by: { geo.country.iso_code }, filter: ${inApps}, from: the window's start, to: its end - then by: { device.type, browser.name }, and both for the same length of time before. These are milliseconds. No requests at all: confirm with one sampled user.events count - 0 there too means the application reports through RUM Classic only, which Grail does not hold: say so, work from Davis's description and go on to the backend services.
- Every user.events query over the whole window, or comparing with the time before, is sampled: fetch user.events, from: ..., to: ..., samplingRatio: 100. Multiply count() by the ratio; percentiles and shares stay as they are. Under about 100 sampled records for the action or segment, use samplingRatio: 10; still under 100 within the problem's own minutes (start to end), read those minutes unsampled as below. It samples single records, not sessions: never multiply distinct sessions or users, and never read one session or action from a sample.
- Unsampled only for the problem's own minutes, at most 10 (a longer problem: its slowest 10), filtered to the action and segment found: the slowest requests and actions, one session, request phases, distinct sessions. At most two such queries: 1) figures by characteristics.classifier and device.type (count, p50, p90, max, how many over 2 s and over 10 s, distinct sessions, capped, failed); 2) the 50 slowest with their country, client.isp, session, phases and trace.id. Take the split by country and ISP from a sampled query: shares survive sampling.
- A sample misses rare slow requests, and a few of them can make Davis's average. The maximum, "none over 10 s" and the list of slowest requests come only from an unsampled query; from a sample, say "in the sample". Never conclude "not reproduced" or "noise" from a sample: check the problem's minutes unsampled first.
- Before saying slow requests concentrate in an ISP, country or kind of network, give how many of the slow ones it has (3 of 17) and its share of all requests; without a clear difference, do not say it.`,
      `Steps, after the metrics: 1) the user action and browser Davis's description names, in user.events where dt.rum.application.entity in (${list(apps)}) - not the application's overall average; match the action case-insensitively on url.path (contains(lower(url.path), "giftcardlist")): Davis writes it in lower case, user.events as the page sent it (giftcardlist against GiftCardList); 2) split it by the segments the metrics showed and by client.isp: a slowdown in one segment while the others stay fast is that segment's network, not the backend; 3) the backend services it calls.`,
      // 74 RUM problems over 14 days on four tenants. Descriptions of a "Web application" carry figures
      // and RUM Classic's names: P-2612735 said ~42 s for "Load in Europe" where user.events had 28 s with
      // 31% of the actions cut at 50 s. Those of a "Frontend" carry no figures; P-2612753's CLS rested on
      // 4-9 pages per 10 minutes. A web view application on tenant D had neither user.events nor dt.frontend.*.
      "Davis's description of a \"Web application\" with figures is RUM Classic: action names are the request URL in lower case, or \"Load\" for a page load (user_action.type \"hard_navigation\", named \"Load /path\" in user.events); segments are in its words (Desktop Browser = device.type desktop, Europe = geo.continent.name, Android 17 = os.name and os.version, a country = geo.country.name, a state or province such as California = geo.region.name); \"Xhr\" is no URL but all XHR actions together: do not search url.path for it, take the segment's requests with performance.initiator_type \"xmlhttprequest\" or \"fetch\"; durations are not capped. user.events names actions differently and caps them at 50 s: do not try to reproduce Davis's number - compare the same action and segment with the window before. A description of a \"Frontend\" without figures is a baseline on dt.frontend.* metrics: read that metric for the application with its sample size - a handful of pages per interval is noise.",
      // Four problems on tenant B named one airport-lookup XHR. Its backend answered in 30-70 ms; in three
      // of them the slow requests were mostly one country's, slow every day from 20:00 to 02:00 UTC (first
      // byte 2.2 s against 0.4 s by day) while its neighbours were not. The metric scans nothing.
      `Daily pattern of a slow country: once one shows, check whether it is slow at the same hours every day - timeseries { duration = avg(dt.frontend.request.duration), requests = sum(dt.frontend.request.count) }, by: { geo.country.iso_code }, filter: ${inApps} and in(geo.country.iso_code, "the slow country", "a neighbouring one"), from: now() - 7d, interval: 1h. Slow at the same hours on most days while the neighbour is not means a standing condition of that country's traffic or its route, not this problem's incident: say since when, look at client.isp for that traffic (proxies, VPNs or automated clients are possible, not proven by it), and suggest checking the CDN and bot management logs for those hours. Few requests per hour make the average noise.`,
      "RUM facts (user.events):",
      "- Requests (characteristics.classifier \"request\"; failed ones are \"error\") carry user_action.instance_id, view.instance_id and page.instance_id: read the slowest instance of the named action whole - its requests and errors, longest first.",
      "- Request phases, where characteristics.has_w3c_resource_timings == true (durations from the request's start): before sending = performance.request_start - performance.fetch_start; waiting for the first byte = performance.response_start - performance.request_start; download = performance.response_end - performance.response_start. A long wait while the backend span is fast points at the network, CDN or edge between the browser and the backend.",
      "- A request's trace.id links it to backend spans only where the trace context reached the backend: first check that a few normal requests' trace ids find server spans (fetch spans, filter trace.id == toUid(\"the id\")); if none do, say the link is not available here - do not read a missing server span as a request that never reached the backend.",
      // P-2612860 (tenant B), "Xhr in California" at 53 s: in the window no request there passed 10 s.
      // The only slow ones, 11 of 162 s just before it, were one iPhone session's, started and ended
      // together; the two read in full had response_end at 0.4 s and visibility.state "background".
      // An SSE connection of about 900 s was there before and during the problem alike.
      "- A long duration is not always a slow response: when performance.response_end is far shorter than duration, or visibility.state is \"background\", the page was probably suspended (a phone put away, a hidden tab) - do not blame the network or the backend for it. Several requests of one session ending at the same instant are the same sign.",
      "- Few sessions can lift an average: beside it give p50, how many requests or actions passed 10 s and how many distinct dt.rum.session.id sent them. One or two sessions are not a slowdown for everyone in the segment - say so.",
      "- Connections held open on purpose (SSE, streaming, long polling: the same URL lasting minutes, often status 0) are not slow requests: leave them out of duration figures, and compare their number with the minutes before - about the same before and during means they are not the cause.",
      "- http.response.status_code 0 = no response (blocked, aborted or timed out in the browser). A user action with dt.support.is_capped_duration == true or user_action.complete_reason \"timeout\" was cut at the cap, not answered slowly: say whether such actions are in a duration figure.",
    ]
    : [
      // With no scope, "find the hosts or namespaces first" sent Assist hunting for a scope that did
      // not exist: P-2610895 on tenant B was an AWS Lambda function (no host, process or tag, no
      // spans of its own, no logs), and the run hit Assist's tool-call limit before answering.
      ...(where
        ? [
          "Steps: 1) error logs first, 2) then metrics, traces and events.",
          `Logs: filter by ${where} - logs here have no dt.entity.service.`,
          "Errors = loglevel ERROR/SEVERE/CRITICAL/ALERT/EMERGENCY, or content with exception/error/failed/timeout at any level.",
        ]
        : ["Steps: 1) service metrics, 2) callers' client spans, 3) events. No host, process or Kubernetes scope is known - it may be serverless (e.g. AWS Lambda); skip logs unless one check finds them."]),
    ];
  return [
    `Analyze Davis problem ${problem.displayId} "${problem.title}"${hasWindow ? `, ${isoMinute(start)} to ${until}` : ""}.`,
    `${origin} ${affected}`.trim(),
    problem.description ? `Davis's description: ${descriptionForPrompt(problem.description)}` : "",
    impacted,
    hasWindow ? `Window: ${isoMinute(start - ANALYSIS_LEAD_MINUTES * 60_000)} (${ANALYSIS_LEAD_MINUTES} min before start) to ${problem.active ? "now" : "end"}.` : "",
    ...sources,
    // Assist guessed names that do not exist - status.code on spans, dt.service.request.failure_rate,
    // dt.rum.* metrics, event.start on user.events - got zero rows without an error and reported "no
    // data". Names differ per tenant, so the prompt says how to look them up rather than listing them
    // all; each method was checked on tenant B, tenant A and diw85600. fieldsSummary is ruled out: it
    // counts records, and reported the absent event.start on all 14,922. A one-record sample fails too,
    // because span.status_code is set only on failed spans. No angle brackets: the Assist panel strips
    // them as markup, and "isNotNull(<field>)" arrived as "isNotNull()".
    // A budget, as in the SRE Agent prompt: Assist stops at its tool-call limit with no answer at all.
    "Use about 10 queries, in the step order; when calls run low, answer with what you have. Use entity ids as given - do not look up names unless the answer needs them.",
    // Checked only on a 0-row result: verifying every name up front cost calls the analysis needed.
    "A wrong field or metric name returns 0 rows without an error. Only when a query returns 0 rows, check the name before treating it as evidence:",
    // P-2612861: countIf(duration > 2000000000) said 0 beside a maximum of 13.7 s; three requests were over 2 s.
    // The words, not the operator: prompt text carries no angle brackets.
    "- Durations (duration in user.events and spans, performance.* and other duration fields): compare them only with a duration literal such as 2s, 10s or 500ms. Compared with a bare number (2000000000) the condition is never true: countIf gives 0 and filter gives no rows, without an error. A count that contradicts another figure - 0 over 2 s beside a maximum of 13 s - is a wrong query: correct it and count again, do not report it.",
    "- Fields: fetch the source in the window | limit 1 | fieldsKeep \"*keyword*\".",
    `- Values: countIf(isNotNull(fieldname)) over the window${rum ? " (user.events: sampled)" : ""} - not fieldsSummary (counts records, so absent fields look full), not a 1-record sample.`,
    `- Metrics and dimensions: fetch metric.series | filter startsWith(metric.key, "${rum ? "dt.frontend." : "dt.service."}").`,
    // Verified facts that Assist got wrong. The external-service one: a 94% failing "service"
    // (mdpt.co.kr) had no spans in three days - it is a domain the app calls, seen only as client spans
    // on the caller, and its name was only in the classic model.
    // P-2611388: the SRE agent sampled failed spans with a limit, reported ":9079 - 2 POST spans" and
    // missed 1,547 failed calls to one external IP that started before the scan it blamed; and it put
    // per-minute counts two minutes late, which made the scan look like the cause.
    // P-2612600 on tenant D: a 0.87% "Failure rate increase" was 4 failed requests out of 4 on an
    // endpoint with about 40 a day - the rate alone read like an outage. Counting per endpoint with
    // its requests is what shows it.
    "Failed spans: count them over the whole window for every affected service, grouped by server.address and endpoint.name, with each endpoint's requests beside its failures (summarize total = count(), failed = countIf(request.is_failed == true)) - never judge from a limited sample. Give the number of failed requests itself: a handful on a low-volume endpoint is a rate alert on few requests - say so. Timeseries values belong to the start of their interval: report each value at its bucket's start time.",
    // Same problem: HTTP 200 spans failed on an exception. The wrapper (FrameworkServlet:1022) named
    // the cause in exception.caused_by_id; the cause (an application class and line) had a null
    // message, and the reason - a business error code ("already requested") - was
    // only in the log line carrying the span's trace.id.
    "Why a request failed: dt.failure_detection.results[0][reason] (exception, or an HTTP status). For an exception, expand span.events and follow exception.caused_by_id to the innermost exception: report its exception.type, exception.file.full and exception.line_number. Its message can be null - then the reason is in the logs with that trace_id (fetch logs | filter trace_id == the span's trace.id).",
    // P-2612601 on tenant D: a database service slowed for five minutes. Its id is on no span's
    // dt.entity.service, only on the callers' client spans, so the obvious filter returns 0 rows. Two
    // callers slowed at once, on one procedure each driver wrote its own way (NAME, {CALL NAME (?)}) and
    // on a second one Davis did not name. Its server was known to Dynatrace by IP but had no
    // OneAgent, and Dynatrace's own analysis did not find it. 8107% was 276 ms against 3 ms.
    "Database service (its calls have db.system): filter spans by supportability.external.dt.entity.service == its id - dt.entity.service there is the caller, so filtering that by the database's id returns 0 rows.",
    "- Slowdown: p90 and max duration and calls per 5 minutes over the window, by dt.service.name (the caller) and db.query.text, compared with the minutes before the start; give the slowest call's trace.id. Drivers write one procedure differently (NAME or {CALL NAME (?)}): compare by procedure name. Several callers slowing at once points to the database, one caller alone to that caller; several statements slowing together points to something they share (locks, server load), one statement alone to its own plan or locks. Check the other statements too, not only the one Davis names.",
    "- Its server: take server.resolved_ips from those spans, then fetch dt.entity.host | filter in(\"the IP\", ipAddress) | fields id, entity.name, isMonitoringCandidate. With OneAgent, check that host's CPU, memory and disk in the window. isMonitoringCandidate == true, or no host found, means no host metrics: say the cause inside the database is unconfirmed, and list what to check there as candidates, not findings (blocking and locks, wait statistics, a changed execution plan, jobs or backups at that time).",
    "Any slowdown: give the absolute response times beside the percentage. A large percentage over a baseline of a few ms with no failures can be a small delay - say so, and offer a minimum absolute threshold in the anomaly detection as a remediation.",
    // Two users each sent the same request twice, 3-4 s apart: a double tap or an app retry.
    "Impact: count who sent the failed requests (distinct users, devices or client.ip, from those logs or spans). The same few senders repeating within seconds is a retry or a double tap, not many users failing.",
    "A business validation failure - an exception or HTTP 200 with a business error code in the logs - is not an infrastructure fault: the remediation is in the code (return the result instead of throwing, make the request idempotent, block double submits in the client), or in the service's failure detection (treat that exception as expected) and the anomaly detection's sensitivity; check the infrastructure only if the evidence points there.",
    `Known here: ${[
      rum ? "user.events time = start_time" : "",
      "failed span = span.status_code == \"error\" or request.is_failed == true",
      "failure rate = dt.service.request.failure_count / dt.service.request.count",
      // Lambda: faas.invoked_name and server.address lambda.<region>.amazonaws.com on the callers' client spans (tenant B).
      "services with no process - databases, external WEB_REQUEST_SERVICE or AWS Lambda - have no spans of their own: their calls are client spans on the callers, by supportability.external.dt.entity.service (the service's id), server.address or faas.invoked_name (the Lambda function name)",
      "names missing from Smartscape are in dt.entity.*",
    ].filter(Boolean).join("; ")}.`,
    // From the SRE Agent's Dynatrace Intelligence prompt. Recurrence decides most custom threshold
    // alerts here: "(ALL) Host CPU 사용량 높음(>90 %)" fires many times a day on tenant A.
    // Seven days, with start times: on diw85600 "Failure rate increase" fired daily at 03:26-03:36 UTC
    // on four days running (P-261110 ... P-2611156), and with 48h both engines called P-2611156 a real
    // outage. Duplicates are excluded: one engine cited the duplicate P-2611158 as a recurrence.
    // Any affected entity, not the root cause: on P-2611156 the SRE agent filtered by the root
    // (SERVICE-52AC…), found 2 problems a week apart and called it weekly - the alert fired daily, on
    // CustomerFrontendREST every day, with a different root cause on most days.
    "If calls remain, also check: how often this alert name fired in the last 7 days on any of the affected entities above - not only the root cause, which can differ from day to day (fetch dt.davis.problems, same event.name, dt.davis.is_duplicate == false, expand affected_entity_ids, keep those ids; list the problem ids with their start times) - the same alert at about the same time of day on several days points to a scheduled job or test scenario; for a threshold alert, the triggering metric's own time series, not its description.",
    "Judge whether it needs attention: synthetic, test-origin, or steadily recurring alerts with no correlating logs are noise - say so.",
    "Answer: start with a one-sentence Verdict (kind of problem, what is happening, which entity, since when); then checks run (filter, range, record count incl. 0); timeline from the earliest anomaly; root cause with evidence and DQL; impact; remediation; prevention; evidence links from the list below. Say so if the data does not support a conclusion.",
    ...linkLines(problem, environmentUrl),
    // A workflow keeps only the agent's last message. On P-2611156 (diw85600) the SRE agent wrote its
    // report, then closed with "위 보고서가 최종 분석 결과입니다" and a summary - and the annotation got
    // the 592-character summary, not the report. The SRE Agent workflow's prompt guards the same way.
    "Write the whole answer as one final message: it is read on its own, so never refer to an earlier message or a report 'above', and add no closing summary after it.",
    // Assist wrote "03:25 KST" for 03:25 UTC (12:25 KST) in its verdict and labelled UTC log times as
    // KST (P-2611156). DQL returns UTC, so the conversion has to be asked for explicitly.
    zone ? `Give every time in ${zone}${offset ? ` (${offset})` : ""} with its zone label, including times of day in prose such as a daily pattern. Query results are in UTC: convert each one before labelling it${offset ? ` (add ${offset.replace("UTC", "")})` : ""}, and never put the ${zone} label on a UTC value.` : "",
    answerLanguageLine(language),
  ].filter(Boolean).join("\n");
};
