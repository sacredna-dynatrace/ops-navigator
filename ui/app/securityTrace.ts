/**
 * "IP 행적": what a finding's source IPs did on every server around it, in order (no SDK imports).
 *
 * Runs on a click only, over six hours of the access logs, the Linux auth logs and the Windows logon
 * events. The access log part is web_access.dql's own head, so a request is attributed and judged
 * exactly as in the findings.
 */
import { LINUX_ACCOUNT, LINUX_OUTCOME, LINUX_SOURCES, isIp } from "./securityEvidence";
import { SECURITY_QUERIES } from "./securityGenerated";
import { SEC_KINDS, isInternalIp, type SecFinding } from "./securitySignals";

export type TraceSource = "web" | "linux" | "windows";
const TRACE_SOURCES: TraceSource[] = ["web", "linux", "windows"];
export const TRACE_HOURS = 6;
/** Rows, one a minute per host, file and kind; a full result lost its end. */
export const TRACE_CAP = 20000;
/** Addresses read at once. */
export const TRACE_IPS = 50;
const HOUR = 3600000;

/** The addresses of a finding that can be traced, the finding's own order. */
export const traceableIps = (finding: SecFinding): string[] => finding.ips.filter(isIp).slice(0, TRACE_IPS);

/** Six hours up to an hour after the finding was last seen: what led to it, and what followed. */
export const traceWindow = (finding: SecFinding, windowTo: string, now: number): { from: string; to: string } => {
  const last = Date.parse(finding.last);
  const end = Date.parse(windowTo);
  const to = Math.min(now, (Number.isFinite(last) ? last : Number.isFinite(end) ? end : now) + HOUR);
  return { from: new Date(to - TRACE_HOURS * HOUR).toISOString(), to: new Date(to).toISOString() };
};

const q = (value: string) => JSON.stringify(value);
/** The text up to the first summarize: the lines with their source IP, status and kind. */
const webHead = () => SECURITY_QUERIES.web_access.slice(0, SECURITY_QUERIES.web_access.indexOf("\n| summarize"));
const replaceOnce = (text: string, anchor: string, by: string) => {
  if (text.split(anchor).length !== 2) throw new Error(`web_access.dql: "${anchor}" is not there once`);
  return text.replace(anchor, () => by);
};
const LINE = 'line = splitString(replacePattern(content, "LF SPACE+", " "), "\\n")';

/**
 * One query for all three logs and every address, with web_access.dql's placeholders still in it. With
 * matchesPhrase on the address Grail read the same for one log as for every log, so a query per log or per
 * address costs that many times one. The logs are named first: 50 busy clients read 9.75 GB of six hours
 * on tenant D, 36 without. Access log records are split into lines; the others stay whole.
 */
export const traceQuery = (ips: string[]): string => {
  const wrong = ips.find((ip) => !isIp(ip));
  if (ips.length === 0 || wrong !== undefined) throw new Error(`not an IP address: ${wrong ?? "-"}`);
  const phrases = ips.map((ip) => `matchesPhrase(content, ${q(ip)})`).join(" or ");
  // Once as an array: a query holds 1,000 expressions, and 40 addresses named three times were too many.
  // The longest first: 1.2.3.4 is also in 11.2.3.45.
  const wanted = ips.slice().sort((a, b) => b.length - a.length).map(q).join(", ");
  // matchesPhrase matches whole addresses: contains() of 1.2.3.4 is also in 11.2.3.45.
  let head = replaceOnce(webHead(), "| filter in(log.source, {WEB_SOURCES})", `| filter in(log.source, {WEB_SOURCES}) or in(log.source, ${LINUX_SOURCES}) or in(winlog.eventid, {"4624", "4625", "4648"})
| filter ${phrases}
| fieldsAdd part = if(in(log.source, ${LINUX_SOURCES}), "linux", else: if(isNotNull(winlog.eventid), "windows", else: "web"))`);
  head = replaceOnce(head, LINE, `part, winlog.eventid, ${LINE.replace("line = ", 'line = if(part == "web", ')}, else: array(content))`);
  head = replaceOnce(head, "\n| expand line", `\n| expand line\n| fieldsAdd wanted = array(${wanted})\n| filter iAny(contains(line, wanted[]))`);
  return `${head}
// Only requests an address sent - not those that name it further right in X-Forwarded-For.
| fieldsAdd who = if(part == "web", if(in(ip, wanted), ip), else: arrayFirst(arrayRemoveNulls(iCollectArray(if(contains(line, wanted[]), wanted[])))))
| filter isNotNull(who)
// One record holds many lines and one timestamp: the line's own time (IIS writes UTC), unless it is far off.
| parse line, "LD '[' HTTPDATE:t1 ']'"
| parse line, "SPACE? TIMESTAMP('yyyy-MM-dd HH:mm:ss'):t2"
| fieldsAdd at = if(part == "web", coalesce(t1, t2))
| fieldsAdd at = if(at > timestamp - 1h and at < timestamp + 1h, at, else: timestamp)
| fieldsAdd content = line
${LINUX_OUTCOME}
${LINUX_ACCOUNT}
| parse content, "DATA ('새 로그온:' | 'New Logon:' | '로그온을 실패한 계정:' | 'Account For Which Logon Failed:' | '자격 증명이 사용된 계정:' | 'Account Whose Credentials Were Used:') DATA ('계정 이름:' | 'Account Name:') SPACE* LD:winAccount"
| fieldsAdd kind = if(part == "web", kind, else: if(part == "linux", outcome, else: if(winlog.eventid == "4624", "logon succeeded", else: if(winlog.eventid == "4625", "logon failed", else: "explicit credentials")))),
    detail = if(part == "web", page, else: if(part == "linux", account, else: trim(winAccount))), ok = part == "web" and coalesce(ok, false), code = if(part == "web", status), post = part == "web" and (contains(l, "\\"post ") or contains(l, " post "))
| summarize { count = count(), posts = countIf(post), details = collectDistinct(detail, maxLength: 5), statuses = collectDistinct(code, maxLength: 5), first = min(at), last = max(at) },
    by: { who, part, minute = bin(at, 1m), kind, ok, host = host.name, source = if(part == "windows", "Windows Security", else: log.source) }
| sort first asc
| limit ${TRACE_CAP}`;
};

