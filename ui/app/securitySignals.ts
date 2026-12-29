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
 *   seen in the span before as well is marked usual and goes down a level, not dropped. The span is 24
 *   hours or the window's length, compared per hour: a 6-hour window against the 6 hours before it
 *   would call the morning's rise new every day.
 */

export type SecLanguage = "Korean" | "English";
export type SecSeverity = "high" | "medium" | "low";
/** "lifecycle" is the page's software lifecycle (securityLifecycle.ts); the weekly report does not have it yet. */
export type SecCategory = "web" | "denied" | "logon" | "account" | "system" | "appsec" | "lifecycle";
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
  /** A Windows System log event's program (winlog.provider): its id alone does not say what it is. */
  provider: string;
  /** Estimated: a sampled read is multiplied back. */
  count: number;
  /** Repeated denials: every request of the same IP in the same log, and those answered 2xx; null for the other kinds. */
  requests: number | null;
  served: number | null;
  /** The window before, where the query reads it; null where it does not. */
  before: number | null;
  /** True when the window before had it as well, at most three times fewer. */
  usual: boolean;
  /** External (public) IP; null when the finding has no IP. */
  external: boolean | null;
  ips: string[];
  /** Web: one request's whole X-Forwarded-For list when it held three addresses or more; the left ones can be made up. */
  xff: string;
  /** win_spray: the accounts one address tried - at most 20 names, and how many there were. */
  accounts: string[];
  accountCount: number | null;
  statuses: string[];
  /** Web: the body sizes of its 2xx answers (at most five); empty where the log has none. */
  sizes: string[];
  /** Web: its 2xx answers were all the size the site gives any unknown path - a default page, not a file. */
  defaultPage: boolean;
  /** A sign that an attack got through, not only an attempt: shown as such and first in its level. */
  success: boolean;
  first: string;
  last: string;
  sample: string;
  why: string;
  action: string;
  /** Software lifecycle: the end-of-support date (YYYY-MM-DD) of a version past or near it. */
  eos?: string;
};

export type SecInput = {
  web: SecRecord[] | null;
  windows: SecRecord[] | null;
  linux: SecRecord[] | null;
  appsec: SecRecord[] | null;
  /** The window's length: repeated denials are judged per hour, so a week and an hour read alike. */
  hours?: number;
  /** new_patterns.dql's records, when it ran (a click on the page, the weekly briefing). */
  patterns?: SecRecord[] | null;
  /** The comparison span before the window that new_patterns.dql read, in hours. */
  baseHours?: number;
  /** The span before the window that windows_auth.dql read, in hours; the window's length when absent. */
  prevHours?: number;
};

export const SEC_SEVERITY_ORDER: Record<SecSeverity, number> = { high: 0, medium: 1, low: 2 };

type KindText = { title: string; why: string; action: string };
type Kind = { category: SecCategory; severity: SecSeverity; Korean: KindText; English: KindText };

