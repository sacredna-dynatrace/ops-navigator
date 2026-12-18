/**
 * Security signals from logs: the findings the Security page lists and the weekly Security Briefing
 * workflow reports, from the records of security-queries/*.dql.
 *
 * No imports, and nothing the workflow runtime lacks: scripts/gen-security-queries.mjs turns this file
 * into plain JavaScript (SECURITY_CORE_JS) for the workflow's scripts, so the page and the report say
 * the same thing about the same records. Keep "{{" out of it - the workflow reads that as an expression.
 *
 * What the queries on tenant D taught (2026-12-18):
 * - one log record held 130-200 access lines, so web counts are lines, not records;
 * - most 401/403s are git clients negotiating credentials and health checks inside the network - an
 *   internal IP's denials are low, an external IP's thousands an hour are high (a booking portal got
 *   7,000 403s an hour from one IP: a macro, not a user);
 * - scanners come as a /24 - four IPs of one subnet probed .env files together - so web findings of
 *   one subnet fold into one;
 * - Windows installs per-user services at every logon and SSM resets ssm-user's password - a change
 *   seen in the window before as well is marked usual and goes down a level, not dropped.
 */

export type SecLanguage = "Korean" | "English";
export type SecSeverity = "high" | "medium" | "low";
export type SecCategory = "web" | "denied" | "logon" | "account" | "system" | "appsec";
export type SecRecord = Record<string, unknown>;

export type SecFinding = {
  /** Stable across windows (no counts in it): the triage state is kept under it. */
  key: string;
  kind: string;
  category: SecCategory;
  severity: SecSeverity;
  title: string;
  /** What it is about: an IP, a /24, an account, a service name. "-" when nothing narrower. */
  subject: string;
  /** The host group of the hosts it was seen on ("-" without one). */
  group: string;
  hosts: string[];
  /** Log file or "Windows Security". */
  source: string;
  /** Estimated: a sampled read is multiplied back. */
  count: number;
  /** The window before, where the query reads it; null where it does not. */
  before: number | null;
  /** True when the window before had it as well, at most three times fewer. */
  usual: boolean;
  /** External (public) IP; null when the finding has no IP. */
  external: boolean | null;
  ips: string[];
  statuses: string[];
  first: string;
  last: string;
  sample: string;
  why: string;
  action: string;
};

export type SecInput = {
  web: SecRecord[] | null;
  windows: SecRecord[] | null;
  linux: SecRecord[] | null;
  appsec: SecRecord[] | null;
  /** The window's length: repeated denials are judged per hour, so a week and an hour read alike. */
  hours?: number;
};

export const SEC_SEVERITY_ORDER: Record<SecSeverity, number> = { high: 0, medium: 1, low: 2 };

type KindText = { title: string; why: string; action: string };
type Kind = { category: SecCategory; severity: SecSeverity; Korean: KindText; English: KindText };

