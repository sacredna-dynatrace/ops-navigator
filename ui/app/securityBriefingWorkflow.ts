import { SECURITY_CORE_JS, SECURITY_QUERIES, type SecurityQueryName } from "./securityGenerated";

/**
 * The Security Briefing workflow: last week's (7 KST days) security signals from logs - attacks on the
 * web servers, repeated denials, logon failures, account and privilege changes, system changes and
 * Dynatrace Application Security - by owner group, with a review agenda on top, as a notebook and/or
 * one email, every week at the day and time the customer picks.
 *
 * It judges the records with the Security page's own code (securitySignals.ts, compiled into
 * SECURITY_CORE_JS by npm run gen:security-queries), so the report and the page agree. The sentences
 * are fixed per signal; no AI writes them. npm run test:security checks the report on saved results.
 *
 * No SDK imports: the page and a plain Node script both build it.
 */
export const SB_TEMPLATE_VERSION = 10;
export const SB_WORKFLOW_TITLE = "[Ops Navigator] Security Briefing";
export const SB_WORKFLOW_SEARCH = "Security Briefing";
/** In the time_window task's script - the intent drops a workflow description - to recognize our workflow. */
export const SB_MARKER_PATTERN = /ops-navigator security-briefing template v(\d+)/;
const MARKER = `ops-navigator security-briefing template v${SB_TEMPLATE_VERSION}`;

export const SB_WINDOW_TASK = "time_window";
export const SB_NOTEBOOK_TASK = "publish_notebook";
export const SB_COMPOSE_TASK = "compose_email";
export const SB_EMAIL_TASK = "email_report";
export const SB_CLEANUP_TASK = "cleanup_old_versions";

export type SbDelivery = "email" | "notebook" | "both";
export type SbLanguage = "Korean" | "English";
export type SbInput = {
  delivery: SbDelivery;
  language: SbLanguage;
  emails: { to: string[]; cc: string[]; bcc: string[] };
  /** samplingRatio of the access-log query: a week of them was ~800 GB on tenant D, ~105 GB at 1/10. */
  webSampling: number;
  /** A host tag key to group by ("[AWS]Team", "owner"); empty: the host group. */
  groupBy: string;
  /** Where a host without that goes: a tag key ("[AWS]Service"), or "@hostgroup" when grouping by a tag. Empty: "-". */
  groupByFallback: string;
  /** A KST day (YYYY-MM-DD): the week that ends at its midnight. Empty: the run's day. */
  weekEnding: string;
  /** Each query stops after reading this many GB (scanLimitGBytes); the report says which did. */
  scanLimitGB: number;
  /** Whether "patterns not seen before" reads /var/log/messages too (read whole: 15 GB a day on tenant D). */
  patternMessages: boolean;
  /** The buckets holding the auth logs ("security_logs, default_logs"): the auth queries read only these. Empty: every bucket. */
  authBuckets: string;
};

export const SB_WEB_SAMPLINGS = [10, 100] as const;
export const DEFAULT_SB_INPUT: SbInput = { delivery: "both", language: "Korean", emails: { to: [], cc: [], bcc: [] }, webSampling: 10, groupBy: "", groupByFallback: "", weekEnding: "", scanLimitGB: 200, patternMessages: false, authBuckets: "" };
export const SB_SCAN_LIMITS = [100, 200, 500] as const;
export const SB_DAYS = [
  { value: "1", label: "월" }, { value: "2", label: "화" }, { value: "3", label: "수" }, { value: "4", label: "목" }, { value: "5", label: "금" },
] as const;
export const DEFAULT_SB_DAY = "1";
export const DEFAULT_SB_TIME = "09:00";

/** The queries the workflow runs as tasks. hosts runs inside the report scripts, only when grouping by a tag. */
const TASK_QUERIES: SecurityQueryName[] = ["web_access", "windows_auth", "linux_auth", "appsec", "new_patterns"];

