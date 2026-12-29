import { evidenceLines, investigationQueries, remediationUnits, type EvidenceQuery, type EvidenceWindow } from "./securityEvidence";
import { FOLLOW_CONTEXT } from "./problemAnalysis";
import { isInternalIp, type SecFinding } from "./securitySignals";

/**
 * "Assist로 분석" on the Security page: the evidence a finding's panel already has (its lines and its
 * Investigations queries), summarized into a prompt for Dynatrace Assist. No SDK imports - the page
 * runs the queries and sends the prompt.
 *
 * Assist's PII blocking refuses a whole prompt over one IP address or URL query value (see "Analyze
 * problem" in the notes), and a security signal is mostly addresses. So every address becomes a label
 * that stays the same through the prompt ("source-A", "ip-3"), query strings and e-mail addresses go,
 * and Assist is told to judge from the evidence rather than query for the masked values.
 *
 * The verdict the app can make by rule stays the app's (severity, "default page"); Assist explains it,
 * weighs whether the attempt worked and proposes the next steps.
 */

export type AnalysisSection = { title: string; lines: string[] };

/** Rows per query and characters per row in the prompt; Assist answers long prompts poorly. Raw lines are few: the summaries say more per character. */
const ROWS = 15;
const LINE_ROWS = 6;
const ROW_CHARS = 360;
const PROMPT_CHARS = 8000;

/** The queries to run: the panel's lines and the Investigations queries, without the one that reads every log. */
export function analysisQueries(finding: SecFinding, window: EvidenceWindow): EvidenceQuery[] {
  const lines = evidenceLines(finding, window);
  // A lifecycle finding's investigation is its panel's query again.
  if (finding.category === "lifecycle") return [lines];
  const remediation = remediationUnits(finding, window);
  const others = investigationQueries(finding, window).filter((item) => item.id !== "every" && !(item.id === "raw" && finding.category !== "appsec"));
  // Summaries first, raw lines last: the prompt is cut at the end when it is long.
  return [...(remediation ? [remediation] : []), ...others.filter((item) => item.query !== lines.query), lines];
}

const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?\b/g;
// Hex groups with colons, or a "::". Digits only is a time ("18/Dec/2026:06:42:28") unless all eight
// groups are there ("0:0:0:0:0:0:0:0", which Assist took for an address).
const IPV6 = /\b(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}\b|\b(?:[0-9a-f]{1,4}:){1,7}(?::[0-9a-f]{1,4}){0,7}\b|::(?:[0-9a-f]{1,4})(?::[0-9a-f]{1,4})*\b/gi;
// Two colons at least, so a word before a colon ("add:") is not one.
const isIpv6 = (text: string) => (text.match(/:/g) ?? []).length >= 2 && (text.includes("::") || /[a-f]/i.test(text) || text.split(":").length === 8);
const VERSION4 = /(version:\s*)(\d+\.\d+\.\d+)\.(\d+)\b/gi;
const EMAIL = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g;
const QUERY_STRING = /\?[^\s"'<>]*/g;

/** Replaces addresses with stable labels; the finding's own come first as source-A, source-B. */
export class Masker {
  private labels = new Map<string, string>();
  private sources = 0;
  private others = 0;
  readonly legend: string[] = [];

  constructor(own: string[]) {
    for (const ip of own) this.label(ip, true);
  }

  private label(address: string, own: boolean): string {
    const known = this.labels.get(address);
    if (known) return known;
    const name = own ? `source-${String.fromCharCode(65 + (this.sources++ % 26))}${this.sources > 26 ? this.sources : ""}` : `ip-${++this.others}`;
    this.labels.set(address, name);
    const bare = address.split("/")[0];
    const where = bare.includes(":") ? (/^(fe80|fc|fd|::1$)/i.test(bare) ? "private IPv6" : "IPv6") : isInternalIp(bare) ? "private" : "public";
    this.legend.push(`${name}: ${address.includes("/") ? `a /${address.split("/")[1]} range, ` : ""}${where}`);
    return name;
  }

  text(value: string): string {
    return value
      .replace(QUERY_STRING, "?…")
      .replace(EMAIL, "[e-mail]")
      // A four-part version (Tomcat 10.1.31.0, Corretto 21.0.13.1) is no address: written 10.1.31+0 so it stays.
      .replace(VERSION4, "$1$2+$3")
      .replace(IPV4, (address) => this.label(address, false))
      .replace(IPV6, (address) => (address.length >= 3 && isIpv6(address) ? this.label(address.toLowerCase(), false) : address));
  }
}

const show = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(show).filter(Boolean).join(", ");
  return typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : JSON.stringify(value);
};

