/**
 * The queries behind a Security finding (no SDK imports): the log lines the page shows on a click, and
 * the investigation the page hands to the Investigations app. Each one filters on what found the
 * finding - the log file, the host, the source IP or the account - so it returns that finding's lines,
 * not every line of the host.
 *
 * Cost: the access logs were 113 GB a day on tenant D. The lines on the page read the hour before the
 * finding was last seen; the investigation reads at most the day before it. Only the "every log" query
 * reads all log sources, and it is named so.
 */
import { WINDOWS_KINDS, type SecFinding } from "./securitySignals";

export type EvidenceWindow = { from: string; to: string };
/** `note` is what to look for in the result; `caution` a warning about running it. */
export type EvidenceQuery = { id: string; name: string; note: string; caution?: string; query: string; from: string; to: string };

const HOUR = 3600000;
const DAY = 24 * HOUR;
export const LINUX_SOURCES = `{"/var/log/secure", "/var/log/auth.log", "/var/log/messages"}`;
/** The Windows events an investigation reads: logons, lockouts, account and group changes, installs. */
const WINDOWS_INVESTIGATION_IDS = ["4624", "4625", "4648", "4672", "4720", "4722", "4723", "4724", "4725", "4726", "4728", "4732", "4738", "4740", "4756", "4767", "1102", "4697", "7045", "4698", "5038"];
const WINDOWS_CHANGE_IDS = ["4720", "4722", "4724", "4725", "4726", "4728", "4732", "4738", "4756", "1102", "4697", "7045", "4698", "5038"];