const QUERY_TITLES: Record<SecurityQueryName, Record<SbLanguage, string>> = {
  web_access: { Korean: "웹 접근 로그: 공격 도구, 인젝션, 민감 파일 탐색, 401/403 반복 (IP별)", English: "Web access logs: attack tools, injection, file probes, repeated 401/403 (by IP)" },
  windows_auth: { Korean: "Windows 보안 로그: 로그온 실패, 계정·그룹 변경, 서비스 설치, 로그 삭제 (이전 주 포함)", English: "Windows Security log: logon failures, account and group changes, services, log cleared (with the week before)" },
  linux_auth: { Korean: "Linux 인증 로그: SSH 실패, root 로그온, sudo 거부, 계정 변경", English: "Linux auth logs: SSH failures, root logons, sudo refusals, account changes" },
  appsec: { Korean: "Dynatrace Application Security: 공격·취약점", English: "Dynatrace Application Security: attacks and vulnerabilities" },
  hosts: { Korean: "호스트와 태그", English: "Hosts and tags" },
  new_patterns: { Korean: "처음 보는 로그 패턴: 인증 로그 템플릿·Windows 이벤트 (이전 주와 비교)", English: "Log patterns not seen before: auth log templates and Windows events (against the week before)" },
  web_sources: { Korean: "웹 로그 파일 목록: 이번 주의 access log 파일 (1/1000 샘플)", English: "Web log files: this week's access log files (1 in 1000 sample)" },
  pattern_hours: { Korean: "패턴 비교 기준: 패턴별 시간당 줄 수 (Security 페이지만)", English: "Pattern baseline: lines per pattern and hour (the Security page only)" },
};

const QUERIES_JS = `const SECURITY_QUERIES = ${JSON.stringify(SECURITY_QUERIES)};
const QUERY_TITLES = ${JSON.stringify(QUERY_TITLES)};
const TASK_QUERIES = ${JSON.stringify(TASK_QUERIES)};
const forWindow = (query, window) => {
  const values = { FROM: window.from, TO: window.to, PREV_FROM: window.prevFrom, BASE_FROM: window.prevFrom, WEB_SAMPLING: window.webSampling,
    SCAN_LIMIT: window.scanLimitGB ?? 200, SOURCE_SAMPLING: 1000, WEB_SOURCES: window.webSources ?? '""', PATTERN_MESSAGES: window.patternMessagesDql ?? "", AUTH_BUCKETS: window.authBucketsDql ?? "" };
  return query.replace(/\\{([A-Z_]+)\\}/g, (match, key) => key in values ? String(values[key]) : match);
};
`;

