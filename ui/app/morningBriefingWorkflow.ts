import { MB_QUERIES, type MbQueryName } from "./morningBriefingQueries";
import { answerLanguageLine } from "./problemAnalysis";

/**
 * The Morning Briefing workflow: yesterday (a KST calendar day) in five sections - problems, services
 * and logs, infrastructure, users, notable changes - with the key actions on top, as a notebook and/or
 * one email. Moved here from a Claude skill that ran the same queries through MCP; what that taught:
 * - the day is fixed as absolute UTC timestamps (KST midnight to midnight), never now()-48h..now()-24h,
 *   which moved with the run and gave numbers nobody could reproduce (time_window works it out once,
 *   and every query and notebook cell carries it; the `date` input reruns a past day);
 * - a query with nothing to show keeps its section as "no data", and a failed one says it failed;
 * - the sentences and tables come from the records with fixed thresholds; the AI only words the key
 *   actions from a ranked list that carries the numbers, and numbers it adds send the run back to that
 *   list. A guess is labelled as one.
 * The queries are morning-queries/*.dql (npm run gen:morning-queries); npm run test:morning checks the
 * report on saved results from several tenants.
 *
 * No SDK imports: the page and a plain Node script both build it.
 */
export const MB_TEMPLATE_VERSION = 1;
export const MB_WORKFLOW_TITLE = "[Ops Navigator] Morning Briefing";
export const MB_WORKFLOW_SEARCH = "Morning Briefing";
/** In the time_window task's script - the intent drops a workflow description - to recognize our workflow. */
export const MB_MARKER_PATTERN = /ops-navigator morning-briefing template v(\d+)/;
const MARKER = `ops-navigator morning-briefing template v${MB_TEMPLATE_VERSION}`;

export const WINDOW_TASK = "time_window";
export const MB_RANK_TASK = "rank_findings";
export const MB_SUMMARY_TASK = "summary_prompt";
export const MB_NOTEBOOK_TASK = "publish_notebook";
export const MB_COMPOSE_TASK = "compose_email";
export const MB_EMAIL_TASK = "email_report";

export type MbDelivery = "email" | "notebook" | "both";
export type MbLanguage = "Korean" | "English";
export type MbInput = {
  delivery: MbDelivery;
  language: MbLanguage;
  emails: { to: string[]; cc: string[]; bcc: string[] };
  /** A KST day (YYYY-MM-DD) to brief instead of yesterday - for rerunning a past day. Empty: yesterday. */
  date: string;
  /** samplingRatio of the two log queries: 1 reads every log, 100 one in a hundred (counts are estimates). */
  logSampling: number;
};

/**
 * 1/100 by default: one day of logs was 126 GB to scan on tenant A (1.27 GB sampled) against 2.8 GB on
 * tenant B; the estimates were within 0.1% of the full counts on both.
 */
export const LOG_SAMPLINGS = [1, 10, 100, 1000] as const;
export const DEFAULT_MB_INPUT: MbInput = { delivery: "both", language: "Korean", emails: { to: [], cc: [], bcc: [] }, date: "", logSampling: 100 };
export const DEFAULT_MB_TIME = "08:00";
export const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Which queries feed each section - the notebook puts them under it. */
const SECTION_QUERIES: Record<string, MbQueryName[]> = {
  problems: ["problems"],
  services: ["services", "log_levels", "log_errors"],
  infrastructure: ["host_cpu", "process_events", "davis_events", "deployments"],
  users: ["rum"],
  changes: ["services", "bizevents"],
};

const QUERY_TITLES: Record<MbQueryName, Record<MbLanguage, string>> = {
  problems: { Korean: "Problem (중복 제외, 기간과 겹친 것)", English: "Problems (no duplicates, overlapping the day)" },
  services: { Korean: "서비스 요청·실패율·응답 시간 (지난주 같은 요일 요청 포함)", English: "Service requests, failure rate, response time (with the same weekday last week)" },
  log_levels: { Korean: "로그 수준 분포 (샘플링)", English: "Log levels (sampled)" },
  log_errors: { Korean: "반복 ERROR 로그 (샘플링, 숫자는 #)", English: "Repeated ERROR logs (sampled, digits as #)" },
  host_cpu: { Korean: "호스트 CPU (시간 평균의 평균·최대)", English: "Host CPU (mean and peak of hourly averages)" },
  process_events: { Korean: "프로세스 재시작·크래시", English: "Process restarts and crashes" },
  davis_events: { Korean: "Davis 이벤트 분포", English: "Davis events by type" },
  deployments: { Korean: "배포 이벤트", English: "Deployment events" },
  rum: { Korean: "RUM 애플리케이션", English: "RUM applications" },
  bizevents: { Korean: "비즈니스 이벤트 (지난주 같은 요일 대비)", English: "Business events (against the same weekday last week)" },
};

// ---- The report, shared by rank_findings, publish_notebook and compose_email ---------------------
// Plain JavaScript in a String.raw: no backticks and no dollar-brace inside, so the workflow runtime
// gets it as written. buildBriefing is pure - scripts/morning-check.mjs runs it on saved results.