/** An audit command (sudo's USER_CMD cmd=7373202D6C746E70) as text, when it is printable: "ss -ltnp". */
const decodeHex = (hex: string): string | null => {
  let text = "";
  for (let i = 0; i < hex.length; i += 2) {
    const code = parseInt(hex.slice(i, i + 2), 16);
    if (code < 0x20 || code > 0x7e) return null;
    text += String.fromCharCode(code);
  }
  return text;
};

/**
 * A log line with what Assist needs early: the auth logs' audit records put the command and res= last,
 * after a syslog head (time and host are fields already), pid, subj, PAM grantors and "hostname=?"; the
 * row was cut before res=. The command sudo ran or refused is hex: it is decoded.
 */
export function compactLine(text: string): string {
  return text
    .replace(/^[A-Z][a-z]{2} +\d{1,2} \d\d:\d\d:\d\d \S+ /, "")
    .replace(/^audit\[\d+\]: /, "audit: ")
    .replace(/ (?:pid|subj|grantors)=\S+/g, "")
    .replace(/ (?:hostname|addr|terminal)=\?(?=[\s']|$)/g, "")
    .replace(/\bcmd=((?:[0-9A-F]{2}){2,})\b/g, (whole, hex: string) => {
      const command = decodeHex(hex);
      return command === null ? whole : `cmd="${command}"`;
    })
    .replace(/(\d\d:\d\d:\d\d)\.\d+Z\b/g, "$1Z");
}

/**
 * Fields whose values are versions, not addresses: "2.9.9.3" has the shape of an IPv4 address and was
 * masked to "ip-1", which Assist then read as a masking error. Only these fields are spared.
 */
const VERSION_FIELD = /(^|\.)(version|component(\.name)?)$/i;

/** One query's rows as prompt lines: "field=value; ..." (content last, cut), masked. */
export function sectionOf(item: EvidenceQuery, records: Record<string, unknown>[] | null, error: string | null, mask: Masker): AnalysisSection {
  const title = `${item.name} (${item.note}; ${item.from.slice(0, 16)}Z to ${item.to.slice(0, 16)}Z)`;
  if (error) return { title, lines: [`query failed: ${mask.text(error).slice(0, 160)}`] };
  if (!records || records.length === 0) return { title, lines: ["no rows"] };
  const rows = records.some((record) => record.content !== undefined) ? LINE_ROWS : ROWS;
  const shown = records.slice(0, rows);
  const value = (key: string, raw: unknown) => (VERSION_FIELD.test(key) ? show(raw) : mask.text(compactLine(show(raw))));
  // A value every row shares (the hosts of 55 vulnerabilities, the log file of every line) is said once.
  const keys = Object.keys(shown[0] ?? {}).filter((key) => key !== "content" && key !== "app.id");
  const common = shown.length >= 3 ? keys.filter((key) => shown.every((record) => show(record[key]) === show(shown[0][key]))) : [];
  const lines = shown.map((record) => {
    const fields = keys.filter((key) => !common.includes(key)).map((key) => `${key}=${value(key, record[key])}`);
    const content = record.content === undefined ? "" : ` | ${mask.text(compactLine(show(record.content).replace(/\s+/g, " ")))}`;
    const line = fields.join("; ") + content;
    return line.length > ROW_CHARS ? `${line.slice(0, ROW_CHARS - 1)}…` : line;
  });
  if (common.length > 0) lines.unshift(`every row: ${common.map((key) => `${key}=${value(key, shown[0][key])}`).join("; ")}`);
  if (records.length > rows) lines.push(`(${records.length - rows} more rows not shown)`);
  return { title, lines };
}

/** The finding as the page judged it: what, where, how much, and the rule-based verdict. */
export function findingSection(finding: SecFinding, owner: string, mask: Masker): AnalysisSection {
  const lines = [
    `signal: ${finding.title} (${finding.kind}), severity ${finding.severity}${finding.usual ? ", usual pattern (seen in the window before)" : ""}`,
    `subject: ${finding.subject}; owner group: ${owner}; count: ${finding.count}${finding.before !== null ? ` (window before: ${finding.before})` : ""}`,
    finding.requests !== null ? `all requests of this address in the same log: ${finding.requests}, of them answered 2xx: ${finding.served ?? "-"}` : "",
    finding.xff ? `X-Forwarded-For of one of its requests: ${finding.xff} - the values on the left can be made up by the caller, the ones on the right were added by proxies` : "",
    `hosts: ${finding.hosts.join(", ") || "-"}; log: ${finding.source || "-"}`,
    `first and last seen: ${finding.first || "-"} to ${finding.last || "-"}`,
    finding.statuses.length > 0 ? `${finding.category === "appsec" ? "risk and CVE" : finding.category === "lifecycle" ? "end of support, days, versions (hosts)" : "response codes"}: ${finding.statuses.join(", ")}` : "",
    finding.sizes.length > 0 ? `2xx body sizes: ${finding.sizes.join(", ")} bytes${finding.defaultPage ? " - the app judged these the site's default page: the same size answers unrelated unknown paths in this log" : ""}` : "",
    `the app's reading: ${finding.why}`,
    `the app's suggested action: ${finding.action}`,
  ].filter(Boolean);
  const from = finding.category === "appsec" ? "from Dynatrace Application Security" : finding.category === "lifecycle" ? "from OneAgent's technology detection and the endoflife.date lifecycle table" : "from logs";
  return { title: `Security signal (Ops Navigator Security page, ${from})`, lines: lines.map((line) => mask.text(line)) };
}

/**
 * What to ask, per signal: one set of questions for twenty kinds gave general answers - a probe that
 * was only ever redirected was asked whether it "worked" by its 2xx sizes, a vulnerable library whether
 * it was an attack. So the questions come in three layers: the kind's own (what decides that kind),
 * then the ones the panel's facts call for (how it was answered, where it came from, whether it is
 * usual), then the same closing. Every kind must have its own - `test:security` checks.
 */
export const KIND_QUESTIONS: Record<string, string[]> = {
  db_error: [
    "This is a database syntax error the web server wrote into its access log: the request's input broke an SQL statement. Which page and parameter is it, and does the input look like an injection or like ordinary text with a quote in it?",
    "Do the lines of the same source show it going further (values changing step by step, UNION or ORDER BY, answers growing in size), and did any of them succeed?",
    "Which statement would have to change to bind variables, and what in the database audit log would show whether data was read?",
  ],
  webshell: [
    "Is this script one the site ships (a thumbnail or board page that lives in the folder) or an uploaded file? Decide from its name, the methods, how many addresses call it and what else they requested.",
    "Was there an upload (POST) shortly before the first call, and what did the same source do after it?",
    "What to check on the server right now: the file, its owner and time, the web server's child processes, other new files?",
  ],
  ssh_login: [
    "Whose logon is this - a known administrator, a partner's transfer account, git over SSH - or someone who guessed the password? Answer from the failures before it, the method (publickey or password) and the account.",
    "What happened on the host after it (sudo, account changes, further logons), as far as the evidence shows?",
    "Does SSH need to be open to the internet here (VPN, bastion, security group)?",
  ],
  scanner_tool: [
    "Which tool is it, from the User-Agent and the request pattern, and is it a known internet-wide survey or something aimed at this site?",
    "Do the paths target known vulnerabilities (name the CVE or product if they do) and does this site run that product?",
  ],
  injection: [
    "What do the payloads try (SQL injection, path traversal, script, JNDI) and against which parameters or paths?",
    "Does anything in the evidence suggest the payload reached the application, rather than being refused or answered with a fixed page?",
  ],
  probe_path: [
    "What technology do the probed paths look for (.env and config files, .git, WordPress, Laravel, cloud credentials, admin consoles), and does this site use it?",
    "Which probed path, if any, would be serious if it were served, and does the evidence show it was?",
  ],
  auth_denied: [
    "Is this a client with an expired or wrong token, a misconfigured internal tool, or credential stuffing? Decide from the rate, the endpoints and the User-Agent.",
    "Which endpoint is refused, and is the rate steady (a machine) or in bursts (users)?",
  ],
  win_logon_fail: [
    "Which accounts are targeted and with which logon type (network, RDP, service), and do they exist?",
    "Is there a successful logon for the same account or source after the failures?",
  ],
  win_spray: [
    "Do the names look like a dictionary (admin, test, department names) or like real accounts of this company - which would mean the list leaked?",
    "Did the same address, or another in its range, ever log on successfully, and to which account?",
    "Why can this address reach the logon service at all (RDP, SMB), and what closes it?",
  ],
  win_lockout: [
    "Which source caused the lockout (the caller computer), and is it a stale saved credential (a service, a mapped drive, a phone) or guessing?",
  ],
  win_account_created: [
    "Who created the account, from where, and does it fit a change request or a provisioning tool?",
    "Was the new account used or added to a group right after?",
  ],
  win_account_enabled: [
    "Who enabled the account, and was it disabled for a reason (a leaver, a service retired)?",
  ],
  win_password_reset: [
    "Who reset whose password - a helpdesk or self-service flow, or an administrator account doing it unusually - and was the account used right after?",
  ],
  win_admin_group: [
    "Who added which member to which privileged group, and is it a requested change? Treat Domain Admins, Administrators and Enterprise Admins as the most urgent.",
    "Did the member act with the new rights soon after (logons, further changes)?",
  ],
  win_log_cleared: [
    "Who cleared the audit log and from which session? A cleared log is a classic step to hide activity: what happened on the host just before it?",
  ],
  win_service_installed: [
    "Which service binary was installed, by whom, and is it known software? Remote-admin tools and binaries in temporary or user folders are suspicious.",
  ],
  win_task_created: [
    "Which scheduled task was created, by whom, and what does it run? Tasks that run scripts or binaries from user or temporary folders are suspicious.",
  ],
  win_code_integrity: [
    "Which file failed the integrity check, where is it, and whose software is it as far as its name and path say? Tell apart tampering, disk damage and a security product's own file.",
    "Did it come with an install, an update or a restart on the same hosts, or alone?",
  ],
  ssh_fail: [
    "Did any logon succeed from a failing source? Answer from the logon outcome evidence before anything else.",
    "Are the accounts real ones on this host or dictionary names, and is it one source or a spread across many?",
    "Can password authentication or direct exposure be turned off here (keys only, bastion, security group)?",
  ],
  root_login: [
    "Where did the root logon come from, with a key or a password, and does policy allow direct root logon?",
    "What was done in that session, as far as the evidence shows?",
  ],
  sudo_fail: [
    "Which user failed sudo for which command, and is it a person mistyping or a script, or someone probing for rights?",
  ],
  account_change: [
    "Which accounts or groups changed, by whom, and does it look like configuration management (the same minute on several hosts) or a manual change?",
  ],
  appsec_attack: [
    "Was the attack blocked or only monitored, what was the entry point, and which vulnerability or weakness did it aim at?",
    "Did it reach anything (data, a command) according to the evidence?",
  ],
  appsec_vulnerability: [
    "This is a vulnerable component found by Runtime Vulnerability Analytics in running processes, not an attack event. The count is the number of vulnerabilities; S-numbers are the Vulnerabilities app's ids.",
    "Priority: which of these vulnerabilities matter most here and why (risk level, CVE, processes and hosts, whether a fix exists)? Group the ones one upgrade clears.",
    "Exposure: the evidence rows carry Davis's assessment per vulnerability (davis.score, exploit, function in use or not, exposure, data assets; a list holds every process group's value). Which ones are exploitable here as they stand, which can wait because no process uses the function, and where the assessment is missing (NOT_AVAILABLE) what in the Vulnerabilities app would settle it?",
    "Fix plan: the upgrade per remediation unit (version x application), in order, and what to watch for (a framework that pins the version, a major version jump).",
  ],
  external_finding: [
    "This finding was sent to Dynatrace by another security product or an ingest rule (the product is under log). What does that product's finding mean, and how serious is it as described?",
    "What in Dynatrace (logs, hosts, services) would confirm or refute it, and is the affected object still exposed?",
  ],
  auth_injection: [
    "This is an attack string (Log4Shell ${jndi:, Shellshock) sent to SSH or written into the auth log, not a logon attempt as such.",
    "Is it a signed vulnerability scan (Nessus, Qualys: the callback domain says so) or an exploit attempt, and is the source a known scanning service?",
    "Did anything follow from the same sources - a successful logon, other requests - from the logon outcome evidence?",
    "Does any Java application on this host log what clients send (Log4j before 2.17), so the string could reach it beyond sshd?",
  ],
  new_pattern: [
    "This is a log pattern (a Linux auth message with addresses, numbers and accounts taken out, or a Windows event id) the comparison span did not have, or far above its usual rate - no rule judged it.",
    "What does this message or event mean, and is it security-relevant or routine operations (updates, agents, sessions)?",
    "Where did it start (the per-host counts against the week before), and does it line up with an update or a deployment on those hosts?",
    "If it is security-relevant, which known attack or misconfiguration does it fit, and should it become a signal of its own?",
  ],
  new_host: [
    "This Windows server had no Security or System log line in the comparison span and then started logging: it was switched on, created, or its log collection began. Which of these do the events show?",
    "Is anything in the events beyond a normal boot - logons from unexpected accounts or addresses, new services, policy changes?",
    "What should be checked to confirm that someone started it on purpose?",
  ],
  other_signal: [
    "This signal is of a kind the app does not know yet (its original name is in the subject). What is it, from the evidence, and is it security-relevant at all?",
    "If it is, which known kind of activity does it resemble, and should it become a rule of its own?",
  ],
  lifecycle_software: [
    "This is not an attack: the software version running on these hosts is past or near its end of support (vendor lifecycle). Count is processes, not events.",
    "Risk: what does running it past its end mean here (no security fixes, known vulnerabilities of that line, whether it faces the internet), and how urgent is it?",
    "Upgrade plan: the target version, what usually breaks between these versions (configuration, APIs, modules), and the order to roll it out across the hosts.",
  ],
  lifecycle_os: [
    "This is not an attack: the operating system of these hosts is past or near its end of support.",
    "Risk and options: paid extended support (where it exists) against an in-place upgrade or a rebuild, and what decides between them.",
    "Upgrade plan: the target release and what to check first (kernel, packages, agents, applications on these hosts).",
  ],
  lifecycle_unlisted: [
    "This version is not in the app's lifecycle table (endoflife.date as of the date in the evidence). Is it newer than the table, or a very old one?",
    "What is its end of support by the vendor's own lifecycle, and does it need action?",
  ],
  lifecycle_unknown: [
    "OneAgent reports this runtime without a version (often an app in a container). How can the version be found for these processes (image, package manager, command)?",
    "Which versions of this runtime are out of support today, so the team knows what to look for?",
  ],
  appsec_kubernetes: [
    "This is a vulnerability of the Kubernetes version the nodes run, found by Runtime Vulnerability Analytics, not an attack event. S-numbers are the Vulnerabilities app's ids.",
    "Priority: which of these matter for this cluster (component affected, risk level, whether a fix exists)?",
    "Fix plan: the upgrade per cluster (control plane and node pools, managed or not), and what to check before it (version skew, deprecated APIs).",
  ],
};

const WEB_PROBES = new Set(["probe_path", "injection", "scanner_tool", "webshell"]);

/** The questions the panel's facts call for. */
export function factQuestions(finding: SecFinding): string[] {
  const questions: string[] = [];
  const two = finding.statuses.some((status) => /^2\d\d$/.test(status));
  const three = finding.statuses.some((status) => /^3\d\d$/.test(status));
  if (WEB_PROBES.has(finding.kind) && finding.statuses.length > 0) {
    if (!two && three) questions.push("It was answered only with redirects (3xx) or refusals, no 2xx: nothing of the paths went out. Where did the redirects point (a login page, HTTPS), and is that the intended behaviour?");
    else if (!two) questions.push("It was refused (4xx/5xx) every time: nothing went out. Is there anything left to do besides blocking a persistent source?");
    else if (finding.defaultPage) questions.push("The app judged every 2xx answer the site's default page (one size for unrelated paths). Does the evidence support that, and is any 2xx path's size different?");
    else questions.push("Some requests got 2xx answers that are not the default page: which paths, what sizes, and could those be the real files? This is the first thing to settle.");
  }
  if (finding.external === false) questions.push("The source is a private (internal) address: which internal system or client would do this, and is it a misconfiguration rather than an attack?");
  if (finding.external === true && finding.ips.length > 1) questions.push(`It came from ${finding.ips.length} addresses: one actor spreading the load, or unrelated sources?`);
  if (finding.hosts.length > 1) questions.push(`It reached ${finding.hosts.length} hosts: is it a sweep across the estate, and is any host answering differently from the rest?`);
  if (finding.usual) questions.push("The window before had it at a similar level: is this background noise to tune out, or a standing exposure to fix?");
  else if (finding.before !== null && finding.before > 0 && finding.count >= finding.before * 3) questions.push(`It rose from ${finding.before} to ${finding.count} against the window before: what changed?`);
  return questions;
}

const CLOSING = [
  "What to do now, most urgent first, and who should do it (the owner group above, security, the platform team).",
  "What to check next, as concrete DQL on logs where useful (without the masked values).",
];

/** A kind without its own questions (the test stops that before a push, the generic set covers a slip). */
const GENERIC_QUESTIONS = [
  "What is this, from the evidence, and is it malicious, a misconfiguration or expected activity?",
  "What could it have affected, and does the evidence show that it did?",
];

/** All the questions for a finding, numbered in the prompt. */
export function questionsFor(finding: SecFinding): string[] {
  const own = KIND_QUESTIONS[finding.kind] ?? GENERIC_QUESTIONS;
  return [...own, ...factQuestions(finding), ...CLOSING];
}

/** The one line the chat shows; `securityPrompt` goes with it as supplementary context. The title is masked like the evidence. */
export function securityQuestion(finding: SecFinding, mask: Masker, language: string | null): string {
  return [`Analyze the security signal "${mask.text(finding.title)}" (${finding.severity}, ${finding.kind}) found by Ops Navigator.`, FOLLOW_CONTEXT, language ? `Answer in ${language}.` : ""].filter(Boolean).join(" ");
}

export function securityPrompt(sections: AnalysisSection[], legend: string[], language: string | null, zone: string | null, questions: string[]): string {
  // A sentence that is no question (the vulnerability's "This is ...") is context, not numbered.
  const context = questions.filter((line) => line.startsWith("This is "));
  const asked = questions.filter((line) => !line.startsWith("This is "));
  const head = [
    `Analyze this security signal from the evidence below. It was gathered by queries the Ops Navigator app already ran; IP addresses, URL query strings and e-mail addresses are masked by the app (labels like source-A stand for the same address throughout; version numbers are not masked). Do not query for the masked values - judge from what is here, and say where the evidence is not enough.`,
    "",
    ...(context.length > 0 ? [...context, ""] : []),
    "Start with one line: your verdict and how sure you are (high, medium, low). Then answer:",
    ...asked.map((line, index) => `${index + 1}. ${line}`),
  ];
  const tail = [
    legend.length > 0 ? `Address labels: ${legend.join("; ")}.` : "",
    zone ? `Times above are UTC; give times in the answer in ${zone}.` : "",
    language ? `Please answer in ${language}.` : "",
  ].filter(Boolean);
  const body: string[] = [];
  let size = head.join("\n").length + tail.join("\n").length;
  for (const section of sections) {
    // A section that does not fit keeps the lines that do, not none: the list that matters most is
    // often the longest (55 vulnerabilities in one library).
    const header = ["", `## ${section.title}`];
    size += header.join("\n").length + 1;
    body.push(...header);
    let kept = 0;
    for (const line of section.lines) {
      if (size + line.length + 1 > PROMPT_CHARS) break;
      body.push(line);
      size += line.length + 1;
      kept += 1;
    }
    if (kept < section.lines.length) body.push(`(${section.lines.length - kept} more lines left out: the prompt is long enough)`);
  }
  return [...head, ...body, "", ...tail].join("\n");
}