/** The run's window and records, the findings, and the report - for the notebook and email tasks. */
const GATHER_JS = String.raw`
async function runQuery(query) {
  let response = await queryExecutionClient.queryExecute({ body: { query, requestTimeoutMilliseconds: 60000, maxResultRecords: 25000 } });
  while (response.state === "RUNNING" && response.requestToken) {
    response = await queryExecutionClient.queryPoll({ requestToken: response.requestToken, requestTimeoutMilliseconds: 10000 });
  }
  return response.result?.records ?? [];
}

async function collect(execution_id) {
  const windowTask = await executionsClient.getTaskExecution({ executionId: execution_id, id: "time_window" });
  const window = windowTask.result ?? {};
  const language = window.language === "English" ? "English" : "Korean";
  const records = {};
  // What each query read (the DQL task's metadata), so the report can say which stopped at the limit.
  const limit = Number(window.scanLimitGB) || 200;
  const shortTitle = (name) => QUERY_TITLES[name][language].split(":")[0];
  const scans = [];
  // A result as long as the query's own "| limit" may have lost its tail.
  const rowCapped = [];
  if (window.webSourcesScan) scans.push({ name: shortTitle("web_sources"), gb: Number(window.webSourcesScan) / 1e9, capped: Number(window.webSourcesScan) >= limit * 1e9 * 0.999 });
  for (const name of TASK_QUERIES) {
    try {
      const task = await executionsClient.getTaskExecution({ executionId: execution_id, id: name });
      records[name] = Array.isArray(task.result?.records) ? task.result.records : null;
      const rows = Number((SECURITY_QUERIES[name].match(/\| limit (\d+)/) ?? [])[1]);
      if (rows > 0 && records[name] !== null && records[name].length >= rows) rowCapped.push(shortTitle(name));
      const bytes = Number(task.result?.metadata?.grail?.scannedBytes);
      if (Number.isFinite(bytes)) scans.push({ name: shortTitle(name), gb: bytes / 1e9, capped: bytes >= limit * 1e9 * 0.999 });
    } catch (error) {
      records[name] = null;
    }
  }
  // No access log file this week: the access-log query read nothing on purpose, not a failure.
  if (Number(window.webSourceCount) === 0 && records.web_access === null) records.web_access = [];
  window.scanLimitGB = limit;
  window.scans = scans;
  window.rowCapped = rowCapped;
  const span = (Date.parse(window.from) - Date.parse(window.prevFrom)) / 3600000 || 168;
  const { findings, failed } = buildSecurityFindings({ web: records.web_access, windows: records.windows_auth, linux: records.linux_auth, appsec: records.appsec, patterns: records.new_patterns, hours: (Date.parse(window.to) - Date.parse(window.from)) / 3600000 || 1, baseHours: span, prevHours: span }, language);
  let index = new Map();
  let groupBy = String(window.groupBy || "");
  let fallback = String(window.groupByFallback || "");
  if (groupBy || fallback) {
    try {
      index = hostIndex(await runQuery(SECURITY_QUERIES.hosts));
    } catch (error) {
      failed.push("hosts");
      groupBy = "";
      fallback = "";
    }
  }
  let environmentUrl = "";
  try {
    environmentUrl = getEnvironmentUrl().replace(/\/$/, "");
  } catch (error) {
    environmentUrl = "";
  }
  const tenant = environmentUrl.replace(/^https?:\/\//, "").split(".")[0];
  const report = buildSecurityReport(findings, failed, window, language, tenant, environmentUrl, (finding) => ownerOf(finding, groupBy, index, fallback));
  return { language, window, findings, report, tenant, environmentUrl };
}
`;

const scriptHead = (imports: string[]) => `// ${MARKER}
${imports.join("\n")}
${QUERIES_JS}${SECURITY_CORE_JS}`;

const CLIENT_IMPORTS = [
  'import { executionsClient } from "@dynatrace-sdk/client-automation";',
  'import { getEnvironmentUrl } from "@dynatrace-sdk/app-environment";',
  'import { queryExecutionClient } from "@dynatrace-sdk/client-query";',
];

/**
 * The week: the 7 KST days before the run's day (or before `weekEnding`), and the week before that.
 * It also finds the week's access log files (web_sources.dql, 1 record in 1000) for web_access.dql's
 * exact file list - exact names let Grail read only those files.
 */
