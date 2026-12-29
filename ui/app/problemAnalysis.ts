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

/**
 * The slowest "current response time" in Davis's description, in milliseconds: "(~53.46 s)", "(32.15 s)",
 * "(1 min 15 s)", "(850 ms)". Null when it gives none, as for a "Frontend" problem.
 */
export const davisDuration = (description: string | undefined): number | null => {
  const values = [...(description ?? "").matchAll(/current response time \(~?\s*(?:(\d+) min)?\s*(?:([\d.]+) (ms|s))?\)/gi)]
    .map(([, minutes, value, unit]) => Number(minutes ?? 0) * 60_000 + Number(value ?? 0) * (unit === "ms" ? 1 : 1000))
    .filter((ms) => ms > 0);
  return values.length > 0 ? Math.max(...values) : null;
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
  // The prompt had grown to 14,000 characters for a RUM problem (1.1.7). A line goes in only where it
  // applies: the RUM Classic words Davis used in this description, database and failure advice only for
  // service problems. With no description, all of them stay.
  const says = (words: RegExp) => !problem.description || words.test(problem.description);
  // Davis writes "Web application, name" for RUM Classic's detection and "Frontend, name" for New RUM's.
  const classicPossible = !/\bfrontend,/i.test(problem.description ?? "") || /\bweb application,/i.test(problem.description ?? "");
  // "user action /api/... in Asia" and "user action loading of page /blank" have a URL to filter by. "Load
  // in Europe" and "Xhr in California" have not, but a filter that reads as little; only "Xhr and Desktop
  // Browser" has none. With no action named, the forms without a URL.
  const actions = problem.description?.match(/\buser action [^\n]*/gi) ?? [];
  const withUrl = actions.some((action) => /\/\w/.test(action));
  const withoutUrl = actions.some((action) => /\b(load|xhr)\b/i.test(action) && !/\/\w/.test(action));
  const named = actions.filter((action) => !/\/\w/.test(action));
  const load = withoutUrl ? named.some((action) => /\bload\b/i.test(action)) : !withUrl;
  const xhr = withoutUrl ? named.some((action) => /\bxhr\b/i.test(action)) : !withUrl;
  // The query's own times: with "by start_time" in words, two of Assist's queries were invalid. At least
  // 15 minutes before the start: an alert opens after the records that raised it. P-2612860 (53.46 s,
  // "Xhr in California") had no slow request in its 5 minutes and ten of about 54 s, one suspended phone
  // session's, 6 minutes before them.
  const stop = Math.min(!problem.active && Number.isFinite(end) ? end : Date.now(), start + 60 * 60_000);
  const lead = Math.max(15 * 60_000, stop - start);
  const second = (time: number) => `${new Date(time).toISOString().slice(0, 19)}Z`;
  const range = hasWindow ? `from: "${second(start - lead)}", to: "${second(stop)}"` : "from: ..., to: ...";
  const davis = davisDuration(problem.description);
  const near = davis ? `duration from ${Math.round(davis * 0.9)}ms to ${Math.round(davis * 1.1)}ms` : "";
  const filters = [
    withUrl ? 'contains(url.path, "its path without domain and query string", caseSensitive: false)' : "",
    load ? 'for "Load" (page loads) user_action.type == "hard_navigation", with geo.continent.name in place of geo.country.iso_code' : "",
    xhr ? 'for "Xhr" in a state or province in(performance.initiator_type, "xmlhttprequest", "fetch") and geo.region.name == "its name"' : "",
  ].filter(Boolean).join("; ");
  const sources = rum
    ? [
      // user.events is billed per GB. lower() around url.path kept Grail from pruning: 14 minutes of
      // P-2612873 read 14.68 GB with contains(lower(url.path), ...) and 2.56 GB with caseSensitive: false,
      // with the same 673 records; the time before in the same query brings it to 2.98 GB. So the action is
      // read whole, not sampled: at ratio 100 a busier action showed 2 and 0 requests over 10 s where
      // there were 97 and 62. Counts and records are in one result, or Assist reads the minutes again to
      // count. No limit on the groups: limit 40 dropped 11 of the 673 records without a word.
      // Backend counts come from the metric: stored spans fell to 42% while the requests rose by 36%. The
      // metric extrapolates too: two stored failures, weighted 64 each, were reported as "4 to 128".
      // 28 minutes of page loads read 3.2 GB, 20 minutes of one state's XHR 2.6 GB. By country the page
      // loads came back as 185 KB, more than Assist can use: hence by continent.
      // P-2612757 (tenant B): Davis named one user action on desktop browsers; Assist analyzed the
      // application's average, found the backend fast and stopped at "the cause cannot be confirmed".
      // The slowdown was a few hundred desktop sessions from one country whose requests waited seconds
      // for their first byte while the backend answered in 0.17 s - visible only split by segment and
      // by request phase. Davis writes giftcardlist where the page sent GiftCardList: hence caseSensitive: false.
      "Steps (user.events is billed by the bytes read: a condition on the plain field cuts them, lower() around the field does not):",
      `1) Metrics, which read nothing: timeseries { requests = sum(dt.frontend.request.count, scalar: true), avg = avg(dt.frontend.request.duration, scalar: true), p90 = percentile(dt.frontend.request.duration, 90, scalar: true) }, by: { geo.country.iso_code }, filter: ${inApps}, from: ..., to: ... - for the window and the same length before, then by: { device.type, browser.name }. Values are milliseconds. Any requests here = New RUM: judge by dt.frontend.* and user.events alone.${classicPossible ? " None = RUM Classic: skip steps 2 and 4." : ""}`,
      `2) What Davis names, not the application's average - whole and unsampled, in this single query: fetch user.events, ${range} | filter ${inApps} and FILTER | fieldsAdd period = if(start_time at or after toTimestamp("${hasWindow ? second(start) : "the start"}"), "problem", else: "before"), slow = duration over 2s${near ? `, near = ${near}` : ""} | summarize { total = count(), over2s = countIf(slow), over10s = countIf(duration over 10s), slowSessions = countDistinct(if(slow, dt.rum.session.id)), ${near ? "nearDavis = countIf(near), nearSessions = countDistinct(if(near, dt.rum.session.id)), " : ""}p50 = percentile(duration, 50), p90 = percentile(duration, 90), normalTrace = takeAny(if(not slow, trace.id)), slowest = arraySlice(arraySort(arrayRemoveNulls(collectArray(if(slow, record(duration, start_time, url.path, client.isp, dt.rum.session.id, user_action.complete_reason, http.response.status_code, visibility.state, dt.support.is_capped_duration, performance.fetch_start, performance.request_start, performance.response_start, performance.response_end, trace.id)))), direction: "descending"), from: 0, to: 5) }, by: { period, geo.country.iso_code, device.type, characteristics.classifier }. FILTER = ${filters}. Periods can differ in length: compare shares and percentiles. No limit: it drops groups. Query again only for a missing split (client.isp), with this filter. Name the threshold and segment of every count.`,
      xhr
        ? "   Only an \"Xhr\" for a country, continent or browser reads everything: samplingRatio: 100 by country, device.type and client.isp (multiply count() by the ratio, never sessions), then this query over the slowest minutes, at most 15. Maxima and \"not reproduced\" need that one."
        : "",
      "3) The backend services the action calls, from metrics by: { endpoint.name, dt.entity.service }, filter: contains(endpoint.name, the last part of the action's path, caseSensitive: false), against the time before: dt.service.request.count, dt.service.request.failure_count, p50 and p90 of dt.service.request.response_time (microseconds). Failures are extrapolated (one stored failure can count as 64): an increase only if the rate is clearly above the same hours of the last 7 days. Never count requests in spans, not all are stored: spans are for the exception (span.events) and logs (trace_id) of failures in the problem's minutes, and for single traces.",
      // RUM Classic's metrics and sessions are not in Grail (no such metric.key on tenants A, B, D and
      // diw85600). Davis's events are, with the figures, and the application entity knows its services.
      // A "Frontend" alert is New RUM's own, so it needs no such line.
      classicPossible
        ? `   RUM Classic: the figures are those in Davis's events - fetch dt.davis.events, from: now() - 7d | filter in(dt.source_entity, ${apps.map((id) => `"${id}"`).join(", ")}) | dedup event.id (event.description: value, baseline, action, segment). Its services, for step 3: fetch dt.entity.application | filter id == the application's id | expand service = calls[dt.entity.service]. Say the figures are RUM Classic's and that its sessions are not in Grail.`
        : "",
      // Four problems on tenant B named one airport-lookup XHR. Its backend answered in 30-70 ms; in three
      // of them the slow requests were mostly one country's, slow every day from 20:00 to 02:00 UTC (first
      // byte 2.2 s against 0.4 s by day) while its neighbours were not. The metric scans nothing.
      "4) If one country is slow: step 1's metrics for it and a neighbouring country, without scalar, from: now() - 7d, interval: 1h. Slow at the same hours on most days while the neighbour is not = a standing condition of that country's traffic or route, not this incident: say since when and suggest the CDN and bot management logs of those hours (proxies, VPNs or bots are possible, not proven).",
      // P-2612873: Davis named South Korea, Asia and desktop browsers. Assist found Korea unchanged, then
      // called the alert a product of one European country's daily slow hours, which Davis had not named.
      "Judge the segments Davis names (country, device, action) first. A slow segment outside them is a separate finding, reported after that with its own action, and this alert's cause only with direct evidence - the same hours are not enough.",
      // 74 RUM problems over 14 days on four tenants. Descriptions of a "Web application" carry figures
      // and RUM Classic's names: P-2612735 said ~42 s for "Load in Europe" where user.events had 28 s with
      // 31% of the actions cut at 50 s. Those of a "Frontend" carry no figures; P-2612753's CLS rested on
      // 4-9 pages per 10 minutes. A web view application on tenant D had neither user.events nor dt.frontend.*.
      [
        "Davis's figures for a \"Web application\" are RUM Classic's. With New RUM data they only say which action, segment and value to look for: compare New RUM with its own time before, not with them (user.events cuts actions at 50 s).",
        "Its words: Desktop Browser = device.type desktop; Europe = geo.continent.name; a country = geo.country.name; a state or province = geo.region.name; Android 17 = os.name and os.version.",
        near ? "nearDavis counts records within 10% of Davis's value. Most of the slowest records of the segment Davis names, in either period = the likely cause (not proven): say how many, from how many sessions, and whether the page was suspended. Records before the start are outside the time, not the segment." : "",
        says(/\bfrontend\b/i) ? "A \"Frontend\" without figures is a baseline on dt.frontend.* metrics: read that metric with its sample size - a handful of pages per interval is noise." : "",
      ].filter(Boolean).join(" "),
      "Reading slow requests:",
      "- Phases: before sending = performance.request_start - performance.fetch_start; first-byte wait = performance.response_start - performance.request_start; download = performance.response_end - performance.response_start. A long wait with a fast backend span points to the network, CDN or edge.",
      // P-2612860 (tenant B), "Xhr in California" at 53 s: in the window no request there passed 10 s.
      // The only slow ones, 11 of 162 s just before it, were one iPhone session's, started and ended
      // together; the two read in full had response_end at 0.4 s and visibility.state "background".
      // An SSE connection of about 900 s was there before and during the problem alike.
      "- Not slow responses: a suspended page (performance.response_end far shorter than duration, visibility.state \"background\", or several requests of one session ending together); connections held open on purpose (SSE, streaming, long polling: one URL for minutes, often status 0) - leave them out of durations and compare their number with the time before; actions cut at the cap (dt.support.is_capped_duration == true, user_action.complete_reason \"timeout\"). http.response.status_code 0 = no response.",
      // P-2612861: "mostly VPN-like ISPs" was 3 of the 17 requests over 1 s.
      "- One or two sessions are not a slowdown for everyone. Slow ones concentrate in an ISP, country or network type only with counts (3 of 17 slow) well above its share of all requests.",
      "- trace.id leads to backend spans only if some normalTrace ids find some (fetch spans | filter trace.id == toUid(\"the id\")). If none do, the link is missing here: no proof that a request missed the backend.",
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
  /** What a service problem needs and a RUM problem does not: its backend is one step of five. */
  const serviceFacts = rum ? [] : [
    // Verified facts that Assist got wrong. The external-service one: a 94% failing "service"
    // (mdpt.co.kr) had no spans in three days - it is a domain the app calls, seen only as client spans
    // on the caller, and its name was only in the classic model.
    // P-2611388: the SRE agent sampled failed spans with a limit, reported ":9079 - 2 POST spans" and
    // missed 1,547 failed calls to one external IP that started before the scan it blamed; and it put
    // per-minute counts two minutes late, which made the scan look like the cause.
    // P-2612600 on tenant D: a 0.87% "Failure rate increase" was 4 failed requests out of 4 on an
    // endpoint with about 40 a day - the rate alone read like an outage. Counting per endpoint with
    // its requests is what shows it.
    "Failed spans: count them over the whole window for every affected service, by server.address and endpoint.name, beside each endpoint's requests (summarize total = count(), failed = countIf(request.is_failed == true)) - never from a limited sample. Give the number itself: a handful on a low-volume endpoint is a rate alert on few requests - say so.",
    // Same problem: HTTP 200 spans failed on an exception. The wrapper (FrameworkServlet:1022) named
    // the cause in exception.caused_by_id; the cause (an application class and line) had a null
    // message, and the reason - a business error code ("already requested") - was
    // only in the log line carrying the span's trace.id.
    "Why a request failed: dt.failure_detection.results[0][reason] (exception or HTTP status). For an exception, expand span.events and follow exception.caused_by_id to the innermost one: give its exception.type, exception.file.full and exception.line_number. If its message is null, the reason is in the logs (fetch logs | filter trace_id == the span's trace.id).",
    // Two users each sent the same request twice, 3-4 s apart: a double tap or an app retry.
    "Who sent the failed requests: count distinct users, devices or client.ip. The same few repeating within seconds is a retry or a double tap, not many users failing.",
    "A business validation failure (an exception, or HTTP 200 with a business error code in the logs) is no infrastructure fault: fix it in the code (return the result instead of throwing, idempotent requests, block double submits) or in failure detection (treat the exception as expected) and anomaly sensitivity.",
    // P-2612601 on tenant D: a database service slowed for five minutes. Its id is on no span's
    // dt.entity.service, only on the callers' client spans, so the obvious filter returns 0 rows. Two
    // callers slowed at once, on one procedure each driver wrote its own way (NAME, {CALL NAME (?)}) and
    // on a second one Davis did not name. Its server was known to Dynatrace by IP but had no
    // OneAgent, and Dynatrace's own analysis did not find it.
    "Database service (its calls have db.system): its id is in supportability.external.dt.entity.service of the callers' spans; dt.entity.service there is the caller.",
    "- Slowdown: p90, max and calls per 5 minutes by dt.service.name (the caller) and db.query.text, against the minutes before; give the slowest call's trace.id. Compare by procedure name (drivers write NAME or {CALL NAME (?)}) and include statements Davis does not name. Several callers slowing at once points to the database, one alone to that caller; several statements to something shared (locks, server load), one alone to its own plan or locks.",
    "- Its server: server.resolved_ips from those spans, then fetch dt.entity.host | filter in(\"the IP\", ipAddress) | fields id, entity.name, isMonitoringCandidate. With OneAgent, check its CPU, memory and disk. isMonitoringCandidate == true or no host = no host metrics: the cause inside the database is unconfirmed - list what to check there as candidates, not findings (locks, wait statistics, a changed plan, jobs or backups).",
  ];
  return [
    `Analyze Davis problem ${problem.displayId} "${problem.title}"${hasWindow ? `, ${isoMinute(start)} to ${until}` : ""}.`,
    `${origin} ${affected}`.trim(),
    problem.description ? `Davis's description: ${descriptionForPrompt(problem.description)}` : "",
    impacted,
    hasWindow ? `Window: ${isoMinute(start - ANALYSIS_LEAD_MINUTES * 60_000)} (${ANALYSIS_LEAD_MINUTES} min before start) to ${problem.active ? "now" : "end"}.` : "",
    ...sources,
    ...serviceFacts,
    // P-2612601: 8107% was 276 ms against 3 ms.
    "Slowdowns: give absolute times beside percentages. A large percentage over a few ms without failures can be a small delay - say so; only then does a minimum absolute threshold help.",
    // Assist guessed names that do not exist - status.code on spans, dt.service.request.failure_rate,
    // dt.rum.* metrics, event.start on user.events - got zero rows without an error and reported "no
    // data". Names differ per tenant, so the prompt says how to look them up rather than listing them
    // all; each method was checked on tenant B, tenant A and diw85600. fieldsSummary is ruled out: it
    // counts records, and reported the absent event.start on all 14,922. A one-record sample fails too,
    // because span.status_code is set only on failed spans. No angle brackets: the Assist panel strips
    // them as markup, and "isNotNull(<field>)" arrived as "isNotNull()".
    // A budget, as in the SRE Agent prompt: Assist stops at its tool-call limit with no answer at all.
    "Use about 10 queries, in the step order; when calls run low, answer with what you have. Use entity ids as given.",
    // P-2612861: countIf(duration > 2000000000) said 0 beside a maximum of 13.7 s; three requests were over 2 s.
    // The words, not the operator: prompt text carries no angle brackets.
    "Compare durations (duration, performance.*) only with a duration literal (2s, 500ms): against a bare number (2000000000) the condition is never true, without an error. A count that contradicts another figure - 0 over 2 s beside a maximum of 13 s - is a wrong query: correct it, do not report it.",
    // Checked only on a 0-row result: verifying every name up front cost calls the analysis needed.
    "A wrong field or metric name also returns 0 rows without an error. Only then, check the name before treating 0 as evidence:",
    "- Fields: fetch the source in the window | limit 1 | fieldsKeep \"*keyword*\".",
    `- Values: countIf(isNotNull(fieldname)) over the window${rum ? " (user.events: sampled)" : ""} - not fieldsSummary (absent fields look full), not a 1-record sample.`,
    `- Metrics and dimensions: fetch metric.series | filter startsWith(metric.key, "${rum ? "dt.frontend." : "dt.service."}").`,
    `Known here: ${[
      rum ? "user.events time = start_time" : "",
      "failed span = span.status_code == \"error\" or request.is_failed == true",
      rum ? "" : "failure rate = dt.service.request.failure_count / dt.service.request.count",
      "a timeseries value belongs to the start of its interval",
      // Lambda: faas.invoked_name and server.address lambda.<region>.amazonaws.com on the callers' client spans (tenant B).
      "databases, external WEB_REQUEST_SERVICE and AWS Lambda have no spans of their own: look at the callers' client spans, by supportability.external.dt.entity.service (the service's id), server.address or faas.invoked_name (the Lambda function)",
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
    // P-2612860: 14 problems of one name in 7 days were called daily noise; none of the others named its
    // action and segment, and the next day's "recurrence" was another company's service.
    `If calls remain, recurrence: the same event.name in the last 7 days on any affected entity above, not only the root cause (fetch dt.davis.problems, dt.davis.is_duplicate == false, expand affected_entity_ids, keep those ids); list problem ids with start times. ${rum ? "Add event.description and count only those that name the same user action: another action is another problem, not a recurrence. Say on how many of the 7 days. " : ""}About the same time of day on several days points to a scheduled job or test scenario. For a threshold alert, read the triggering metric itself, not its description.`,
    "Judge whether it needs attention: synthetic, test-origin, or steadily recurring alerts with no correlating logs are noise - say so.",
    // The heading stays "Verdict": the workflow cuts a report down to what follows it (VERDICT_HEADING).
    `Answer: a Verdict first${language === "Korean" ? " (heading: 판정)" : ""}, at most four short lines: what is happening (kind of problem, entity, since when), impact, cause or "not confirmed", what to do; then checks run (filter, range, record count incl. 0); timeline from the earliest anomaly; root cause with evidence and DQL; impact; remediation; prevention (only what would have stopped this alert, given its value and segment; cause not confirmed = prevention not confirmed); evidence links from the list below. Say so if the data does not support a conclusion.`,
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