export type TraceMark = "critical" | "warning" | null;
export type TraceStep = {
  ip: string; from: TraceSource; kind: string; title: string; host: string; source: string; count: number; posts: number;
  /** Request paths (web) or accounts (logons), at most eight. */
  details: string[]; statuses: string[]; ok: boolean; first: string; last: string; mark: TraceMark;
};
export type TraceSummary = { events: number; requests: number; hosts: string[]; attacks: number; answeredAttacks: number; logons: number; failedLogons: number };

type Row = Record<string, unknown>;
const str = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(str).filter((item) => item !== "" && item !== "-") : []);

const TITLES: Record<string, string> = {
  other: "일반 요청", auth_denied: "접근 거부(401/403)",
  "logon succeeded": "로그온 성공", "logon failed": "로그온 실패", "explicit credentials": "다른 계정으로 로그온 시도",
  "sudo failed": "sudo 거부", sudo: "sudo", "su failed": "su 실패", su: "su", "ssh session": "SSH 연결·종료", "account change": "계정 변경",
};
const SUCCESS_KINDS = ["db_error", "webshell"];
const ATTACK_KINDS = ["scanner_tool", "injection", "probe_path"];
/** The same activity continues when the next minute of it comes within this span. */
const GAP = 10 * 60000;
/** Failed logons before one that worked: as in the findings (GUESSED_AFTER). */
const GUESSED_AFTER = 5;
const MAX_DETAILS = 8;

/**
 * The minutes as steps: the same kind, host, file and outcome within ten minutes is one step, so a scan
 * of 3,000 requests is a line and not 3,000. Steps are in order of their first event.
 */
const buildTrace = (rows: Row[], ip: string, defaultPageSource: string | null): { steps: TraceStep[]; summary: TraceSummary } => {
  const minutes = rows.map((row): TraceStep => {
    const from = TRACE_SOURCES.find((item) => item === row.part) ?? "web";
    const kind = str(row.kind) || "other";
    return {
      ip, from, kind, title: TITLES[kind] ?? SEC_KINDS[kind]?.Korean.title ?? kind, host: str(row.host) || "-", source: str(row.source), count: Number(row.count) || 0, posts: Number(row.posts) || 0,
      details: list(row.details), statuses: list(row.statuses), ok: row.ok === true || row.ok === "true", first: str(row.first), last: str(row.last), mark: null,
    };
  }).sort((a, b) => Date.parse(a.first) - Date.parse(b.first));
  const steps: TraceStep[] = [];
  const open = new Map<string, TraceStep>();
  for (const minute of minutes) {
    const key = [minute.from, minute.kind, minute.host, minute.source, minute.ok].join("|");
    const step = open.get(key);
    if (step && Date.parse(minute.first) - Date.parse(step.last) <= GAP) {
      step.count += minute.count;
      step.posts += minute.posts;
      if (Date.parse(minute.last) > Date.parse(step.last)) step.last = minute.last;
      step.details = Array.from(new Set([...step.details, ...minute.details])).slice(0, MAX_DETAILS);
      step.statuses = Array.from(new Set([...step.statuses, ...minute.statuses])).sort();
    } else {
      const next = { ...minute };
      steps.push(next);
      open.set(key, next);
    }
  }
  const failedBefore = (at: string) => minutes.reduce((sum, item) => sum + (item.kind === "logon failed" && Date.parse(item.first) < Date.parse(at) ? item.count : 0), 0);
  for (const step of steps) {
    if (SUCCESS_KINDS.includes(step.kind)) step.mark = "critical";
    // A site that answers any path with one page answers a probe 2xx too: no sign of anything.
    else if (ATTACK_KINDS.includes(step.kind) && step.ok && step.source !== defaultPageSource) step.mark = "warning";
    else if (step.kind === "logon succeeded" && failedBefore(step.last) >= GUESSED_AFTER) step.mark = "critical";
    else if (step.kind === "logon succeeded" && !isInternalIp(ip)) step.mark = "warning";
  }
  const total = (match: (step: TraceStep) => boolean) => steps.reduce((sum, step) => sum + (match(step) ? step.count : 0), 0);
  const isAttack = (step: TraceStep) => ATTACK_KINDS.includes(step.kind) || SUCCESS_KINDS.includes(step.kind);
  return {
    steps,
    summary: {
      events: total(() => true), requests: total((step) => step.from === "web"), hosts: Array.from(new Set(steps.map((step) => step.host))).sort(), attacks: total(isAttack), answeredAttacks: total((step) => isAttack(step) && step.ok),
      logons: total((step) => step.kind === "logon succeeded"), failedLogons: total((step) => step.kind === "logon failed"),
    },
  };
};