const windowScript = () => `// ${MARKER}
import { executionsClient } from "@dynatrace-sdk/client-automation";
import { queryExecutionClient } from "@dynatrace-sdk/client-query";

const WEB_SOURCES_QUERY = ${JSON.stringify(SECURITY_QUERIES.web_sources)};

const SAMPLINGS = [1, 10, 100, 1000];
const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
const DAY = 86400000;

export default async function ({ execution_id }) {
  const execution = await executionsClient.getExecution({ id: execution_id });
  const input = execution.input ?? {};
  // A run's params win over the input - "dtctl exec workflow <id> --params weekEnding=2026-12-14
  // --params delivery=notebook" reports a past week without mailing the recipients.
  const params = execution.params ?? {};
  const pick = (key) => params[key] !== undefined && params[key] !== null && String(params[key]).trim() !== "" ? params[key] : input[key];
  const typed = String(pick("weekEnding") ?? "").trim();
  let end;
  if (/^\\d{4}-\\d{2}-\\d{2}$/.test(typed)) {
    end = Date.parse(typed + "T00:00:00+09:00");
  } else {
    const started = execution.startedAt ? new Date(execution.startedAt).getTime() : Date.now();
    const kst = new Date(started + 9 * 3600000);
    end = Date.parse(kst.toISOString().slice(0, 10) + "T00:00:00+09:00");
  }
  if (!Number.isFinite(end)) throw new Error("Input 'weekEnding' must be a day like 2026-12-14, got '" + typed + "'.");
  const start = end - 7 * DAY;
  const day = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
  const asked = Number(pick("webSampling"));
  const webSampling = SAMPLINGS.includes(asked) ? asked : 10;
  const delivery = ["email", "notebook", "both"].includes(String(pick("delivery"))) ? String(pick("delivery")) : "both";
  const language = String(pick("language")) === "English" ? "English" : "Korean";
  const groupBy = String(pick("groupBy") ?? "").trim();
  const groupByFallback = String(pick("groupByFallback") ?? "").trim();
  const limit = Math.round(Number(pick("scanLimitGB")));
  const scanLimitGB = Number.isFinite(limit) && limit >= 1 && limit <= 5000 ? limit : 200;
  const patternMessages = pick("patternMessages") === true || String(pick("patternMessages")) === "true";
  // Bucket names only; anything else is left out, so the input cannot add to the query.
  const authBuckets = [...new Set(String(pick("authBuckets") ?? "").split(",").flatMap((part) => part.trim().split(" ")).filter((name) => /^[A-Za-z0-9_-]{1,100}$/.test(name)))];
  const query = WEB_SOURCES_QUERY.replace("{FROM}", iso(start)).replace("{TO}", iso(end)).replace("{SOURCE_SAMPLING}", "1000").replace("{SCAN_LIMIT}", String(scanLimitGB));
  let sources = [];
  let webSourcesScan = 0;
  let webSourcesError = "";
  try {
    let response = await queryExecutionClient.queryExecute({ body: { query, requestTimeoutMilliseconds: 60000, maxResultRecords: 1000 } });
    while (response.state === "RUNNING" && response.requestToken) {
      response = await queryExecutionClient.queryPoll({ requestToken: response.requestToken, requestTimeoutMilliseconds: 10000 });
    }
    sources = (response.result?.records ?? []).map((record) => record?.["log.source"]).filter((source) => typeof source === "string" && source !== "");
    webSourcesScan = Number(response.result?.metadata?.grail?.scannedBytes ?? 0);
  } catch (error) {
    webSourcesError = String(error?.message ?? error);
  }
  // DQL strings for web_access.dql's in(log.source, {...}); none matches nothing.
  const webSources = sources.length > 0 ? sources.map((source) => JSON.stringify(source)).join(", ") : '""';
  return {
    from: iso(start), to: iso(end), prevFrom: iso(start - 7 * DAY), label: day(start) + " ~ " + day(end - DAY), webSampling, delivery, language, groupBy, groupByFallback,
    scanLimitGB, patternMessages, patternMessagesDql: patternMessages ? ', "/var/log/messages"' : "",
    authBuckets: authBuckets.join(", "), authBucketsDql: authBuckets.length > 0 ? ", bucket: {" + authBuckets.map((name) => JSON.stringify(name)).join(", ") + "}" : "",
    webSources, webSourceCount: webSourcesError ? -1 : sources.length, webSourcesScan, webSourcesError,
  };
}
`;