/** Each signal's level and its fixed words - a meaning is fixed here once, not per report. */
export const SEC_KINDS: Record<string, Kind> = {
  scanner_tool: {
    category: "web", severity: "high",
    Korean: { title: "공격 도구 접근", why: "sqlmap, nikto, nuclei 같은 공격·스캔 도구의 User-Agent로 들어온 요청입니다.", action: "출발지 IP를 WAF나 보안 그룹에서 차단하고, 같은 IP의 다른 요청을 확인하세요." },
    English: { title: "Attack tool", why: "Requests with the User-Agent of an attack or scanning tool such as sqlmap, nikto or nuclei.", action: "Block the source IP at the WAF or security group and check its other requests." },
  },
  injection: {
    category: "web", severity: "high",
    Korean: { title: "인젝션·경로 조작 시도", why: "요청에 SQL 인젝션, 스크립트, 경로 조작(../), JNDI 같은 공격 문자열이 들어 있습니다.", action: "2xx로 응답한 요청을 애플리케이션 로그에서 확인하고, 입력 검증과 WAF 규칙을 점검하세요." },
    English: { title: "Injection or traversal attempt", why: "Requests carry SQL injection, script, path traversal (../) or JNDI strings.", action: "Check the requests answered with 2xx in the application logs, and review input validation and WAF rules." },
  },
  probe_path: {
    category: "web", severity: "medium",
    Korean: { title: "민감 파일 탐색", why: "/.env, /.git, wp-login.php처럼 외부에 노출되면 안 되는 경로를 요청했습니다.", action: "2xx 응답이 있으면 파일이 실제로 내려갔는지 응답 크기로 확인하고, 반복되면 출발지 차단을 검토하세요." },
    English: { title: "Sensitive file probe", why: "Requests for paths that must never be served, such as /.env, /.git or wp-login.php.", action: "Where it was answered with 2xx, check by response size whether the file went out; block the source if it repeats." },
  },
  auth_denied: {
    category: "denied", severity: "medium",
    Korean: { title: "401/403 반복", why: "한 IP가 인증·권한 거부(401/403)를 반복해서 받았습니다.", action: "토큰 만료나 내부 도구 같은 정상 클라이언트인지 확인하세요. 외부 IP가 반복하면 매크로나 크리덴셜 스터핑을 의심하고 rate limit이나 차단을 검토하세요." },
    English: { title: "Repeated 401/403", why: "One IP was refused (401/403) over and over.", action: "Check whether it is a normal client (expired token, internal tool). From an external IP, suspect a macro or credential stuffing and consider a rate limit or block." },
  },
  win_logon_fail: {
    category: "logon", severity: "medium",
    Korean: { title: "Windows 로그온 실패", why: "Windows 보안 로그의 로그온 실패(4625)입니다.", action: "계정과 출발지가 알려진 사용자·서버인지 확인하고, 반복되면 계정 잠금 정책과 RDP·SMB 노출을 점검하세요." },
    English: { title: "Windows logon failure", why: "Failed logons (4625) in the Windows Security log.", action: "Check that the account and source are known; if it repeats, review the lockout policy and RDP/SMB exposure." },
  },
  win_lockout: {
    category: "logon", severity: "medium",
    Korean: { title: "Windows 계정 잠금", why: "로그온 실패가 쌓여 계정이 잠겼습니다(4740).", action: "본인 실수인지 확인하고, 아니면 같은 시간대의 로그온 실패 출발지를 확인하세요." },
    English: { title: "Windows account locked out", why: "An account was locked out after failed logons (4740).", action: "Confirm with the user; otherwise check where the failed logons came from." },
  },
  win_account_created: {
    category: "account", severity: "high",
    Korean: { title: "Windows 계정 생성", why: "새 로컬 계정이 만들어졌습니다(4720).", action: "변경 요청에 있던 계정인지 확인하세요. 아니면 즉시 비활성화하고 만든 주체를 조사하세요." },
    English: { title: "Windows account created", why: "A new local account was created (4720).", action: "Confirm it was requested; if not, disable it now and find out who created it." },
  },
  win_account_enabled: {
    category: "account", severity: "medium",
    Korean: { title: "Windows 계정 활성화", why: "비활성 계정이 다시 활성화되었습니다(4722).", action: "변경 요청에 있던 작업인지 확인하세요." },
    English: { title: "Windows account enabled", why: "A disabled account was enabled again (4722).", action: "Confirm it was requested." },
  },
  win_password_reset: {
    category: "account", severity: "medium",
    Korean: { title: "Windows 암호 재설정", why: "다른 주체가 계정의 암호를 재설정했습니다(4724).", action: "관리 도구(예: SSM의 ssm-user)가 하는 일상 작업인지 확인하고, 아니면 재설정한 주체를 조사하세요." },
    English: { title: "Windows password reset", why: "An account's password was reset by another principal (4724).", action: "Check whether a management agent does it routinely (for example SSM and ssm-user); otherwise find out who reset it." },
  },
  win_admin_group: {
    category: "account", severity: "high",
    Korean: { title: "권한 그룹에 구성원 추가", why: "보안 그룹(관리자 그룹 포함)에 구성원이 추가되었습니다(4728/4732/4756).", action: "추가된 계정과 그룹이 변경 요청에 있던 것인지 확인하세요. 관리자 권한이면 우선 확인하세요." },
    English: { title: "Member added to a privileged group", why: "A member was added to a security group, administrators included (4728/4732/4756).", action: "Confirm the account and group were requested; check administrator groups first." },
  },
  win_log_cleared: {
    category: "system", severity: "high",
    Korean: { title: "감사 로그 삭제", why: "Windows 보안 감사 로그가 지워졌습니다(1102). 침해 뒤 흔적을 지울 때 나오는 이벤트입니다.", action: "누가 지웠는지 확인하고, 계획된 작업이 아니면 해당 호스트를 침해 대응 절차로 조사하세요." },
    English: { title: "Audit log cleared", why: "The Windows Security audit log was cleared (1102) - what an intruder does to hide their tracks.", action: "Find out who cleared it; if it was not planned, treat the host as an incident." },
  },
  win_service_installed: {
    category: "system", severity: "medium",
    Korean: { title: "서비스 설치", why: "호스트에 새 서비스가 설치되었습니다(4697/7045).", action: "배포·에이전트 설치처럼 알려진 소프트웨어인지 확인하세요. 모르는 이름이면 실행 파일 경로를 확인하세요." },
    English: { title: "Service installed", why: "A new service was installed on the host (4697/7045).", action: "Check it is known software (a deployment, an agent); for an unknown name, check its executable path." },
  },
  win_task_created: {
    category: "system", severity: "medium",
    Korean: { title: "예약 작업 생성", why: "새 예약 작업이 만들어졌습니다(4698). 지속성 확보에 자주 쓰입니다.", action: "작업 이름과 실행 명령이 알려진 것인지 확인하세요." },
    English: { title: "Scheduled task created", why: "A new scheduled task was created (4698), a common way to persist.", action: "Check the task name and its command are known." },
  },
  ssh_fail: {
    category: "logon", severity: "medium",
    Korean: { title: "SSH 로그온 실패", why: "SSH 암호·키 인증 실패나 없는 사용자로의 접속 시도입니다.", action: "출발지가 알려진 곳인지 확인하고, 외부에서 반복되면 SSH 노출(보안 그룹, 암호 인증)을 점검하세요." },
    English: { title: "SSH logon failure", why: "Failed SSH password or key logons, or logons as users that do not exist.", action: "Check the source is known; if it repeats from outside, review SSH exposure (security groups, password auth)." },
  },
  root_login: {
    category: "logon", severity: "high",
    Korean: { title: "root 직접 로그온", why: "SSH로 root에 바로 로그온했습니다.", action: "누가 접속했는지 확인하고, root 직접 로그온(PermitRootLogin)을 끄는 것을 검토하세요." },
    English: { title: "Direct root logon", why: "Someone logged on as root over SSH.", action: "Find out who it was, and consider switching off direct root logons (PermitRootLogin)." },
  },
  sudo_fail: {
    category: "logon", severity: "medium",
    Korean: { title: "sudo 거부", why: "sudo 암호가 틀렸거나 sudoers에 없는 사용자가 sudo를 시도했습니다.", action: "해당 사용자에게 확인하고, 반복되면 계정 탈취를 의심하세요." },
    English: { title: "sudo refused", why: "A wrong sudo password, or sudo by a user not in sudoers.", action: "Ask the user; if it repeats, suspect a taken-over account." },
  },
  account_change: {
    category: "account", severity: "medium",
    Korean: { title: "Linux 계정·그룹 변경", why: "useradd, usermod, groupadd 같은 계정·그룹 변경이 있었습니다.", action: "배포·구성 관리 도구가 한 작업인지 확인하세요. 여러 호스트에서 같은 시각이면 대개 자동화입니다." },
    English: { title: "Linux account or group change", why: "Accounts or groups changed (useradd, usermod, groupadd).", action: "Check a deployment or configuration tool did it; the same minute on several hosts is usually automation." },
  },
  appsec_attack: {
    category: "appsec", severity: "high",
    Korean: { title: "애플리케이션 공격 탐지", why: "Dynatrace Runtime Application Protection이 공격을 탐지했습니다.", action: "Threats & Exploits 앱에서 공격 경로와 차단 여부를 확인하세요." },
    English: { title: "Application attack", why: "Dynatrace Runtime Application Protection detected an attack.", action: "Open it in Threats & Exploits to see the path and whether it was blocked." },
  },
  appsec_kubernetes: {
    category: "appsec", severity: "medium",
    Korean: { title: "Kubernetes 취약점", why: "Runtime Vulnerability Analytics가 이 Kubernetes 버전의 노드에서 취약점을 찾았습니다. 건수는 취약점 수입니다.", action: "Vulnerabilities 앱에서 수정된 버전을 확인하고 클러스터를 업그레이드하세요. 관리형(GKE, EKS, AKS)이면 노드 풀 업그레이드입니다." },
    English: { title: "Kubernetes vulnerability", why: "Runtime Vulnerability Analytics found vulnerabilities in the nodes of this Kubernetes version. The count is the number of vulnerabilities.", action: "Check the fixed version in Vulnerabilities and upgrade the cluster - on GKE, EKS or AKS, the node pools." },
  },
  appsec_vulnerability: {
    category: "appsec", severity: "medium",
    Korean: { title: "취약한 라이브러리", why: "Runtime Vulnerability Analytics가 실행 중인 이 라이브러리에서 취약점을 찾았습니다. 건수는 취약점 수입니다.", action: "Vulnerabilities 앱에서 수정된 버전을 확인하고 라이브러리를 올리세요. CRITICAL부터 처리하세요." },
    English: { title: "Vulnerable library", why: "Runtime Vulnerability Analytics found vulnerabilities in this library in running code. The count is the number of vulnerabilities.", action: "Check the fixed version in Vulnerabilities and upgrade the library, critical ones first." },
  },
};