const REPORT_CORE = String.raw`
const NL = "\n";
const THRESHOLDS = { cpuCaution: 30, cpuCritical: 70, errorRatio: 0.1, errorRatioMapping: 50, repeat: 3, restart: 10, longOpenDays: 7, changePercent: 50, failureRate: 1, rumErrorRate: 5 };
// The smallest volumes a rate or a change is judged on (requests a week before, events a week before,
// requests yesterday for a failure rate) - a service with 4 requests failing 2 is no finding.
const CHANGE_MIN = 1000;
const CHANGE_MIN_EVENTS = 100;
const FAIL_MIN = 100;

const TEXT = {
  Korean: {
    name: "[모닝 브리핑] ",
    environment: "환경", day: "기준일", window: "분석 기간", createdAt: "생성 시각", sampling: "로그 샘플링",
    samplingValue: (n) => n === 1 ? "전체 (샘플링 없음)" : "1/" + n + " (로그 건수는 추정치)",
    kpiTitle: "## 한눈에 보기", summaryTitle: "## 핵심 조치",
    summaryFallback: "AI 요약을 받지 못해 우선순위가 높은 항목을 그대로 보여 줍니다.",
    summaryNone: "기준을 넘은 항목이 없습니다.",
    noData: "수집 없음", failed: "데이터를 가져오지 못했습니다 (쿼리 실패).",
    more: (n) => "외 " + fmt(n) + "건", queries: "이 섹션의 쿼리",
    footer: "모든 시각은 KST(UTC+9)입니다. 쿼리는 기준일의 절대 시각으로 고정되어 있어 다시 실행해도 같은 숫자가 나옵니다.",
    mailFooter: "쿼리와 원본 데이터는 함께 만든 노트북에 있습니다.", mailFooterNoNotebook: "쿼리를 다시 실행하려면 workflow의 전달 방식에 노트북을 추가하세요.",
    notebook: "노트북", notebookLink: "노트북에서 보기",
    kpi: { problems: "새 Problem", openAtEnd: "24:00 기준 열린 Problem", services: "요청이 있던 서비스", requests: "서비스 요청 합계", errorRatio: "ERROR 로그 비율", hosts: "CPU 위험·주의 호스트", restarts: "크래시·재시작 10회 이상", users: "RUM 사용자" },
    sections: { problems: "## 1. Problem", services: "## 2. 서비스와 로그", infrastructure: "## 3. 인프라", users: "## 4. 사용자 (RUM)", changes: "## 5. 특이 변동" },
    sub: { services: "### 서비스", logs: "### 로그", repeated: "#### 반복 ERROR 로그", hosts: "### 호스트 CPU", processes: "### 프로세스 재시작·크래시", events: "### Davis 이벤트", deployments: "### 배포", serviceChanges: "### 서비스 요청 변화", bizevents: "### 비즈니스 이벤트" },
    opened: (n) => "어제 새로 열린 Problem은 " + fmt(n) + "건입니다.",
    byCategory: (list) => " 유형별로 " + list + "입니다.",
    peakHour: (h, n) => "가장 많이 열린 시간대는 " + h + "시(" + fmt(n) + "건)입니다.",
    carried: (n) => "그 전에 시작해 어제까지 이어진 Problem은 " + fmt(n) + "건입니다.",
    openAtEnd: (n) => "24:00에 열려 있던 Problem은 " + fmt(n) + "건입니다.",
    longOpen: (n, days) => "그중 " + days + "일 이상 열려 있는 Problem이 " + fmt(n) + "건 있습니다(심각도 높음).",
    problemHeaders: ["Problem", "제목", "유형", "시작 (KST)", "지속", "24:00 상태", "근본 원인", "영향 엔티티", "영향 사용자"],
    open: "열림", closed: "닫힘",
    servicesLine: (n, sum, prev, change) => "요청이 있던 서비스는 " + fmt(n) + "개, 요청 합계는 " + fmt(sum) + "건입니다" + (prev > 0 ? " (지난주 같은 요일 " + fmt(prev) + "건, " + signed(change) + "%)." : "."),
    failureLine: (n) => "실패율 " + THRESHOLDS.failureRate + "% 이상인 서비스(요청 " + FAIL_MIN + "건 이상)는 " + fmt(n) + "개입니다.",
    slowLine: (name, ms) => "평균 응답 시간이 가장 긴 서비스는 " + name + " (" + fmt(ms) + " ms)입니다.",
    serviceHeaders: ["서비스", "요청", "실패율 (%)", "평균 응답 (ms)"],
    failureTitle: "#### 실패율 상위", slowTitle: "#### 응답 시간 상위",
    logsLine: (total, error, warn, ratio) => "로그는 " + fmt(total) + "건이며 ERROR " + fmt(error) + "건(" + ratio + "%), WARN " + fmt(warn) + "건입니다.",
    estimated: (n) => "건수는 1/" + n + " 샘플링으로 추정한 값입니다.",
    overRatio: "ERROR 비율이 기준 " + THRESHOLDS.errorRatio + "%를 넘었습니다.",
    mapping: "로그 대부분이 ERROR로 표시됩니다. 실제 오류보다 로그 수준 설정(수집 단계의 레벨 매핑)을 먼저 확인하세요.",
    repeatedNote: "같은 메시지가 " + THRESHOLDS.repeat + "회 이상 반복되는 오류입니다. 원인은 코드 버그일 수도, 설정·인증서·외부 연동일 수도 있으니 로그와 트레이스로 확인하세요. 메시지의 숫자는 #으로 바꿨습니다.",
    repeatedHeaders: ["출처", "메시지 (앞부분)", "건수", "호스트"],
    hostsLine: (n, a, b, c) => "호스트 " + fmt(n) + "대 중 평균 CPU " + THRESHOLDS.cpuCritical + "% 초과(위험) " + fmt(a) + "대, " + THRESHOLDS.cpuCaution + "~" + THRESHOLDS.cpuCritical + "%(주의) " + fmt(b) + "대, " + THRESHOLDS.cpuCaution + "% 미만(정상) " + fmt(c) + "대입니다.",
    noHosts: "호스트 CPU 지표가 없습니다. 호스트 단위 모니터링을 하지 않는 환경일 수 있습니다.",
    hostHeaders: ["호스트", "평균 CPU (%)", "최대 (시간 평균, %)", "판정"],
    bands: { critical: "위험", caution: "주의", normal: "정상" },
    crashLine: (n) => "프로세스 크래시가 " + fmt(n) + "건 있습니다. 즉시 조사가 필요합니다.",
    restartLine: (n) => "같은 프로세스가 " + THRESHOLDS.restart + "회 이상 재시작한 경우가 " + fmt(n) + "개입니다(구조적 문제 의심).",
    noProcessEvents: "프로세스 재시작·크래시 이벤트가 없습니다.",
    processHeaders: ["유형", "프로세스", "호스트", "횟수", "판정"],
    crash: "크래시", restart: "재시작", investigate: "즉시 조사", structural: "구조적 문제 의심",
    eventsLine: (n, type, count) => "Davis 이벤트는 " + fmt(n) + "건(Problem 갱신 제외)이며 가장 많은 유형은 " + type + "(" + fmt(count) + "건)입니다.",
    eventHeaders: ["이벤트 유형", "건수"],
    noDeployments: "배포 이벤트가 없습니다.",
    deploymentHeaders: ["시각 (KST)", "유형", "이름", "대상"],
    rumLine: (n, users, errors) => "RUM 애플리케이션 " + fmt(n) + "개에서 사용자 약 " + fmt(users) + "명, 오류 " + fmt(errors) + "건이 있었습니다.",
    rumHeaders: ["애플리케이션", "요청", "오류", "오류율 (%)", "사용자", "평균 응답 (ms)"],
    changesLine: (n) => "지난주 같은 요일 대비 요청이 " + THRESHOLDS.changePercent + "% 이상 바뀐 서비스(지난주 " + fmt(CHANGE_MIN) + "건 이상)는 " + fmt(n) + "개입니다.",
    newServices: (n) => "지난주 같은 요일에는 요청이 없다가 어제 " + fmt(CHANGE_MIN) + "건 이상 받은 서비스는 " + fmt(n) + "개입니다.",
    changeHeaders: ["서비스", "지난주 같은 요일", "어제", "변화 (%)"],
    bizHeaders: ["공급자", "유형", "지난주 같은 요일", "어제", "변화 (%)"],
    bizLine: (n, sum, prev) => "비즈니스 이벤트 유형 " + fmt(n) + "개, 어제 " + fmt(sum) + "건(지난주 같은 요일 " + fmt(prev) + "건)입니다.",
    bizChanged: (n) => "지난주 같은 요일 대비 " + THRESHOLDS.changePercent + "% 이상 바뀐 유형(지난주 " + fmt(CHANGE_MIN_EVENTS) + "건 이상)은 " + fmt(n) + "개입니다.",
    noChanges: "기준을 넘은 변화가 없습니다.",
    duration: (minutes) => minutes >= 1440 ? Math.floor(minutes / 1440) + "일 " + Math.floor((minutes % 1440) / 60) + "시간" : minutes >= 60 ? Math.floor(minutes / 60) + "시간 " + (minutes % 60) + "분" : minutes + "분",
    c: {
      crash: (p, h, n) => "[인프라] 프로세스 " + p + "(" + h + ")에서 크래시 " + fmt(n) + "건 - 즉시 조사",
      longOpen: (id, title, d) => "[Problem] " + id + " '" + title + "'가 " + d + "째 열려 있음",
      openAtEnd: (n, ids) => "[Problem] 24:00에 열려 있던 Problem " + fmt(n) + "건: " + ids,
      restart: (p, h, n) => "[인프라] 프로세스 " + p + "(" + h + ") 재시작 " + fmt(n) + "회 - 구조적 문제 의심",
      cpu: (n, list) => "[인프라] 평균 CPU " + THRESHOLDS.cpuCritical + "% 초과 호스트 " + fmt(n) + "대: " + list,
      mapping: (r) => "[로그] ERROR 비율 " + r + "% - 로그 대부분이 ERROR로 표시됨, 로그 수준 설정 점검",
      ratio: (r, s, n) => "[로그] ERROR 비율 " + r + "% (기준 " + THRESHOLDS.errorRatio + "%) - 가장 많은 출처 " + s + " (" + fmt(n) + "건)",
      failure: (s, r, n) => "[서비스] " + s + " 실패율 " + r + "% (요청 " + fmt(n) + "건)",
      repeated: (s, m, n) => "[로그] 반복 오류 " + s + ": '" + m + "' " + fmt(n) + "건 - 원인 확인 필요",
      drop: (s, a, b, c) => "[서비스] " + s + " 요청 " + fmt(a) + " -> " + fmt(b) + "건 (" + signed(c) + "%)",
      biz: (t, a, b, c) => "[비즈니스] " + t + " " + fmt(a) + " -> " + fmt(b) + "건 (" + signed(c) + "%)",
      rum: (a, r, n) => "[사용자] " + a + " 오류율 " + r + "% (오류 " + fmt(n) + "건)",
    },
  },
  English: {
    name: "[Morning Briefing] ",
    environment: "Environment", day: "Day", window: "Window", createdAt: "Created", sampling: "Log sampling",
    samplingValue: (n) => n === 1 ? "all (no sampling)" : "1/" + n + " (log counts are estimates)",
    kpiTitle: "## At a glance", summaryTitle: "## Key actions",
    summaryFallback: "The AI summary did not come back, so the top-ranked items are shown as they are.",
    summaryNone: "Nothing crossed a threshold.",
    noData: "No data", failed: "Could not get the data (the query failed).",
    more: (n) => fmt(n) + " more", queries: "Queries of this section",
    footer: "All times are KST (UTC+9). The queries are fixed to the day's absolute times, so a rerun gives the same numbers.",
    mailFooter: "The queries and raw data are in the notebook made with this run.", mailFooterNoNotebook: "Add the notebook to the workflow's delivery to rerun the queries.",
    notebook: "Notebook", notebookLink: "Open in the notebook",
    kpi: { problems: "New problems", openAtEnd: "Problems open at 24:00", services: "Services with requests", requests: "Service requests", errorRatio: "ERROR log share", hosts: "Hosts at CPU risk/caution", restarts: "Crashes, 10+ restarts", users: "RUM users" },
    sections: { problems: "## 1. Problems", services: "## 2. Services and logs", infrastructure: "## 3. Infrastructure", users: "## 4. Users (RUM)", changes: "## 5. Notable changes" },
    sub: { services: "### Services", logs: "### Logs", repeated: "#### Repeated ERROR logs", hosts: "### Host CPU", processes: "### Process restarts and crashes", events: "### Davis events", deployments: "### Deployments", serviceChanges: "### Service request changes", bizevents: "### Business events" },
    opened: (n) => fmt(n) + " problems opened yesterday.",
    byCategory: (list) => " By type: " + list + ".",
    peakHour: (h, n) => "Most opened at " + h + ":00 (" + fmt(n) + ").",
    carried: (n) => fmt(n) + " started earlier and ran into yesterday.",
    openAtEnd: (n) => fmt(n) + " were open at 24:00.",
    longOpen: (n, days) => fmt(n) + " of them have been open " + days + " days or longer (high severity).",
    problemHeaders: ["Problem", "Title", "Category", "Start (KST)", "Duration", "At 24:00", "Root cause", "Affected entities", "Affected users"],
    open: "open", closed: "closed",
    servicesLine: (n, sum, prev, change) => fmt(n) + " services had requests, " + fmt(sum) + " in total" + (prev > 0 ? " (same weekday last week: " + fmt(prev) + ", " + signed(change) + "%)." : "."),
    failureLine: (n) => fmt(n) + " services failed " + THRESHOLDS.failureRate + "% or more of their requests (" + FAIL_MIN + "+ requests).",
    slowLine: (name, ms) => "The slowest on average was " + name + " (" + fmt(ms) + " ms).",
    serviceHeaders: ["Service", "Requests", "Failure rate (%)", "Avg response (ms)"],
    failureTitle: "#### Highest failure rates", slowTitle: "#### Slowest",
    logsLine: (total, error, warn, ratio) => fmt(total) + " logs, " + fmt(error) + " ERROR (" + ratio + "%), " + fmt(warn) + " WARN.",
    estimated: (n) => "Counts are estimated from a 1/" + n + " sample.",
    overRatio: "The ERROR share is over the " + THRESHOLDS.errorRatio + "% threshold.",
    mapping: "Most logs are marked ERROR. Check the log level mapping at ingest before treating them as errors.",
    repeatedNote: "A message repeated " + THRESHOLDS.repeat + "+ times. The cause may be a code bug or configuration, certificates or a dependency - check logs and traces. Digits are shown as #.",
    repeatedHeaders: ["Source", "Message (start)", "Count", "Host"],
    hostsLine: (n, a, b, c) => "Of " + fmt(n) + " hosts, " + fmt(a) + " averaged over " + THRESHOLDS.cpuCritical + "% CPU (risk), " + fmt(b) + " " + THRESHOLDS.cpuCaution + "-" + THRESHOLDS.cpuCritical + "% (caution), " + fmt(c) + " under " + THRESHOLDS.cpuCaution + "% (normal).",
    noHosts: "No host CPU metrics - host-level monitoring may be off here.",
    hostHeaders: ["Host", "Avg CPU (%)", "Peak (hourly avg, %)", "Rating"],
    bands: { critical: "risk", caution: "caution", normal: "normal" },
    crashLine: (n) => fmt(n) + " process crashes - investigate now.",
    restartLine: (n) => fmt(n) + " processes restarted " + THRESHOLDS.restart + "+ times (structural problem suspected).",
    noProcessEvents: "No process restarts or crashes.",
    processHeaders: ["Type", "Process", "Host", "Count", "Rating"],
    crash: "crash", restart: "restart", investigate: "investigate now", structural: "structural problem suspected",
    eventsLine: (n, type, count) => fmt(n) + " Davis events (problem updates left out); the most were " + type + " (" + fmt(count) + ").",
    eventHeaders: ["Event type", "Count"],
    noDeployments: "No deployment events.",
    deploymentHeaders: ["Time (KST)", "Type", "Name", "Target"],
    rumLine: (n, users, errors) => fmt(n) + " RUM applications, about " + fmt(users) + " users and " + fmt(errors) + " errors.",
    rumHeaders: ["Application", "Requests", "Errors", "Error rate (%)", "Users", "Avg response (ms)"],
    changesLine: (n) => fmt(n) + " services changed their requests by " + THRESHOLDS.changePercent + "% or more (" + fmt(CHANGE_MIN) + "+ the same weekday last week).",
    newServices: (n) => fmt(n) + " services had no requests the same weekday last week and " + fmt(CHANGE_MIN) + "+ yesterday.",
    changeHeaders: ["Service", "Day before", "Yesterday", "Change (%)"],
    bizHeaders: ["Provider", "Type", "Day before", "Yesterday", "Change (%)"],
    bizLine: (n, sum, prev) => fmt(n) + " business event types, " + fmt(sum) + " yesterday (" + fmt(prev) + " the same weekday last week).",
    bizChanged: (n) => fmt(n) + " types changed by " + THRESHOLDS.changePercent + "% or more (" + fmt(CHANGE_MIN_EVENTS) + "+ the same weekday last week).",
    noChanges: "No change crossed a threshold.",
    duration: (minutes) => minutes >= 1440 ? Math.floor(minutes / 1440) + "d " + Math.floor((minutes % 1440) / 60) + "h" : minutes >= 60 ? Math.floor(minutes / 60) + "h " + (minutes % 60) + "m" : minutes + "m",
    c: {
      crash: (p, h, n) => "[Infrastructure] Process " + p + " (" + h + ") crashed " + fmt(n) + " times - investigate now",
      longOpen: (id, title, d) => "[Problem] " + id + " '" + title + "' open for " + d,
      openAtEnd: (n, ids) => "[Problem] " + fmt(n) + " problems open at 24:00: " + ids,
      restart: (p, h, n) => "[Infrastructure] Process " + p + " (" + h + ") restarted " + fmt(n) + " times - structural problem suspected",
      cpu: (n, list) => "[Infrastructure] " + fmt(n) + " hosts averaged over " + THRESHOLDS.cpuCritical + "% CPU: " + list,
      mapping: (r) => "[Logs] ERROR share " + r + "% - most logs marked ERROR, check the log level mapping",
      ratio: (r, s, n) => "[Logs] ERROR share " + r + "% (threshold " + THRESHOLDS.errorRatio + "%) - top source " + s + " (" + fmt(n) + ")",
      failure: (s, r, n) => "[Services] " + s + " failure rate " + r + "% (" + fmt(n) + " requests)",
      repeated: (s, m, n) => "[Logs] Repeated error in " + s + ": '" + m + "' " + fmt(n) + " times - find the cause",
      drop: (s, a, b, c) => "[Services] " + s + " requests " + fmt(a) + " -> " + fmt(b) + " (" + signed(c) + "%)",
      biz: (t, a, b, c) => "[Business] " + t + " " + fmt(a) + " -> " + fmt(b) + " (" + signed(c) + "%)",
      rum: (a, r, n) => "[Users] " + a + " error rate " + r + "% (" + fmt(n) + " errors)",
    },
  },
};

const num = (value) => { const n = Number(value); return Number.isFinite(n) ? n : 0; };
const fmt = (value) => { const n = Number(value); return Number.isFinite(n) ? n.toLocaleString("en-US", { maximumFractionDigits: 1 }) : "-"; };
const signed = (value) => (value > 0 ? "+" : "") + fmt(Math.round(value * 10) / 10);
const round1 = (value) => Math.round(value * 10) / 10;
const truthy = (value) => value === true || value === "true";
const kst = (iso) => { const ms = Date.parse(String(iso)); return Number.isFinite(ms) ? new Date(ms + 9 * 3600000).toISOString().slice(5, 16).replace("T", " ") : "-"; };
const kstHour = (iso) => { const ms = Date.parse(String(iso)); return Number.isFinite(ms) ? new Date(ms + 9 * 3600000).getUTCHours() : null; };
const cell = (value) => (value === null || value === undefined || value === "" ? "-" : String(value)).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
// A log message as code, so markdown in it shows as text; backticks inside become quotes.
const BACKTICK = String.fromCharCode(96);
const code = (value) => BACKTICK + String(value ?? "").replace(/\s+/g, " ").split(BACKTICK).join("'") + BACKTICK;
const table = (headers, rows) => rows.length === 0 ? "" : "| " + headers.join(" | ") + " |" + NL + "|" + headers.map(() => " --- |").join("") + NL + rows.map((row) => "| " + row.map(cell).join(" | ") + " |").join(NL);
const change = (now, before) => before > 0 ? (now - before) * 100 / before : null;
const short = (value, length) => { const text = String(value ?? ""); return text.length > length ? text.slice(0, length - 1) + "…" : text; };

/**
 * The briefing for one day from the query records (byName: query name -> records, or null when the
 * query failed): the at-a-glance lines, the five sections and the ranked key-action candidates.
 */
function buildBriefing(byName, window, language, environmentUrl) {
  const t = TEXT[language] || TEXT.Korean;
  const rowsOf = (name) => Array.isArray(byName[name]) ? byName[name] : null;
  const candidates = [];
  const kpi = [];
  const problemLink = (row) => environmentUrl && row.event_id ? "[" + row.display_id + "](" + environmentUrl + "/ui/apps/dynatrace.davis.problems/problem/" + encodeURIComponent(row.event_id) + ")" : String(row.display_id);
  const sampling = num(window.sampling) || 1;

  // 1. Problems
  const problemParts = [];
  const problems = rowsOf("problems");
  if (!problems) problemParts.push(t.failed);
  else {
    const opened = problems.filter((row) => truthy(row.opened_in_window));
    const openAtEnd = problems.filter((row) => truthy(row.open_at_end));
    const longOpen = openAtEnd.filter((row) => num(row.duration_minutes) >= THRESHOLDS.longOpenDays * 1440);
    const categories = {};
    for (const row of opened) categories[row.category || "-"] = (categories[row.category || "-"] || 0) + 1;
    const hours = {};
    for (const row of opened) { const h = kstHour(row.start); if (h !== null) hours[h] = (hours[h] || 0) + 1; }
    const peak = Object.entries(hours).sort((a, b) => b[1] - a[1])[0];
    let line = t.opened(opened.length);
    if (opened.length > 0) line += t.byCategory(Object.entries(categories).sort((a, b) => b[1] - a[1]).map(([name, n]) => name + " " + fmt(n)).join(", "));
    const lines = [line];
    if (peak && opened.length > 1) lines.push(t.peakHour(peak[0], peak[1]));
    if (problems.length > opened.length) lines.push(t.carried(problems.length - opened.length));
    lines.push(t.openAtEnd(openAtEnd.length) + (longOpen.length > 0 ? " " + t.longOpen(longOpen.length, THRESHOLDS.longOpenDays) : ""));
    problemParts.push(lines.join(" "));
    const sorted = problems.slice().sort((a, b) => (truthy(b.open_at_end) - truthy(a.open_at_end)) || (num(b.duration_minutes) - num(a.duration_minutes)));
    const shown = sorted.slice(0, 20);
    if (shown.length > 0) problemParts.push(table(t.problemHeaders, shown.map((row) => [problemLink(row), short(row.title, 80), row.category, kst(row.start), t.duration(num(row.duration_minutes)), truthy(row.open_at_end) ? t.open : t.closed, short(row.root_cause, 60), fmt(row.affected_entities), fmt(row.affected_users)])) + (sorted.length > 20 ? NL + NL + t.more(sorted.length - 20) : ""));
    kpi.push([t.kpi.problems, fmt(opened.length)], [t.kpi.openAtEnd, fmt(openAtEnd.length)]);
    for (const row of longOpen.slice(0, 3)) candidates.push({ rank: 2, text: t.c.longOpen(row.display_id, short(row.title, 60), t.duration(num(row.duration_minutes))) });
    const recent = openAtEnd.filter((row) => !longOpen.includes(row));
    if (recent.length > 0) candidates.push({ rank: 3, text: t.c.openAtEnd(recent.length, recent.slice(0, 5).map((row) => row.display_id + " " + short(row.title, 40)).join(", ")) });
  }

  // 2. Services and logs
  const serviceParts = [];
  const services = rowsOf("services");
  serviceParts.push(t.sub.services);
  if (!services) serviceParts.push(t.failed);
  else if (services.length === 0) serviceParts.push(t.noData);
  else {
    const sum = services.reduce((total, row) => total + num(row.requests), 0);
    const prev = services.reduce((total, row) => total + num(row.prev_requests), 0);
    serviceParts.push(t.servicesLine(services.length, sum, prev, change(sum, prev) ?? 0));
    const busy = services.filter((row) => num(row.requests) >= FAIL_MIN);
    const failing = busy.filter((row) => num(row.failure_rate) >= THRESHOLDS.failureRate).sort((a, b) => num(b.failure_rate) - num(a.failure_rate));
    serviceParts.push(t.failureLine(failing.length));
    if (failing.length > 0) serviceParts.push(t.failureTitle + NL + NL + table(t.serviceHeaders, failing.slice(0, 10).map((row) => [row.service, fmt(row.requests), fmt(row.failure_rate), fmt(row.response_time_ms)])));
    const slow = busy.slice().sort((a, b) => num(b.response_time_ms) - num(a.response_time_ms)).slice(0, 10);
    if (slow.length > 0) serviceParts.push(t.slowLine(slow[0].service, num(slow[0].response_time_ms)) + NL + NL + t.slowTitle + NL + NL + table(t.serviceHeaders, slow.map((row) => [row.service, fmt(row.requests), fmt(row.failure_rate), fmt(row.response_time_ms)])));
    kpi.push([t.kpi.services, fmt(services.length)], [t.kpi.requests, fmt(sum) + (prev > 0 ? " (" + signed(change(sum, prev)) + "%)" : "")]);
    for (const row of failing.slice(0, 3)) candidates.push({ rank: 7, text: t.c.failure(row.service, fmt(row.failure_rate), num(row.requests)) });
  }
  serviceParts.push(t.sub.logs);
  const levels = rowsOf("log_levels");
  const errors = rowsOf("log_errors");
  if (!levels) serviceParts.push(t.failed);
  else {
    const level = levels[0] || {};
    const total = num(level.total) * sampling, error = num(level.error) * sampling, warn = num(level.warn) * sampling;
    if (total === 0) serviceParts.push(t.noData);
    else {
      const ratio = round1(error * 100 / total);
      const lines = [t.logsLine(total, error, warn, ratio)];
      if (sampling > 1) lines.push(t.estimated(sampling));
      if (ratio > THRESHOLDS.errorRatioMapping) lines.push(t.mapping);
      else if (ratio > THRESHOLDS.errorRatio) lines.push(t.overRatio);
      serviceParts.push(lines.join(" "));
      kpi.push([t.kpi.errorRatio, fmt(ratio) + "%"]);
      const top = errors && errors[0];
      if (ratio > THRESHOLDS.errorRatioMapping) candidates.push({ rank: 6, text: t.c.mapping(fmt(ratio)) });
      else if (ratio > THRESHOLDS.errorRatio && top) candidates.push({ rank: 6, text: t.c.ratio(fmt(ratio), top.source || "-", num(top.count) * sampling) });
    }
  }
  if (levels && errors && errors.length > 0) {
    const repeated = errors.filter((row) => num(row.count) * sampling >= THRESHOLDS.repeat);
    serviceParts.push(t.sub.repeated + NL + NL + t.repeatedNote + NL + NL + table(t.repeatedHeaders, errors.slice(0, 10).map((row) => [short(row.source, 60), code(short(row.message, 140)), fmt(num(row.count) * sampling), short(row.host, 50)])));
    for (const row of repeated.slice(0, 2)) candidates.push({ rank: 8, text: t.c.repeated(short(row.source, 50), short(row.message, 120), num(row.count) * sampling) });
  } else if (!errors && levels) serviceParts.push(t.sub.repeated + NL + NL + t.failed);

  // 3. Infrastructure
  const infraParts = [];
  infraParts.push(t.sub.hosts);
  const hosts = rowsOf("host_cpu");
  let hostsAtRisk = null;
  if (!hosts) infraParts.push(t.failed);
  else if (hosts.length === 0) infraParts.push(t.noHosts);
  else {
    const band = (row) => num(row.avg_cpu) > THRESHOLDS.cpuCritical ? "critical" : num(row.avg_cpu) >= THRESHOLDS.cpuCaution ? "caution" : "normal";
    const critical = hosts.filter((row) => band(row) === "critical");
    const caution = hosts.filter((row) => band(row) === "caution");
    infraParts.push(t.hostsLine(hosts.length, critical.length, caution.length, hosts.length - critical.length - caution.length));
    const shown = hosts.slice().sort((a, b) => num(b.avg_cpu) - num(a.avg_cpu)).slice(0, Math.max(5, Math.min(15, critical.length + caution.length)));
    infraParts.push(table(t.hostHeaders, shown.map((row) => [row.host, fmt(row.avg_cpu), fmt(row.peak_cpu), t.bands[band(row)]])));
    hostsAtRisk = critical.length + caution.length;
    if (critical.length > 0) candidates.push({ rank: 5, text: t.c.cpu(critical.length, critical.slice(0, 3).map((row) => row.host + " " + fmt(row.avg_cpu) + "%").join(", ")) });
  }
  kpi.push([t.kpi.hosts, hostsAtRisk === null ? "-" : fmt(hostsAtRisk)]);
  infraParts.push(t.sub.processes);
  const processes = rowsOf("process_events");
  if (!processes) infraParts.push(t.failed);
  else if (processes.length === 0) { infraParts.push(t.noProcessEvents); kpi.push([t.kpi.restarts, "0"]); }
  else {
    const crashes = processes.filter((row) => row["event.type"] === "PGI_CRASHED_INFO");
    const restarts = processes.filter((row) => row["event.type"] === "PROCESS_RESTART" && num(row.events) >= THRESHOLDS.restart);
    const lines = [];
    if (crashes.length > 0) lines.push(t.crashLine(crashes.reduce((total, row) => total + num(row.events), 0)));
    if (restarts.length > 0) lines.push(t.restartLine(restarts.length));
    if (lines.length > 0) infraParts.push(lines.join(" "));
    infraParts.push(table(t.processHeaders, processes.slice(0, 15).map((row) => {
      const isCrash = row["event.type"] === "PGI_CRASHED_INFO";
      return [isCrash ? t.crash : t.restart, short(row.process, 60), short(row.host, 50), fmt(row.events), isCrash ? t.investigate : num(row.events) >= THRESHOLDS.restart ? t.structural : "-"];
    })));
    kpi.push([t.kpi.restarts, fmt(crashes.length + restarts.length)]);
    for (const row of crashes.slice(0, 3)) candidates.push({ rank: 1, text: t.c.crash(row.process || "-", row.host || "-", num(row.events)) });
    for (const row of restarts.slice(0, 3)) candidates.push({ rank: 4, text: t.c.restart(row.process || "-", row.host || "-", num(row.events)) });
  }
  infraParts.push(t.sub.events);
  const events = rowsOf("davis_events");
  if (!events) infraParts.push(t.failed);
  else if (events.length === 0) infraParts.push(t.noData);
  else {
    const total = events.reduce((sum, row) => sum + num(row.events), 0);
    infraParts.push(t.eventsLine(total, events[0]["event.type"], num(events[0].events)) + NL + NL + table(t.eventHeaders, events.slice(0, 10).map((row) => [row["event.type"], fmt(row.events)])));
  }
  infraParts.push(t.sub.deployments);
  const deployments = rowsOf("deployments");
  if (!deployments) infraParts.push(t.failed);
  else if (deployments.length === 0) infraParts.push(t.noDeployments);
  else infraParts.push(table(t.deploymentHeaders, deployments.slice(0, 10).map((row) => [kst(row.start), row["event.type"], short(row.name, 60), short(row.entity, 60)])) + (deployments.length > 10 ? NL + NL + t.more(deployments.length - 10) : ""));

  // 4. Users
  const userParts = [];
  const rum = rowsOf("rum");
  if (!rum) userParts.push(t.failed);
  else if (rum.length === 0) { userParts.push(t.noData); kpi.push([t.kpi.users, "-"]); }
  else {
    const users = rum.reduce((sum, row) => sum + num(row.users), 0);
    const errorsTotal = rum.reduce((sum, row) => sum + num(row.errors), 0);
    userParts.push(t.rumLine(rum.length, users, errorsTotal));
    userParts.push(table(t.rumHeaders, rum.slice(0, 10).map((row) => [row.application, fmt(row.requests), fmt(row.errors), fmt(num(row.requests) > 0 ? round1(num(row.errors) * 100 / num(row.requests)) : 0), fmt(row.users), fmt(row.duration_ms)])));
    kpi.push([t.kpi.users, fmt(users)]);
    for (const row of rum) {
      const rate = num(row.requests) > 0 ? round1(num(row.errors) * 100 / num(row.requests)) : 0;
      if (rate >= THRESHOLDS.rumErrorRate) candidates.push({ rank: 11, text: t.c.rum(row.application, fmt(rate), num(row.errors)) });
    }
  }

  // 5. Notable changes
  const changeParts = [];
  changeParts.push(t.sub.serviceChanges);
  if (!services) changeParts.push(t.failed);
  else if (services.length === 0) changeParts.push(t.noData);
  else {
    const moved = services.filter((row) => num(row.prev_requests) >= CHANGE_MIN && Math.abs(change(num(row.requests), num(row.prev_requests))) >= THRESHOLDS.changePercent)
      .sort((a, b) => Math.abs(change(num(b.requests), num(b.prev_requests))) - Math.abs(change(num(a.requests), num(a.prev_requests))));
    const fresh = services.filter((row) => num(row.prev_requests) === 0 && num(row.requests) >= CHANGE_MIN);
    changeParts.push(t.changesLine(moved.length) + (fresh.length > 0 ? " " + t.newServices(fresh.length) : ""));
    if (moved.length > 0) changeParts.push(table(t.changeHeaders, moved.slice(0, 10).map((row) => [row.service, fmt(row.prev_requests), fmt(row.requests), signed(change(num(row.requests), num(row.prev_requests)))])));
    for (const row of moved.slice(0, 3)) candidates.push({ rank: 9, text: t.c.drop(row.service, num(row.prev_requests), num(row.requests), change(num(row.requests), num(row.prev_requests))) });
  }
  changeParts.push(t.sub.bizevents);
  const biz = rowsOf("bizevents");
  if (!biz) changeParts.push(t.failed);
  else if (biz.length === 0) changeParts.push(t.noData);
  else {
    const sum = biz.reduce((total, row) => total + num(row.current), 0);
    const prev = biz.reduce((total, row) => total + num(row.previous), 0);
    const moved = biz.filter((row) => num(row.previous) >= CHANGE_MIN_EVENTS && Math.abs(change(num(row.current), num(row.previous))) >= THRESHOLDS.changePercent);
    changeParts.push(t.bizLine(biz.length, sum, prev) + " " + t.bizChanged(moved.length));
    changeParts.push(table(t.bizHeaders, biz.slice(0, 10).map((row) => [row["event.provider"], row["event.type"], fmt(row.previous), fmt(row.current), num(row.previous) > 0 ? signed(change(num(row.current), num(row.previous))) : "-"])));
    for (const row of moved.slice(0, 3)) candidates.push({ rank: 10, text: t.c.biz(row["event.type"], num(row.previous), num(row.current), change(num(row.current), num(row.previous))) });
  }

  const sections = [
    { key: "problems", title: t.sections.problems, body: problemParts.join(NL + NL) },
    { key: "services", title: t.sections.services, body: serviceParts.join(NL + NL) },
    { key: "infrastructure", title: t.sections.infrastructure, body: infraParts.join(NL + NL) },
    { key: "users", title: t.sections.users, body: userParts.join(NL + NL) },
    { key: "changes", title: t.sections.changes, body: changeParts.join(NL + NL) },
  ];
  const ranked = candidates.sort((a, b) => a.rank - b.rank).map((item) => item.text);
  return { kpi: t.kpiTitle + NL + NL + table(language === "English" ? ["Item", "Value"] : ["항목", "값"], kpi), sections, candidates: ranked };
}

/** Every number in a text, commas dropped ("1,234.5" -> "1234.5"). */
const numbersIn = (text) => (String(text).match(/\d[\d,]*(\.\d+)?/g) || []).map((value) => value.replace(/,/g, ""));

/**
 * The AI's key actions, if every number in them is one of the candidates' numbers; otherwise null and
 * the candidates go out as they are - a number the data does not hold must not reach the briefing.
 */
// Assist's sign-offs - its English-only note (it closed the first diw85600 run's key actions, after a
// rule) and its Agentic AI promotion - go, with the blank lines and rule they leave behind.
const LANGUAGE_NOTE = /^(?=.*Dynatrace Assist)(?=.*(영어|English))(?=.*(지원|support)).*$|^.*(영어로?만 지원|only (officially )?supported in English).*$/gim;
const ASSIST_PROMO = /^.*(enable Agentic AI|Agentic AI(를|을)? 활성화).*$/gim;
const tidy = (text) => String(text || "").replace(LANGUAGE_NOTE, "").replace(ASSIST_PROMO, "").replace(/\n{3,}/g, "\n\n").replace(/\n+---[ \t]*\s*$/, "").trim();

function checkedSummary(text, candidates) {
  const summary = tidy(text).replace(/^[•●▪] */gm, "- ").trim();
  if (!summary) return null;
  const known = new Set(numbersIn(candidates.join(NL)));
  const unknown = numbersIn(summary).filter((value) => !known.has(value) && !/^[1-9]$/.test(value));
  return unknown.length === 0 ? summary : null;
}
`;