/** Moves this template's older versions to the Workflows trash on each run, like the Morning Briefing's. */
const cleanupScript = () => `// ${MARKER}
import { executionsClient, workflowsClient } from "@dynatrace-sdk/client-automation";
import { httpClient } from "@dynatrace-sdk/http-client";

const CURRENT = ${SB_TEMPLATE_VERSION};
const PATTERN = /ops-navigator security-briefing template v(\\d+)/;

export default async function ({ execution_id }) {
  const deleted = [];
  const failed = [];
  try {
    const execution = await executionsClient.getExecution({ id: execution_id });
    const self = execution.workflow;
    const list = await workflowsClient.getWorkflows({ search: "${SB_WORKFLOW_SEARCH}", limit: 100 });
    for (const item of list.results) {
      if (item.id === self) continue;
      const full = await workflowsClient.getWorkflow({ id: item.id });
      const script = String(full.tasks?.["${SB_WINDOW_TASK}"]?.input?.script ?? "");
      const match = PATTERN.exec(script);
      if (!match || Number(match[1]) >= CURRENT) continue;
      try {
        await httpClient.send({ url: "/platform/automation/v1/workflows/" + encodeURIComponent(full.id) + "?trash=true", method: "DELETE" });
        deleted.push({ id: full.id, title: full.title, version: Number(match[1]) });
      } catch (error) {
        failed.push({ id: full.id, title: full.title, version: Number(match[1]), reason: String(error?.message ?? error) });
      }
    }
  } catch (error) {
    failed.push({ reason: String(error?.message ?? error) });
  }
  return { deleted, failed };
}
`;

/** The notebook: the report, then the queries behind it fixed to the week. */
const notebookScript = () => `${scriptHead([...CLIENT_IMPORTS, 'import { documentsClient } from "@dynatrace-sdk/client-document";'])}${GATHER_JS}
let sectionCount = 0;
const newId = () => "section-" + String(++sectionCount);
const markdown = (text) => ({ id: newId(), type: "markdown", markdown: text });
const dql = (title, query) => ({ id: newId(), type: "dql", title, showTitle: true, state: { input: { value: query, timeframe: { from: "now()-2h", to: "now()" } } } });

export default async function ({ execution_id }) {
  const { language, window, report } = await collect(execution_id);
  const sections = [report.header, report.summary, report.agenda, report.groups, report.details, report.usual].filter(Boolean).map(markdown);
  sections.push(markdown(language === "English" ? "## Queries" : "## 쿼리"));
  for (const name of TASK_QUERIES) sections.push(dql(QUERY_TITLES[name][language], forWindow(SECURITY_QUERIES[name], window)));
  sections.push(markdown(report.footer));
  const content = { version: "7", defaultTimeframe: { from: "now()-2h", to: "now()" }, sections };
  const document = await documentsClient.createDocument({
    body: { name: report.title, description: report.description, type: "notebook", content: new Blob([JSON.stringify(content)], { type: "application/json" }) },
  });
  const environmentUrl = getEnvironmentUrl().replace(/\\/$/, "");
  return { notebookId: document.id, name: report.title, url: environmentUrl + "/ui/apps/dynatrace.notebooks/notebook/" + document.id };
}
`;

/** The one email: the same report, the tenant leading the subject, the notebook linked when there is one. */
const composeEmailScript = () => `${scriptHead(CLIENT_IMPORTS)}${GATHER_JS}
export default async function ({ execution_id }) {
  const { language, report, tenant } = await collect(execution_id);
  let notebookUrl = null;
  try {
    const task = await executionsClient.getTaskExecution({ executionId: execution_id, id: "publish_notebook" });
    notebookUrl = typeof task.result?.url === "string" ? task.result.url : null;
  } catch (error) {
    notebookUrl = null;
  }
  const link = notebookUrl ? "\\n\\n**" + (language === "English" ? "Notebook" : "노트북") + ":** [" + report.title + "](" + notebookUrl + ")" : "";
  const parts = [report.header + link, report.summary, report.agenda, report.groups, report.details, report.usual, report.footer].filter(Boolean);
  return { subject: (tenant ? "[" + tenant + "] " : "") + report.title, body: parts.join("\\n\\n---\\n\\n"), notebookUrl };
}
`;

/** The pure report code and query texts, for scripts/security-check.mjs. */
export const securityReportScript = () => QUERIES_JS + SECURITY_CORE_JS;

// ---- Tasks --------------------------------------------------------------------------------------