export const SEC_CATEGORIES: SecCategory[] = ["web", "denied", "logon", "account", "system", "appsec"];
export const SEC_CATEGORY_TITLES: Record<SecLanguage, Record<SecCategory, string>> = {
  Korean: { web: "웹 공격 시도", denied: "접근 거부 반복", logon: "로그온 실패·특권 로그온", account: "계정·권한 변경", system: "시스템 변경", appsec: "Application Security" },
  English: { web: "Web attacks", denied: "Repeated denials", logon: "Logon failures, privileged logons", account: "Account and privilege changes", system: "System changes", appsec: "Application Security" },
};

export const WINDOWS_KINDS: Record<string, string> = {
  "4625": "win_logon_fail", "4740": "win_lockout", "4720": "win_account_created", "4722": "win_account_enabled", "4724": "win_password_reset",
  "4728": "win_admin_group", "4732": "win_admin_group", "4756": "win_admin_group", "1102": "win_log_cleared", "4697": "win_service_installed",
  "7045": "win_service_installed", "4698": "win_task_created",
};

const num = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
const str = (value: unknown): string => (value === null || value === undefined ? "" : typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : JSON.stringify(value));
const list = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).map(str).filter((item) => item !== "" && item !== "null");
const unique = (values: string[]): string[] => Array.from(new Set(values)).sort();
const minIso = (a: string, b: string) => (!a ? b : !b ? a : a < b ? a : b);
const maxIso = (a: string, b: string) => (!a ? b : !b ? a : a > b ? a : b);
const lower = (severity: SecSeverity): SecSeverity => (severity === "high" ? "medium" : "low");