/** The query texts and section map, for the notebook's DQL cells. */
const QUERIES_JS = `const MB_QUERIES = ${JSON.stringify(MB_QUERIES)};
const SECTION_QUERIES = ${JSON.stringify(SECTION_QUERIES)};
const QUERY_TITLES = ${JSON.stringify(QUERY_TITLES)};
const QUERY_NAMES = ${JSON.stringify(Object.keys(MB_QUERIES))};
const forWindow = (query, window) => query.replace(/\\{(FROM|TO|PREV_FROM|PREV_TO|SAMPLING)\\}/g, (_, key) => String({ FROM: window.from, TO: window.to, PREV_FROM: window.prevFrom, PREV_TO: window.prevTo, SAMPLING: window.sampling }[key]));
`;

/** The run's window, input and query records, then the briefing - for the three report tasks. */
const GATHER_JS = String.raw`
async function gather(execution_id) {
  const execution = await executionsClient.getExecution({ id: execution_id });
  const input = execution.input ?? {};
  const language = input.language === "English" ? "English" : "Korean";
  const windowTask = await executionsClient.getTaskExecution({ executionId: execution_id, id: "time_window" });
  const window = windowTask.result ?? {};
  const byName = {};
  for (const name of QUERY_NAMES) {
    try {
      const task = await executionsClient.getTaskExecution({ executionId: execution_id, id: name });
      byName[name] = Array.isArray(task.result?.records) ? task.result.records : null;
    } catch (error) {
      byName[name] = null;
    }
  }
  let environmentUrl = "";
  try {
    environmentUrl = getEnvironmentUrl().replace(/\/$/, "");
  } catch (error) {
    environmentUrl = "";
  }
  const tenant = environmentUrl.replace(/^https?:\/\//, "").split(".")[0];
  return { input, language, window, byName, environmentUrl, tenant };
}

async function collect(execution_id) {
  const { language, window, byName, environmentUrl, tenant } = await gather(execution_id);
  const t = TEXT[language];
  const briefing = buildBriefing(byName, window, language, environmentUrl);
  let summary = null;
  try {
    const task = await executionsClient.getTaskExecution({ executionId: execution_id, id: "summary_prompt" });
    summary = checkedSummary(task.result?.text, briefing.candidates);
  } catch (error) {
    summary = null;
  }
  if (!summary) summary = briefing.candidates.length === 0 ? t.summaryNone : briefing.candidates.slice(0, 5).map((line) => "- " + line).join(NL) + NL + NL + "_" + t.summaryFallback + "_";
  const stamp = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 16).replace("T", " ") + " KST";
  const title = t.name + window.day;
  const header = [
    "# " + title,
    (tenant ? "**" + t.environment + ":** " + tenant + " (" + environmentUrl + ")  " + NL : "")
      + "**" + t.day + ":** " + window.day + " (KST)  " + NL
      + "**" + t.window + ":** " + window.day + " 00:00 ~ 24:00 KST (" + window.from + " ~ " + window.to + ")  " + NL
      + "**" + t.sampling + ":** " + t.samplingValue(Number(window.sampling) || 1) + "  " + NL
      + "**" + t.createdAt + ":** " + stamp,
  ].join(NL + NL);
  return { language, t, window, briefing, summary, title, header, tenant, environmentUrl };
}
`;