const BY_EMAIL = `result("${SB_WINDOW_TASK}")["delivery"] in ["email", "both"]`;
const BY_NOTEBOOK = `result("${SB_WINDOW_TASK}")["delivery"] in ["notebook", "both"]`;

type TaskDefinition = {
  action: string;
  description: string;
  input: Record<string, unknown>;
  position: { x: number; y: number };
  predecessors: string[];
  conditions: Record<string, unknown>;
};

/** A query fixed to the week time_window worked out. */
const query = (name: SecurityQueryName, x: number): TaskDefinition => {
  const window = (key: string) => `{{ result("${SB_WINDOW_TASK}")["${key}"] }}`;
  const values: Record<string, string> = {
    FROM: window("from"), TO: window("to"), PREV_FROM: window("prevFrom"), BASE_FROM: window("prevFrom"), WEB_SAMPLING: window("webSampling"),
    SCAN_LIMIT: window("scanLimitGB"), SOURCE_SAMPLING: "1000", WEB_SOURCES: window("webSources"), PATTERN_MESSAGES: window("patternMessagesDql"), AUTH_BUCKETS: window("authBucketsDql"),
  };
  return {
    action: "dynatrace.automations:execute-dql-query",
    description: QUERY_TITLES[name].English,
    input: { query: SECURITY_QUERIES[name].replace(/\{([A-Z_]+)\}/g, (match, key: string) => values[key] ?? match) },
    position: { x, y: 2 },
    predecessors: [SB_WINDOW_TASK],
    conditions: { states: { [SB_WINDOW_TASK]: "OK" } },
  };
};

const taskDefinitions = (): Record<string, TaskDefinition> => ({
  [SB_CLEANUP_TASK]: {
    action: "dynatrace.automations:run-javascript",
    description: "Moves older versions of this workflow made by Ops Navigator to the trash",
    input: { script: cleanupScript() },
    position: { x: 3, y: 1 },
    predecessors: [],
    conditions: { states: {} },
  },
  [SB_WINDOW_TASK]: {
    action: "dynatrace.automations:run-javascript",
    description: "Works out the week (the 7 KST days before the run's day, or before weekEnding) as absolute UTC times, and finds the week's access log files",
    input: { script: windowScript() },
    position: { x: 0, y: 1 },
    predecessors: [],
    conditions: { states: {} },
  },
  ...Object.fromEntries(TASK_QUERIES.map((name, index) => [name, query(name, index - 2)])),
  [SB_NOTEBOOK_TASK]: {
    action: "dynatrace.automations:run-javascript",
    description: "Saves the briefing with its queries as a notebook (delivery: notebook or both)",
    input: { script: notebookScript() },
    position: { x: 0, y: 3 },
    predecessors: TASK_QUERIES,
    conditions: { states: Object.fromEntries(TASK_QUERIES.map((name) => [name, "ANY"])), custom: `{{ ${BY_NOTEBOOK} }}`, else: "SKIP" },
  },
  [SB_COMPOSE_TASK]: {
    action: "dynatrace.automations:run-javascript",
    description: "Puts the briefing into one email body, linking the notebook when there is one (delivery: email or both)",
    input: { script: composeEmailScript() },
    position: { x: 0, y: 4 },
    predecessors: [SB_NOTEBOOK_TASK],
    conditions: { states: { [SB_NOTEBOOK_TASK]: "ANY" }, custom: `{{ ${BY_EMAIL} }}`, else: "SKIP" },
  },
  [SB_EMAIL_TASK]: {
    action: "dynatrace.email:send-email",
    description: "Sends the briefing email (delivery: email or both)",
    input: {
      to: ['{{ input()["emails"]["to"] }}'],
      cc: ['{{ input()["emails"]["cc"] }}'],
      bcc: ['{{ input()["emails"]["bcc"] }}'],
      subject: `{{ result("${SB_COMPOSE_TASK}")["subject"] }}`,
      content: `{{ result("${SB_COMPOSE_TASK}")["body"] }}`,
    },
    position: { x: 0, y: 5 },
    predecessors: [SB_COMPOSE_TASK],
    conditions: { states: { [SB_COMPOSE_TASK]: "OK" }, custom: `{{ ${BY_EMAIL} }}`, else: "SKIP" },
  },
});