const n = (value: number) => value.toLocaleString("ko-KR");
/** One line of what was found, naming only the logs the address is in: "attacks 0" beside 3,393 failed logons read as no attack. */
export const summaryText = (summary: TraceSummary): string => {
  if (summary.events === 0) return "읽은 로그에 이 IP가 없음";
  const parts = [`서버 ${n(summary.hosts.length)}대`];
  if (summary.requests > 0) parts.push(`웹 요청 ${n(summary.requests)}건${summary.attacks > 0 ? ` (공격으로 보이는 요청 ${n(summary.attacks)}건, 그중 2xx 응답 ${n(summary.answeredAttacks)}건)` : ""}`);
  if (summary.failedLogons + summary.logons > 0) parts.push(`로그온 실패 ${n(summary.failedLogons)}건, 성공 ${n(summary.logons)}건`);
  if (parts.length === 1) parts.push(`${n(summary.events)}건`);
  return parts.join(" · ");
};

/** Steps that are not everyday traffic: "all", "notable" (attacks, refusals, logons, account changes) or "suspect" (marked). */
export type TraceFilter = "all" | "notable" | "suspect";
const EVERYDAY = ["other", "ssh session", "sudo", "su"];
export const filterSteps = (steps: TraceStep[], filter: TraceFilter): TraceStep[] =>
  filter === "all" ? steps : steps.filter((step) => step.mark !== null || (filter === "notable" && !EVERYDAY.includes(step.kind)));

export type IpTrace = { ip: string; steps: TraceStep[]; summary: TraceSummary; first: string; last: string; mark: TraceMark };
const RANK = { critical: 0, warning: 1 } as const;
const rank = (mark: TraceMark) => (mark === null ? 2 : RANK[mark]);

/**
 * Every address on its own - failures of one do not mark another's logon - the ones to look at first:
 * marked, then logged on, then by events. Addresses the logs do not hold come back in `missing`.
 */
export const buildTraces = (rows: Row[], ips: string[], defaultPageSource: string | null): { traces: IpTrace[]; steps: TraceStep[]; summary: TraceSummary; missing: string[] } => {
  const byIp = new Map<string, Row[]>(ips.map((ip) => [ip, []]));
  for (const row of rows) byIp.get(str(row.who))?.push(row);
  const traces = Array.from(byIp.entries()).filter(([, own]) => own.length > 0).map(([ip, own]): IpTrace => {
    const { steps, summary } = buildTrace(own, ip, defaultPageSource);
    const last = steps.reduce((latest, step) => (Date.parse(step.last) > Date.parse(latest) ? step.last : latest), steps[0].last);
    return { ip, steps, summary, first: steps[0].first, last, mark: steps.reduce<TraceMark>((worst, step) => (rank(step.mark) < rank(worst) ? step.mark : worst), null) };
  }).sort((a, b) => rank(a.mark) - rank(b.mark) || b.summary.logons - a.summary.logons || b.summary.events - a.summary.events);
  const total = (field: Exclude<keyof TraceSummary, "hosts">) => traces.reduce((sum, trace) => sum + trace.summary[field], 0);
  return {
    traces,
    steps: traces.flatMap((trace) => trace.steps).sort((a, b) => Date.parse(a.first) - Date.parse(b.first)),
    summary: {
      events: total("events"), requests: total("requests"), hosts: Array.from(new Set(traces.flatMap((trace) => trace.summary.hosts))).sort(),
      attacks: total("attacks"), answeredAttacks: total("answeredAttacks"), logons: total("logons"), failedLogons: total("failedLogons"),
    },
    missing: ips.filter((ip) => !traces.some((trace) => trace.ip === ip)),
  };
};