/** RFC 1918, loopback, link-local and CGNAT ranges - addresses that cannot come from the internet. */
export const isInternalIp = (ip: string): boolean => {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return ip.includes(":") ? /^(fc|fd|fe80|::1)/i.test(ip) : false;
  const [a, b] = parts;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
};
const subnetOf = (ip: string): string | null => {
  const parts = ip.split(".");
  return parts.length === 4 ? parts.slice(0, 3).join(".") + ".0/24" : null;
};

type Draft = Omit<SecFinding, "title" | "why" | "action"> & { notes: string[] };

const draft = (kind: string, fields: Partial<Draft>): Draft => ({
  key: "", kind, category: SEC_KINDS[kind]?.category ?? "system", severity: SEC_KINDS[kind]?.severity ?? "medium",
  subject: "-", group: "-", hosts: [], source: "", count: 0, before: null, usual: false, external: null, ips: [], statuses: [],
  first: "", last: "", sample: "", notes: [], ...fields,
});

/** Folds drafts with the same identity into one: counts add up, lists join, the widest window wins. */
const fold = (drafts: Draft[], identity: (item: Draft) => string, subject?: (items: Draft[]) => string): Draft[] => {
  const groups = new Map<string, Draft[]>();
  for (const item of drafts) {
    const id = identity(item);
    groups.set(id, [...(groups.get(id) ?? []), item]);
  }
  return Array.from(groups.values()).map((items) => {
    if (items.length === 1) return items[0];
    const top = items.reduce((a, b) => (b.count > a.count ? b : a));
    return {
      ...top,
      subject: subject ? subject(items) : top.subject,
      hosts: unique(items.flatMap((item) => item.hosts)),
      ips: unique(items.flatMap((item) => item.ips)),
      statuses: unique(items.flatMap((item) => item.statuses)),
      count: items.reduce((sum, item) => sum + item.count, 0),
      before: items.some((item) => item.before !== null) ? items.reduce((sum, item) => sum + (item.before ?? 0), 0) : null,
      first: items.reduce((value, item) => minIso(value, item.first), ""),
      last: items.reduce((value, item) => maxIso(value, item.last), ""),
    };
  });
};

/**
 * Denials per hour from one external IP: 300 and up is a machine (the booking portal's macro was
 * 4,400 an hour), 50 and up a pattern; fewer are users whose mobile app token expired - tenant D's
 * app API had 163 IPs over 50 a day, mostly carrier NAT addresses refreshing tokens.
 */
const DENIED_HIGH_PER_HOUR = 300;
const DENIED_MEDIUM_PER_HOUR = 50;
/** Internet-wide survey scanners: every public server sees them. Attack tools (sqlmap, nikto, nuclei) stay high. */
const SURVEY_SCANNERS = /zgrab|masscan/i;