const scriptHead = (imports: string[]) => `// ${MARKER}
${imports.join("\n")}
${QUERIES_JS}${REPORT_CORE}`;

const CLIENT_IMPORTS = [
  'import { executionsClient } from "@dynatrace-sdk/client-automation";',
  'import { getEnvironmentUrl } from "@dynatrace-sdk/app-environment";',
];

/** The day: the `date` input, or yesterday in KST from when the run started; and the log sampling. */
const windowScript = () => `// ${MARKER}
import { executionsClient } from "@dynatrace-sdk/client-automation";

const SAMPLINGS = [1, 10, 100, 1000];
const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");

export default async function ({ execution_id }) {
  const execution = await executionsClient.getExecution({ id: execution_id });
  const input = execution.input ?? {};
  const typed = String(input.date ?? "").trim();
  let day = typed;
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(typed)) {
    const started = execution.startedAt ? new Date(execution.startedAt).getTime() : Date.now();
    const kst = new Date(started + 9 * 3600000);
    day = new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate() - 1)).toISOString().slice(0, 10);
  }
  const start = Date.parse(day + "T00:00:00+09:00");
  if (!Number.isFinite(start)) throw new Error("Input 'date' must be a day like 2026-11-28, got '" + typed + "'.");
  const asked = Number(input.logSampling);
  const sampling = SAMPLINGS.includes(asked) ? asked : 100;
  // Compared with the same weekday a week before: against the day before, a Saturday briefing showed
  // 140 of 591 services moving by half or more (tenant A, 2026-11-28) - the weekend, not a change.
  return { day, from: iso(start), to: iso(start + 86400000), prevFrom: iso(start - 7 * 86400000), prevTo: iso(start - 6 * 86400000), sampling };
}
`;