const q = (value: string) => JSON.stringify(value);
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
const ms = (value: string, fallback: number) => {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};
export const isIp = (value: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(value) || /^[0-9a-f:]+:[0-9a-f:]*$/i.test(value);
const set = (values: string[]) => `{${values.map(q).join(", ")}}`;
const anyContains = (values: string[], field = "content") => (values.length === 1 ? `contains(${field}, ${q(values[0])})` : `(${values.map((value) => `contains(${field}, ${q(value)})`).join(" or ")})`);
/**
 * Lines naming an address: matchesPhrase takes whole addresses (contains() of 1.2.3.4 is also in 11.2.3.45)
 * and reads far less - an hour of every log on tenant D 1.45 GB against 3.95. A /24's "a.b.c." is no whole
 * address; there both read the same, and contains stays.
 */
const names = (needle: string) => `${isIp(needle) ? "matchesPhrase" : "contains"}(content, ${q(needle)})`;
const namesAny = (ips: string[]) => (ips.length === 1 ? names(ips[0]) : `(${ips.map(names).join(" or ")})`);
const hostFilter = (finding: SecFinding) => (finding.hosts.length > 0 ? `\n| filter in(host.name, ${set(finding.hosts.slice(0, 20))})` : "");
const fetchLogs = (window: EvidenceWindow) => `fetch logs, from: ${q(window.from)}, to: ${q(window.to)}`;
const fetchEvents = (window: EvidenceWindow) => `fetch security.events, from: ${q(window.from)}, to: ${q(window.to)}`;

/** Finding last seen, clamped into the page window; the span before it, never before the window. */
const lastSeen = (finding: SecFinding, window: EvidenceWindow) => Math.min(ms(window.to, Date.now()), ms(finding.last, ms(window.to, Date.now())) + 60000);
const before = (finding: SecFinding, window: EvidenceWindow, span: number, clamp: boolean): EvidenceWindow => {
  const to = lastSeen(finding, window);
  const clamped = clamp ? Math.max(ms(window.from, to - span), to - span) : to - span;
  // Last seen before the window (a record's own clock, a window moved since): the span before it, unclamped.
  const from = clamped < to ? clamped : to - span;
  return { from: iso(from), to: iso(to) };
};
/** The finding's own span (first to last seen), at most `cap` long. */
const ownSpan = (finding: SecFinding, window: EvidenceWindow, cap: number): EvidenceWindow => {
  const to = lastSeen(finding, window);
  const first = ms(finding.first, ms(window.from, to - cap)) - 60000;
  return { from: iso(Math.max(first, to - cap)), to: iso(to) };
};

/**
 * An account where sshd, sudo and the account tools write it ("for admin ", "user=admin"), not the
 * bare name: "test" alone matched the host web-test-01 on every line of it.
 */
const accountMatch = (accounts: string[]) => `(${accounts.flatMap((account) => [`user ${account} `, `for ${account} `, `user=${account}`, `name=${account}`, `acct="${account}"`, ...(/^[gu]id \d+$/.test(account) ? [` id=${account.slice(4)} `] : []), `USER=${account}`, `'${account}'`, `sudo: ${account} `, `sudo:  ${account} `].map((needle) => `contains(content, ${q(needle)})`)).join(" or ")})`;

/** What ties log lines to the finding: its IPs (up to 5), else its accounts. */
const linuxNeedles = (finding: SecFinding): { ips: string[]; accounts: string[] } => {
  const ips = finding.ips.filter(isIp);
  // An attack string's subject is its source ("13.59.252.124 (7 IP)"), never an account.
  const accounts = finding.kind !== "auth_injection" && finding.subject !== "-" && !isIp(finding.subject) ? finding.subject.split(", ").filter(Boolean) : [];
  return { ips: ips.length > 0 && ips.length <= 5 ? ips : [], accounts };
};

/** The account and the source of an sshd line, in its own text or in an audit line (acct="x", addr=10.0.0.9). */
export const LINUX_ACCOUNT = `| parse content, "LD ('Invalid user ' | ' for invalid user ' | ' for ' | ' user=') NSPACE:account"
| parse content, "LD ' acct=\\"' LD:auditAccount '\\"'"
| fieldsAdd account = coalesce(auditAccount, account)`;
const LINUX_SOURCE_IP = `| parse content, "LD ' from ' IPADDR:src"
| parse content, "LD ' addr=' IPADDR:auditSrc"
| fieldsAdd src = coalesce(src, auditSrc)`;
const AUDIT_SSH_LOGON = `contains(content, "sshd") and contains(content, "USER_LOGIN") and contains(content, " res=success")`;

const LINUX_KIND_FILTERS: Record<string, string> = {
  auth_injection: `(contains(content, "\${jndi:") or contains(content, "\${lower:") or contains(content, "\${upper:") or contains(content, "\${env:") or contains(content, "\${::-") or contains(content, "() { :;"))`,
  ssh_fail: `((contains(content, " res=failed") and contains(content, "sshd") and (contains(content, "USER_LOGIN") or contains(content, "USER_AUTH") or contains(content, "USER_ACCT"))) or (matchesPhrase(content, "Failed password") or matchesPhrase(content, "Invalid user") or matchesPhrase(content, "Failed publickey") or (contains(content, "sshd") and matchesPhrase(content, "authentication failure"))) and not matchesPhrase(content, "Connection closed") and not matchesPhrase(content, "Disconnected from") and not matchesPhrase(content, "Connection reset"))`,
  ssh_login: `(contains(content, "sshd") and (matchesPhrase(content, "Accepted") or (${AUDIT_SSH_LOGON})))`,
  root_login: `((matchesPhrase(content, "Accepted") and matchesPhrase(content, "for root")) or (${AUDIT_SSH_LOGON} and (contains(content, " id=0 ") or contains(content, "acct=\\"root\\""))))`,
  sudo_fail: `(contains(content, "sudo") and (matchesPhrase(content, "incorrect password attempts") or matchesPhrase(content, "NOT in sudoers") or (contains(content, "USER_AUTH") and contains(content, " res=failed"))))`,
  // sudo's audit record of the command it refused: no acct=, only the uid - and the command (hex in cmd=).
  sudo_command: `(contains(content, "USER_CMD") and contains(content, "/sudo\\"") and contains(content, " res=failed"))`,
  account_change: `(contains(content, "useradd") or contains(content, "userdel") or contains(content, "usermod") or contains(content, "groupadd") or contains(content, "groupdel") or contains(content, "password changed"))`,
};
/**
 * How a Linux auth line ended: a logon, a refused one, sudo, su, an ssh session's other records, an
 * account change. "other" held every su and session line of an account (all 15 rows on tenant D), and
 * the one refused sudo fell below them.
 */
const AUDIT_FAILED = `contains(content, " res=failed")`;
const SU = `(contains(content, "exe=\\"/usr/bin/su\\"") or contains(content, " su[") or contains(content, " su: "))`;
export const LINUX_OUTCOME = `| fieldsAdd outcome = if(matchesPhrase(content, "Accepted") or (${AUDIT_SSH_LOGON}), "logon succeeded",
    else: if(${LINUX_KIND_FILTERS.ssh_fail}, "logon failed",
    else: if(${LINUX_KIND_FILTERS.sudo_fail} or ${LINUX_KIND_FILTERS.sudo_command}, "sudo failed",
    else: if(contains(content, "sudo"), "sudo",
    else: if(${SU} and (${AUDIT_FAILED} or matchesPhrase(content, "authentication failure")), "su failed",
    else: if(${SU}, "su",
    else: if(contains(content, "sshd"), "ssh session",
    else: if(${LINUX_KIND_FILTERS.account_change}, "account change", else: "other"))))))))`;
/** Refusals first: a summary is cut at its first rows in the Assist prompt. */
const FAILED_FIRST = `| fieldsAdd rank = if(contains(outcome, "failed"), 0, else: 1)
| sort rank asc, lines desc
| fieldsRemove rank`;

const linuxLines = (finding: SecFinding, window: EvidenceWindow) => {
  const { ips, accounts } = linuxNeedles(finding);
  // A refused sudo: its account's lines, and the host's refused sudo commands (they carry no account).
  const own = accounts.length > 0 ? ` and ${finding.kind === "sudo_fail" ? `(${accountMatch(accounts)} or ${LINUX_KIND_FILTERS.sudo_command})` : accountMatch(accounts)}` : "";
  const kind = finding.kind === "sudo_fail" && accounts.length > 0 ? `(${LINUX_KIND_FILTERS.sudo_fail} or ${LINUX_KIND_FILTERS.sudo_command})` : LINUX_KIND_FILTERS[finding.kind] ?? "true";
  const match = ips.length > 0 ? `\n| filter ${namesAny(ips)}` : `\n| filter ${kind}${own}`;
  return `${fetchLogs(window)}\n| filter in(log.source, ${LINUX_SOURCES})${hostFilter(finding)}${match}`;
};

/**
 * A new pattern's lines: a Windows event by its id (the subject starts with it); a Linux template by
 * its program and its longest fixed piece - the template took addresses, numbers and accounts out.
 */
const PLACEHOLDERS = /<ip>|<x>|<u>|<k>/;
/** Every Windows Security and System log line of a server that started logging. */
const newHostLines = (finding: SecFinding, window: EvidenceWindow) => `${fetchLogs(window)}\n| filter in(log.source, {"Windows Security Log", "Windows System Log"})${hostFilter(finding)}`;

const patternLines = (finding: SecFinding, window: EvidenceWindow) => {
  if (finding.source.startsWith("Windows")) {
    return `${fetchLogs(window)}\n| filter log.source == ${q(finding.source)} and winlog.eventid == ${q(finding.subject.split(" ")[0])}${finding.provider ? ` and winlog.provider == ${q(finding.provider)}` : ""}${hostFilter(finding)}`;
  }
  const at = finding.subject.indexOf(": ");
  const program = at > 0 ? finding.subject.slice(0, at) : "";
  const template = at > 0 ? finding.subject.slice(at + 2) : finding.subject;
  const piece = template.split(PLACEHOLDERS).map((part) => part.trim()).sort((a, b) => b.length - a.length)[0] ?? "";
  return `${fetchLogs(window)}\n| filter in(log.source, ${LINUX_SOURCES})${hostFilter(finding)}${program ? `\n| filter contains(content, ${q(program)})` : ""}${piece ? `\n| filter contains(content, ${q(piece)})` : ""}`;
};

const windowsIds = (finding: SecFinding) => (finding.kind === "win_spray" ? ["4625"] : Object.keys(WINDOWS_KINDS).filter((id) => WINDOWS_KINDS[id] === finding.kind));
/** A failed logon's account in any spelling ("Administrator", "administrator"); a spray's subject is its address. */
const namesSubject = (finding: SecFinding, subject: string) => (finding.kind === "win_spray" ? names(subject) : finding.kind === "win_logon_fail" ? `contains(content, ${q(subject)}, caseSensitive: false)` : `contains(content, ${q(subject)})`);
const windowsLines = (finding: SecFinding, window: EvidenceWindow) => {
  const subject = finding.subject !== "-" ? `\n| filter ${namesSubject(finding, finding.subject)}` : "";
  return `${fetchLogs(window)}\n| filter in(winlog.eventid, ${set(windowsIds(finding))})${hostFilter(finding)}${subject}`;
};

/** An access-log finding is one IP or one /24: the needle is the IP, or the /24's "a.b.c." prefix. */
const webNeedle = (finding: SecFinding) => (finding.subject.includes("/24") ? finding.subject.split(".").slice(0, 3).join(".") + "." : finding.ips[0] ?? "");
/** The finding query's three places for a status code, for the denied finding's 401/403 lines. */
const WEB_STATUS = `| parse content, "LD ']' SPACE? INT:s1"
| parse content, "LD 'HTTP/' LD '\\" ' INT:s2"
| parse content, "LD ' - ' IPV4:cip ' ' NSPACE ' ' NSPACE ' ' INT:s3"
| parse content, "SPACE? NSPACE ' ' NSPACE ' ' IPADDR ' ' WORD ' ' NSPACE ' ' NSPACE ' ' INT ' ' NSPACE ' ' IPADDR:cip4 ' ' NSPACE ' ' NSPACE ' ' INT:s4"
| fieldsAdd s3 = coalesce(s4, s3)
| fieldsAdd status = coalesce(if(s1 >= 100 and s1 < 600, s1), if(s2 >= 100 and s2 < 600, s2), if(s3 >= 100 and s3 < 600, s3))`;

/**
 * Access logs hold many lines per record: split them, as the finding query did, and keep the IP's.
 * A denied finding keeps its 401/403 lines; the attack kinds keep every line of the IP, since a 200
 * among them is what matters.
 */
const DB_ERRORS = ["ora-00933", "ora-01756", "ora-00936", "ora-00907", "ora-00920", "ora-00921", "ora-00923", "ora-01740", "ora-01789", "unclosed_quotation_mark", "incorrect_syntax_near", "quoted_string_not_properly_terminated", "구문_오류"];
const webLines = (finding: SecFinding, window: EvidenceWindow) => webIpLines(finding, window) + (finding.kind === "db_error" ? `\n| filter ${anyContains(DB_ERRORS, "lower(content)")}` : "") + (finding.kind === "auth_denied" ? `\n${WEB_STATUS}\n| filter status == 401 or status == 403` : "");
const webIpLines = (finding: SecFinding, window: EvidenceWindow) => {
  const needle = webNeedle(finding);
  const filter = needle ? `\n| filter ${names(needle)}` : "";
  return `${fetchLogs(window)}\n| filter log.source == ${q(finding.source)}${hostFilter(finding)}${filter}
| fields timestamp, host.name, log.source, content = splitString(replacePattern(content, "LF SPACE+", " "), "\\n")
| expand content${needle ? `\n| filter ${names(needle)}` : ""}`;
};

/** Kubernetes vulnerabilities are state reports: the window's last hour is the current state. */
const lastHour = (window: EvidenceWindow): EvidenceWindow => ({ from: iso(Math.max(ms(window.from, 0), ms(window.to, Date.now()) - HOUR)), to: window.to });
/** A Kubernetes finding's nodes: its version ("Kubernetes v1.36.3" of "Kubernetes v1.36.3 worker"), on its nodes unless the list was cut at 10. */
const kubernetesNodes = (finding: SecFinding, window: EvidenceWindow) => `${fetchEvents(lastHour(window))}
| filter event.type == "VULNERABILITY_STATE_REPORT_EVENT" and vulnerability.technology == "KUBERNETES"
| filter startsWith(affected_entity.vulnerable_component.name, ${q(finding.subject + " ")})${finding.hosts.length > 0 && finding.hosts.length < 10 ? `\n| filter in(affected_entity.name, ${set(finding.hosts)})` : ""}
| filter vulnerability.resolution.status == "OPEN" and vulnerability.mute.status != "MUTED"`;
const RANK = `| fieldsAdd rank = if(vulnerability.risk.level == "CRITICAL", 1, else: if(vulnerability.risk.level == "HIGH", 2, else: if(vulnerability.risk.level == "MEDIUM", 3, else: 4)))`;

const appsecQuery = (finding: SecFinding, window: EvidenceWindow) => {
  if (finding.kind === "appsec_kubernetes") {
    // The state reports carry the app's own id and S-number: no lookup needed.
    return `${kubernetesNodes(finding, window)}
| summarize { nodes = countDistinct(affected_entity.id), hosts = collectDistinct(affected_entity.name, maxLength: 10), cve = takeMax(arrayFirst(vulnerability.references.cve)), last = max(timestamp) }, by: { app.id = vulnerability.id, app.display_id = vulnerability.display_id, vulnerability.id = vulnerability.external_id, vulnerability.title, vulnerability.risk.level }
${RANK}
| sort rank asc, nodes desc
| fieldsRemove rank`;
  }
  if (finding.kind === "appsec_vulnerability") {
    return `${fetchEvents(window)}
| filter event.type == "VULNERABILITY_FINDING" and component.name == ${q(finding.subject)}
| filter ${finding.group === "-" ? "isNull(dt.host_group.id)" : `dt.host_group.id == ${q(finding.group)}`}
| summarize { processes = countDistinct(object.id), hosts = collectDistinct(host.name, maxLength: 10), last = max(timestamp) }, by: { vulnerability.id, vulnerability.title, vulnerability.risk.level, cve = arrayFirst(vulnerability.references.cve) }
| lookup [
    fetch security.events, from: ${q(iso(Math.max(ms(window.from, 0), ms(window.to, Date.now()) - HOUR)))}, to: ${q(window.to)}
    | filter event.type == "VULNERABILITY_STATE_REPORT_EVENT" and affected_entity.vulnerable_component.package_name == ${q(finding.subject)}
    // Davis's score (the highest of its process groups; the finding's level above is CVSS) and assessment
    | summarize { app.id = takeLast(vulnerability.id), app.display_id = takeLast(vulnerability.display_id), davis.score = max(vulnerability.risk.score),
        exploit = collectDistinct(vulnerability.davis_assessment.exploit_status), function = collectDistinct(vulnerability.davis_assessment.vulnerable_function_status),
        exposure = collectDistinct(vulnerability.davis_assessment.exposure_status), data = collectDistinct(vulnerability.davis_assessment.data_assets_status) }, by: { vulnerability.external_id }
  ], sourceField: vulnerability.id, lookupField: vulnerability.external_id, fields: { app.id, app.display_id, davis.score, exploit, function, exposure, data }
| fieldsAdd rank = if(vulnerability.risk.level == "CRITICAL", 1, else: if(vulnerability.risk.level == "HIGH", 2, else: if(vulnerability.risk.level == "MEDIUM", 3, else: 4)))
| sort rank asc, processes desc
| fieldsRemove rank`;
  }
  // An attack or an external finding: its own title (the finding's subject), not every event of the window.
  const own = finding.subject !== "-" ? `\n| filter finding.title == ${q(finding.subject)}` : "";
  return `${fetchEvents(window)}
| filter event.type != "VULNERABILITY_STATE_REPORT_EVENT" and event.type != "VULNERABILITY_FINDING" and event.type != "COMPLIANCE_FINDING"${own}
| sort timestamp desc
| limit 200`;
};

const LINE_FIELDS = "| fields timestamp, host.name, log.source, content";

/**
 * What fixing a vulnerable library takes: one row per library version and process group in the
 * finding's host group. The finding counts vulnerabilities, but one upgrade of a version clears all
 * of its vulnerabilities - once in every application (process group) that bundles it.
 */
export function remediationUnits(finding: SecFinding, window: EvidenceWindow): EvidenceQuery | null {
  if (finding.kind === "appsec_kubernetes") {
    // Kubernetes: one upgrade per cluster; name and namespace in the shape of the library rows.
    const span = lastHour(window);
    return {
      id: "remediation", name: "조치 단위", note: "기간 끝 1시간의 상태", from: span.from, to: span.to,
      query: `${kubernetesNodes(finding, window)}
| summarize { vulnerabilities = countDistinct(vulnerability.id), fixable = countDistinct(if(vulnerability.is_fix_available == true, vulnerability.id)), nodes = countDistinct(affected_entity.id) }, by: { version = ${q(finding.subject)}, name = arrayFirst(related_entities.kubernetes_clusters.names) }
| fieldsAdd namespace = concat("노드 ", toString(nodes), "대")
| sort name asc
| limit 100`,
    };
  }
  if (finding.kind !== "appsec_vulnerability") return null;
  return {
    id: "remediation", name: "조치 단위", note: "선택한 기간", from: window.from, to: window.to,
    query: `${fetchEvents(window)}
| filter event.type == "VULNERABILITY_FINDING" and component.name == ${q(finding.subject)}
| filter ${finding.group === "-" ? "isNull(dt.host_group.id)" : `dt.host_group.id == ${q(finding.group)}`}
| summarize { vulnerabilities = countDistinct(vulnerability.id), fixable = countDistinct(if(vulnerability.remediation.status == "AVAILABLE", vulnerability.id)), processes = countDistinct(object.id), name = takeAny(object.name), namespace = takeAny(k8s.namespace.name) }, by: { version = component.version, dt.entity.process_group }
| sort version asc, name asc
| limit 100`,
  };
}

/**
 * The lines the page shows for a finding: the hour before it was last seen (a finding seen once is
 * in that hour as well), newest first. Application Security has no lines: its summary instead.
 */
/** The software lifecycle's product (securityLifecycle.ts) as OneAgent names the technology. */
const LIFECYCLE_TYPES: Record<string, string> = {
  nodejs: "NODE_JS", php: "PHP", nginx: "NGINX", python: "PYTHON", tomcat: "APACHE_TOMCAT", "apache-http-server": "APACHE_HTTP_SERVER",
  dotnet: "DOTNET", dotnetfx: "DOTNET", "amazon-corretto": "JAVA", "oracle-jdk": "JAVA", "eclipse-temurin": "JAVA",
};

/**
 * lifecycle.dql's "running now", whatever the page's timeframe: with a longer one the evidence listed processes
 * the table no longer has. Both ends, or a timeframe that ended yesterday would put the start after the end.
 */
const RUNNING_NOW = ", from: now() - 30m, to: now()";

/**
 * A lifecycle finding's processes (or hosts, for an OS): what runs where, at which version - from the
 * entities, not logs. The key's second part is software, os or unknown; the third the product (the
 * technology for unknown).
 */
const lifecycleQuery = (finding: SecFinding): { id: string; name: string; note: string; query: string } => {
  const [, scope, product] = finding.key.split("|");
  const hosts = set(finding.hosts.slice(0, 50));
  if (scope === "os") {
    return { id: "hosts", name: "호스트 OS", note: "최근 30분 기준 호스트별 OS 버전, 50대까지", query: `fetch dt.entity.host${RUNNING_NOW}\n| filter in(entity.name, ${hosts})\n| fields host = entity.name, osVersion, hostGroupName\n| sort host asc\n| limit 100` };
  }
  const type = scope === "unknown" ? product : LIFECYCLE_TYPES[product] ?? product;
  const tech = q(`type:${type},`);
  return {
    id: "processes", name: "프로세스와 버전", note: "최근 30분에 이 기술을 쓴 프로세스, 호스트 50대까지",
    query: `fetch dt.entity.process_group_instance${RUNNING_NOW}\n| filter iAny(startsWith(softwareTechnologies[], ${tech}))\n| fieldsAdd host = entityName(belongs_to[dt.entity.host], type: "dt.entity.host")\n| filter in(host, ${hosts})\n| fields host, process = entity.name, technology = iCollectArray(if(startsWith(softwareTechnologies[], ${tech}), softwareTechnologies[]))\n| sort host asc\n| limit 100`,
  };
};

export function evidenceLines(finding: SecFinding, window: EvidenceWindow): EvidenceQuery {
  if (finding.category === "lifecycle") return { ...lifecycleQuery(finding), from: window.from, to: window.to };
  const span = before(finding, window, HOUR, true);
  const base = { id: "lines", name: "관련 로그", note: "마지막 발생 전 1시간, 최근 100줄", from: span.from, to: span.to };
  if (finding.kind === "appsec_vulnerability") return { ...base, name: "취약점", note: "선택한 기간, 위험도순", from: window.from, to: window.to, query: appsecQuery(finding, window) };
  if (finding.kind === "appsec_kubernetes") return { ...base, name: "취약점", note: "기간 끝 1시간의 상태, 위험도순", ...lastHour(window), query: appsecQuery(finding, window) };
  if (finding.category === "appsec") return { ...base, note: "선택한 기간", from: window.from, to: window.to, query: appsecQuery(finding, window) };
  if (finding.kind === "new_host") return { ...base, query: `${newHostLines(finding, span)}\n| sort timestamp desc\n${LINE_FIELDS}\n| limit 100` };
  if (finding.kind === "new_pattern") return { ...base, query: `${patternLines(finding, span)}\n| sort timestamp desc\n${LINE_FIELDS}\n| limit 100` };
  const lines = finding.source === "Windows Security" ? windowsLines(finding, span) : finding.category === "web" || finding.category === "denied" ? webLines(finding, span) : linuxLines(finding, span);
  return { ...base, query: `${lines}\n| sort timestamp desc\n${LINE_FIELDS}\n| limit 100` };
}

const query = (id: string, name: string, note: string, window: EvidenceWindow, text: string): EvidenceQuery => ({ id, name, note, query: text, from: window.from, to: window.to });

/** Every log line that names the IP, by host and source - the one query that reads all logs. */
const everyLog = (needle: string, window: EvidenceWindow, id: string): EvidenceQuery => ({ ...query(id, "이 IP가 나온 모든 로그", "이 IP가 다른 서버나 로그에도 나오는지. 신호가 난 서버 밖에도 있으면 그 서버부터 확인", window, `${fetchLogs(window)}
| filter ${names(needle)}
| summarize { lines = count(), first = min(timestamp), last = max(timestamp), sample = takeMax(substring(content, from: 0, to: 300)) }, by: { host.name, log.source }
| sort lines desc
| limit 200`), caution: "모든 로그를 읽습니다. 로그가 많은 환경에서는 기간을 줄이세요." });

/** What to look for in a finding's own log lines. */
const rawNote = (finding: SecFinding): string => {
  if (finding.kind === "new_host") return "서버가 켜진 시각과, 부팅과 상관없는 변경이 섞여 있는지";
  if (finding.kind === "new_pattern") return "처음 보는 줄의 내용과 시각. 그때 배포나 설정 변경이 있었는지 확인";
  if (finding.kind === "db_error") return "오류가 난 페이지와 파라미터. 줄마다 값이 조금씩 바뀌면 사람이 아니라 인젝션 도구";
  if (finding.kind === "webshell") return "업로드 폴더의 스크립트를 언제부터 어떤 메서드로 불렀는지, 그 전에 업로드(POST)가 있었는지";
  if (finding.category === "denied") return "거부된 경로와 User-Agent. 같은 요청이 일정하게 반복되면 사람이 아니라 프로그램";
  if (finding.category === "web") return "어떤 경로를 어떤 도구로 요청했고 응답 코드가 무엇인지";
  if (finding.category === "logon") return "언제 어떤 계정으로 어디서 왔는지. 간격이 일정하면 사람이 아니라 프로그램";
  return "누가 어떤 프로그램으로 무엇을 바꿨는지";
};

const linuxInvestigation = (finding: SecFinding, window: EvidenceWindow): EvidenceQuery[] => {
  const span = ownSpan(finding, window, 7 * DAY);
  const week = before(finding, window, 7 * DAY, false);
  const day = before(finding, window, DAY, false);
  const { ips, accounts } = linuxNeedles(finding);
  const queries = [query("raw", "원본 로그", rawNote(finding), span, `${linuxLines(finding, span)}\n| sort timestamp desc\n${LINE_FIELDS}\n| limit 1000`)];
  if (ips.length > 0) {
    queries.push(query("outcome", "로그온 성공 여부 (7일, 모든 Linux 호스트)", "logon succeeded가 있으면 침입 가능성 - 그 호스트부터 확인", week, `${fetchLogs(week)}
| filter in(log.source, ${LINUX_SOURCES})
| filter ${namesAny(ips)}
${LINUX_OUTCOME}
| summarize { lines = count(), first = min(timestamp), last = max(timestamp), sample = takeMax(substring(content, from: 0, to: 600)) }, by: { host.name, outcome }
${FAILED_FIRST}`));
    queries.push(query("accounts", "시도한 계정", "없는 계정이 많으면 무작위 대입, 실제 계정이면 표적 공격", span, `${fetchLogs(span)}
| filter in(log.source, ${LINUX_SOURCES})${hostFilter(finding)}
| filter ${namesAny(ips)} and ${LINUX_KIND_FILTERS.ssh_fail}
${LINUX_ACCOUNT}
| summarize { attempts = count(), last = max(timestamp) }, by: { account }
| sort attempts desc
| limit 200`));
    queries.push(everyLog(ips[0], day, "every"));
  } else if (finding.ips.length > 5 && finding.hosts.length > 0) {
    // Too many sources to search the text for (a spread brute force: ten addresses on one host). Its
    // hosts instead - their auth log is small - with the sources parsed out, so a logon that succeeded
    // is marked when it came from one of the failing addresses (a field comparison, not a text search).
    const sources = set(finding.ips.filter(isIp).slice(0, 100));
    queries.push(query("hostOutcome", "로그온 성공 여부 (신호의 호스트)", "logon succeeded 줄이 없으면 이 기간 성공한 로그온 없음. 실패 출발지(fromFailingSource=true)에서 온 성공이 있으면 침입 가능성", span, `${fetchLogs(span)}
| filter in(log.source, ${LINUX_SOURCES})${hostFilter(finding)}
${LINUX_OUTCOME}
| filter outcome == "logon succeeded" or outcome == "logon failed"
${LINUX_SOURCE_IP}
| fieldsAdd fromFailingSource = in(toString(src), ${sources})
| summarize { lines = count(), sources = countDistinct(src), first = min(timestamp), last = max(timestamp), sample = takeMax(substring(content, from: 0, to: 600)) }, by: { host.name, outcome, fromFailingSource }
| sort outcome desc, lines desc`));
    queries.push(query("hostAccounts", "시도한 계정 (신호의 호스트)", "없는 계정이 많으면 무작위 대입, 실제 계정이면 표적 공격", span, `${fetchLogs(span)}
| filter in(log.source, ${LINUX_SOURCES})${hostFilter(finding)}
| filter ${LINUX_KIND_FILTERS.ssh_fail}
${LINUX_ACCOUNT}
${LINUX_SOURCE_IP}
| fieldsAdd account = coalesce(account, "(빈 계정·해석 불가)")
| summarize { attempts = count(), sources = countDistinct(src), last = max(timestamp) }, by: { account }
| sort attempts desc
| limit 200`));
  } else if (accounts.length > 0) {
    queries.push(query("account", "이 계정의 활동 (7일, 모든 Linux 호스트)", "로그온·sudo·계정 변경이 어느 호스트에서 있었는지", week, `${fetchLogs(week)}
| filter in(log.source, ${LINUX_SOURCES})
| filter ${accountMatch(accounts)}
${LINUX_OUTCOME}
| summarize { lines = count(), first = min(timestamp), last = max(timestamp), sample = takeMax(substring(content, from: 0, to: 600)) }, by: { host.name, outcome }
${FAILED_FIRST}`));
  }
  return queries;
};

const windowsInvestigation = (finding: SecFinding, window: EvidenceWindow): EvidenceQuery[] => {
  const span = ownSpan(finding, window, 7 * DAY);
  const week = before(finding, window, 7 * DAY, false);
  const subject = finding.subject !== "-" && finding.kind !== "win_spray" ? finding.subject : "";
  const queries = [query("raw", "원본 로그", rawNote(finding), span, `${windowsLines(finding, span)}\n| sort timestamp desc\n${LINE_FIELDS}\n| limit 1000`)];
  if (subject) {
    const logon = finding.kind === "win_logon_fail" || finding.kind === "win_lockout";
    queries.push(query("subject", logon ? "이 계정의 로그온·잠금 (7일)" : "이 대상의 보안 이벤트 (7일)", logon ? "4624(성공)가 실패 뒤에 있으면 암호가 맞았다는 뜻" : "만든·바꾼 계정이 그 뒤 로그온했는지(4624)", week, `${fetchLogs(week)}
| filter in(winlog.eventid, ${set(logon ? ["4624", "4625", "4740", "4767"] : WINDOWS_INVESTIGATION_IDS)})
| filter ${namesSubject(finding, subject)}
| summarize { events = count(), first = min(timestamp), last = max(timestamp) }, by: { winlog.eventid, host.name }
| sort last desc`));
  }
  const ips = finding.ips.filter(isIp).slice(0, 5);
  if (finding.kind === "win_spray" && ips.length > 0) {
    queries.push(query("logons", "같은 IP의 로그온 성공 (7일, 모든 Windows 서버)", "한 줄이라도 있으면 뚫린 계정이 있다는 뜻 - 그 계정과 서버부터 확인", week, `${fetchLogs(week)}
| filter in(winlog.eventid, {"4624", "4648"})
| filter ${namesAny(ips)}
| parse content, "DATA ('새 로그온:' | 'New Logon:' | '자격 증명이 사용된 계정:' | 'Account Whose Credentials Were Used:') DATA ('계정 이름:' | 'Account Name:') SPACE* LD:account"
| summarize { logons = count(), first = min(timestamp), last = max(timestamp) }, by: { winlog.eventid, host.name, account = trim(account) }
| sort last desc
| limit 200`));
  }
  if ((finding.kind === "win_logon_fail" || finding.kind === "win_spray") && ips.length > 0) {
    queries.push(query("targets", "같은 IP가 노린 계정", "여러 계정이면 암호 대입(spraying)", span, `${fetchLogs(span)}
| filter winlog.eventid == "4625"
| filter ${namesAny(ips)}
| parse content, "DATA ('로그온을 실패한 계정:' | 'Account For Which Logon Failed:') DATA ('계정 이름:' | 'Account Name:') SPACE* LD:account"
| summarize { failures = count(), hosts = collectDistinct(host.name, maxLength: 10), last = max(timestamp) }, by: { account = trim(account) }
| sort failures desc
| limit 200`));
  }
  if (finding.category === "account" || finding.category === "system") {
    queries.push(query("changes", "같은 호스트의 다른 변경", "같은 시각의 변경이 여러 개면 한 사람·한 작업일 가능성", span, `${fetchLogs(span)}
| filter in(winlog.eventid, ${set(WINDOWS_CHANGE_IDS)})${hostFilter(finding)}
| summarize { events = count(), first = min(timestamp), last = max(timestamp), sample = takeMax(substring(content, from: 0, to: 300)) }, by: { winlog.eventid, host.name }
| sort last desc`));
  }
  return queries;
};

/** A new pattern: its lines, where it appeared (each host against the week before), and - for Windows - the hosts' updates. */
const newHostInvestigation = (finding: SecFinding, window: EvidenceWindow): EvidenceQuery[] => {
  const span = ownSpan(finding, window, 7 * DAY);
  const wide = { from: iso(ms(span.from, Date.now()) - 14 * DAY), to: span.to };
  return [
    query("raw", "원본 로그", rawNote(finding), span, `${newHostLines(finding, span)}\n| sort timestamp desc\n${LINE_FIELDS}\n| limit 1000`),
    query("events", "이벤트별 건수", "감사 정책·계정·방화벽처럼 부팅과 상관없는 이벤트가 있는지", span, `${newHostLines(finding, span)}
| summarize { events = count(), first = min(timestamp), last = max(timestamp), sample = takeMax(substring(content, from: 0, to: 300)) }, by: { log.source, winlog.eventid, winlog.provider }
| sort first asc
| limit 500`),
    query("starts", "켜지고 꺼진 시각 (14일)", "12 부팅, 13 종료, 1074 누가 종료했는지, 6008 비정상 종료", wide, `${fetchLogs(wide)}
| filter log.source == "Windows System Log" and ((in(winlog.eventid, {"12", "13"}) and winlog.provider == "Microsoft-Windows-Kernel-General") or in(winlog.eventid, {"1074", "6008"}))${hostFilter(finding)}
| sort timestamp desc
${LINE_FIELDS}
| limit 200`),
  ];
};

const patternInvestigation = (finding: SecFinding, window: EvidenceWindow): EvidenceQuery[] => {
  const span = ownSpan(finding, window, 7 * DAY);
  const wide = { from: iso(ms(span.from, Date.now()) - 7 * DAY), to: span.to };
  const queries = [
    query("raw", "원본 로그", rawNote(finding), span, `${patternLines(finding, span)}\n| sort timestamp desc\n${LINE_FIELDS}\n| limit 1000`),
    query("hosts", "호스트별 건수 (이전 7일과 비교)", "before가 0인 호스트에서 새로 생긴 것", wide, `${patternLines(finding, wide)}
| fieldsAdd now = timestamp >= toTimestamp(${q(span.from)})
| summarize { now = countIf(now), before = countIf(not now), first = min(timestamp), last = max(timestamp) }, by: { host.name }
| sort now desc
| limit 200`),
  ];
  if (finding.source.startsWith("Windows")) {
    queries.push(query("updates", "같은 호스트의 Windows Update", "19 설치, 20 설치 실패, 43 시작, 44 다운로드 - 같은 시각이면 업데이트의 변경", span, `${fetchLogs(span)}
| filter log.source == "Windows System Log" and winlog.provider == "Microsoft-Windows-WindowsUpdateClient" and in(winlog.eventid, {"19", "20", "43", "44"})${hostFilter(finding)}
| summarize { events = count(), first = min(timestamp), last = max(timestamp), sample = takeMax(substring(content, from: 0, to: 300)) }, by: { host.name, winlog.eventid }
| sort host.name asc, first asc`));
  }
  return queries;
};

const webInvestigation = (finding: SecFinding, window: EvidenceWindow): EvidenceQuery[] => {
  const span = ownSpan(finding, window, DAY);
  const day = before(finding, window, DAY, false);
  const needle = webNeedle(finding);
  const queries = [
    query("raw", "원본 로그", rawNote(finding), span, `${webLines(finding, span)}\n| sort timestamp desc\n${LINE_FIELDS}\n| limit 1000`),
    query("paths", "요청 경로·응답 코드", "탐색 경로에 2xx가 있으면 파일이 실제로 나갔는지 확인", span, `${webIpLines(finding, span)}
| parse content, "LD ('\\"GET ' | '\\"POST ' | '\\"HEAD ' | '\\"PUT ' | '\\"DELETE ' | '\\"OPTIONS ' | ' GET ' | ' POST ' | ' HEAD ') NSPACE:path"
| fieldsAdd path = arrayFirst(splitString(path, "?"))
${WEB_STATUS}
| parse content, "LD ']' SPACE? INT SPACE INT:b1"
| parse content, "LD 'HTTP/' LD '\\" ' INT SPACE INT:b2"
| fieldsAdd size = if(s1 >= 100 and s1 < 600, b1, else: if(s2 >= 100 and s2 < 600, b2))
| summarize { requests = count(), sizes = collectDistinct(size, maxLength: 3), last = max(timestamp) }, by: { status, path }
| sort requests desc
| limit 200`),
  ];
  if (finding.subject.includes("/24")) {
    queries.push(query("ips", "대역 안 IP별 요청", "한 IP에 몰렸는지, 여러 IP가 나눠 보냈는지", span, `${webLines(finding, span)}
// The address may stand anywhere in the line (behind a load balancer it is in X-Forwarded-For): the part after the range's prefix.
| fieldsAdd after = splitString(content, ${q(needle)})[1]
| parse after, "INT:last_part"
| summarize { requests = count(), last = max(timestamp) }, by: { ip = concat(${q(needle)}, last_part) }
| sort requests desc
| limit 200`));
  }
  if (needle) queries.push(everyLog(needle, day, "every"));
  return queries;
};

/** The investigation for a finding: named queries, each with its own window, most direct first. */
const investigation = (finding: SecFinding, window: EvidenceWindow): EvidenceQuery[] => {
  if (finding.category === "lifecycle") {
    const item = lifecycleQuery(finding);
    return [query(item.id, item.name, item.note, window, item.query)];
  }
  if (finding.kind === "appsec_kubernetes") return [query("raw", "Kubernetes 취약점·노드", "위험도가 높고 노드가 많은 취약점부터 확인(기간 끝 1시간의 상태)", lastHour(window), appsecQuery(finding, window))];
  if (finding.category === "appsec") return [query("raw", finding.kind === "appsec_vulnerability" ? "취약점·영향 호스트" : finding.kind === "appsec_attack" ? "공격 이벤트" : "탐지 이벤트", finding.kind === "appsec_vulnerability" ? "위험도가 높고 프로세스가 많은 취약점부터 확인" : "어디로 들어왔고 막혔는지", window, appsecQuery(finding, window))];
  if (finding.kind === "new_host") return newHostInvestigation(finding, window);
  if (finding.kind === "new_pattern") return patternInvestigation(finding, window);
  if (finding.source === "Windows Security") return windowsInvestigation(finding, window);
  if (finding.category === "web" || finding.category === "denied") return webInvestigation(finding, window);
  return linuxInvestigation(finding, window);
};

/** A subject can be a user name an attacker typed: a line break in it would end the comment and run as DQL. */
const oneLine = (text: string) => {
  const line = text.replace(/[\s\p{Cc}]+/gu, " ").trim();
  return line.length > 100 ? line.slice(0, 99) + "…" : line;
};

/**
 * The investigation's queries, each led by comments that say what it is for: Investigations shows a
 * query's name only in its tree, cut at 35 characters. Few lines - the queries travel in the link.
 */
export function investigationQueries(finding: SecFinding, window: EvidenceWindow): EvidenceQuery[] {
  const queries = investigation(finding, window);
  return queries.map((item, index) => ({
    ...item,
    query: [
      `[${index + 1}/${queries.length}] ${item.name}`,
      `신호: ${finding.title} · ${finding.subject} (${finding.group})`,
      `볼 것: ${item.note}`,
      ...(item.caution ? [`주의: ${item.caution}`] : []),
    ].map((line) => "// " + oneLine(line) + "\n").join("") + item.query,
  }));
}

/** FNV-1a: query ids that stay the same for one finding, so a second hand-over does not duplicate them. */
const hash = (text: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
};

/** Investigations refuses a query (a "node") named longer than 35 characters - and then runs none. */
export const INVESTIGATION_NAME_MAX = 35;
const shortName = (name: string) => (name.length <= INVESTIGATION_NAME_MAX ? name : name.slice(0, INVESTIGATION_NAME_MAX - 1) + "…");

/** The `view-multi-query` intent of the Investigations app: every query, named, with its window. */
export function investigationPayload(finding: SecFinding, queries: EvidenceQuery[], origin: { appId: string; url: string }) {
  const id = hash(finding.key);
  return {
    "dt.origin": { source_app_id: origin.appId, observable_id: finding.key, observable_url: origin.url },
    "dt.queries": queries.map((item) => ({
      "dt.query.id": `ops-navigator-${id}-${item.id}`,
      "dt.query.name": shortName(item.name),
      "dt.query": item.query,
      "dt.timeframe": { from: item.from, to: item.to },
    })),
  };
}