const webDrafts = (records: SecRecord[], hours: number): Draft[] => {
  const drafts = records.map((record) => {
    const ip = str(record.ip);
    const sampling = Math.max(1, num(record.sampling));
    return draft(str(record.kind), {
      subject: ip || "-",
      ips: ip ? [ip] : [],
      external: ip ? !isInternalIp(ip) : null,
      group: str(record.group) || "-",
      source: str(record.source),
      hosts: list(record.hosts),
      statuses: list(record.status),
      count: num(record.count) * sampling,
      first: str(record.first),
      last: str(record.last),
      sample: str(record.sample),
    });
  });
  // A scan comes from several addresses of one subnet at once: one finding per external /24.
  const bySubnet = fold(drafts, (item) => {
    const subnet = item.external && item.ips[0] ? subnetOf(item.ips[0]) : null;
    return [item.kind, item.group, item.source, subnet ?? "ip:" + item.subject].join("|");
  }, (items) => {
    const subnet = subnetOf(items[0].ips[0] ?? "");
    const ips = unique(items.flatMap((item) => item.ips));
    return subnet && ips.length > 1 ? subnet + " (" + String(ips.length) + " IP)" : items[0].subject;
  });
  return bySubnet.map((item) => {
    const answered = item.statuses.some((status) => /^2\d\d$/.test(status));
    const refused = item.statuses.length > 0 && item.statuses.every((status) => /^[45]\d\d$/.test(status));
    let severity = item.severity;
    const notes: string[] = [];
    if (item.kind === "auth_denied") {
      const perHour = item.count / Math.max(1, hours);
      severity = item.external === false ? "low" : perHour >= DENIED_HIGH_PER_HOUR ? "high" : perHour >= DENIED_MEDIUM_PER_HOUR ? "medium" : "low";
      if (item.external === false) notes.push("internal");
    }
    if (item.kind === "scanner_tool" && SURVEY_SCANNERS.test(item.sample) && !answered) {
      severity = "medium";
      notes.push("survey");
    }
    if ((item.kind === "probe_path" || item.kind === "injection") && refused) {
      severity = lower(severity);
      notes.push("refused");
    }
    if ((item.kind === "probe_path" || item.kind === "injection") && answered) notes.push("answered");
    return { ...item, severity, notes, key: [item.kind, item.group, item.subject.split(" (")[0], item.source].join("|") };
  });
};

const windowsDrafts = (records: SecRecord[]): Draft[] => {
  const drafts = records.flatMap((record) => {
    const kind = WINDOWS_KINDS[str(record.event)];
    if (!kind) return [];
    const ips = list(record.ips);
    return [draft(kind, {
      subject: str(record.account) || str(record.object) || "-",
      group: str(record.group) || "-",
      source: "Windows Security",
      hosts: list(record.host),
      ips,
      external: ips.length > 0 ? ips.some((ip) => !isInternalIp(ip)) : null,
      count: num(record.now),
      before: num(record.before),
      first: str(record.first),
      last: str(record.last),
      sample: str(record.sample),
    })];
  });
  // One account or service across hosts of a group is one change rolled out, not one per host.
  return fold(drafts, (item) => [item.kind, item.group, item.subject].join("|")).flatMap((item) => {
    if (item.count === 0) return [];
    const notes: string[] = [];
    let severity = item.severity;
    const usual = item.before !== null && item.before > 0 && item.count <= item.before * 3;
    if (usual) {
      severity = lower(severity);
      notes.push("usual");
    }
    if (item.kind === "win_logon_fail" && item.count < 5 && item.external !== true) severity = "low";
    if (item.kind === "win_logon_fail" && item.external === true) severity = "high";
    return [{ ...item, severity, usual, notes, key: [item.kind, item.group, item.subject, item.source].join("|") }];
  });
};

const linuxDrafts = (records: SecRecord[]): Draft[] => {
  const drafts = records.map((record) => {
    const ips = list(record.ips);
    const accounts = list(record.accounts);
    return draft(str(record.kind), {
      subject: accounts.length > 0 ? accounts.slice(0, 3).join(", ") : ips[0] ?? "-",
      group: str(record.group) || "-",
      source: str(record.source),
      hosts: list(record.host),
      ips,
      external: ips.length > 0 ? ips.some((ip) => !isInternalIp(ip)) : null,
      count: num(record.count),
      first: str(record.first),
      last: str(record.last),
      sample: str(record.sample),
    });
  });
  return fold(drafts, (item) => [item.kind, item.group, item.subject].join("|")).map((item) => {
    let severity = item.severity;
    if (item.kind === "ssh_fail") severity = item.external === true || item.count >= 100 ? "high" : item.count < 5 ? "low" : "medium";
    return { ...item, severity, key: [item.kind, item.group, item.subject, "linux"].join("|") };
  });
};

const RISK_ORDER: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };

/**
 * Vulnerabilities fold into one finding per library and host group: the developer's action is one
 * upgrade, and the dev tenant had 155 vulnerabilities in a week, 36 of them critical, mostly a few
 * libraries (jackson-databind alone a dozen). The level follows the worst: critical is high, high is
 * medium, the rest low - Runtime Vulnerability Analytics has already weighed exposure into its risk.
 * Attacks stay one finding each, high.
 */