/** The key-action candidates for the AI, numbered, in the run's language. */
const rankScript = () => `${scriptHead(CLIENT_IMPORTS)}${GATHER_JS}
export default async function ({ execution_id }) {
  const { language, window, byName, environmentUrl } = await gather(execution_id);
  const { candidates } = buildBriefing(byName, window, language, environmentUrl);
  return { count: candidates.length, candidates: candidates.map((line, index) => String(index + 1) + ". " + line).join(NL) };
}
`;

/** The notebook: header and key actions, then each section with the queries behind it, fixed to the day. */
const notebookScript = () => `${scriptHead([...CLIENT_IMPORTS, 'import { documentsClient } from "@dynatrace-sdk/client-document";'])}${GATHER_JS}
let sectionCount = 0;
const newId = () => "section-" + String(++sectionCount);
const markdown = (text) => ({ id: newId(), type: "markdown", markdown: text });
const dql = (title, query) => ({ id: newId(), type: "dql", title, showTitle: true, state: { input: { value: query, timeframe: { from: "now()-2h", to: "now()" } } } });

export default async function ({ execution_id }) {
  const { language, t, window, briefing, summary, title, header, tenant } = await collect(execution_id);
  const sections = [markdown(header + NL + NL + briefing.kpi), markdown(t.summaryTitle + NL + NL + summary)];
  for (const section of briefing.sections) {
    sections.push(markdown(section.title + NL + NL + section.body));
    sections.push(markdown("#### " + t.queries));
    for (const name of SECTION_QUERIES[section.key]) sections.push(dql(QUERY_TITLES[name][language], forWindow(MB_QUERIES[name], window)));
  }
  sections.push(markdown("_" + t.footer + "_"));
  const content = { version: "7", defaultTimeframe: { from: "now()-2h", to: "now()" }, sections };
  const document = await documentsClient.createDocument({
    body: { name: title, description: (tenant ? tenant + " · " : "") + window.day + " KST", type: "notebook", content: new Blob([JSON.stringify(content)], { type: "application/json" }) },
  });
  const environmentUrl = getEnvironmentUrl().replace(/\\/$/, "");
  return { notebookId: document.id, name: title, url: environmentUrl + "/ui/apps/dynatrace.notebooks/notebook/" + document.id };
}
`;