/** Each signal's level and its fixed words - a meaning is fixed here once, not per report. */
export const SEC_KINDS: Record<string, Kind> = {
  db_error: {
    category: "web", severity: "high",
    Korean: { title: "쿼리를 깨뜨린 요청", why: "접근 로그에 DB 문법 오류(따옴표가 닫히지 않음, 문장이 끝나지 않음 등)가 남았습니다. 입력값이 SQL 문장에 그대로 들어갔다는 뜻입니다.", action: "해당 페이지의 쿼리를 바인딩 변수로 바꾸세요. 같은 시각의 DB 감사 로그에서 이 출발지의 다른 쿼리가 성공했는지 확인하고, 공격이면 출발지를 차단하세요." },
    English: { title: "Request that broke a query", why: "The access log holds a database syntax error (an unclosed quote, an unfinished statement): the input went into the SQL statement as it was.", action: "Change the page's query to bind variables. Check the database audit log around that time for other statements of this source that succeeded, and block the source if it is an attack." },
  },
  webshell: {
    category: "web", severity: "high",
    Korean: { title: "웹셸 의심", why: "업로드 파일이나 이미지를 두는 폴더의 스크립트(asp, php, jsp 등)가 2xx로 응답했습니다. 올린 파일이 서버에서 실행되고 있을 수 있습니다.", action: "서버에서 그 파일이 있는지, 언제 누가 만들었는지 지금 확인하세요. 배포한 파일이 아니면 서버를 격리하고 침해 대응 절차로 조사하세요. 업로드 폴더의 스크립트 실행도 막으세요." },
    English: { title: "Possible web shell", why: "A script (asp, php, jsp) in a folder that holds uploads or images was answered with 2xx: an uploaded file may be running on the server.", action: "Check on the server now that the file exists, when it was made and by whom. If it was not deployed, isolate the server and treat it as an incident. Switch off script execution in upload folders." },
  },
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
  win_spray: {
    category: "logon", severity: "medium",
    Korean: { title: "여러 계정 무작위 대입", why: "한 IP가 Windows 계정 이름을 5개 이상 바꿔 가며 로그온에 실패했습니다(4625).", action: "외부 IP이면 방화벽에서 막고 RDP·SMB 외부 노출을 닫으세요. 같은 IP의 로그온 성공(4624)이 있는지도 확인하세요." },
    English: { title: "Password spraying", why: "One IP failed to log on with five or more Windows account names (4625).", action: "Block an external IP at the firewall and close RDP/SMB to the internet; check whether the same IP ever logged on (4624)." },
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
  win_code_integrity: {
    category: "system", severity: "medium",
    Korean: { title: "코드 무결성 실패", why: "Windows가 파일의 해시가 서명과 맞지 않는다고 기록했습니다(5038). 파일이 변조되었거나 디스크 오류로 손상되었거나, 보안 제품의 서명 방식 때문일 수 있습니다.", action: "파일의 경로와 서명자를 확인하세요. 보안 제품(EDR)의 파일로 보이면 그 제품의 알려진 현상인지 담당자나 제조사에 확인하고, 모르는 파일이면 변조로 보고 조사하세요." },
    English: { title: "Code integrity failure", why: "Windows recorded a file whose hash does not match its signature (5038): it was tampered with, damaged by a disk error, or is a security product's file with its own way of signing.", action: "Check the file's path and signer. If it looks like a security product's (EDR), confirm with its owner or vendor that this is known; treat an unknown file as tampered with." },
  },
  ssh_fail: {
    category: "logon", severity: "medium",
    Korean: { title: "SSH 로그온 실패", why: "SSH 암호·키 인증 실패나 없는 사용자로의 접속 시도입니다.", action: "출발지가 알려진 곳인지 확인하고, 외부에서 반복되면 SSH 노출(보안 그룹, 암호 인증)을 점검하세요." },
    English: { title: "SSH logon failure", why: "Failed SSH password or key logons, or logons as users that do not exist.", action: "Check the source is known; if it repeats from outside, review SSH exposure (security groups, password auth)." },
  },
  ssh_login: {
    category: "logon", severity: "medium",
    Korean: { title: "외부 IP의 SSH 로그온 성공", why: "인터넷 주소에서 SSH 로그온에 성공했습니다.", action: "계정의 주인에게 본인인지 확인하세요. 아니면 세션을 끊고 암호와 키를 바꾼 뒤 그 호스트를 조사하세요. SSH는 VPN이나 베스천으로만 열어 두는 것이 좋습니다." },
    English: { title: "SSH logon from the internet", why: "An SSH logon from an internet address succeeded.", action: "Ask the account's owner whether it was them. If not, end the session, change the password and keys and investigate the host. Keep SSH open to a VPN or bastion only." },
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
    Korean: { title: "Linux 계정·그룹 변경", why: "useradd, usermod, groupadd, groupdel 같은 계정·그룹 변경이 있었습니다.", action: "배포·구성 관리 도구가 한 작업인지 확인하세요. 여러 호스트에서 같은 시각이면 대개 자동화입니다." },
    English: { title: "Linux account or group change", why: "Accounts or groups changed (useradd, usermod, groupadd, groupdel).", action: "Check a deployment or configuration tool did it; the same minute on several hosts is usually automation." },
  },
  auth_injection: {
    category: "logon", severity: "high",
    Korean: { title: "SSH·인증 로그의 공격 문자열", why: "SSH 접속 요청이나 사용자 이름에 Log4Shell(${jndi:)·Shellshock(() { :;) 같은 공격 문자열이 들어 있습니다. 로그온 성공 여부와 상관없이 이 서버를 노린 탐색입니다.", action: "출발지가 회사가 승인한 취약점 점검인지 확인하세요. 아니면 보안 그룹에서 SSH(22)를 외부에 열어 둔 이유를 점검하고 출발지를 차단하세요. 같은 서버의 Java 애플리케이션 Log4j 버전도 확인하세요." },
    English: { title: "Attack string in SSH or auth logs", why: "An SSH request or user name carried an attack string such as Log4Shell (${jndi:) or Shellshock (() { :;) - a probe aimed at this server, whatever the logon did.", action: "Check whether the source is an approved vulnerability scan. If not, review why SSH (22) is open to the internet and block the source; check the Log4j version of the Java applications on the server as well." },
  },
  new_pattern: {
    category: "system", severity: "low",
    Korean: { title: "처음 보는 로그 패턴", why: "다른 신호 종류에 해당하지 않는 인증·보안 로그 가운데, 비교 기간에 없던 형태이거나 평소보다 크게 늘어난 것입니다.", action: "예시 줄을 읽고 배포·패치·설정 변경 같은 알려진 작업인지 확인하세요. 모르는 변경이면 같은 시각의 로그온과 변경을 확인하고, 반복되면 정식 신호 종류로 추가하도록 요청하세요." },
    English: { title: "Log pattern not seen before", why: "Auth and security log lines no other signal covers, in a form the comparison span did not have or far above their usual rate.", action: "Read the example and check it was known work (a deployment, a patch, a configuration change). For an unknown change, check the logons and changes around it; if it recurs, ask for a signal kind of its own." },
  },
  appsec_attack: {
    category: "appsec", severity: "high",
    Korean: { title: "애플리케이션 공격 탐지", why: "Dynatrace Runtime Application Protection이 공격을 탐지했습니다.", action: "Threats & Exploits 앱에서 공격 경로와 차단 여부를 확인하세요." },
    English: { title: "Application attack", why: "Dynatrace Runtime Application Protection detected an attack.", action: "Open it in Threats & Exploits to see the path and whether it was blocked." },
  },
  external_finding: {
    category: "appsec", severity: "medium",
    Korean: { title: "외부 탐지", why: "Dynatrace 밖의 보안 제품이나 수집 규칙이 security.events에 보낸 탐지입니다. 제품 이름은 로그 항목에 있습니다.", action: "보낸 제품의 화면에서 탐지 내용과 처리 여부를 확인하세요. 반복되면 그 제품의 담당자와 기준을 맞추세요." },
    English: { title: "External finding", why: "A finding another security product or an ingest rule sent to security.events; the product is under log.", action: "Check the finding and whether it was handled in the product that sent it; if it repeats, agree the rule with its owner." },
  },
  new_host: {
    category: "system", severity: "low",
    Korean: { title: "로그를 새로 보내기 시작한 Windows 서버", why: "비교 기간에는 Windows Security·System 로그가 한 줄도 없던 서버입니다. 꺼져 있다가 켜졌거나 새로 만든 서버라 모든 이벤트가 처음 보는 것이 되어 한 줄로 묶었습니다. 감사 정책·계정·방화벽 변경은 묶지 않고 따로 보여 줍니다.", action: "이 시각에 서버를 켜거나 새로 만든 작업이 있었는지 확인하세요. 있었으면 정상입니다. 아는 사람이 없으면 누가 켰는지와 그 뒤의 로그온을 확인하세요." },
    English: { title: "Windows server started logging", why: "Not one Windows Security or System log line from this server in the comparison span: it was off or is new, so its every event would be new - folded into one. Audit policy, account and firewall changes keep their own rows.", action: "Check that someone switched the server on or created it at that time; then it is normal. If nobody did, find out who started it and check the logons after it." },
  },
  other_signal: {
    category: "system", severity: "medium",
    Korean: { title: "기타 보안 신호", why: "이 앱이 아직 종류를 모르는 신호입니다. 버리지 않고 원래 이름 그대로 보여 줍니다.", action: "원본 로그를 확인하고, 반복되면 정식 종류로 추가하도록 요청하세요." },
    English: { title: "Other security signal", why: "A signal of a kind this app does not know yet, shown as it came rather than dropped.", action: "Read the raw lines; if it repeats, ask for it to become a kind of its own." },
  },
  appsec_kubernetes: {
    category: "appsec", severity: "medium",
    Korean: { title: "Kubernetes 취약점", why: "Runtime Vulnerability Analytics가 이 Kubernetes 버전의 노드에서 취약점을 찾았습니다. 건수는 취약점 수입니다.", action: "Vulnerabilities 앱에서 수정된 버전을 확인하고 클러스터를 업그레이드하세요. 관리형(GKE, EKS, AKS)이면 노드 풀 업그레이드입니다." },
    English: { title: "Kubernetes vulnerability", why: "Runtime Vulnerability Analytics found vulnerabilities in the nodes of this Kubernetes version. The count is the number of vulnerabilities.", action: "Check the fixed version in Vulnerabilities and upgrade the cluster - on GKE, EKS or AKS, the node pools." },
  },
  appsec_vulnerability: {
    category: "appsec", severity: "medium",
    Korean: { title: "취약한 라이브러리", why: "Runtime Vulnerability Analytics가 실행 중인 이 라이브러리에서 취약점을 찾았습니다. 건수는 취약점 수입니다.", action: "Vulnerabilities 앱에서 수정된 버전을 확인하고 라이브러리를 올리세요. 높음부터 처리하세요." },
    English: { title: "Vulnerable library", why: "Runtime Vulnerability Analytics found vulnerabilities in this library in running code. The count is the number of vulnerabilities.", action: "Check the fixed version in Vulnerabilities and upgrade the library, high ones first." },
  },
};

export const SEC_CATEGORIES: Exclude<SecCategory, "lifecycle">[] = ["web", "denied", "logon", "account", "system", "appsec"];
export const SEC_CATEGORY_TITLES: Record<SecLanguage, Record<Exclude<SecCategory, "lifecycle">, string>> = {
  Korean: { web: "웹 공격 시도", denied: "접근 거부 반복", logon: "로그온 실패·특권 로그온", account: "계정·권한 변경", system: "시스템 변경", appsec: "Application Security" },
  English: { web: "Web attacks", denied: "Repeated denials", logon: "Logon failures, privileged logons", account: "Account and privilege changes", system: "System changes", appsec: "Application Security" },
};

export const WINDOWS_KINDS: Record<string, string> = {
  "4625": "win_logon_fail", "4740": "win_lockout", "4720": "win_account_created", "4722": "win_account_enabled", "4724": "win_password_reset",
  "4728": "win_admin_group", "4732": "win_admin_group", "4756": "win_admin_group", "1102": "win_log_cleared", "4697": "win_service_installed",
  "7045": "win_service_installed", "4698": "win_task_created", "5038": "win_code_integrity",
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
  subject: "-", group: "-", hosts: [], source: "", provider: "", count: 0, requests: null, served: null, before: null, usual: false, external: null, ips: [], xff: "", accounts: [], accountCount: null, statuses: [], sizes: [], defaultPage: false, success: false,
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
      notes: Array.from(new Set(items.flatMap((item) => item.notes))),
      subject: subject ? subject(items) : top.subject,
      hosts: unique(items.flatMap((item) => item.hosts)),
      ips: unique(items.flatMap((item) => item.ips)),
      accounts: unique(items.flatMap((item) => item.accounts)).slice(0, 20),
      accountCount: items.reduce<number | null>((most, item) => (item.accountCount === null ? most : Math.max(most ?? 0, item.accountCount)), null),
      xff: items.find((item) => item.xff)?.xff ?? "",
      statuses: unique(items.flatMap((item) => item.statuses)),
      sizes: unique(items.flatMap((item) => item.sizes)).slice(0, 5),
      count: items.reduce((sum, item) => sum + item.count, 0),
      requests: items.some((item) => item.requests !== null) ? items.reduce((sum, item) => sum + (item.requests ?? 0), 0) : null,
      served: items.some((item) => item.served !== null) ? items.reduce((sum, item) => sum + (item.served ?? 0), 0) : null,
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
/** Vulnerability scanners that sign their probes (Nessus calls back to *.nessus.org): an audit, perhaps the company's own. */
const VULNERABILITY_SCANNERS = /nessus|tenable|qualys|rapid7|openvas/i;
/** Internet-wide survey scanners: every public server sees them. Attack tools (sqlmap, nikto, nuclei) stay high. */
const SURVEY_SCANNERS = /zgrab|masscan/i;

/** Broken queries from one external source without an attack string to be seen: POST bodies and masked values do not show. */
const DB_ERRORS_REPEATED = 10;
/** Refused SSH logons of one address before the one that worked: five is guessing, one or two is a typing error. */
const GUESSED_AFTER = 5;

/**
 * The sizes a log file answers unknown paths with: a record whose 2xx answers went to two or more
 * different probe or injection paths, all of one size. Real files differ in size; a SPA fallback,
 * a login redirect page or a WAF block page with 200 do not. Per log file - sites differ.
 */
const defaultSizes = (records: SecRecord[]) => {
  const sizes = new Map<string, Set<string>>();
  for (const record of records) {
    const okSizes = list(record.okSizes).filter((size) => size !== "");
    if (num(record.okPaths) >= 2 && okSizes.length === 1) {
      const source = str(record.source);
      sizes.set(source, (sizes.get(source) ?? new Set<string>()).add(okSizes[0]));
    }
  }
  return sizes;
};

const webDrafts = (records: SecRecord[], hours: number): Draft[] => {
  const catchAll = defaultSizes(records);
  const drafts = records.map((record) => {
    const ip = str(record.ip);
    const sampling = Math.max(1, num(record.sampling));
    return draft(str(record.kind), {
      subject: ip || "-",
      ips: ip ? [ip] : [],
      xff: str(record.xff),
      external: ip ? !isInternalIp(ip) : null,
      group: str(record.group) || "-",
      source: str(record.source),
      hosts: list(record.hosts),
      statuses: list(record.status),
      sizes: list(record.okSizes).filter((size) => size !== ""),
      count: num(record.count) * sampling,
      requests: str(record.kind) === "auth_denied" && str(record.requests) !== "" ? num(record.requests) * sampling : null,
      served: str(record.kind) === "auth_denied" && str(record.served) !== "" ? num(record.served) * sampling : null,
      first: str(record.first),
      last: str(record.last),
      sample: str(record.sample),
      notes: str(record.kind) === "db_error" && num(record.attacks) > 0 ? ["db_attack"] : [],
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
    // Not served: no 2xx at all. A 3xx is a redirect (a login page, HTTPS) with no content of the path -
    // tenant D's partners site answered every probe with 302 and 0 bytes.
    const notServed = item.statuses.length > 0 && item.statuses.every((status) => /^[345]\d\d$/.test(status));
    const redirected = notServed && item.statuses.some((status) => /^3\d\d$/.test(status));
    let severity = item.severity;
    const notes: string[] = [...item.notes];
    let success = false;
    if (item.kind === "db_error") {
      // An attack when the address sent attack strings too, or keeps breaking queries; else a page that
      // cannot take an apostrophe in a name - a hole all the same, not a break-in.
      const repeated = item.external === true && item.count >= DB_ERRORS_REPEATED;
      success = notes.includes("db_attack") || repeated;
      if (!success) {
        severity = "medium";
        notes.push("db_single");
      } else if (!notes.includes("db_attack")) notes.push("db_repeated");
    }
    if (item.kind === "auth_denied") {
      const perHour = item.count / Math.max(1, hours);
      severity = item.external === false ? "low" : perHour >= DENIED_HIGH_PER_HOUR ? "high" : perHour >= DENIED_MEDIUM_PER_HOUR ? "medium" : "low";
      if (item.external === false) notes.push("internal");
      // Said, not lowered: a macro is answered as well as a user is.
      if (item.served !== null) notes.push(item.served === 0 ? "none_served" : item.served > item.count ? "mostly_served" : "");
    }
    if (item.kind === "scanner_tool" && SURVEY_SCANNERS.test(item.sample) && !answered) {
      severity = "medium";
      notes.push("survey");
    }
    if ((item.kind === "probe_path" || item.kind === "injection") && notServed) {
      severity = lower(severity);
      notes.push(redirected ? "redirected" : "refused");
    }
    const probe = item.kind === "probe_path" || item.kind === "injection";
    const known = catchAll.get(item.source);
    const defaultPage = (probe || item.kind === "webshell") && answered && item.sizes.length > 0 && known !== undefined && item.sizes.every((size) => known.has(size));
    if (defaultPage) {
      severity = item.kind === "webshell" ? "low" : lower(severity);
      notes.push("default_page");
    } else if (probe && answered) notes.push("answered");
    // Never the severity: fixed proxies in a row make long lists too (tenant D: 1,784 of 1,790).
    if (item.xff) notes.push("xff_chain");
    if (item.kind === "webshell") success = !defaultPage;
    return { ...item, severity, notes, defaultPage, success, key: [item.kind, item.group, item.subject.split(" (")[0], item.source].join("|") };
  });
};

const windowsDrafts = (records: SecRecord[], hours: number, prevHours: number): Draft[] => {
  const drafts = records.flatMap((record) => {
    const spray = str(record.spray_ip);
    const kind = spray && str(record.event) === "4625" ? "win_spray" : WINDOWS_KINDS[str(record.event)];
    if (!kind) return [];
    const ips = list(record.ips);
    return [draft(kind, {
      subject: spray || str(record.account) || str(record.object) || "-",
      group: str(record.group) || "-",
      source: "Windows Security",
      hosts: list(record.host),
      accounts: spray ? list(record.accounts) : [],
      accountCount: spray ? num(record.tried) : null,
      ips,
      external: ips.length > 0 ? ips.some((ip) => !isInternalIp(ip)) : null,
      count: num(record.now),
      before: num(record.before),
      first: str(record.first),
      last: str(record.last),
      sample: str(record.sample),
    })];
  });
  // Windows does not tell "Administrator" from "administrator"; the key must not change with the spelling.
  const subjectKey = (item: Draft) => (item.kind === "win_logon_fail" ? item.subject.toLowerCase() : item.subject);
  // One account or service across hosts of a group is one change rolled out, not one per host.
  return fold(drafts, (item) => [item.kind, item.group, subjectKey(item)].join("|")).flatMap((item) => {
    if (item.count === 0) return [];
    const notes: string[] = [];
    let severity = item.severity;
    // Per hour: the span before may be longer than the window (24 hours against 6).
    const usual = item.before !== null && item.before > 0 && item.count / Math.max(1e-6, hours) <= (item.before * 3) / Math.max(1e-6, prevHours);
    if (usual) {
      severity = lower(severity);
      notes.push("usual");
    }
    if (item.kind === "win_logon_fail" && item.count < 5 && item.external !== true) severity = "low";
    if ((item.kind === "win_logon_fail" || item.kind === "win_spray") && item.external === true) severity = "high";
    if (item.kind === "win_spray" && item.external === false) notes.push("shared_source");
    return [{ ...item, severity, usual, notes, key: [item.kind, item.group, subjectKey(item), item.source].join("|") }];
  });
};

const linuxDrafts = (records: SecRecord[]): Draft[] => {
  const drafts = records.flatMap((record) => {
    const ips = list(record.ips);
    // Not from the internet after all: carrier-grade NAT and link-local are not private to Grail.
    if (str(record.kind) === "ssh_login" && !ips.some((ip) => !isInternalIp(ip))) return [];
    // Sorted: Grail collects them in any order, and the subject is part of the key.
    const kind = str(record.kind);
    const named = unique(list(record.accounts));
    // One logon is in sshd's own line by name and in the audit line by id: the name, where there is one.
    const accounts = kind === "ssh_login" && named.some((name) => !name.startsWith("uid ")) ? named.filter((name) => !name.startsWith("uid ")) : named;
    const container = record.container === true || record.container === "true";
    return [draft(kind, {
      notes: [...(container ? ["container"] : []), ...((kind === "ssh_login" || kind === "root_login") && num(record.fails) >= GUESSED_AFTER ? ["guessed"] : [])],
      subject: accounts.length > 0 && kind !== "auth_injection" ? accounts.slice(0, 3).join(", ") : ips[0] ?? "-",
      group: str(record.group) || "-",
      source: str(record.source),
      hosts: list(record.host),
      ips,
      external: ips.length > 0 ? ips.some((ip) => !isInternalIp(ip)) : null,
      count: num(record.count),
      first: str(record.first),
      last: str(record.last),
      sample: str(record.sample),
    })];
  });
  return fold(drafts, (item) => [item.kind, item.group, item.subject, item.notes.includes("container") ? "container" : ""].join("|")).map((item) => {
    const container = item.notes.includes("container");
    let severity = container ? "low" : item.severity;
    const notes = [...item.notes];
    if (item.kind === "ssh_fail") severity = item.external === true || item.count >= 100 ? "high" : item.count < 5 ? "low" : "medium";
    const success = notes.includes("guessed");
    if (item.kind === "ssh_login") {
      // git over SSH is a logon as "git" that can run nothing but git.
      if (success) severity = "high";
      else if (item.subject === "git") {
        severity = "low";
        notes.push("git_ssh");
      }
    }
    if (item.kind === "auth_injection" && VULNERABILITY_SCANNERS.test(item.sample)) {
      severity = "medium";
      notes.push("vuln_scanner");
    }
    // One scanner rotates its source address every day: the host and group, not the address, identify it.
    const subject = item.kind === "auth_injection" && item.ips.length > 1 ? item.ips[0] + " (" + String(item.ips.length) + " IP)" : item.subject;
    return { ...item, subject, severity, notes, success, key: [item.kind, item.group, item.kind === "auth_injection" ? item.hosts.join(",") : item.subject, container ? "container" : "linux"].join("|") };
  });
};

/** Windows Update's own events: installed (19), started (43), downloading (44). */
const UPDATE_EVENTS = ["19", "43", "44"];
const UPDATE_PROVIDER = "Microsoft-Windows-WindowsUpdateClient";
/** A pattern seen before is reported when its rate per hour is this many times the comparison span's, and at least PATTERN_SURGE_MIN lines. */
const PATTERN_SURGE = 5;
const PATTERN_SURGE_MIN = 20;

/** One host of a pattern: "web-1=821", for Windows with the 10-minute steps it was logged in ("win-1=3=2996380,2996381"; "*": too many). */
type PatternHost = { host: string; count: number; steps: number[] | "many" | null };
const patternHost = (value: string): PatternHost => {
  const match = /^(.*?)=(\d+)(?:=([\d,]*|\*))?$/.exec(value);
  if (!match) return { host: value, count: 0, steps: null };
  return { host: match[1], count: num(match[2]), steps: match[3] === "*" ? "many" : match[3] ? match[3].split(",").map(Number) : null };
};

/** Whether everything happened within about an hour after one of the host's update events (10-minute steps), not before it. Records without steps: same window is all they say. */
const nearUpdate = (steps: PatternHost["steps"], updates: PatternHost["steps"] | undefined) => {
  if (updates === undefined) return false;
  if (steps === null || updates === null || updates === "many") return steps !== "many";
  return steps !== "many" && steps.every((step) => updates.some((update) => step >= update && step <= update + 6));
};

/** Events that keep their own row on a host that just started logging: policy, account and firewall changes. */
const NOTABLE_EVENTS = ["4719", "4725", "4726", "4738", "4946", "4947", "4948", "4950"];

/**
 * Patterns new_patterns.dql found: new in the window, or five times their usual rate. A Windows change
 * around a Windows update on the same host is split off and lowered - on tenant D's patch day 30
 * hosts added firewall rules in the minute of the update, and two hosts that installed none stood out.
 * A Windows host without a line in the comparison span was switched on or added: everything it logs is
 * "new" (my-env: one lab server's boot made 59 of 60 patterns), so it is one finding, not one per event.
 */
const patternDrafts = (records: SecRecord[], hours: number, baseHours: number): Draft[] => {
  const isUpdate = (record: SecRecord) => str(record.prog) === "Windows System Log" && UPDATE_EVENTS.includes(str(record.t)) && (!str(record.provider) || str(record.provider) === UPDATE_PROVIDER);
  const updates = new Map<string, PatternHost["steps"]>();
  for (const item of records.filter(isUpdate).flatMap((record) => list(record.hosts).map(patternHost))) {
    const known = updates.get(item.host);
    updates.set(item.host, Array.isArray(known) && Array.isArray(item.steps) ? [...known, ...item.steps] : item.steps);
  }
  const started = new Map<string, { group: string; events: [string, number][]; first: string; last: string }>();
  const patterns = records.flatMap((record) => {
    const prog = str(record.prog);
    const template = str(record.t);
    const windows = prog.startsWith("Windows");
    if (isUpdate(record) || num(record.knownLines) > 0 || !template) return [];
    const now = num(record.now);
    const before = num(record.before);
    const isNew = before === 0;
    const surged = (count: number) => count >= PATTERN_SURGE_MIN && count / Math.max(1, hours) >= (PATTERN_SURGE * before) / Math.max(1, baseHours);
    if (now === 0 || (!isNew && !surged(now))) return [];
    const group = str(record.group) || "-";
    const provider = str(record.provider);
    const all = list(record.hosts).map(patternHost);
    const startedHosts = windows && !NOTABLE_EVENTS.includes(template) ? list(record.newHosts) : [];
    const hosts = all.filter((item) => !startedHosts.includes(item.host));
    for (const item of all) {
      if (!startedHosts.includes(item.host)) continue;
      const key = group + "|" + item.host;
      const steps = Array.isArray(item.steps) && all.length > 1 ? item.steps : null;
      const first = steps ? new Date(Math.min(...steps) * 600000).toISOString() : str(record.first);
      const last = steps ? new Date((Math.max(...steps) + 1) * 600000 - 1).toISOString() : str(record.last);
      const entry = started.get(key) ?? { group, events: [], first, last };
      started.set(key, { group, events: [...entry.events, [template, item.count]], first: minIso(entry.first, first), last: maxIso(entry.last, last) });
    }
    const rest = hosts.length === all.length ? now : hosts.reduce((sum, item) => sum + item.count, 0);
    if (rest === 0 || (!isNew && !surged(rest))) return [];
    const subject = windows ? template : prog + ": " + template;
    const part = (items: PatternHost[], update: boolean): Draft => draft("new_pattern", {
      subject, group, provider, source: windows ? prog : "Linux auth (secure, auth.log, messages)",
      hosts: unique(items.map((item) => item.host)),
      count: items.length === hosts.length ? rest : items.reduce((sum, item) => sum + item.count, 0),
      before, first: str(record.first), last: str(record.last), sample: str(record.sample),
      severity: windows && !update ? "medium" : "low",
      notes: [isNew ? "pattern_new" : "pattern_surged", ...(update ? ["with_update"] : [])],
      key: ["new_pattern", group, prog, provider ? template + "@" + provider : template, update ? "update" : ""].join("|"),
    });
    if (!windows) return [part(hosts, false)];
    const withUpdate = hosts.filter((item) => nearUpdate(item.steps, updates.get(item.host)));
    const alone = hosts.filter((item) => !withUpdate.includes(item));
    return [...(alone.length > 0 ? [part(alone, false)] : []), ...(withUpdate.length > 0 ? [part(withUpdate, true)] : [])];
  });
  const hosts = Array.from(started.entries()).map(([key, entry]) => {
    const events = [...entry.events].sort((a, b) => b[1] - a[1]);
    return draft("new_host", {
      subject: key.slice(entry.group.length + 1), group: entry.group, source: "Windows Security·System Log", hosts: [key.slice(entry.group.length + 1)],
      count: events.reduce((sum, [, count]) => sum + count, 0), first: entry.first, last: entry.last,
      sample: "Event ID: " + events.slice(0, 12).map(([id, count]) => id + " x" + String(count)).join(", ") + (events.length > 12 ? " +" + String(events.length - 12) : ""),
      key: "new_host|" + key,
    });
  });
  return [...hosts, ...patterns];
};

/** The program a System log event id belongs to: the same id of another program is another event. */
const SYSTEM_EVENT_PROVIDERS: Record<string, string> = {
  "16": "Microsoft-Windows-WindowsUpdateClient", "20": "Microsoft-Windows-WindowsUpdateClient", "1796": "Microsoft-Windows-TPM-WMI", "7036": "Service Control Manager", "7040": "Service Control Manager",
  "10016": "Microsoft-Windows-DistributedCOM", "16385": "Microsoft-Windows-Security-SPP",
};

/** Names of the Windows events a new pattern is most likely to be, for its subject. */
const WINDOWS_EVENT_NAMES: Record<SecLanguage, Record<string, string>> = {
  Korean: {
    "16": "Windows Update 관련", "20": "Windows Update 설치 실패", "1796": "보안 부팅 인증서 업데이트", "4656": "개체 핸들 요청", "4670": "개체 권한 변경", "4673": "권한 있는 서비스 호출",
    "4688": "프로세스 생성", "4719": "감사 정책 변경", "4725": "계정 비활성화", "4726": "계정 삭제", "4738": "계정 변경", "4798": "사용자의 그룹 조회", "4799": "보안 그룹 구성원 조회",
    "4946": "방화벽 규칙 추가", "4947": "방화벽 규칙 변경", "4948": "방화벽 규칙 삭제", "4950": "방화벽 설정 변경", "5379": "자격 증명 읽기",
    "5447": "WFP 필터 변경", "5449": "WFP 공급자 컨텍스트 변경", "7036": "서비스 상태 변경", "7040": "서비스 시작 유형 변경", "10016": "DCOM 권한 오류", "16385": "소프트웨어 보호 작업 예약",
  },
  English: {
    "16": "Windows Update", "20": "Windows Update failed to install", "1796": "Secure Boot certificate update", "4656": "Handle to an object requested", "4670": "Object permissions changed", "4673": "Privileged service called",
    "4688": "Process created", "4719": "Audit policy changed", "4725": "Account disabled", "4726": "Account deleted", "4738": "Account changed", "4798": "User's groups enumerated", "4799": "Security group members enumerated",
    "4946": "Firewall rule added", "4947": "Firewall rule modified", "4948": "Firewall rule deleted", "4950": "Firewall setting changed", "5379": "Credentials read",
    "5447": "WFP filter changed", "5449": "WFP provider context changed", "7036": "Service state changed", "7040": "Service start type changed", "10016": "DCOM permission error", "16385": "Software protection task scheduled",
  },
};

const RISK_ORDER: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };

/** Davis's assessment of a vulnerability row (appsec.dql), as Dynatrace's Vulnerabilities app words it. */
const ASSESSMENT_TAGS: [string, string][] = [["exploit", "Exploit available"], ["inUse", "Vulnerable function in use"], ["public", "Public network"], ["data", "Data assets reachable"], ["unused", "Vulnerable function not in use"]];
const flag = (record: SecRecord, name: string): boolean => str(record[name]) === "1" || record[name] === true;

/**
 * A vulnerability's level, 0 high to 2 low: its Davis level (critical high, high medium, the rest low),
 * one up with a public exploit, or with the vulnerable function in use where it is exposed or reaches
 * data; one down when no process uses the function and no exploit is known. Davis's level already
 * weighs exposure, but not whether the code runs: a day on tenant E had 86 critical vulnerabilities, 12
 * of them in functions no process calls, and 4 high ones public, reaching data and in use. Data reachable alone
 * raises nothing - 154 of 161 vulnerabilities on the dev tenant.
 */
const vulnerabilityLevel = (record: SecRecord): { level: number; base: number } => {
  const risk = str(record.risk);
  const base = risk === "CRITICAL" ? 0 : risk === "HIGH" ? 1 : 2;
  const urgent = flag(record, "exploit") || (flag(record, "inUse") && (flag(record, "public") || flag(record, "data")));
  const lowered = flag(record, "unused") && !flag(record, "exploit");
  return { level: Math.max(0, Math.min(2, base - (urgent ? 1 : 0) + (lowered ? 1 : 0))), base };
};
const LEVELS: SecSeverity[] = ["high", "medium", "low"];

/**
 * Vulnerabilities fold into one finding per library and host group: the developer's action is one
 * upgrade, and the dev tenant had 155 vulnerabilities in a week, mostly a few libraries
 * (jackson-databind alone a dozen). The level follows the worst vulnerability (vulnerabilityLevel);
 * the finding says when Davis's assessment moved it from its risk. Attacks stay one finding each, high.
 */
const appsecDrafts = (records: SecRecord[]): Draft[] => {
  const attacks: Draft[] = [];
  const libraries = new Map<string, { records: SecRecord[]; group: string; component: string; kind: string }>();
  for (const record of records) {
    const group = str(record.group) || "-";
    const type = str(record.type);
    if (type === "posture") continue;
    if (type !== "vulnerability" && type !== "kubernetes") {
      const kind = type === "attack" ? "appsec_attack" : "external_finding";
      attacks.push(draft(kind, {
        subject: str(record.title) || str(record.id) || "-", group, hosts: list(record.hosts), source: kind === "appsec_attack" ? "Dynatrace Application Security" : str(record.product) || "외부 제품",
        count: num(record.count), first: str(record.first), last: str(record.last), statuses: list(record.risk),
        key: [kind, str(record.id), group].join("|"),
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
    const sorted = items.slice().sort((a, b) => vulnerabilityLevel(a).level - vulnerabilityLevel(b).level || (RISK_ORDER[str(a.risk)] ?? 4) - (RISK_ORDER[str(b.risk)] ?? 4) || num(b.count) - num(a.count));
    const level = vulnerabilityLevel(sorted[0]).level;
    const base = Math.min(...items.map((item) => vulnerabilityLevel(item).base));
    const risks = Array.from(new Set(sorted.map((item) => str(item.risk)))).sort((a, b) => (RISK_ORDER[a] ?? 4) - (RISK_ORDER[b] ?? 4));
    const tags = (item: SecRecord): string[] => ASSESSMENT_TAGS.filter(([name]) => flag(item, name)).map(([, label]) => label);
    const tagCounts = ASSESSMENT_TAGS.map(([name, label]) => [label, items.filter((item) => flag(item, name)).length] as const).filter(([, n]) => n > 0).map(([label, n]) => label + " " + String(n));
    const notes = level < base ? ["vuln_raised"] : level > base ? ["vuln_lowered"] : [];
    if (kind === "appsec_vulnerability" && !items.some((item) => flag(item, "assessed"))) notes.push("vuln_unassessed");
    return draft(kind, {
      severity: LEVELS[level],
      notes,
      subject: component,
      group,
      hosts: unique(items.flatMap((item) => list(item.hosts))),
      source: "Dynatrace Application Security",
      count: items.length,
      statuses: [...risks.map((risk) => risk + " " + String(sorted.filter((item) => str(item.risk) === risk).length)), ...tagCounts, ...sorted.slice(0, 5).map((item) => str(item.cve) || str(item.id))].filter(Boolean),
      first: items.reduce((value, item) => minIso(value, str(item.first)), ""),
      last: items.reduce((value, item) => maxIso(value, str(item.last)), ""),
      sample: sorted.slice(0, 5).map((item) => "[" + str(item.risk) + "] " + str(item.title) + (str(item.cve) ? " (" + str(item.cve) + ")" : "") + (tags(item).length > 0 ? " - " + tags(item).join(", ") : "")).join("\n"),
      key: [kind, component, group].join("|"),
    });
  });
  return [...attacks, ...vulnerabilities];
};

/** A library judged above or below its risk (vulnerabilityLevel): the action says why, for the briefing. */
const VULN_RAISED_ACTION: Record<SecLanguage, string> = {
  Korean: "공개된 공격 코드가 있거나, 취약 함수가 실제로 쓰이면서 노출·데이터 접근이 있습니다. 위험도와 상관없이 이 라이브러리부터 Vulnerabilities 앱의 수정 버전으로 올리세요.",
  English: "A public exploit is known, or the vulnerable function is in use where it is exposed or reaches data. Whatever its risk, upgrade this library first, to the fixed version in Vulnerabilities.",
};
const VULN_LOWERED_ACTION: Record<SecLanguage, string> = {
  Korean: "어느 프로세스도 취약 함수를 쓰지 않고 공개된 공격 코드도 없습니다. 급하지 않으니 다음 정기 업그레이드 때 Vulnerabilities 앱의 수정 버전으로 올리세요.",
  English: "No process uses the vulnerable function and no public exploit is known. Not urgent: upgrade to the fixed version in Vulnerabilities at the next regular upgrade.",
};

/** Probes and injections: the kind's action is about 2xx answers; these replace it when there were none that mattered. */
const NOT_SERVED_ACTION: Record<SecLanguage, string> = {
  Korean: "내용은 나가지 않았습니다. 같은 출발지가 반복되거나 다른 사이트로 번지면 WAF·보안 그룹에서 출발지 차단을 검토하세요. 리다이렉트라면 그 대상(로그인 페이지 등)이 맞는지만 확인하세요.",
  English: "Nothing went out. If the source keeps at it or moves on to other sites, consider blocking it at the WAF or security group; for redirects, check only that the target (a login page) is the expected one.",
};
const DEFAULT_PAGE_ACTION: Record<SecLanguage, string> = {
  Korean: "2xx는 기본 페이지였습니다. 기본 페이지 판정이 맞는지(응답 크기가 실제 파일과 다른지)만 확인하고, 반복되면 출발지 차단을 검토하세요.",
  English: "The 2xx answers were the default page. Check only that the default-page reading holds (the size differs from the real file); block the source if it repeats.",
};

const NOTES: Record<SecLanguage, Record<string, string>> = {
  Korean: {
    db_attack: "같은 출발지가 같은 로그에서 공격 문자열이나 공격 도구도 보냈습니다. SQL 인젝션이 DB까지 닿은 것으로 보입니다.",
    db_repeated: "공격 문자열은 보이지 않지만(요청 본문과 가려진 값은 로그에 없음) 한 출발지가 10번 이상 쿼리를 깨뜨렸습니다.",
    db_single: "공격 문자열은 보이지 않았습니다. 따옴표가 든 정상 입력일 수도 있지만, 그 페이지는 SQL 인젝션에 취약합니다.",
    guessed: "같은 IP에서 로그온이 5번 이상 실패했고, 실패가 시작된 뒤 로그온에 성공했습니다. 암호가 뚫렸을 수 있습니다.",
    git_ssh: "git 계정은 보통 git 명령만 실행할 수 있어 개발자의 push·pull일 가능성이 큽니다.",
    shared_source: "내부 IP입니다. 여러 사용자가 함께 쓰는 서버(원격 데스크톱, VDI, 웹 로그인 서버)이면 각자의 입력 실수가 모인 것일 수 있습니다.",
    xff_chain: "X-Forwarded-For에 IP가 3개 이상인 요청이 있습니다. 프록시를 여러 대 거치면 정상이지만, 앞의 값은 보낸 쪽이 위조할 수 있습니다. 이 IP를 차단하기 전에 목록의 오른쪽 값(CDN이나 로드밸런서가 붙인 값)을 확인하세요.",
    internal: "내부 IP입니다. git 클라이언트의 인증 협상이나 내부 도구일 가능성이 큽니다.",
    refused: "모두 4xx/5xx로 거부되었습니다.",
    redirected: "2xx 없이 리다이렉트(3xx)나 거부(4xx/5xx)로만 응답했습니다. 요청한 경로의 내용은 나가지 않았습니다.",
    answered: "2xx로 응답한 요청이 있습니다. 실제로 무엇이 내려갔는지 확인하세요.",
    default_page: "2xx 응답이 모두 이 사이트가 없는 경로에 돌려주는 크기와 같습니다(서로 다른 경로에 같은 크기). SPA 기본 페이지나 WAF 페이지로 보이며, 파일이 실제로 나간 것은 아닐 가능성이 큽니다.",
    none_served: "이 IP의 요청 가운데 2xx로 성공한 것은 없습니다.",
    mostly_served: "같은 IP에서 2xx로 성공한 요청이 거부보다 많습니다. 정상 사용자나 연동 프로그램의 일부 요청만 거부되었거나, 여러 사용자가 함께 쓰는 주소일 수 있습니다.",
    container: "호스트가 아니라 컨테이너 안에서 일어난 변경입니다(감사 로그의 hostname이 호스트와 다름). 이미지 빌드나 CI 러너가 계정을 만드는 것이면 서버의 계정은 바뀌지 않습니다.",
    usual: "이전 기간에도 비슷하게 있었습니다(평소 패턴).",
    survey: "zgrab·masscan은 인터넷 전체를 훑는 스캐너라 공개 서버라면 늘 보입니다. 요청 경로가 알려진 취약점(Exchange, VPN 등)을 노린 것인지 보세요.",
    vuln_scanner: "Nessus·Qualys 같은 취약점 스캐너가 자기 이름을 남긴 점검 문자열입니다. 회사가 맡긴 점검이면 정상이고, 아니면 외부 점검 서비스가 이 서버를 훑고 있다는 뜻입니다.",
    pattern_new: "비교 기간에는 한 번도 없던 형태입니다.",
    pattern_surged: "비교 기간의 시간당 평균보다 5배 이상 많습니다.",
    with_update: "이 호스트들에서 Windows Update 이벤트(19/43/44) 뒤 약 1시간 안에만 나왔습니다. 업데이트가 함께 바꾼 것일 가능성이 큽니다.",
    vuln_raised: "위험도보다 한 단계 높게 봅니다. 공개된 공격 코드(Exploit available)가 있거나, 취약 함수가 실제로 쓰이면서(Vulnerable function in use) 외부에 노출되었거나 데이터 자산에 닿습니다. 이 라이브러리부터 올리세요.",
    vuln_lowered: "위험도보다 한 단계 낮게 봅니다. 어느 프로세스도 취약 함수를 쓰지 않고(Vulnerable function not in use) 공개된 공격 코드도 없습니다. 업그레이드는 필요하지만 급하지 않으며, 코드가 바뀌면 다시 판단됩니다.",
    vuln_unassessed: "Davis 평가(노출, 공격 코드, 함수 사용)를 찾지 못해 CVSS 위험도로만 판단했습니다.",
  },
  English: {
    db_attack: "The same source also sent attack strings or used an attack tool in this log: the SQL injection seems to have reached the database.",
    db_repeated: "No attack string shows (request bodies and masked values are not in the log), but one source broke queries ten times or more.",
    db_single: "No attack string was seen. It may be ordinary input with a quote in it, but the page is open to SQL injection.",
    guessed: "The same IP failed to log on five times or more, and a logon succeeded after the failures began: the password may have been guessed.",
    git_ssh: "The git account usually runs git commands only: most likely developers' pushes and pulls.",
    shared_source: "An internal IP: on a server many users share (remote desktop, VDI, a web logon server) it may be their own typing errors added up.",
    xff_chain: "Some requests carried three or more addresses in X-Forwarded-For. Several proxies in a row do that too, but the values on the left can be made up by the caller: check those on the right (added by the CDN or load balancer) before blocking this IP.",
    internal: "An internal IP - most likely git clients negotiating credentials or an internal tool.",
    refused: "All refused with 4xx/5xx.",
    redirected: "Answered only with redirects (3xx) or refusals (4xx/5xx), no 2xx: nothing of the requested paths went out.",
    answered: "Some requests were answered with 2xx - check what went out.",
    default_page: "Every 2xx answer had the size this site gives any unknown path (one size for different paths): a SPA or WAF page, most likely not the file itself.",
    none_served: "Not one request of this IP was answered with 2xx.",
    mostly_served: "The same IP had more requests answered with 2xx than refused: a user or an integration with only some requests refused, or an address many users share.",
    container: "The change was made inside a container, not on the host (the audit line's hostname is not the host's). When an image build or a CI runner creates accounts, the server's own accounts stay as they are.",
    usual: "Seen at a similar level in the window before (usual).",
    survey: "zgrab and masscan survey the whole internet; every public server sees them. Look at whether the paths target known vulnerabilities (Exchange, VPN).",
    vuln_scanner: "A vulnerability scanner such as Nessus or Qualys signed the probe: fine if the company ordered the scan; otherwise an outside scanning service is going over this server.",
    pattern_new: "Not once in the comparison span.",
    pattern_surged: "Five times or more its hourly rate in the comparison span.",
    with_update: "On these hosts it came only within about an hour after a Windows Update event (19/43/44): most likely the update's change.",
    vuln_raised: "Judged one level above its risk: a public exploit is known, or the vulnerable function is in use where it is exposed or reaches data assets. Upgrade this library first.",
    vuln_lowered: "Judged one level below its risk: no process uses the vulnerable function and no public exploit is known. The upgrade is still due, not urgent; Davis judges again when the code changes.",
    vuln_unassessed: "No Davis assessment (exposure, exploit, function in use) was found: judged by the CVSS level alone.",
  },
};

/** The findings of one window, most severe and largest first. A query that failed is null and listed in `failed`. */
/** Security Posture Management's failed rules, from the Application Security query's summary row; null without it. */
export function postureSummary(appsec: SecRecord[] | null): { rules: number; clusters: string[]; last: string } | null {
  const row = (appsec ?? []).find((record) => str(record.type) === "posture");
  return row ? { rules: num(row.count), clusters: list(row.hosts), last: str(row.last) } : null;
}

export function buildSecurityFindings(input: SecInput, language: SecLanguage): { findings: SecFinding[]; failed: string[] } {
  const failed = (Object.keys(input) as (keyof SecInput)[]).filter((name) => input[name] === null);
  const drafts = [
    ...webDrafts(input.web ?? [], input.hours ?? 1),
    ...windowsDrafts(input.windows ?? [], input.hours ?? 1, input.prevHours ?? input.hours ?? 1),
    ...linuxDrafts(input.linux ?? []),
    ...appsecDrafts(input.appsec ?? []),
    ...patternDrafts(input.patterns ?? [], input.hours ?? 1, input.baseHours ?? 72),
  ].map((item) => (SEC_KINDS[item.kind] ? item : { ...item, subject: `${item.kind}: ${item.subject}`, kind: "other_signal", category: SEC_KINDS.other_signal.category, key: `other_signal|${item.key || item.kind}` }));
  const findings = drafts.map((item): SecFinding => {
    const text = SEC_KINDS[item.kind][language];
    const { notes, ...rest } = item;
    if (item.kind === "new_pattern" && /^\d+$/.test(item.subject)) {
      // A System log id is named only for the program it belongs to; the program itself is always shown.
      const named = item.source !== "Windows System Log" || SYSTEM_EVENT_PROVIDERS[item.subject] === item.provider;
      rest.subject = [item.subject, item.provider.replace(/^Microsoft-Windows-/, ""), named ? WINDOWS_EVENT_NAMES[language][item.subject] ?? "" : ""].filter(Boolean).join(" ");
    }
    // The part on hosts that installed updates: its own subject, so the two rows of one event read apart.
    if (notes.includes("with_update")) rest.subject += language === "Korean" ? " (업데이트와 함께)" : " (with update)";
    const tried = rest.accountCount === null ? "" : language === "Korean" ? `시도한 계정 ${String(rest.accountCount)}개${rest.accounts.length > 0 ? `(${rest.accounts.slice(0, 5).join(", ")}${rest.accountCount > 5 ? " 등" : ""})` : ""}.` : `${String(rest.accountCount)} accounts tried${rest.accounts.length > 0 ? ` (${rest.accounts.slice(0, 5).join(", ")}${rest.accountCount > 5 ? ", ..." : ""})` : ""}.`;
    const why = [text.why, tried, ...notes.map((note) => NOTES[language][note])]
      .filter(Boolean).join(" ");
    const served = notes.includes("refused") || notes.includes("redirected") ? NOT_SERVED_ACTION[language] : notes.includes("default_page") ? DEFAULT_PAGE_ACTION[language] : null;
    // The briefing shows the action, not the why: a library moved by Davis's assessment says so there.
    const vulnerability = notes.includes("vuln_raised") ? VULN_RAISED_ACTION[language] : notes.includes("vuln_lowered") ? VULN_LOWERED_ACTION[language] : null;
    return { ...rest, title: text.title, why, action: served ?? vulnerability ?? text.action };
  });
  findings.sort((a, b) => SEC_SEVERITY_ORDER[a.severity] - SEC_SEVERITY_ORDER[b.severity] || Number(b.success) - Number(a.success) || b.count - a.count || a.key.localeCompare(b.key));
  return { findings, failed };
}

// ---- The weekly report, shared by the workflow's notebook and email ----------------------------

/** One query's read data: `capped` when it stopped at the scan limit (Grail returns what it read so far). */
export type SecScan = { name: string; gb: number; capped: boolean };
export type SecReportWindow = { from: string; to: string; label: string; webSampling: number; scanLimitGB?: number; scans?: SecScan[]; /** The queries whose result filled its row limit. */ rowCapped?: string[] };

const REPORT_TEXT = {
  Korean: {
    title: "[Ops Navigator] 주간 보안 브리핑 ",
    environment: "환경", window: "기간", sampling: "웹 로그 샘플링", createdAt: "작성", read: "읽은 양",
    readValue: (total: number, limit: number) => "약 " + total.toFixed(1) + " GB (쿼리당 상한 " + String(limit) + " GB)",
    capped: "읽기 상한에 걸려 일부만 읽은 쿼리 (신호가 빠졌을 수 있음)",
    rowCapped: "결과가 줄 수 한도에 닿아 건수가 적은 신호가 빠졌을 수 있는 쿼리 (웹 접근 로그는 접근 거부가 먼저 빠지고 공격 신호는 남음)",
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
    success: "성공 흔적",
  },
  English: {
    title: "[Ops Navigator] Weekly Security Briefing ",
    environment: "Environment", window: "Window", sampling: "Web log sampling", createdAt: "Created", read: "Data read",
    readValue: (total: number, limit: number) => "about " + total.toFixed(1) + " GB (limit " + String(limit) + " GB per query)",
    capped: "Queries stopped at the scan limit (signals may be missing)",
    rowCapped: "Queries whose result filled its row limit, so signals with few events may be missing (web access logs drop denials first and keep attacks)",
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
    success: "got through",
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
    ...(window.scans && window.scans.length > 0 && window.scanLimitGB ? [[t.read, t.readValue(window.scans.reduce((sum, scan) => sum + scan.gb, 0), window.scanLimitGB)]] : []),
    [t.createdAt, new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 16).replace("T", " ") + " KST"],
  ]);
  const byCategory = SEC_CATEGORIES.map((category) => {
    const items = findings.filter((finding) => finding.category === category);
    return [SEC_CATEGORY_TITLES[language][category], String(items.filter((item) => item.severity === "high").length), String(items.filter((item) => item.severity === "medium").length), String(items.length)];
  }).filter((row) => row[3] !== "0");
  const summary = t.summary + "\n\n" + (findings.length === 0 ? t.none : "**" + t.counts(count("high"), count("medium"), count("low")) + "**\n\n" + mdTable(["", t.headers.high, t.headers.medium, t.headers.total], byCategory))
    + (failed.length > 0 ? "\n\n⚠️ " + t.failed + ": " + failed.join(", ") : "")
    + ((window.scans ?? []).some((scan) => scan.capped) ? "\n\n⚠️ " + t.capped + ": " + (window.scans ?? []).filter((scan) => scan.capped).map((scan) => scan.name).join(", ") : "")
    + ((window.rowCapped ?? []).length > 0 ? "\n\n⚠️ " + t.rowCapped + ": " + (window.rowCapped ?? []).join(", ") : "");
  const agendaItems = findings.filter((finding) => finding.severity !== "low" && !finding.usual).slice(0, 10);
  const agenda = t.agenda + "\n\n" + (agendaItems.length === 0 ? t.agendaNone : agendaItems.map((finding, index) =>
    String(index + 1) + ". **" + t.severity[finding.severity] + " · " + finding.title + (finding.success ? " [" + t.success + "]" : "") + "** - " + finding.subject + " (" + (groupOf(finding) || "-") + ", " + fmt(finding.count) + ")  \n   " + t.action + ": " + finding.action).join("\n"));
  const groups = t.byGroup + "\n\n" + mdTable([t.headers.group, t.headers.high, t.headers.medium, t.headers.low, t.headers.total], groupCounts(findings, groupOf).map((entry) => [entry.group, String(entry.high), String(entry.medium), String(entry.low), String(entry.total)]));
  const row = (finding: SecFinding) => [t.severity[finding.severity], finding.title + (finding.success ? " [" + t.success + "]" : ""), finding.subject, groupOf(finding) || "-", finding.hosts.length > 2 ? t.hosts(finding.hosts.length) : shortList(finding.hosts), fmt(finding.count), finding.before === null ? "-" : fmt(finding.before), kst(finding.last)];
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

/** The hosts query's records by display name, and by hostname where that differs (logs name hosts by it). */
export function hostIndex(records: SecRecord[]): SecHostIndex {
  const index: SecHostIndex = new Map();
  for (const record of records) {
    const name = str(record.name);
    if (!name) continue;
    const entry = { group: str(record.group), tags: list(record.tags) };
    index.set(name, entry);
    const hostname = str(record.hostname);
    // A display name wins over another host's hostname: set the hostname only where no host has that name.
    if (hostname && hostname !== name && !index.has(hostname)) index.set(hostname, entry);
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
  for (const host of new Set(index.values())) { // a renamed host is in the index twice
    for (const key of new Set(host.tags.filter((tag) => tagKey(tag) !== tag).map(tagKey))) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Array.from(counts.entries()).map(([key, hosts]) => ({ key, hosts })).sort((a, b) => b.hosts - a.hosts || a.key.localeCompare(b.key));
}

/** The fallback that means "the host's host group" (any other fallback is a tag key). */
export const OWNER_HOST_GROUP = "@hostgroup";

/**
 * The owner group of a finding: its host group when `groupBy` is empty, else the values of tag
 * `groupBy` on its hosts. A host with neither takes `fallback`: a tag key, or OWNER_HOST_GROUP when
 * grouping by a tag (tenant D: 21 hosts without a host group carry [AWS]Service with the groups' names).
 * "-" when no host has any of them.
 */
export function ownerOf(finding: SecFinding, groupBy: string, index: SecHostIndex, fallback = ""): string {
  if (!groupBy && finding.group && finding.group !== "-") return finding.group;
  const valuesOf = (host: string, key: string): string[] => {
    const entry = index.get(host);
    if (!entry) return [];
    if (key === "" || key === OWNER_HOST_GROUP) return entry.group ? [entry.group] : [];
    return entry.tags.filter((tag) => tagKey(tag) === key).map(tagValue).filter(Boolean);
  };
  const values = unique(finding.hosts.flatMap((host) => {
    const own = valuesOf(host, groupBy);
    return own.length > 0 || !fallback || fallback === groupBy ? own : valuesOf(host, fallback);
  }));
  return values.length === 0 ? "-" : values.join(", ");
}