const appsecDrafts = (records: SecRecord[]): Draft[] => {
  const attacks: Draft[] = [];
  const libraries = new Map<string, { records: SecRecord[]; group: string; component: string; kind: string }>();
  for (const record of records) {
    const group = str(record.group) || "-";
    const type = str(record.type);
    if (type !== "vulnerability" && type !== "kubernetes") {
      attacks.push(draft("appsec_attack", {
        subject: str(record.title) || str(record.id) || "-", group, hosts: list(record.hosts), source: "Dynatrace Application Security",
        count: num(record.count), first: str(record.first), last: str(record.last), statuses: list(record.risk),
        key: ["appsec_attack", str(record.id), group].join("|"),
      }));
      continue;
    }
    const component = str(record.component) || str(record.title) || "-";
    const kind = type === "kubernetes" ? "appsec_kubernetes" : "appsec_vulnerability";
    const id = kind + "|" + component + "|" + group;
    const entry = libraries.get(id) ?? { records: [], group, component, kind };
    entry.records.push(record);
    libraries.set(id, entry);
  }
  const vulnerabilities = Array.from(libraries.values()).map(({ records: items, group, component, kind }) => {
    const sorted = items.slice().sort((a, b) => (RISK_ORDER[str(a.risk)] ?? 4) - (RISK_ORDER[str(b.risk)] ?? 4) || num(b.count) - num(a.count));
    const worst = str(sorted[0].risk);
    const severity: SecSeverity = worst === "CRITICAL" ? "high" : worst === "HIGH" ? "medium" : "low";
    const risks = Array.from(new Set(sorted.map((item) => str(item.risk))));
    return draft(kind, {
      severity,
      subject: component,
      group,
      hosts: unique(items.flatMap((item) => list(item.hosts))),
      source: "Dynatrace Application Security",
      count: items.length,
      statuses: [...risks.map((risk) => risk + " " + String(sorted.filter((item) => str(item.risk) === risk).length)), ...sorted.slice(0, 5).map((item) => str(item.cve) || str(item.id))].filter(Boolean),
      first: items.reduce((value, item) => minIso(value, str(item.first)), ""),
      last: items.reduce((value, item) => maxIso(value, str(item.last)), ""),
      sample: sorted.slice(0, 5).map((item) => "[" + str(item.risk) + "] " + str(item.title) + (str(item.cve) ? " (" + str(item.cve) + ")" : "")).join("\n"),
      key: [kind, component, group].join("|"),
    });
  });
  return [...attacks, ...vulnerabilities];
};

const NOTES: Record<SecLanguage, Record<string, string>> = {
  Korean: {
    internal: "내부 IP입니다. git 클라이언트의 인증 협상이나 내부 도구일 가능성이 큽니다.",
    refused: "모두 4xx/5xx로 거부되었습니다.",
    answered: "2xx로 응답한 요청이 있습니다. 실제로 무엇이 내려갔는지 확인하세요.",
    usual: "이전 기간에도 비슷하게 있었습니다(평소 패턴).",
    survey: "zgrab·masscan은 인터넷 전체를 훑는 스캐너라 공개 서버라면 늘 보입니다. 요청 경로가 알려진 취약점(Exchange, VPN 등)을 노린 것인지 보세요.",
  },
  English: {
    internal: "An internal IP - most likely git clients negotiating credentials or an internal tool.",
    refused: "All refused with 4xx/5xx.",
    answered: "Some requests were answered with 2xx - check what went out.",
    usual: "Seen at a similar level in the window before (usual).",
    survey: "zgrab and masscan survey the whole internet; every public server sees them. Look at whether the paths target known vulnerabilities (Exchange, VPN).",
  },
};

/** The findings of one window, most severe and largest first. A query that failed is null and listed in `failed`. */
export function buildSecurityFindings(input: SecInput, language: SecLanguage): { findings: SecFinding[]; failed: string[] } {
  const failed = (Object.keys(input) as (keyof SecInput)[]).filter((name) => input[name] === null);
  const drafts = [
    ...webDrafts(input.web ?? [], input.hours ?? 1),
    ...windowsDrafts(input.windows ?? []),
    ...linuxDrafts(input.linux ?? []),
    ...appsecDrafts(input.appsec ?? []),
  ].filter((item) => SEC_KINDS[item.kind]);
  const findings = drafts.map((item): SecFinding => {
    const text = SEC_KINDS[item.kind][language];
    const { notes, ...rest } = item;
    const why = [text.why, ...notes.map((note) => NOTES[language][note]).filter(Boolean)].join(" ");
    return { ...rest, title: text.title, why, action: text.action };
  });
  findings.sort((a, b) => SEC_SEVERITY_ORDER[a.severity] - SEC_SEVERITY_ORDER[b.severity] || b.count - a.count || a.key.localeCompare(b.key));
  return { findings, failed };
}

// ---- The weekly report, shared by the workflow's notebook and email ----------------------------

export type SecReportWindow = { from: string; to: string; label: string; webSampling: number };