/** The one email: the same briefing, the tenant leading the subject, the notebook linked when there is one. */
const composeEmailScript = () => `${scriptHead(CLIENT_IMPORTS)}${GATHER_JS}
export default async function ({ execution_id }) {
  const { t, briefing, summary, title, header, tenant } = await collect(execution_id);
  let notebookUrl = null;
  try {
    const task = await executionsClient.getTaskExecution({ executionId: execution_id, id: "publish_notebook" });
    notebookUrl = typeof task.result?.url === "string" ? task.result.url : null;
  } catch (error) {
    notebookUrl = null;
  }
  const parts = [header + (notebookUrl ? "  " + NL + "**" + t.notebook + ":** [" + t.notebookLink + "](" + notebookUrl + ")" : ""), briefing.kpi, t.summaryTitle + NL + NL + summary];
  for (const section of briefing.sections) parts.push("---", section.title + NL + NL + section.body);
  parts.push("---", "_" + t.footer + " " + (notebookUrl ? t.mailFooter : t.mailFooterNoNotebook) + "_");
  return { subject: (tenant ? "[" + tenant + "] " : "") + title, body: parts.join(NL + NL), notebookUrl };
}
`;

/** The shared script for scripts/morning-check.mjs: the pure briefing code and the query texts. */
export const morningReportScript = () => QUERIES_JS + REPORT_CORE;