/** The tasks, each carrying its own key as `name` (the create intent needs it); no two on one spot. */
export const securityBriefingTasks = () => {
  const definitions = taskDefinitions();
  const taken = new Map<string, string>();
  for (const [name, task] of Object.entries(definitions)) {
    const spot = `${task.position.x},${task.position.y}`;
    const other = taken.get(spot);
    if (other) throw new Error(`Tasks ${other} and ${name} share position ${spot}`);
    taken.set(spot, name);
  }
  return Object.fromEntries(Object.entries(definitions).map(([name, task]) => [name, { name, ...task }]));
};

/** Every week on `day` (1 = Monday) at `time` in Korea. Saved as a Draft by the intent - it only fires once deployed. */
export const securitySchedule = (day: string, time: string) => {
  const [hour, minute] = time.split(":").map(Number);
  return {
    schedule: { isActive: true, isFaulty: false, trigger: { type: "cron", cron: `${minute} ${hour} * * ${day}` }, rule: null, timezone: "Asia/Seoul", filterParameters: {}, inputs: {} },
  };
};

export const securityBriefingWorkflow = (input: SbInput, day: string, time: string) => ({
  title: SB_WORKFLOW_TITLE,
  type: "STANDARD" as const,
  isPrivate: true,
  hourlyExecutionLimit: 10,
  input,
  tasks: securityBriefingTasks(),
  trigger: securitySchedule(day, time),
});

/** What the workflow uses, for Authorization settings set to a custom selection. */
export const SB_WORKFLOW_PERMISSIONS = [
  "storage:buckets:read", "storage:logs:read", "storage:security.events:read", "storage:entities:read",
  "email:emails:send", "document:documents:write", "automation:workflows:read", "automation:workflows:write",
];

const DAY_NAMES: Record<string, string> = { "0": "일", "1": "월", "2": "화", "3": "수", "4": "목", "5": "금", "6": "토" };

/** A saved workflow's settings in one line for the Automation page, or null when not this template's shape. */
export const summarizeSecurityWorkflow = (input: unknown, trigger: unknown): string | null => {
  if (typeof input !== "object" || input === null) return null;
  const { delivery, language, emails, webSampling, groupBy, groupByFallback, weekEnding, scanLimitGB, patternMessages, authBuckets } = input as Partial<SbInput>;
  if (delivery !== "email" && delivery !== "notebook" && delivery !== "both") return null;
  const cron = (trigger as { schedule?: { trigger?: { cron?: unknown } } } | undefined)?.schedule?.trigger?.cron;
  const parts = typeof cron === "string" ? cron.split(" ") : [];
  const when = parts.length === 5 ? `매주 ${DAY_NAMES[parts[4]] ?? parts[4]}요일 ${parts[1].padStart(2, "0")}:${parts[0].padStart(2, "0")} KST` : "스케줄 없음";
  const recipients = emails?.to?.length ? ` (${emails.to.join(", ")})` : "";
  const how = delivery === "notebook" ? "노트북" : delivery === "both" ? `이메일${recipients} + 노트북` : `이메일${recipients}`;
  return [when, how, language === "English" ? "English" : "한국어", `웹 로그 1/${webSampling ?? 10}`, `쿼리당 상한 ${scanLimitGB ?? 200} GB`, patternMessages ? "패턴에 messages 포함" : "", authBuckets ? `인증 로그 버킷 ${authBuckets}` : "", (groupBy ? `담당: 태그 ${groupBy}` : "담당: 호스트 그룹") + (groupByFallback ? ` (없으면 ${groupByFallback === "@hostgroup" ? "호스트 그룹" : `태그 ${groupByFallback}`})` : ""), weekEnding ? `기준 주 고정 ${weekEnding}` : ""].filter(Boolean).join(" / ");
};