const REPORT_TEXT = {
  Korean: {
    title: "[Ops Navigator] 주간 보안 브리핑 ",
    environment: "환경", window: "기간", sampling: "웹 로그 샘플링", createdAt: "작성",
    samplingValue: (value: number) => (value <= 1 ? "전체" : "1/" + String(value) + " (건수는 추정, 드문 시도는 빠질 수 있음)"),
    summary: "## 요약", agenda: "## 이번 주 리뷰 안건", byGroup: "## 담당 그룹별 현황", details: "## 신호 상세", usual: "## 평소 패턴 (참고)",
    none: "이번 기간에는 보안 신호가 없습니다.", agendaNone: "높음·중간 신호 중 평소와 다른 것이 없습니다.",
    failed: "실행하지 못한 쿼리", headers: { group: "담당 그룹", high: "높음", medium: "중간", low: "낮음", total: "합계" },
    tableHeaders: ["심각도", "신호", "대상", "담당 그룹", "호스트", "건수", "이전 기간", "마지막"],
    severity: { high: "🔴 높음", medium: "🟠 중간", low: "⚪ 낮음" } as Record<SecSeverity, string>,
    counts: (high: number, medium: number, low: number) => "높음 " + String(high) + " · 중간 " + String(medium) + " · 낮음 " + String(low),
    action: "조치", why: "근거", sample: "예시",
    footer: "Ops Navigator 보안 신호. 같은 내용을 앱의 Security 페이지에서 담당자별로 확인하고 처리 상태를 남길 수 있습니다.",
    more: (n: number) => "외 " + String(n) + "건은 Security 페이지에서 확인하세요.",
    hosts: (n: number) => String(n) + "대",
  },
  English: {
    title: "[Ops Navigator] Weekly Security Briefing ",
    environment: "Environment", window: "Window", sampling: "Web log sampling", createdAt: "Created",
    samplingValue: (value: number) => (value <= 1 ? "all" : "1/" + String(value) + " (counts are estimates; rare attempts may be missed)"),
    summary: "## Summary", agenda: "## Review agenda this week", byGroup: "## By group", details: "## Signals", usual: "## Usual patterns (for reference)",
    none: "No security signals in this window.", agendaNone: "No high or medium signal out of the usual.",
    failed: "Queries that failed", headers: { group: "Group", high: "High", medium: "Medium", low: "Low", total: "Total" },
    tableHeaders: ["Severity", "Signal", "Subject", "Group", "Hosts", "Count", "Window before", "Last"],
    severity: { high: "🔴 High", medium: "🟠 Medium", low: "⚪ Low" } as Record<SecSeverity, string>,
    counts: (high: number, medium: number, low: number) => "high " + String(high) + " · medium " + String(medium) + " · low " + String(low),
    action: "Action", why: "Why", sample: "Example",
    footer: "Ops Navigator security signals. The Security page shows the same by group and keeps who handled what.",
    more: (n: number) => String(n) + " more on the Security page.",
    hosts: (n: number) => String(n) + " hosts",
  },
};

const cell = (value: string) => (value || "-").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
const mdTable = (headers: string[], rows: string[][]) => (rows.length === 0 ? "" : "| " + headers.join(" | ") + " |\n|" + headers.map(() => " --- |").join("") + "\n" + rows.map((row) => "| " + row.map(cell).join(" | ") + " |").join("\n"));
const fmt = (value: number) => Math.round(value).toLocaleString("en-US");
const kst = (iso: string) => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms + 9 * 3600000).toISOString().slice(5, 16).replace("T", " ") : "-";
};
const shortList = (values: string[]) => (values.length <= 2 ? values.join(", ") : values.slice(0, 2).join(", ") + " +" + String(values.length - 2));

/** A grouping of findings: by host group unless `groupOf` says otherwise (a tag of the hosts). */
export function groupCounts(findings: SecFinding[], groupOf: (finding: SecFinding) => string) {
  const groups = new Map<string, { group: string; high: number; medium: number; low: number; total: number }>();
  for (const finding of findings) {
    const group = groupOf(finding) || "-";
    const entry = groups.get(group) ?? { group, high: 0, medium: 0, low: 0, total: 0 };
    entry[finding.severity]++;
    entry.total++;
    groups.set(group, entry);
  }
  return Array.from(groups.values()).sort((a, b) => b.high - a.high || b.medium - a.medium || b.total - a.total || a.group.localeCompare(b.group));
}