// ---- Tasks --------------------------------------------------------------------------------------

const BY_EMAIL = `input()["delivery"] in ["email", "both"]`;
const BY_NOTEBOOK = `input()["delivery"] in ["notebook", "both"]`;
const IS_ENGLISH = `input()["language"] == "English"`;
const byLanguage = (korean: string, english: string) => `{{ "${english}" if ${IS_ENGLISH} else "${korean}" }}`;

const SUMMARY_PROMPT = `Below are candidate actions from yesterday's operations briefing of a Dynatrace environment, already ranked by severity: crashes, long-open problems, problems open at midnight, restarts, CPU, logs, failing services, repeated errors, traffic changes, business events, user errors. Each starts with its area in brackets and carries its numbers.

Pick the 3 to 5 that matter most for today and write each as one short bullet: what to look at and why, keeping the item names and numbers exactly as given. Add no number, cause or item that is not in the candidates. A candidate marked as a hypothesis stays a hypothesis.

Candidates:
{{ result("${MB_RANK_TASK}")["candidates"] }}`;
const SUMMARY_INSTRUCTION = [
  "Answer with the bullets only, no heading and no closing remark.",
  byLanguage(answerLanguageLine("Korean"), answerLanguageLine("English")),
].join("\n");

type TaskDefinition = {
  action: string;
  description: string;
  input: Record<string, unknown>;
  position: { x: number; y: number };
  predecessors: string[];
  conditions: Record<string, unknown>;
  retry?: Record<string, unknown>;
};