/** The weekly report as markdown parts; `groupOf` maps a finding to its owner group. */
export function buildSecurityReport(findings: SecFinding[], failed: string[], window: SecReportWindow, language: SecLanguage, tenant: string, environmentUrl: string, groupOf: (finding: SecFinding) => string) {
  const t = REPORT_TEXT[language];
  const title = t.title + window.label;
  const count = (severity: SecSeverity) => findings.filter((finding) => finding.severity === severity).length;
  const header = "# 🛡️ " + title + "\n\n" + mdTable(["", ""], [
    ...(tenant ? [[t.environment, tenant + " · " + environmentUrl]] : []),
    [t.window, window.label + " (" + window.from + " ~ " + window.to + ")"],
    [t.sampling, t.samplingValue(window.webSampling)],
    [t.createdAt, new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 16).replace("T", " ") + " KST"],
  ]);
  const byCategory = SEC_CATEGORIES.map((category) => {
    const items = findings.filter((finding) => finding.category === category);
    return [SEC_CATEGORY_TITLES[language][category], String(items.filter((item) => item.severity === "high").length), String(items.filter((item) => item.severity === "medium").length), String(items.length)];
  }).filter((row) => row[3] !== "0");
  const summary = t.summary + "\n\n" + (findings.length === 0 ? t.none : "**" + t.counts(count("high"), count("medium"), count("low")) + "**\n\n" + mdTable(["", t.headers.high, t.headers.medium, t.headers.total], byCategory))
    + (failed.length > 0 ? "\n\n⚠️ " + t.failed + ": " + failed.join(", ") : "");
  const agendaItems = findings.filter((finding) => finding.severity !== "low" && !finding.usual).slice(0, 10);
  const agenda = t.agenda + "\n\n" + (agendaItems.length === 0 ? t.agendaNone : agendaItems.map((finding, index) =>
    String(index + 1) + ". **" + t.severity[finding.severity] + " · " + finding.title + "** - " + finding.subject + " (" + (groupOf(finding) || "-") + ", " + fmt(finding.count) + ")  \n   " + t.action + ": " + finding.action).join("\n"));
  const groups = t.byGroup + "\n\n" + mdTable([t.headers.group, t.headers.high, t.headers.medium, t.headers.low, t.headers.total], groupCounts(findings, groupOf).map((entry) => [entry.group, String(entry.high), String(entry.medium), String(entry.low), String(entry.total)]));
  const row = (finding: SecFinding) => [t.severity[finding.severity], finding.title, finding.subject, groupOf(finding) || "-", finding.hosts.length > 2 ? t.hosts(finding.hosts.length) : shortList(finding.hosts), fmt(finding.count), finding.before === null ? "-" : fmt(finding.before), kst(finding.last)];
  const unusual = findings.filter((finding) => !finding.usual);
  const shown = unusual.slice(0, 40);
  const details = t.details + "\n\n" + (shown.length === 0 ? t.none : mdTable(t.tableHeaders, shown.map(row)) + (unusual.length > shown.length ? "\n\n_" + t.more(unusual.length - shown.length) + "_" : ""));
  const usualItems = findings.filter((finding) => finding.usual);
  const usual = usualItems.length === 0 ? "" : t.usual + "\n\n" + mdTable(t.tableHeaders, usualItems.slice(0, 20).map(row));
  const description = (tenant ? tenant + " · " : "") + window.label + " · " + t.counts(count("high"), count("medium"), count("low"));
  return { title, header, summary, agenda, groups, details, usual, footer: "_" + t.footer + "_", description: description.slice(0, 250) };
}

// ---- Owner groups: the host group, or a tag of the hosts ---------------------------------------

export type SecHostIndex = Map<string, { group: string; tags: string[] }>;

/** The hosts query's records by host name. */
export function hostIndex(records: SecRecord[]): SecHostIndex {
  const index: SecHostIndex = new Map();
  for (const record of records) {
    const name = str(record.name);
    if (name) index.set(name, { group: str(record.group), tags: list(record.tags) });
  }
  return index;
}

/** A tag's key: "[AWS]Team:dbt" -> "[AWS]Team"; a tag without a value is its own key. Escaped colons stay. */
const tagKey = (tag: string): string => {
  const match = /^((?:[^:\\]|\\.)*):/.exec(tag);
  return match ? match[1] : tag;
};
const tagValue = (tag: string): string => tag.slice(tagKey(tag).length + 1);

/** Tag keys that carry a value, by how many hosts have them - the choices for grouping. */
export function tagKeys(index: SecHostIndex): { key: string; hosts: number }[] {
  const counts = new Map<string, number>();
  for (const host of index.values()) {
    for (const key of new Set(host.tags.filter((tag) => tagKey(tag) !== tag).map(tagKey))) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Array.from(counts.entries()).map(([key, hosts]) => ({ key, hosts })).sort((a, b) => b.hosts - a.hosts || a.key.localeCompare(b.key));
}

/**
 * The owner group of a finding: its host group when `groupBy` is empty, else the values of tag
 * `groupBy` on its hosts ("-" when none of them has it).
 */
export function ownerOf(finding: SecFinding, groupBy: string, index: SecHostIndex): string {
  if (!groupBy) return finding.group || "-";
  const values = unique(finding.hosts.flatMap((host) => (index.get(host)?.tags ?? []).filter((tag) => tagKey(tag) === groupBy).map(tagValue)));
  return values.length === 0 ? "-" : values.join(", ");
}