/** A query fixed to the day time_window worked out. */
const query = (name: MbQueryName, x: number): TaskDefinition => {
  const window = (key: string) => `{{ result("${WINDOW_TASK}")["${key}"] }}`;
  const values: Record<string, string> = { FROM: window("from"), TO: window("to"), PREV_FROM: window("prevFrom"), PREV_TO: window("prevTo"), SAMPLING: window("sampling") };
  return {
    action: "dynatrace.automations:execute-dql-query",
    description: QUERY_TITLES[name].English,
    input: { query: MB_QUERIES[name].replace(/\{(FROM|TO|PREV_FROM|PREV_TO|SAMPLING)\}/g, (_match, key: string) => values[key]) },
    position: { x, y: 2 },
    predecessors: [WINDOW_TASK],
    conditions: { states: { [WINDOW_TASK]: "OK" } },
  };
};

const QUERY_NAMES = Object.keys(MB_QUERIES) as MbQueryName[];

const taskDefinitions = (): Record<string, TaskDefinition> => ({
  [WINDOW_TASK]: {
    action: "dynatrace.automations:run-javascript",
    description: "Works out the briefing day (yesterday in KST, or the date input) as absolute UTC times",
    input: { script: windowScript() },
    position: { x: 0, y: 1 },
    predecessors: [],
    conditions: { states: {} },
  },
  ...Object.fromEntries(QUERY_NAMES.map((name, index) => [name, query(name, index - 5)])),
  [MB_RANK_TASK]: {
    action: "dynatrace.automations:run-javascript",
    description: "Ranks the findings against the thresholds into key-action candidates",
    input: { script: rankScript() },
    position: { x: 0, y: 3 },
    predecessors: QUERY_NAMES,
    conditions: { states: Object.fromEntries(QUERY_NAMES.map((name) => [name, "ANY"])) },
  },
  [MB_SUMMARY_TASK]: {
    action: "dynatrace.davis.workflow.actions:prompt-generative-ai",
    description: "Picks and words the key actions from the ranked candidates with Dynatrace generative AI",
    input: { config: "disabled", autoTrim: true, prompt: SUMMARY_PROMPT, instruction: SUMMARY_INSTRUCTION, supplementary: "" },
    position: { x: 0, y: 4 },
    predecessors: [MB_RANK_TASK],
    conditions: { states: { [MB_RANK_TASK]: "OK" }, custom: `{{ result("${MB_RANK_TASK}")["count"] > 0 }}`, else: "SKIP" },
    retry: { count: 2, delay: 30, failedLoopIterationsOnly: true },
  },
  [MB_NOTEBOOK_TASK]: {
    action: "dynatrace.automations:run-javascript",
    description: "Saves the briefing with its queries as a notebook (delivery: notebook or both)",
    input: { script: notebookScript() },
    position: { x: 0, y: 5 },
    predecessors: [MB_SUMMARY_TASK],
    conditions: { states: { [MB_SUMMARY_TASK]: "ANY" }, custom: `{{ ${BY_NOTEBOOK} }}`, else: "SKIP" },
  },
  [MB_COMPOSE_TASK]: {
    action: "dynatrace.automations:run-javascript",
    description: "Puts the briefing into one email body, linking the notebook when there is one (delivery: email or both)",
    input: { script: composeEmailScript() },
    position: { x: 0, y: 6 },
    predecessors: [MB_NOTEBOOK_TASK],
    conditions: { states: { [MB_NOTEBOOK_TASK]: "ANY" }, custom: `{{ ${BY_EMAIL} }}`, else: "SKIP" },
  },
  [MB_EMAIL_TASK]: {
    action: "dynatrace.email:send-email",
    description: "Sends the briefing email (delivery: email or both)",
    input: {
      to: ['{{ input()["emails"]["to"] }}'],
      cc: ['{{ input()["emails"]["cc"] }}'],
      bcc: ['{{ input()["emails"]["bcc"] }}'],
      subject: `{{ result("${MB_COMPOSE_TASK}")["subject"] }}`,
      content: `{{ result("${MB_COMPOSE_TASK}")["body"] }}`,
    },
    position: { x: 0, y: 7 },
    predecessors: [MB_COMPOSE_TASK],
    conditions: { states: { [MB_COMPOSE_TASK]: "OK" }, custom: `{{ ${BY_EMAIL} }}`, else: "SKIP" },
  },
});

/** The tasks, each carrying its own key as `name` (the create intent needs it); no two on one spot. */
export const morningBriefingTasks = () => {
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

/** Every day at `time` in Korea. Saved as a Draft by the intent - it only fires once deployed. */
export const morningSchedule = (time: string) => ({
  schedule: { isActive: true, isFaulty: false, trigger: { type: "time", time }, rule: null, timezone: "Asia/Seoul", filterParameters: {}, inputs: {} },
});

export const morningBriefingWorkflow = (input: MbInput, time: string) => ({
  title: MB_WORKFLOW_TITLE,
  type: "STANDARD" as const,
  isPrivate: true,
  hourlyExecutionLimit: 10,
  input,
  tasks: morningBriefingTasks(),
  trigger: morningSchedule(time),
});

/**
 * What the workflow uses, for Authorization settings set to a custom selection: the Grail tables it
 * reads, generative AI, email, a notebook, and its own run's task results.
 */
export const MB_WORKFLOW_PERMISSIONS = [
  "storage:buckets:read", "storage:events:read", "storage:logs:read", "storage:bizevents:read", "storage:metrics:read",
  "storage:entities:read", "davis-copilot:conversations:execute", "email:emails:send", "document:documents:write", "automation:workflows:read",
];

/** A saved workflow's settings in one line for the Automation page, or null when not this template's shape. */
export const summarizeMorningWorkflow = (input: unknown, trigger: unknown): string | null => {
  if (typeof input !== "object" || input === null) return null;
  const { delivery, language, emails, logSampling, date } = input as Partial<MbInput>;
  if (delivery !== "email" && delivery !== "notebook" && delivery !== "both") return null;
  const time = (trigger as { schedule?: { trigger?: { time?: unknown } } } | undefined)?.schedule?.trigger?.time;
  const recipients = emails?.to?.length ? ` (${emails.to.join(", ")})` : "";
  const how = delivery === "notebook" ? "노트북" : delivery === "both" ? `이메일${recipients} + 노트북` : `이메일${recipients}`;
  const when = typeof time === "string" ? `매일 ${time} KST` : "스케줄 없음";
  const sampling = logSampling === 1 ? "로그 전체" : `로그 1/${logSampling ?? 100}`;
  return [when, how, language === "English" ? "English" : "한국어", sampling, date ? `기준일 고정 ${date}` : ""].filter(Boolean).join(" / ");
};
