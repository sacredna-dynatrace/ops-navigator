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
/**
 * v2: against the environment's own usual, not only fixed limits - the v1 briefing on diw85600 listed 81
 * new problems without saying 79 of them were two alerts that fire every day. Now: the call on top
 * (act now / watch / normal) with what is not as usual, where signals meet on one host or service, and
 * what is as usual but worth knowing; problems grouped by title as new, spiking, usual or chronic; ERROR
 * log kinds against the 7 days before (tenant A's batch scheduler errors at 22x their usual were one
 * row of a table in v1); services, CPU, RUM and Davis events against the same weekday last week or the
 * 7-day average. Three new queries: problem_history, log_baseline, log_error_baseline.
 */
/**
 * v3: the Users section says what users went through, not one row per app. Real users only; the error
 * rate leaves out requests to other domains (65% of the errors on tenant B were ad and analytics beacons
 * cut off as the page moved on); satisfied / tolerating / frustrated shares and the worst error hour;
 * Core Web Vitals p75 by app and page from sampled page views (the metrics' percentiles are bucketed);
 * the segments - device, browser, OS, country - far worse than their app; error kinds new or tripled
 * against the same weekday last week. Three new queries: rum_segments, rum_vitals, rum_errors.
 */
export const MB_TEMPLATE_VERSION = 3;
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
  problems: ["problems", "problem_history"],
  services: ["services", "log_levels", "log_errors", "log_baseline", "log_error_baseline"],
  infrastructure: ["host_cpu", "process_events", "davis_events", "deployments"],
  users: ["rum", "rum_segments", "rum_vitals", "rum_errors"],
  changes: ["services", "bizevents"],
};

const QUERY_TITLES: Record<MbQueryName, Record<MbLanguage, string>> = {
  problems: { Korean: "Problem (중복 제외, 기간과 겹친 것)", English: "Problems (no duplicates, overlapping the day)" },
  problem_history: { Korean: "Problem 유형별 어제·지난 7일 건수", English: "Problems by title, yesterday and the 7 days before" },
  services: { Korean: "서비스 요청·실패율·응답 시간 (지난주 같은 요일 포함)", English: "Service requests, failure rate, response time (with the same weekday last week)" },
  log_levels: { Korean: "로그 수준 분포 (샘플링)", English: "Log levels (sampled)" },
  log_errors: { Korean: "ERROR 로그 유형 (샘플링, 숫자는 #)", English: "ERROR log kinds (sampled, digits as #)" },
  log_baseline: { Korean: "지난 7일 로그 수준 (더 성긴 샘플링)", English: "Log levels over the 7 days before (sparser sample)" },
  log_error_baseline: { Korean: "지난 7일 ERROR 로그 유형 (더 성긴 샘플링)", English: "ERROR log kinds over the 7 days before (sparser sample)" },
  host_cpu: { Korean: "호스트 CPU (시간 평균의 평균·최대)", English: "Host CPU (mean and peak of hourly averages)" },
  process_events: { Korean: "프로세스 재시작·크래시", English: "Process restarts and crashes" },
  davis_events: { Korean: "Davis 이벤트 분포", English: "Davis events by type" },
  deployments: { Korean: "배포 이벤트", English: "Deployment events" },
  rum: { Korean: "RUM 애플리케이션 (실사용자, 지난주 같은 요일 포함)", English: "RUM applications (real users, with the same weekday last week)" },
  rum_segments: { Korean: "RUM 기기·브라우저·OS·국가별 오류와 불만 비율", English: "RUM errors and frustration by device, browser, OS, country" },
  rum_vitals: { Korean: "Core Web Vitals p75 (페이지뷰 표본, 앱·페이지별)", English: "Core Web Vitals p75 (sampled page views, by app and page)" },
  rum_errors: { Korean: "RUM 오류 유형 (표본, 지난주 같은 요일 포함)", English: "RUM error kinds (sampled, with the same weekday last week)" },
  bizevents: { Korean: "비즈니스 이벤트 (지난주 같은 요일 대비)", English: "Business events (against the same weekday last week)" },
};

// ---- The report, shared by rank_findings, publish_notebook and compose_email ---------------------
// Plain JavaScript in a String.raw: no backticks and no dollar-brace inside, so the workflow runtime
// gets it as written. buildBriefing is pure - scripts/morning-check.mjs runs it on saved results.

const REPORT_CORE = String.raw`
const NL = "\n";
const THRESHOLDS = { cpuCaution: 30, cpuCritical: 70, errorRatio: 0.1, errorRatioMapping: 50, restart: 10, longOpenDays: 7, changePercent: 50, failureRate: 1 };
// The smallest volumes a rate or a change is judged on - a service with 4 requests failing 2 is no finding.
const CHANGE_MIN = 1000;
const CHANGE_MIN_EVENTS = 100;
const FAIL_MIN = 100;
// Against the environment's own usual, not only fixed limits: "usual" spans the same weekday last week
// and the 7-day average, so a weekly rhythm is not a change (diw85600 had 81 problems against 79 a
// week before and 62.9 on average - usual). A kind seen on 5 of the 7 days is chronic.
const RULES = { above: 1.5, aboveMin: 10, spike: 3, spikeMin: 100, newMin: 100, chronicDays: 5, failUp: 2, slower: 1.5, slowerMs: 50, cpuJump: 20, rumErrorUp: 2, rumErrorUpMin: 0.2, rumUsersDrop: 30, rumUsersMin: 1000, rumFrustratedUp: 5, rumFrustratedHigh: 20, rumPeak: 3, rumPageSlower: 1.5, rumPageSlowerMs: 1000, rumVitalWorse: 1.25, segmentShare: 5, segmentErrors: 2, segmentFrustrated: 10, eventsUp: 2, eventsMin: 10 };

const TEXT = {
  Korean: {
    name: "[모닝 브리핑] ",
    environment: "환경", day: "기준일", window: "분석 기간", createdAt: "생성 시각", sampling: "로그 샘플링", baseline: "비교 기준",
    baselineValue: "지난주 같은 요일, 그리고 기준일 직전 7일의 평균",
    samplingValue: (n, b) => (n === 1 ? "어제 전체" : "어제 1/" + n) + ", 지난 7일 1/" + b + " (로그 건수는 추정치)",
    verdictTitle: "## 오늘의 판단", verdicts: { critical: "🔴 위험", warning: "🟡 주의", ok: "🟢 정상" },
    verdictLine: (c, w) => c > 0 ? "바로 확인할 항목이 " + fmt(c) + "건, 평소와 다른 항목이 " + fmt(w) + "건 있습니다." : w > 0 ? "평소와 다른 항목이 " + fmt(w) + "건 있습니다." : "평소와 다른 점이 없습니다.",
    differentTitle: "### 평소와 다른 점", usualTitle: "### 평소대로인 것", convergeTitle: "### 신호가 모인 곳",
    convergeNote: "같은 호스트나 서비스에 서로 다른 신호가 두 가지 이상 겹친 곳입니다. 한 원인일 가능성이 있어 먼저 볼 만합니다.",
    kinds: { problem: "Problem", process: "프로세스 재시작·크래시", log: "ERROR 로그 급증·신규", cpu: "CPU", service: "서비스 회귀" },
    kpiTitle: "## 한눈에 보기", kpiHeaders: ["항목", "어제", "지난주 같은 요일", "지난 7일 평균", "판단"],
    usual: { above: "평소보다 많음", below: "평소보다 적음", usual: "평소 수준", unknown: "-" },
    summaryTitle: "## 핵심 조치",
    summaryFallback: "AI 요약을 받지 못해 우선순위가 높은 항목을 그대로 보여 줍니다.",
    summaryNone: "평소와 다르거나 기준을 넘은 항목이 없습니다.",
    noData: "수집 없음", failed: "데이터를 가져오지 못했습니다 (쿼리 실패).", noBaseline: "지난 7일 기준을 가져오지 못해 비교하지 않았습니다.",
    more: (n) => "외 " + fmt(n) + "건", queries: "이 섹션의 쿼리",
    footer: "모든 시각은 KST(UTC+9)입니다. 쿼리는 기준일의 절대 시각으로 고정되어 있어 다시 실행해도 같은 숫자가 나옵니다.",
    mailFooter: "쿼리와 원본 데이터는 함께 만든 노트북에 있습니다.", mailFooterNoNotebook: "쿼리를 다시 실행하려면 workflow의 전달 방식에 노트북을 추가하세요.",
    notebook: "노트북", notebookLink: "노트북에서 보기",
    kpi: { problems: "새 Problem", openAtEnd: "24:00에 열린 Problem", requests: "서비스 요청", errorRatio: "ERROR 로그 비율", hosts: "CPU 주의 이상 호스트", restarts: "크래시·재시작 10회 이상", rumErrors: "RUM 오류율 (자사)", rumUsers: "RUM 사용자", rumFrustrated: "RUM 불만 비율", rumLcp: "LCP p75 (가장 큰 앱)" },
    sections: { problems: "## 1. Problem", services: "## 2. 서비스와 로그", infrastructure: "## 3. 인프라", users: "## 4. 사용자 (RUM)", changes: "## 5. 특이 변동" },
    sub: { kinds: "### 유형별 (제목의 호스트 이름 등은 *로 묶음)", check: "### 확인할 Problem", services: "### 서비스", worse: "#### 나빠진 서비스 (지난주 같은 요일 대비)", failing: "#### 실패율 상위", logs: "### 로그", logKinds: "#### ERROR 로그 유형", hosts: "### 호스트 CPU", processes: "### 프로세스 재시작·크래시", events: "### Davis 이벤트", deployments: "### 배포", serviceChanges: "### 서비스 요청량 변화", bizevents: "### 비즈니스 이벤트" },
    problemTotals: (n, lw, avg) => "어제 새로 열린 Problem은 " + fmt(n) + "건으로, 지난주 같은 요일 " + fmt(lw) + "건, 지난 7일 평균 " + fmt(avg) + "건과 비교해 ",
    usualWord: { above: "평소보다 많습니다.", below: "평소보다 적습니다.", usual: "평소 수준입니다." },
    groupsLine: (n, chronic, share) => "제목 기준으로 " + fmt(n) + "개 유형입니다." + (chronic > 0 ? " 그중 지난 7일 내내 나온 만성 알림 " + fmt(chronic) + "개가 어제 Problem의 " + fmt(share) + "%를 차지합니다." : ""),
    newTypes: (list) => "어제 처음 나온 유형: " + list + ".",
    openAtEnd: (n) => "24:00에 열려 있던 Problem은 " + fmt(n) + "건입니다.",
    longOpen: (n, days) => " 그중 " + days + "일 이상 열려 있는 것이 " + fmt(n) + "건입니다(심각도 높음).",
    kindLabels: { new: "새 유형", spike: "급증", chronic: "만성", usual: "평소", rare: "드묾", unknown: "-" },
    groupHeaders: ["제목", "분류", "어제", "지난 7일 평균/일", "지난주 같은 요일", "대상 (일부)", "간격 (중앙값)"],
    problemHeaders: ["Problem", "제목", "유형", "시작 (KST)", "지속", "24:00 상태", "근본 원인", "영향 사용자"],
    noCheck: "만성 알림을 빼면 따로 확인할 Problem이 없습니다.",
    open: "열림", closed: "닫힘",
    servicesLine: (n, sum, prev, c) => "요청이 있던 서비스는 " + fmt(n) + "개, 요청은 " + fmt(sum) + "건입니다" + (prev > 0 ? " (지난주 같은 요일 " + fmt(prev) + "건, " + signed(c) + "%)." : "."),
    worseLine: (f, s) => "지난주 같은 요일보다 실패율이 " + RULES.failUp + "%p 이상 오른 서비스 " + fmt(f) + "개, 응답이 " + RULES.slower + "배 이상 느려진 서비스 " + fmt(s) + "개입니다(요청 " + FAIL_MIN + "건 이상).",
    worseHeaders: ["서비스", "요청", "실패율 % (지난주 → 어제)", "평균 응답 ms (지난주 → 어제)", "무엇이"],
    worseKinds: { fail: "실패율 상승", slow: "느려짐", both: "실패율 상승·느려짐" },
    failingLine: (n, chronic) => "실패율 " + THRESHOLDS.failureRate + "% 이상인 서비스는 " + fmt(n) + "개" + (chronic > 0 ? "이며, 그중 " + fmt(chronic) + "개는 지난주에도 비슷하게 실패하던 만성입니다." : "입니다."),
    failingHeaders: ["서비스", "요청", "실패율 (%)", "지난주 실패율 (%)", "평균 응답 (ms)"],
    logsLine: (total, error, warn, ratio) => "로그는 " + fmt(total) + "건이며 ERROR " + fmt(error) + "건(" + ratio + "%), WARN " + fmt(warn) + "건입니다.",
    weekRatio: (r) => "지난 7일 평균 ERROR 비율은 " + r + "%입니다.",
    ratioUp: (k) => "ERROR 비율이 평소의 " + k + "배입니다.",
    ratioUsual: "ERROR 비율이 기준 " + THRESHOLDS.errorRatio + "%를 넘지만 평소 수준입니다.",
    mapping: "로그 대부분이 ERROR로 표시됩니다. 실제 오류보다 로그 수준 설정(수집 단계의 레벨 매핑)을 먼저 확인하세요.",
    logKindsLine: (n, a, b, c) => "어제 ERROR 로그 상위 " + fmt(n) + "개 유형 중 새로 나타난 것 " + fmt(a) + "개, 평소의 " + RULES.spike + "배 이상 급증한 것 " + fmt(b) + "개, 거의 매일 나오는 것 " + fmt(c) + "개입니다.",
    logKindsNote: "메시지의 숫자는 #으로 바꿨습니다. 새 유형은 지난 7일 표본(더 성긴 샘플링)에 없던 것이라 드물게 있던 오류일 수도 있습니다. 원인은 코드·설정·인증서·외부 연동 어느 쪽일 수도 있습니다.",
    logHeaders: ["출처", "메시지 (앞부분)", "어제", "지난 7일 평균/일", "분류", "호스트"],
    hostsLine: (n, a, b, c) => "호스트 " + fmt(n) + "대 중 평균 CPU " + THRESHOLDS.cpuCritical + "% 초과(위험) " + fmt(a) + "대, " + THRESHOLDS.cpuCaution + "~" + THRESHOLDS.cpuCritical + "%(주의) " + fmt(b) + "대, " + THRESHOLDS.cpuCaution + "% 미만(정상) " + fmt(c) + "대입니다.",
    jumpLine: (n) => " 지난 7일 평균보다 " + RULES.cpuJump + "%p 이상 오른 호스트는 " + fmt(n) + "대입니다.",
    noHosts: "호스트 CPU 지표가 없습니다. 호스트 단위 모니터링을 하지 않는 환경일 수 있습니다.",
    hostHeaders: ["호스트", "어제 평균 (%)", "최대 (시간 평균, %)", "지난 7일 평균 (%)", "판정"],
    bands: { critical: "위험", caution: "주의", normal: "정상" }, jumped: (d) => " · 평소보다 +" + fmt(d) + "%p",
    processLine: (crash, fresh, chronic) => "크래시 " + fmt(crash) + "건, 새로 잦아진 재시작(" + THRESHOLDS.restart + "회 이상) " + fmt(fresh) + "개, 매일 반복되는 재시작 " + fmt(chronic) + "개입니다.",
    noProcessEvents: "프로세스 재시작·크래시 이벤트가 없습니다.",
    processHeaders: ["유형", "프로세스", "호스트", "어제", "지난 7일", "판정"],
    crash: "크래시", restart: "재시작", investigate: "즉시 조사", fresh: "새로 잦아짐", chronicRestart: "만성 (매일 반복)",
    eventsLine: (n, up) => "Davis 이벤트는 " + fmt(n) + "건(Problem 갱신 제외)입니다." + (up > 0 ? " 평소보다 " + RULES.eventsUp + "배 이상 늘었거나 새로 나온 유형이 " + fmt(up) + "개입니다." : " 유형별로 평소와 비슷합니다."),
    eventHeaders: ["이벤트 유형", "어제", "지난 7일 평균/일", "변화"],
    noDeployments: "배포 이벤트가 없습니다.",
    deployNote: (n) => "어제 배포가 " + fmt(n) + "건 있었습니다. 나빠진 서비스가 있다면 배포 시각과 맞춰 보세요.",
    deploymentHeaders: ["시각 (KST)", "유형", "이름", "대상"],
    rum: {
      scope: "실사용자만 셉니다(합성 모니터링 제외). 오류율은 자사 도메인 요청 오류와 스크립트 예외를 자사 요청 수로 나눈 값이고, 광고·분석 스크립트 같은 외부 도메인 요청의 오류는 따로 셉니다.",
      apps: "### 애플리케이션",
      appsLine: (n, users, prevUsers, sessions) => "RUM 애플리케이션 " + fmt(n) + "개, 사용자 약 " + fmt(users) + "명" + (prevUsers > 0 ? "(지난주 같은 요일 " + fmt(prevUsers) + "명)" : "") + ", 세션 약 " + fmt(sessions) + "개입니다.",
      appHeaders: ["애플리케이션", "사용자 (지난주 → 어제)", "오류율 % (지난주 → 어제)", "외부 도메인 오류", "만족 / 허용 / 불만 %", "불만 % (지난주 → 어제)", "오류율 최고 시각 (KST)"],
      experienceNote: "만족·허용·불만은 Dynatrace가 사용자 행동마다 속도와 오류로 매기는 체감 등급입니다.",
      hour: (h, r) => String(h).padStart(2, "0") + ":00 (" + r + "%)",
      even: "고름",
      vitals: "### 체감 성능 (Core Web Vitals p75)",
      vitalsNote: (s) => "페이지뷰 표본(1/" + fmt(s) + ")의 75번째 백분위입니다. 기준: LCP 2.5초 이하 좋음·4초 초과 나쁨, INP 200ms·500ms, CLS 0.1·0.25.",
      vitalHeaders: ["애플리케이션", "LCP ms (지난주 → 어제)", "INP ms (지난주 → 어제)", "CLS (지난주 → 어제)", "판정", "페이지뷰 (추정)"],
      noVitals: "페이지뷰 표본이 없어 Web Vitals를 계산하지 않았습니다.",
      pages: "#### 느린 페이지 (LCP 나쁨이거나 지난주보다 느려진 곳)",
      pageHeaders: ["페이지", "애플리케이션", "페이지뷰 (추정)", "LCP ms (지난주 → 어제)", "INP ms", "CLS"],
      noPages: "LCP가 나쁘거나 느려진 페이지(표본 20개 이상)는 없습니다.",
      grades: { good: "좋음", fair: "개선 필요", poor: "나쁨", none: "-" },
      segments: "### 문제가 몰린 곳 (기기·브라우저·OS·국가)",
      segmentsNote: "앱 평균보다 오류율이 2배 이상이거나 불만 비율이 10%p 이상 높은 구간입니다(앱 트래픽의 5% 이상인 구간만).",
      segmentHeaders: ["애플리케이션", "구분", "값", "트래픽 비중 %", "오류율 % (앱 평균)", "불만 % (앱 평균)"],
      noSegments: "앱 평균과 크게 다른 구간은 없습니다.",
      dims: { device: "기기", browser: "브라우저", os: "OS", country: "국가" },
      errors: "### 오류 유형 (자사 도메인 요청과 스크립트 예외)",
      errorsLine: (n, fresh, spike) => "어제 자사 오류 상위 " + fmt(n) + "개 유형 중 새 유형 " + fmt(fresh) + "개, 지난주 같은 요일보다 3배 이상 늘어난 유형 " + fmt(spike) + "개입니다. 건수는 표본에서 추정한 값입니다.",
      thirdLine: (count, share, abort, top) => "외부 도메인 요청 오류는 " + fmt(count) + "건으로 전체 오류의 " + fmt(share) + "%이고, 표본 기준 " + fmt(abort) + "%가 abort(페이지 이동 등으로 요청이 끊김)입니다. 주로 " + top + " - 외부 스크립트의 요청이므로 자사 오류율에서 뺐습니다.",
      errorHeaders: ["애플리케이션", "종류", "메시지 / URL (숫자는 #)", "어제 (추정)", "지난주 같은 요일", "분류", "페이지 수", "예시 페이지"],
      types: { request: "요청", exception: "예외", csp: "CSP" },
      noErrors: "자사 오류 기록이 없습니다.",
    },
    changesLine: (n) => "지난주 같은 요일보다 요청이 " + THRESHOLDS.changePercent + "% 이상 바뀐 서비스(지난주 " + fmt(CHANGE_MIN) + "건 이상)는 " + fmt(n) + "개입니다.",
    newServices: (n) => " 지난주에는 요청이 없다가 어제 " + fmt(CHANGE_MIN) + "건 이상 받은 서비스는 " + fmt(n) + "개입니다.",
    changeHeaders: ["서비스", "지난주 같은 요일", "어제", "변화 (%)"],
    bizHeaders: ["공급자", "유형", "지난주 같은 요일", "어제", "변화 (%)"],
    bizLine: (n, sum, prev) => "비즈니스 이벤트 유형 " + fmt(n) + "개, 어제 " + fmt(sum) + "건(지난주 같은 요일 " + fmt(prev) + "건)입니다.",
    bizChanged: (n) => " 지난주보다 " + THRESHOLDS.changePercent + "% 이상 바뀐 유형(지난주 " + fmt(CHANGE_MIN_EVENTS) + "건 이상)은 " + fmt(n) + "개입니다.",
    duration: (m) => m >= 1440 ? Math.floor(m / 1440) + "일 " + Math.floor((m % 1440) / 60) + "시간" : m >= 60 ? Math.floor(m / 60) + "시간 " + (m % 60) + "분" : m + "분",
    gap: (m) => m === null ? "-" : m >= 60 ? round1(m / 60) + "시간" : m + "분",
    f: {
      crash: (p, h, n) => "[인프라] 프로세스 " + p + "(" + h + ")에서 크래시 " + fmt(n) + "건 - 즉시 조사",
      longOpen: (id, title, d) => "[Problem] " + id + " '" + title + "'가 " + d + "째 열려 있음",
      openAtEnd: (n, ids) => "[Problem] 24:00에 열려 있던 Problem " + fmt(n) + "건: " + ids,
      converge: (label, kinds) => "[연관] " + label + "에 " + kinds + " 신호가 겹침 - 한 원인일 수 있음",
      problemsAbove: (n, lw, avg, top) => "[Problem] 새 Problem " + fmt(n) + "건, 평소(지난주 " + fmt(lw) + "건, 7일 평균 " + fmt(avg) + "건)보다 많음" + (top ? " - 가장 많이 늘어난 유형 '" + top + "'" : ""),
      newProblem: (title, n, who) => "[Problem] 처음 나온 유형 '" + title + "' " + fmt(n) + "건" + (who ? " (" + who + ")" : ""),
      spikeProblem: (title, n, avg) => "[Problem] '" + title + "' 어제 " + fmt(n) + "건, 평소 하루 " + fmt(avg) + "건",
      restart: (p, h, n, prev) => "[인프라] 프로세스 " + p + "(" + h + ") 재시작 " + fmt(n) + "회, 지난 7일 " + fmt(prev) + "회 - 새로 잦아짐",
      cpu: (n, list) => "[인프라] 평균 CPU " + THRESHOLDS.cpuCritical + "% 초과 호스트 " + fmt(n) + "대: " + list,
      cpuJump: (h, a, w) => "[인프라] " + h + " CPU 평균 " + fmt(a) + "%, 지난 7일 평균 " + fmt(w) + "%",
      ratioUp: (r, w) => "[로그] ERROR 비율 " + r + "%, 지난 7일 평균 " + w + "%",
      logNew: (s, m, n) => "[로그] 새 ERROR 유형 " + s + ": '" + m + "' " + fmt(n) + "건",
      logSpike: (s, m, n, avg) => "[로그] ERROR 급증 " + s + ": '" + m + "' 어제 " + fmt(n) + "건, 평소 하루 " + fmt(avg) + "건",
      failUp: (s, a, b, n) => "[서비스] " + s + " 실패율 " + a + "% -> " + b + "% (요청 " + fmt(n) + "건)",
      slower: (s, a, b) => "[서비스] " + s + " 평균 응답 " + fmt(a) + " -> " + fmt(b) + " ms",
      rumUsers: (a, x, y, c) => "[사용자] " + a + " 사용자 " + fmt(x) + " -> " + fmt(y) + "명 (" + signed(c) + "%)",
      rumErrors: (a, x, y) => "[사용자] " + a + " 자사 오류율 " + x + "% -> " + y + "%",
      rumFrustrated: (a, x, y) => "[사용자] " + a + " 불만 비율 " + x + "% -> " + y + "%",
      rumFrustratedUsual: (a, x, y) => "[사용자] " + a + " 불만 비율 " + y + "% - 지난주 같은 요일도 " + x + "%로 평소대로 높음 (체감 성능 개선 후보)",
      rumVital: (a, name, x, y) => "[사용자] " + a + " " + name + " p75 " + x + " -> " + y,
      rumVitalUsual: (a, list) => "[사용자] " + a + " " + list + " - 지난주에도 '나쁨' 구간",
      rumPage: (a, p, x, y) => "[사용자] " + a + " " + p + " 페이지 LCP p75 " + fmt(x) + " -> " + fmt(y) + " ms",
      rumPeak: (a, h, r, d) => "[사용자] " + a + " " + String(h).padStart(2, "0") + "시 오류율 " + r + "% (하루 평균 " + d + "%)",
      rumErrorNew: (a, m, n) => "[사용자] " + a + " 새 오류: " + m + " - 어제 약 " + fmt(n) + "건",
      rumErrorSpike: (a, m, p, n) => "[사용자] " + a + " 오류 급증: " + m + " - 약 " + fmt(p) + " -> " + fmt(n) + "건",
      eventsUp: (type, n, avg) => "[이벤트] " + type + " 어제 " + fmt(n) + "건, 평소 하루 " + fmt(avg) + "건",
      volume: (s, a, b, c) => "[서비스] " + s + " 요청 " + fmt(a) + " -> " + fmt(b) + "건 (" + signed(c) + "%)",
      biz: (tp, a, b, c) => "[비즈니스] " + tp + " " + fmt(a) + " -> " + fmt(b) + "건 (" + signed(c) + "%)",
      noise: (share, list) => "[알림] 어제 Problem의 " + fmt(share) + "%가 매일 반복되는 만성 알림(" + list + ") - 알림 기준이나 대상 점검 후보",
      mapping: (r) => "[로그] 로그의 " + r + "%가 ERROR로 표시됨 - 지난 7일도 같음, 로그 수준 설정 점검 후보",
      ratioUsual: (r, w) => "[로그] ERROR 비율 " + r + "%는 기준 " + THRESHOLDS.errorRatio + "%를 넘지만 지난 7일 평균 " + w + "%와 비슷함",
      chronicFail: (n, list) => "[서비스] 지난주에도 실패율이 비슷하게 높던 서비스 " + fmt(n) + "개: " + list,
      chronicRestart: (p, n) => "[인프라] " + p + " 재시작 " + fmt(n) + "회 - 지난 7일에도 매일 반복",
      chronicLogs: (n) => "[로그] ERROR 상위 유형 중 " + fmt(n) + "개는 거의 매일 나오는 오류",
      deploy: (n) => "[배포] 어제 배포 " + fmt(n) + "건 - 나빠진 서비스가 있으면 시각을 맞춰 볼 것",
    },
  },
  English: {
    name: "[Morning Briefing] ",
    environment: "Environment", day: "Day", window: "Window", createdAt: "Created", sampling: "Log sampling", baseline: "Compared with",
    baselineValue: "the same weekday last week, and the average of the 7 days before",
    samplingValue: (n, b) => (n === 1 ? "all of yesterday" : "yesterday 1/" + n) + ", the 7 days before 1/" + b + " (log counts are estimates)",
    verdictTitle: "## Today's call", verdicts: { critical: "🔴 Act now", warning: "🟡 Watch", ok: "🟢 Normal" },
    verdictLine: (c, w) => c > 0 ? fmt(c) + " items to act on now, " + fmt(w) + " that differ from usual." : w > 0 ? fmt(w) + " items differ from usual." : "Nothing differs from usual.",
    differentTitle: "### Not as usual", usualTitle: "### As usual", convergeTitle: "### Where signals meet",
    convergeNote: "Hosts or services with two or more different signals - possibly one cause, worth a look first.",
    kinds: { problem: "problem", process: "process restarts/crashes", log: "ERROR log spike/new", cpu: "CPU", service: "service regression" },
    kpiTitle: "## At a glance", kpiHeaders: ["Item", "Yesterday", "Same weekday last week", "7-day average", "Call"],
    usual: { above: "above usual", below: "below usual", usual: "usual", unknown: "-" },
    summaryTitle: "## Key actions",
    summaryFallback: "The AI summary did not come back, so the top-ranked items are shown as they are.",
    summaryNone: "Nothing differs from usual or crosses a threshold.",
    noData: "No data", failed: "Could not get the data (the query failed).", noBaseline: "The 7-day baseline did not come back, so nothing is compared.",
    more: (n) => fmt(n) + " more", queries: "Queries of this section",
    footer: "All times are KST (UTC+9). The queries are fixed to the day's absolute times, so a rerun gives the same numbers.",
    mailFooter: "The queries and raw data are in the notebook made with this run.", mailFooterNoNotebook: "Add the notebook to the workflow's delivery to rerun the queries.",
    notebook: "Notebook", notebookLink: "Open in the notebook",
    kpi: { problems: "New problems", openAtEnd: "Problems open at 24:00", requests: "Service requests", errorRatio: "ERROR log share", hosts: "Hosts at CPU caution+", restarts: "Crashes, 10+ restarts", rumErrors: "RUM error rate (own)", rumUsers: "RUM users", rumFrustrated: "RUM frustrated share", rumLcp: "LCP p75 (largest app)" },
    sections: { problems: "## 1. Problems", services: "## 2. Services and logs", infrastructure: "## 3. Infrastructure", users: "## 4. Users (RUM)", changes: "## 5. Notable changes" },
    sub: { kinds: "### By title (host names etc. folded into *)", check: "### Problems to check", services: "### Services", worse: "#### Worse than the same weekday last week", failing: "#### Highest failure rates", logs: "### Logs", logKinds: "#### ERROR log kinds", hosts: "### Host CPU", processes: "### Process restarts and crashes", events: "### Davis events", deployments: "### Deployments", serviceChanges: "### Service volume changes", bizevents: "### Business events" },
    problemTotals: (n, lw, avg) => fmt(n) + " problems opened yesterday, against " + fmt(lw) + " the same weekday last week and " + fmt(avg) + " a day over the 7 days before - ",
    usualWord: { above: "above usual.", below: "below usual.", usual: "as usual." },
    groupsLine: (n, chronic, share) => fmt(n) + " titles." + (chronic > 0 ? " " + fmt(chronic) + " chronic alerts, seen on every day of the week, made " + fmt(share) + "% of yesterday's problems." : ""),
    newTypes: (list) => "New yesterday: " + list + ".",
    openAtEnd: (n) => fmt(n) + " were open at 24:00.",
    longOpen: (n, days) => " " + fmt(n) + " of them have been open " + days + " days or longer (high severity).",
    kindLabels: { new: "new", spike: "spike", chronic: "chronic", usual: "usual", rare: "rare", unknown: "-" },
    groupHeaders: ["Title", "Kind", "Yesterday", "7-day avg/day", "Same weekday last week", "Targets (some)", "Interval (median)"],
    problemHeaders: ["Problem", "Title", "Category", "Start (KST)", "Duration", "At 24:00", "Root cause", "Affected users"],
    noCheck: "Leaving the chronic alerts out, no problem needs a separate look.",
    open: "open", closed: "closed",
    servicesLine: (n, sum, prev, c) => fmt(n) + " services had requests, " + fmt(sum) + " in total" + (prev > 0 ? " (same weekday last week: " + fmt(prev) + ", " + signed(c) + "%)." : "."),
    worseLine: (f, s) => fmt(f) + " services failed " + RULES.failUp + "pp more than the same weekday last week, " + fmt(s) + " answered " + RULES.slower + "x slower or more (" + FAIL_MIN + "+ requests).",
    worseHeaders: ["Service", "Requests", "Failure % (last week -> yesterday)", "Avg response ms (last week -> yesterday)", "What"],
    worseKinds: { fail: "failing more", slow: "slower", both: "failing more, slower" },
    failingLine: (n, chronic) => fmt(n) + " services failed " + THRESHOLDS.failureRate + "% or more" + (chronic > 0 ? ", " + fmt(chronic) + " of them about as much a week before (chronic)." : "."),
    failingHeaders: ["Service", "Requests", "Failure rate (%)", "Last week (%)", "Avg response (ms)"],
    logsLine: (total, error, warn, ratio) => fmt(total) + " logs, " + fmt(error) + " ERROR (" + ratio + "%), " + fmt(warn) + " WARN.",
    weekRatio: (r) => "The 7 days before averaged " + r + "% ERROR.",
    ratioUp: (k) => "The ERROR share is " + k + "x the usual.",
    ratioUsual: "The ERROR share is over the " + THRESHOLDS.errorRatio + "% threshold but as usual.",
    mapping: "Most logs are marked ERROR. Check the log level mapping at ingest before treating them as errors.",
    logKindsLine: (n, a, b, c) => "Of yesterday's top " + fmt(n) + " ERROR kinds, " + fmt(a) + " are new, " + fmt(b) + " spiked " + RULES.spike + "x or more, " + fmt(c) + " show up nearly every day.",
    logKindsNote: "Digits are shown as #. A new kind was absent from the 7-day sample (sparser), so it may be a rare one. The cause may be code, configuration, certificates or a dependency.",
    logHeaders: ["Source", "Message (start)", "Yesterday", "7-day avg/day", "Kind", "Host"],
    hostsLine: (n, a, b, c) => "Of " + fmt(n) + " hosts, " + fmt(a) + " averaged over " + THRESHOLDS.cpuCritical + "% CPU (risk), " + fmt(b) + " " + THRESHOLDS.cpuCaution + "-" + THRESHOLDS.cpuCritical + "% (caution), " + fmt(c) + " under " + THRESHOLDS.cpuCaution + "%.",
    jumpLine: (n) => " " + fmt(n) + " rose " + RULES.cpuJump + "pp or more over their 7-day average.",
    noHosts: "No host CPU metrics - host-level monitoring may be off here.",
    hostHeaders: ["Host", "Avg yesterday (%)", "Peak (hourly avg, %)", "7-day avg (%)", "Rating"],
    bands: { critical: "risk", caution: "caution", normal: "normal" }, jumped: (d) => " · +" + fmt(d) + "pp over usual",
    processLine: (crash, fresh, chronic) => fmt(crash) + " crashes, " + fmt(fresh) + " processes newly restarting " + THRESHOLDS.restart + "+ times, " + fmt(chronic) + " restarting every day.",
    noProcessEvents: "No process restarts or crashes.",
    processHeaders: ["Type", "Process", "Host", "Yesterday", "7 days before", "Rating"],
    crash: "crash", restart: "restart", investigate: "investigate now", fresh: "newly frequent", chronicRestart: "chronic (daily)",
    eventsLine: (n, up) => fmt(n) + " Davis events (problem updates left out)." + (up > 0 ? " " + fmt(up) + " types rose " + RULES.eventsUp + "x or more, or are new." : " By type, as usual."),
    eventHeaders: ["Event type", "Yesterday", "7-day avg/day", "Change"],
    noDeployments: "No deployment events.",
    deployNote: (n) => fmt(n) + " deployments yesterday. Match their times against any service that got worse.",
    deploymentHeaders: ["Time (KST)", "Type", "Name", "Target"],
    rum: {
      scope: "Real users only (synthetic monitors left out). The error rate is own-domain request errors and script exceptions over own-domain requests; errors of requests to other domains - ad and analytics scripts - are counted apart.",
      apps: "### Applications",
      appsLine: (n, users, prevUsers, sessions) => fmt(n) + " RUM applications, about " + fmt(users) + " users" + (prevUsers > 0 ? " (" + fmt(prevUsers) + " the same weekday last week)" : "") + " and " + fmt(sessions) + " sessions.",
      appHeaders: ["Application", "Users (last week -> yesterday)", "Error % (last week -> yesterday)", "Other-domain errors", "Satisfied / tolerating / frustrated %", "Frustrated % (last week -> yesterday)", "Worst error hour (KST)"],
      experienceNote: "Satisfied, tolerating and frustrated are Dynatrace's grades of each user action by its speed and errors.",
      hour: (h, r) => String(h).padStart(2, "0") + ":00 (" + r + "%)",
      even: "even",
      vitals: "### Experienced performance (Core Web Vitals p75)",
      vitalsNote: (s) => "75th percentile of a 1/" + fmt(s) + " sample of page views. Good up to / poor over: LCP 2.5 s / 4 s, INP 200 / 500 ms, CLS 0.1 / 0.25.",
      vitalHeaders: ["Application", "LCP ms (last week -> yesterday)", "INP ms (last week -> yesterday)", "CLS (last week -> yesterday)", "Grade", "Page views (est.)"],
      noVitals: "No page views in the sample, so no Web Vitals.",
      pages: "#### Slow pages (poor LCP, or slower than last week)",
      pageHeaders: ["Page", "Application", "Page views (est.)", "LCP ms (last week -> yesterday)", "INP ms", "CLS"],
      noPages: "No page (20+ samples) with a poor or slower LCP.",
      grades: { good: "good", fair: "needs improvement", poor: "poor", none: "-" },
      segments: "### Where it concentrates (device, browser, OS, country)",
      segmentsNote: "Segments with twice the app's error rate or 10 points more frustrated (segments with 5%+ of the app's traffic).",
      segmentHeaders: ["Application", "By", "Value", "Traffic share %", "Error % (app)", "Frustrated % (app)"],
      noSegments: "No segment far from its app's average.",
      dims: { device: "device", browser: "browser", os: "OS", country: "country" },
      errors: "### Error kinds (own-domain requests and script exceptions)",
      errorsLine: (n, fresh, spike) => "Of yesterday's top " + fmt(n) + " own error kinds, " + fmt(fresh) + " are new and " + fmt(spike) + " tripled against the same weekday last week. Counts are estimated from the sample.",
      thirdLine: (count, share, abort, top) => "Errors of requests to other domains: " + fmt(count) + ", " + fmt(share) + "% of all errors; " + fmt(abort) + "% of the sampled ones are aborts (the request cut off, as by leaving the page). Mostly " + top + " - other parties' scripts, so they are kept out of the own error rate.",
      errorHeaders: ["Application", "Type", "Message / URL (digits as #)", "Yesterday (est.)", "Same weekday last week", "Kind", "Pages", "Example page"],
      types: { request: "request", exception: "exception", csp: "CSP" },
      noErrors: "No own errors recorded.",
    },
    changesLine: (n) => fmt(n) + " services changed their requests by " + THRESHOLDS.changePercent + "% or more against the same weekday last week (" + fmt(CHANGE_MIN) + "+ then).",
    newServices: (n) => " " + fmt(n) + " had no requests then and " + fmt(CHANGE_MIN) + "+ yesterday.",
    changeHeaders: ["Service", "Same weekday last week", "Yesterday", "Change (%)"],
    bizHeaders: ["Provider", "Type", "Same weekday last week", "Yesterday", "Change (%)"],
    bizLine: (n, sum, prev) => fmt(n) + " business event types, " + fmt(sum) + " yesterday (" + fmt(prev) + " the same weekday last week).",
    bizChanged: (n) => " " + fmt(n) + " types changed by " + THRESHOLDS.changePercent + "% or more (" + fmt(CHANGE_MIN_EVENTS) + "+ then).",
    duration: (m) => m >= 1440 ? Math.floor(m / 1440) + "d " + Math.floor((m % 1440) / 60) + "h" : m >= 60 ? Math.floor(m / 60) + "h " + (m % 60) + "m" : m + "m",
    gap: (m) => m === null ? "-" : m >= 60 ? round1(m / 60) + "h" : m + "m",
    f: {
      crash: (p, h, n) => "[Infrastructure] Process " + p + " (" + h + ") crashed " + fmt(n) + " times - investigate now",
      longOpen: (id, title, d) => "[Problem] " + id + " '" + title + "' open for " + d,
      openAtEnd: (n, ids) => "[Problem] " + fmt(n) + " problems open at 24:00: " + ids,
      converge: (label, kinds) => "[Related] " + label + " has " + kinds + " signals at once - possibly one cause",
      problemsAbove: (n, lw, avg, top) => "[Problem] " + fmt(n) + " new problems, above usual (" + fmt(lw) + " last week, " + fmt(avg) + " a day on average)" + (top ? " - rose most: '" + top + "'" : ""),
      newProblem: (title, n, who) => "[Problem] New title '" + title + "' " + fmt(n) + " times" + (who ? " (" + who + ")" : ""),
      spikeProblem: (title, n, avg) => "[Problem] '" + title + "' " + fmt(n) + " yesterday, " + fmt(avg) + " a day usually",
      restart: (p, h, n, prev) => "[Infrastructure] Process " + p + " (" + h + ") restarted " + fmt(n) + " times, " + fmt(prev) + " in the 7 days before - newly frequent",
      cpu: (n, list) => "[Infrastructure] " + fmt(n) + " hosts averaged over " + THRESHOLDS.cpuCritical + "% CPU: " + list,
      cpuJump: (h, a, w) => "[Infrastructure] " + h + " CPU averaged " + fmt(a) + "%, " + fmt(w) + "% over the 7 days before",
      ratioUp: (r, w) => "[Logs] ERROR share " + r + "%, " + w + "% over the 7 days before",
      logNew: (s, m, n) => "[Logs] New ERROR kind in " + s + ": '" + m + "' " + fmt(n) + " times",
      logSpike: (s, m, n, avg) => "[Logs] ERROR spike in " + s + ": '" + m + "' " + fmt(n) + " yesterday, " + fmt(avg) + " a day usually",
      failUp: (s, a, b, n) => "[Services] " + s + " failure rate " + a + "% -> " + b + "% (" + fmt(n) + " requests)",
      slower: (s, a, b) => "[Services] " + s + " average response " + fmt(a) + " -> " + fmt(b) + " ms",
      rumUsers: (a, x, y, c) => "[Users] " + a + " users " + fmt(x) + " -> " + fmt(y) + " (" + signed(c) + "%)",
      rumErrors: (a, x, y) => "[Users] " + a + " own error rate " + x + "% -> " + y + "%",
      rumFrustrated: (a, x, y) => "[Users] " + a + " frustrated share " + x + "% -> " + y + "%",
      rumFrustratedUsual: (a, x, y) => "[Users] " + a + " frustrated share " + y + "% - " + x + "% the same weekday last week, high as usual (a candidate for performance work)",
      rumVital: (a, name, x, y) => "[Users] " + a + " " + name + " p75 " + x + " -> " + y,
      rumVitalUsual: (a, list) => "[Users] " + a + " " + list + " - poor last week too",
      rumPage: (a, p, x, y) => "[Users] " + a + " page " + p + " LCP p75 " + fmt(x) + " -> " + fmt(y) + " ms",
      rumPeak: (a, h, r, d) => "[Users] " + a + " error rate " + r + "% at " + String(h).padStart(2, "0") + ":00 (" + d + "% over the day)",
      rumErrorNew: (a, m, n) => "[Users] " + a + " new error: " + m + " - about " + fmt(n) + " yesterday",
      rumErrorSpike: (a, m, p, n) => "[Users] " + a + " error spike: " + m + " - about " + fmt(p) + " -> " + fmt(n),
      eventsUp: (type, n, avg) => "[Events] " + type + " " + fmt(n) + " yesterday, " + fmt(avg) + " a day usually",
      volume: (s, a, b, c) => "[Services] " + s + " requests " + fmt(a) + " -> " + fmt(b) + " (" + signed(c) + "%)",
      biz: (tp, a, b, c) => "[Business] " + tp + " " + fmt(a) + " -> " + fmt(b) + " (" + signed(c) + "%)",
      noise: (share, list) => "[Alerts] " + fmt(share) + "% of yesterday's problems were chronic alerts repeating daily (" + list + ") - candidates for tuning",
      mapping: (r) => "[Logs] " + r + "% of logs are marked ERROR, as all week - check the log level mapping",
      ratioUsual: (r, w) => "[Logs] ERROR share " + r + "% is over the " + THRESHOLDS.errorRatio + "% threshold but close to the 7-day " + w + "%",
      chronicFail: (n, list) => "[Services] " + fmt(n) + " services failing about as much a week before: " + list,
      chronicRestart: (p, n) => "[Infrastructure] " + p + " restarted " + fmt(n) + " times - daily all week",
      chronicLogs: (n) => "[Logs] " + fmt(n) + " of the top ERROR kinds show up nearly every day",
      deploy: (n) => "[Deployments] " + fmt(n) + " yesterday - match their times against any service that got worse",
    },
  },
};

const num = (value) => { const n = Number(value); return Number.isFinite(n) ? n : 0; };
const fmt = (value) => { const n = Number(value); return Number.isFinite(n) ? n.toLocaleString("en-US", { maximumFractionDigits: 1 }) : "-"; };
const signed = (value) => (value > 0 ? "+" : "") + fmt(Math.round(value * 10) / 10);
const round1 = (value) => Math.round(value * 10) / 10;
const truthy = (value) => value === true || value === "true";
const kst = (iso) => { const ms = Date.parse(String(iso)); return Number.isFinite(ms) ? new Date(ms + 9 * 3600000).toISOString().slice(5, 16).replace("T", " ") : "-"; };
const cell = (value) => (value === null || value === undefined || value === "" ? "-" : String(value)).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
// A log message as code, so markdown in it shows as text; backticks inside become quotes.
const BACKTICK = String.fromCharCode(96);
const code = (value) => BACKTICK + String(value ?? "").replace(/\s+/g, " ").split(BACKTICK).join("'") + BACKTICK;
const table = (headers, rows) => rows.length === 0 ? "" : "| " + headers.join(" | ") + " |" + NL + "|" + headers.map(() => " --- |").join("") + NL + rows.map((row) => "| " + row.map(cell).join(" | ") + " |").join(NL);
const change = (now, before) => before > 0 ? (now - before) * 100 / before : null;
const short = (value, length) => { const text = String(value ?? ""); return text.length > length ? text.slice(0, length - 1) + "…" : text; };
const isNum = (value) => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
// A title with its host or entity names folded: "[Auto Adaptive] Host 'k8s-cp1' - cpu" and the same
// alert on another host are one kind (62 of diw85600's 81 problems were that one alert).
const titleKind = (title) => String(title || "-").replace(/'[^']*'/g, "'*'").replace(/"[^"]*"/g, "\"*\"");
// A kind of problem is its folded title on its target (root cause, else first affected entity): Davis'
// own titles are generic - tenant A's 15 "Response time degradation" were different services, not one
// alert repeating - while a custom alert on one host repeats under one key.
const problemKey = (title, entity) => titleKind(title) + (entity ? " · " + String(entity) : "");
const problemTarget = (row) => row.root_cause || (Array.isArray(row.affected_names) ? row.affected_names[0] : "") || "";
// Hosts named three ways - "k8s-cp1", "k8s-cp1.hadaruns.internal", a log's host.name - meet on the
// first label; services keep their name.
const entityKey = (name) => String(name || "").trim().toLowerCase().split(".")[0];
const median = (values) => { const sorted = values.slice().sort((a, b) => a - b); return sorted.length === 0 ? null : sorted[Math.floor(sorted.length / 2)]; };
/** Where a value sits against the usual - the same weekday last week and the 7-day average. */
const against = (value, lastWeek, average) => {
  const high = Math.max(lastWeek, average), low = Math.min(lastWeek, average);
  if (value > high * RULES.above && value - high >= RULES.aboveMin) return "above";
  if (value * RULES.above < low && low - value >= RULES.aboveMin) return "below";
  return "usual";
};

/**
 * The briefing for one day from the query records (byName: query name -> records, or null when the
 * query failed): the call and what is not as usual on top, the five sections, and the ranked
 * key-action candidates. Findings are "critical" (act now), "warning" (not as usual) or "note" (as
 * usual but worth knowing - chronic alerts, daily restarts); only the first two become candidates.
 */
function buildBriefing(byName, window, language, environmentUrl) {
  const t = TEXT[language] || TEXT.Korean;
  const rowsOf = (name) => Array.isArray(byName[name]) ? byName[name] : null;
  const findings = [];
  const add = (level, rank, text) => findings.push({ level, rank, text });
  const signals = new Map();
  const signal = (name, kind, note) => {
    const key = entityKey(name);
    if (!key || key === "-") return;
    const entry = signals.get(key) || { label: String(name).split(".")[0], kinds: new Set(), notes: [] };
    entry.kinds.add(kind);
    if (note && entry.notes.length < 4 && !entry.notes.includes(note)) entry.notes.push(note);
    signals.set(key, entry);
  };
  const kpi = [];
  const problemLink = (row) => environmentUrl && row.event_id ? "[" + row.display_id + "](" + environmentUrl + "/ui/apps/dynatrace.davis.problems/problem/" + encodeURIComponent(row.event_id) + ")" : String(row.display_id);
  const sampling = num(window.sampling) || 1;
  const base = num(window.baseSampling) || sampling * 10;

  // 1. Problems
  const problemParts = [];
  const problems = rowsOf("problems");
  const history = rowsOf("problem_history");
  if (!problems) problemParts.push(t.failed);
  else {
    const opened = problems.filter((row) => truthy(row.opened_in_window));
    const openAtEnd = problems.filter((row) => truthy(row.open_at_end));
    const longOpen = openAtEnd.filter((row) => num(row.duration_minutes) >= THRESHOLDS.longOpenDays * 1440);
    const past = new Map();
    for (const row of history || []) {
      const key = problemKey(row.title, row.entity);
      const entry = past.get(key) || { previous: 0, lastWeek: 0, days: 0 };
      entry.previous += num(row.previous);
      entry.lastWeek += num(row.last_week);
      entry.days = Math.max(entry.days, num(row.previous_days));
      past.set(key, entry);
    }
    const groups = new Map();
    for (const row of opened) {
      const key = problemKey(row.title, problemTarget(row));
      const group = groups.get(key) || { title: key, rows: [], names: new Set() };
      group.rows.push(row);
      for (const name of Array.isArray(row.affected_names) ? row.affected_names : []) group.names.add(name);
      groups.set(key, group);
    }
    const ORDER = { new: 0, spike: 1, usual: 2, unknown: 2, chronic: 3 };
    const kinds = [...groups.values()].map((group) => {
      const before = past.get(group.title);
      const count = group.rows.length;
      const average = before ? before.previous / 7 : 0;
      const kind = !history ? "unknown" : !before || before.previous === 0 ? "new"
        : count >= RULES.spike * Math.max(average, 1) && count - average >= 3 ? "spike"
        : before.days >= RULES.chronicDays ? "chronic" : "usual";
      const starts = group.rows.map((row) => Date.parse(row.start)).filter(Number.isFinite).sort((a, b) => a - b);
      const gaps = starts.slice(1).map((value, index) => Math.round((value - starts[index]) / 60000));
      return { ...group, count, average, lastWeek: before ? before.lastWeek : 0, kind, gap: median(gaps) };
    }).sort((a, b) => (ORDER[a.kind] - ORDER[b.kind]) || (b.count - a.count));

    if (history) {
      const lastWeekTotal = [...past.values()].reduce((sum, entry) => sum + entry.lastWeek, 0);
      const average = round1([...past.values()].reduce((sum, entry) => sum + entry.previous, 0) / 7);
      const where = against(opened.length, lastWeekTotal, average);
      const chronic = kinds.filter((group) => group.kind === "chronic");
      const chronicCount = chronic.reduce((sum, group) => sum + group.count, 0);
      const share = opened.length > 0 ? Math.round(chronicCount * 100 / opened.length) : 0;
      const lines = [t.problemTotals(opened.length, lastWeekTotal, average) + t.usualWord[where], t.groupsLine(kinds.length, chronic.length, share)];
      const fresh = kinds.filter((group) => group.kind === "new");
      if (fresh.length > 0) lines.push(t.newTypes(fresh.slice(0, 5).map((group) => "'" + short(group.title, 60) + "' " + fmt(group.count)).join(", ")));
      lines.push(t.openAtEnd(openAtEnd.length) + (longOpen.length > 0 ? t.longOpen(longOpen.length, THRESHOLDS.longOpenDays) : ""));
      problemParts.push(lines.join(" "));
      kpi.push([t.kpi.problems, fmt(opened.length), fmt(lastWeekTotal), fmt(average), t.usual[where]]);
      if (where === "above") {
        const top = kinds.slice().sort((a, b) => (b.count - b.average) - (a.count - a.average))[0];
        add("warning", 4, t.f.problemsAbove(opened.length, lastWeekTotal, average, top ? short(top.title, 60) : ""));
      }
      for (const group of fresh.slice(0, 3)) add("warning", 5, t.f.newProblem(short(group.title, 60), group.count, [...group.names].slice(0, 2).join(", ")));
      for (const group of kinds.filter((item) => item.kind === "spike").slice(0, 3)) add("warning", 5, t.f.spikeProblem(short(group.title, 60), group.count, round1(group.average)));
      if (chronic.length > 0 && share >= 50) add("note", 20, t.f.noise(share, chronic.slice(0, 2).map((group) => "'" + short(group.title, 50) + "' " + fmt(group.count)).join(", ")));
    } else {
      problemParts.push(t.noBaseline + " " + t.openAtEnd(openAtEnd.length));
      kpi.push([t.kpi.problems, fmt(opened.length), "-", "-", t.usual.unknown]);
    }
    kpi.push([t.kpi.openAtEnd, fmt(openAtEnd.length), "-", "-", openAtEnd.length > 0 ? t.open : "-"]);
    if (kinds.length > 0) problemParts.push(t.sub.kinds + NL + NL + table(t.groupHeaders, kinds.slice(0, 15).map((group) => [short(group.title, 70), t.kindLabels[group.kind], fmt(group.count), history ? fmt(round1(group.average)) : "-", history ? fmt(group.lastWeek) : "-", short([...group.names].slice(0, 3).join(", "), 70), t.gap(group.gap)])) + (kinds.length > 15 ? NL + NL + t.more(kinds.length - 15) : ""));

    // The ones to look at: open at midnight, or of a new or spiking title - not the chronic ones.
    const notable = new Set(kinds.filter((group) => group.kind === "new" || group.kind === "spike").flatMap((group) => group.rows.map((row) => row.display_id)));
    const check = problems.filter((row) => truthy(row.open_at_end) || notable.has(row.display_id))
      .sort((a, b) => (truthy(b.open_at_end) - truthy(a.open_at_end)) || (num(b.duration_minutes) - num(a.duration_minutes)));
    problemParts.push(t.sub.check + NL + NL + (check.length === 0 ? t.noCheck : table(t.problemHeaders, check.slice(0, 15).map((row) => [problemLink(row), short(row.title, 80), row.category, kst(row.start), t.duration(num(row.duration_minutes)), truthy(row.open_at_end) ? t.open : t.closed, short(row.root_cause, 60), fmt(row.affected_users)])) + (check.length > 15 ? NL + NL + t.more(check.length - 15) : "")));
    // A chronic alert that happened to be open at midnight, for less than a day, is its usual cycle -
    // diw85600's two "open at 24:00" were the 17-minute and 90-minute alerts. It stays in the table.
    const chronicOpen = (row) => history !== null && num(row.duration_minutes) < 1440 && (past.get(problemKey(row.title, problemTarget(row)))?.days ?? 0) >= RULES.chronicDays;
    for (const row of check.filter((item) => !chronicOpen(item))) {
      for (const name of Array.isArray(row.affected_names) ? row.affected_names : []) signal(name, "problem", row.display_id);
      if (row.root_cause) signal(row.root_cause, "problem", row.display_id);
    }
    for (const row of longOpen.slice(0, 3)) add("critical", 2, t.f.longOpen(row.display_id, short(row.title, 60), t.duration(num(row.duration_minutes))));
    const recent = openAtEnd.filter((row) => !longOpen.includes(row) && !chronicOpen(row));
    if (recent.length > 0) add("warning", 3, t.f.openAtEnd(recent.length, recent.slice(0, 4).map((row) => row.display_id + " " + short(row.title, 40)).join(", ")));
  }

  // 2. Services and logs
  const serviceParts = [t.sub.services];
  const services = rowsOf("services");
  if (!services) serviceParts.push(t.failed);
  else if (services.length === 0) serviceParts.push(t.noData);
  else {
    const sum = services.reduce((total, row) => total + num(row.requests), 0);
    const prev = services.reduce((total, row) => total + num(row.prev_requests), 0);
    serviceParts.push(t.servicesLine(services.length, sum, prev, change(sum, prev) ?? 0));
    kpi.push([t.kpi.requests, fmt(sum), prev > 0 ? fmt(prev) : "-", "-", prev > 0 && Math.abs(change(sum, prev)) >= THRESHOLDS.changePercent ? signed(change(sum, prev)) + "%" : prev > 0 ? t.usual.usual : "-"]);
    const busy = services.filter((row) => num(row.requests) >= FAIL_MIN);
    const failUp = (row) => isNum(row.prev_failure_rate) && num(row.failure_rate) - num(row.prev_failure_rate) >= RULES.failUp && num(row.failure_rate) >= THRESHOLDS.failureRate;
    const slower = (row) => num(row.prev_response_time_ms) > 0 && num(row.response_time_ms) >= RULES.slower * num(row.prev_response_time_ms) && num(row.response_time_ms) - num(row.prev_response_time_ms) >= RULES.slowerMs;
    const worse = busy.filter((row) => failUp(row) || slower(row))
      .sort((a, b) => (num(b.failure_rate) - num(b.prev_failure_rate)) - (num(a.failure_rate) - num(a.prev_failure_rate)) || num(b.response_time_ms) / Math.max(num(b.prev_response_time_ms), 1) - num(a.response_time_ms) / Math.max(num(a.prev_response_time_ms), 1));
    serviceParts.push(t.worseLine(busy.filter(failUp).length, busy.filter(slower).length));
    if (worse.length > 0) serviceParts.push(t.sub.worse + NL + NL + table(t.worseHeaders, worse.slice(0, 10).map((row) => [row.service, fmt(row.requests), fmt(row.prev_failure_rate) + " → " + fmt(row.failure_rate), fmt(row.prev_response_time_ms) + " → " + fmt(row.response_time_ms), failUp(row) && slower(row) ? t.worseKinds.both : failUp(row) ? t.worseKinds.fail : t.worseKinds.slow])));
    for (const row of worse.slice(0, 4)) {
      // Act now only for a service that newly fails: one failing 92% a week before and 100% now
      // (tenant B) is broken all along - worth watching, not an emergency of yesterday.
      if (failUp(row)) add(num(row.failure_rate) >= 5 && num(row.prev_failure_rate) < 5 ? "critical" : "warning", 6, t.f.failUp(row.service, fmt(row.prev_failure_rate), fmt(row.failure_rate), num(row.requests)));
      else add("warning", 7, t.f.slower(row.service, num(row.prev_response_time_ms), num(row.response_time_ms)));
      signal(row.service, "service", failUp(row) ? t.worseKinds.fail : t.worseKinds.slow);
    }
    const failing = busy.filter((row) => num(row.failure_rate) >= THRESHOLDS.failureRate).sort((a, b) => num(b.failure_rate) - num(a.failure_rate));
    const chronicFail = failing.filter((row) => isNum(row.prev_failure_rate) && !failUp(row) && num(row.prev_failure_rate) >= THRESHOLDS.failureRate);
    serviceParts.push(t.failingLine(failing.length, chronicFail.length));
    if (failing.length > 0) serviceParts.push(t.sub.failing + NL + NL + table(t.failingHeaders, failing.slice(0, 10).map((row) => [row.service, fmt(row.requests), fmt(row.failure_rate), isNum(row.prev_failure_rate) ? fmt(row.prev_failure_rate) : "-", fmt(row.response_time_ms)])));
    if (chronicFail.length > 0) add("note", 21, t.f.chronicFail(chronicFail.length, chronicFail.slice(0, 3).map((row) => row.service + " " + fmt(row.failure_rate) + "%").join(", ")));
  }

  serviceParts.push(t.sub.logs);
  const levels = rowsOf("log_levels");
  const errors = rowsOf("log_errors");
  const week = rowsOf("log_baseline");
  const pastErrors = rowsOf("log_error_baseline");
  if (!levels) serviceParts.push(t.failed);
  else {
    const level = levels[0] || {};
    const total = num(level.total) * sampling, error = num(level.error) * sampling, warn = num(level.warn) * sampling;
    if (total === 0) { serviceParts.push(t.noData); kpi.push([t.kpi.errorRatio, "-", "-", "-", t.usual.unknown]); }
    else {
      const ratio = round1(error * 100 / total);
      const weekLevel = week && week[0];
      const weekRatio = weekLevel && num(weekLevel.total) > 0 ? round1(num(weekLevel.error) * 100 / num(weekLevel.total)) : null;
      const lines = [t.logsLine(total, error, warn, ratio)];
      if (weekRatio !== null) lines.push(t.weekRatio(weekRatio));
      let call = t.usual.usual;
      if (ratio > THRESHOLDS.errorRatioMapping) {
        lines.push(t.mapping);
        if (weekRatio !== null && weekRatio > THRESHOLDS.errorRatioMapping) add("note", 22, t.f.mapping(fmt(ratio)));
        else add("warning", 8, t.f.ratioUp(fmt(ratio), weekRatio === null ? "-" : fmt(weekRatio)));
      } else if (ratio > THRESHOLDS.errorRatio && weekRatio !== null && ratio >= RULES.above * weekRatio && ratio - weekRatio >= THRESHOLDS.errorRatio) {
        lines.push(t.ratioUp(round1(ratio / Math.max(weekRatio, 0.01))));
        add("warning", 8, t.f.ratioUp(fmt(ratio), fmt(weekRatio)));
        call = t.usual.above;
      } else if (ratio > THRESHOLDS.errorRatio) {
        lines.push(t.ratioUsual);
        if (weekRatio !== null) add("note", 23, t.f.ratioUsual(fmt(ratio), fmt(weekRatio)));
      }
      serviceParts.push(lines.join(" "));
      kpi.push([t.kpi.errorRatio, fmt(ratio) + "%", "-", weekRatio === null ? "-" : fmt(weekRatio) + "%", call]);
    }
  }
  if (levels && errors && errors.length > 0) {
    // One kind per source and message with every token holding a digit folded: the query turns digits
    // into # but session ids keep their letters ("chrome on LINUX (#bc#a#c#d#fb#)"), and each new id
    // made a "new" error kind every day on diw85600.
    const errorKey = (row) => String(row.source) + "|" + String(row.message || "").replace(/[A-Za-z0-9_#-]*#[A-Za-z0-9_#-]*/g, "#");
    const merge = (rows) => {
      const merged = new Map();
      for (const row of rows) {
        const key = errorKey(row);
        const entry = merged.get(key);
        if (entry) { entry.count = num(entry.count) + num(row.count); entry.days = Math.max(num(entry.days), num(row.days)); }
        else merged.set(key, { ...row, count: num(row.count) });
      }
      return merged;
    };
    const past = merge(pastErrors || []);
    const KIND_ORDER = { new: 0, spike: 1, usual: 2, rare: 3, chronic: 4, unknown: 2 };
    const kinds = [...merge(errors).entries()].map(([key, row]) => {
      const before = past.get(key);
      const count = num(row.count) * sampling;
      const average = before ? num(before.count) * (num(before.sampling) || base) / 7 : 0;
      // New only with three sampled records at least: one record at 1/100 reads as "100" and is noise.
      const kind = !pastErrors ? "unknown" : !before ? (count >= RULES.newMin && num(row.count) >= 3 ? "new" : "rare")
        : count >= RULES.spike * average && count - average >= RULES.spikeMin ? "spike"
        : num(before.days) >= RULES.chronicDays ? "chronic" : "usual";
      return { row, count, average: Math.round(average), kind };
    }).sort((a, b) => (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) || (b.count - a.count));
    const counted = (kind) => kinds.filter((item) => item.kind === kind).length;
    serviceParts.push(t.sub.logKinds + NL + NL + (pastErrors ? t.logKindsLine(kinds.length, counted("new"), counted("spike"), counted("chronic")) + " " : t.noBaseline + " ") + t.logKindsNote + NL + NL
      + table(t.logHeaders, kinds.slice(0, 12).map((item) => [short(item.row.source, 50), code(short(item.row.message, 140)), fmt(item.count), pastErrors ? fmt(item.average) : "-", t.kindLabels[item.kind], short(item.row.host, 40)])));
    // One finding per source: tenant A's batch scheduler spiked in two messages that differ only past
    // the 100 characters shown, and read as the same line twice.
    const spikes = new Map();
    for (const item of kinds.filter((entry) => entry.kind === "spike")) {
      const entry = spikes.get(item.row.source);
      if (entry) { entry.count += item.count; entry.average += item.average; }
      else spikes.set(item.row.source, { ...item });
    }
    for (const item of [...spikes.values()].slice(0, 3)) {
      add("warning", 5, t.f.logSpike(short(item.row.source, 50), short(item.row.message, 100), item.count, item.average));
      signal(item.row.host, "log", short(item.row.source, 40));
    }
    for (const item of kinds.filter((entry) => entry.kind === "new").slice(0, 3)) {
      add("warning", 6, t.f.logNew(short(item.row.source, 50), short(item.row.message, 100), item.count));
      signal(item.row.host, "log", short(item.row.source, 40));
    }
    if (counted("chronic") > 0) add("note", 24, t.f.chronicLogs(counted("chronic")));
  } else if (levels && !errors) serviceParts.push(t.sub.logKinds + NL + NL + t.failed);

  // 3. Infrastructure
  const infraParts = [t.sub.hosts];
  const hosts = rowsOf("host_cpu");
  if (!hosts) { infraParts.push(t.failed); kpi.push([t.kpi.hosts, "-", "-", "-", t.usual.unknown]); }
  else if (hosts.length === 0) { infraParts.push(t.noHosts); kpi.push([t.kpi.hosts, "-", "-", "-", t.noData]); }
  else {
    const band = (row) => num(row.avg_cpu) > THRESHOLDS.cpuCritical ? "critical" : num(row.avg_cpu) >= THRESHOLDS.cpuCaution ? "caution" : "normal";
    const rise = (row) => isNum(row.week_avg_cpu) ? num(row.avg_cpu) - num(row.week_avg_cpu) : 0;
    const critical = hosts.filter((row) => band(row) === "critical");
    const caution = hosts.filter((row) => band(row) === "caution");
    const jumped = hosts.filter((row) => rise(row) >= RULES.cpuJump);
    infraParts.push(t.hostsLine(hosts.length, critical.length, caution.length, hosts.length - critical.length - caution.length) + (jumped.length > 0 ? t.jumpLine(jumped.length) : ""));
    const shown = hosts.filter((row) => band(row) !== "normal" || rise(row) >= RULES.cpuJump);
    const rows = (shown.length > 0 ? shown : hosts).slice().sort((a, b) => num(b.avg_cpu) - num(a.avg_cpu)).slice(0, 15);
    infraParts.push(table(t.hostHeaders, rows.map((row) => [row.host, fmt(row.avg_cpu), fmt(row.peak_cpu), isNum(row.week_avg_cpu) ? fmt(row.week_avg_cpu) : "-", t.bands[band(row)] + (rise(row) >= RULES.cpuJump ? t.jumped(round1(rise(row))) : "")])));
    kpi.push([t.kpi.hosts, fmt(critical.length + caution.length), "-", "-", jumped.length > 0 ? t.usual.above : t.usual.usual]);
    if (critical.length > 0) add("critical", 5, t.f.cpu(critical.length, critical.slice(0, 3).map((row) => row.host + " " + fmt(row.avg_cpu) + "%").join(", ")));
    for (const row of jumped.filter((item) => band(item) !== "critical").slice(0, 3)) add("warning", 9, t.f.cpuJump(row.host, num(row.avg_cpu), num(row.week_avg_cpu)));
    for (const row of [...critical, ...caution, ...jumped]) signal(row.host, "cpu", fmt(row.avg_cpu) + "%");
  }
  infraParts.push(t.sub.processes);
  const processes = rowsOf("process_events");
  if (!processes) { infraParts.push(t.failed); kpi.push([t.kpi.restarts, "-", "-", "-", t.usual.unknown]); }
  else if (processes.length === 0) { infraParts.push(t.noProcessEvents); kpi.push([t.kpi.restarts, "0", "-", "-", t.usual.usual]); }
  else {
    const isCrash = (row) => row["event.type"] === "PGI_CRASHED_INFO";
    const chronic = (row) => num(row.previous_days) >= RULES.chronicDays;
    const crashes = processes.filter(isCrash);
    const frequent = processes.filter((row) => !isCrash(row) && num(row.events) >= THRESHOLDS.restart);
    const fresh = frequent.filter((row) => !chronic(row));
    const daily = frequent.filter(chronic);
    infraParts.push(t.processLine(crashes.reduce((sum, row) => sum + num(row.events), 0), fresh.length, daily.length));
    infraParts.push(table(t.processHeaders, processes.slice(0, 15).map((row) => [isCrash(row) ? t.crash : t.restart, short(row.process, 60), short(row.host, 50), fmt(row.events), fmt(row.previous), isCrash(row) ? t.investigate : num(row.events) >= THRESHOLDS.restart ? (chronic(row) ? t.chronicRestart : t.fresh) : "-"])));
    kpi.push([t.kpi.restarts, fmt(crashes.length + frequent.length), "-", "-", crashes.length + fresh.length > 0 ? t.usual.above : t.usual.usual]);
    for (const row of crashes.slice(0, 3)) { add("critical", 1, t.f.crash(row.process || "-", row.host || "-", num(row.events))); signal(row.host, "process", row.process); }
    for (const row of fresh.slice(0, 3)) { add("warning", 4, t.f.restart(row.process || "-", row.host || "-", num(row.events), num(row.previous))); signal(row.host, "process", row.process); }
    for (const row of daily.slice(0, 2)) add("note", 25, t.f.chronicRestart(row.process || "-", num(row.events)));
  }
  infraParts.push(t.sub.events);
  const events = rowsOf("davis_events");
  if (!events) infraParts.push(t.failed);
  else if (events.length === 0) infraParts.push(t.noData);
  else {
    const rows = events.map((row) => ({ type: row["event.type"], count: num(row.events), average: round1(num(row.previous) / 7) }));
    const up = rows.filter((row) => row.count >= RULES.eventsMin && row.count >= RULES.eventsUp * Math.max(row.average, 1) && row.count - row.average >= RULES.eventsMin);
    infraParts.push(t.eventsLine(rows.reduce((sum, row) => sum + row.count, 0), up.length) + NL + NL + table(t.eventHeaders, rows.slice(0, 10).map((row) => [row.type, fmt(row.count), fmt(row.average), row.average > 0 ? signed(change(row.count, row.average)) + "%" : "-"])));
    for (const row of up.slice(0, 2)) add("warning", 10, t.f.eventsUp(row.type, row.count, row.average));
  }
  infraParts.push(t.sub.deployments);
  const deployments = rowsOf("deployments");
  if (!deployments) infraParts.push(t.failed);
  else if (deployments.length === 0) infraParts.push(t.noDeployments);
  else {
    infraParts.push(t.deployNote(deployments.length) + NL + NL + table(t.deploymentHeaders, deployments.slice(0, 10).map((row) => [kst(row.start), row["event.type"], short(row.name, 60), short(row.entity, 60)])) + (deployments.length > 10 ? NL + NL + t.more(deployments.length - 10) : ""));
    add("note", 26, t.f.deploy(deployments.length));
  }

  // 4. Users - real users only. The error rate leaves out requests to other domains: on tenant B, 65% of
  // the errors were ad and analytics beacons cut off as the page moved on, and they hid the site's own.
  const userParts = [];
  const r = t.rum;
  const rum = rowsOf("rum");
  const pct = (part, whole) => num(whole) > 0 ? round1(num(part) * 100 / num(whole)) : null;
  const experience = (row, prefix) => {
    const s = num(row[prefix + "satisfied"]), m = num(row[prefix + "tolerating"]), f = num(row[prefix + "frustrated"]);
    const total = s + m + f;
    return total > 0 ? { satisfied: pct(s, total), tolerating: pct(m, total), frustrated: pct(f, total), total } : null;
  };
  if (!rum) userParts.push(t.failed);
  else if (rum.length === 0) { userParts.push(t.noData); kpi.push([t.kpi.rumErrors, "-", "-", "-", t.noData]); }
  else {
    userParts.push(r.scope);
    const users = rum.reduce((sum, row) => sum + num(row.users), 0);
    const prevUsers = rum.reduce((sum, row) => sum + num(row.prev_users), 0);
    const sessions = rum.reduce((sum, row) => sum + num(row.sessions), 0);
    const errorsTotal = rum.reduce((sum, row) => sum + num(row.errors), 0);
    const requestsTotal = rum.reduce((sum, row) => sum + num(row.requests), 0);
    const prevErrors = rum.reduce((sum, row) => sum + num(row.prev_errors), 0);
    const prevRequests = rum.reduce((sum, row) => sum + num(row.prev_requests), 0);
    const apps = rum.map((row) => {
      const hours = Array.isArray(row.hourly_requests) ? row.hourly_requests.map((requests, hour) => ({ hour, requests: num(requests), errors: num((row.hourly_errors || [])[hour]) })) : [];
      // The worst hour among the busy ones: a quiet 4 a.m. with 3 errors in 20 requests is no peak.
      const busy = hours.filter((item) => item.requests >= num(row.requests) / 96);
      const peak = busy.length > 0 ? busy.reduce((best, item) => item.errors * best.requests > best.errors * item.requests ? item : best) : null;
      return { row, rate: pct(row.errors, row.requests), before: pct(row.prev_errors, row.prev_requests), now: experience(row, ""), was: experience(row, "prev_"), peak };
    });
    userParts.push(r.apps + NL + NL + r.appsLine(rum.length, users, prevUsers, sessions) + " " + r.experienceNote + NL + NL
      + table(r.appHeaders, apps.slice(0, 10).map((app) => [app.row.application,
        (num(app.row.prev_users) > 0 ? fmt(app.row.prev_users) : "-") + " → " + fmt(app.row.users),
        fmt(app.before) + " → " + fmt(app.rate),
        fmt(app.row.third_party_errors || 0),
        app.now ? fmt(app.now.satisfied) + " / " + fmt(app.now.tolerating) + " / " + fmt(app.now.frustrated) : "-",
        (app.was ? fmt(app.was.frustrated) : "-") + " → " + (app.now ? fmt(app.now.frustrated) : "-"),
        app.peak && app.rate > 0 && pct(app.peak.errors, app.peak.requests) >= 1.5 * app.rate ? r.hour(app.peak.hour, fmt(pct(app.peak.errors, app.peak.requests))) : app.peak ? r.even : "-"])));
    let errorCall = t.usual.usual, usersCall = t.usual.usual, frustratedCall = t.usual.usual;
    for (const app of apps) {
      const row = app.row, name = row.application;
      if (num(row.prev_users) >= RULES.rumUsersMin && change(num(row.users), num(row.prev_users)) <= -RULES.rumUsersDrop) {
        add("warning", 7, t.f.rumUsers(name, num(row.prev_users), num(row.users), change(num(row.users), num(row.prev_users))));
        usersCall = t.usual.below;
      }
      if (app.rate !== null && app.before !== null && num(row.errors) >= 100 && app.rate >= RULES.rumErrorUp * app.before && app.rate - app.before >= RULES.rumErrorUpMin) {
        add("warning", 7, t.f.rumErrors(name, fmt(app.before), fmt(app.rate)));
        errorCall = t.usual.above;
      }
      if (app.now && app.was && app.now.total >= 100) {
        if (app.now.frustrated - app.was.frustrated >= RULES.rumFrustratedUp) { add("warning", 8, t.f.rumFrustrated(name, fmt(app.was.frustrated), fmt(app.now.frustrated))); frustratedCall = t.usual.above; }
        else if (app.now.frustrated >= RULES.rumFrustratedHigh && app.was.frustrated >= RULES.rumFrustratedHigh) add("note", 25, t.f.rumFrustratedUsual(name, fmt(app.was.frustrated), fmt(app.now.frustrated)));
      }
      const day = pct(row.errors, row.requests);
      if (app.peak && day !== null && app.peak.errors >= 100) {
        const peakRate = pct(app.peak.errors, app.peak.requests);
        if (peakRate >= RULES.rumPeak * day && peakRate - day >= RULES.rumErrorUpMin) add("warning", 9, t.f.rumPeak(name, app.peak.hour, fmt(peakRate), fmt(day)));
      }
    }
    const nowExperience = experience(rum.reduce((sum, row) => ({ satisfied: sum.satisfied + num(row.satisfied), tolerating: sum.tolerating + num(row.tolerating), frustrated: sum.frustrated + num(row.frustrated) }), { satisfied: 0, tolerating: 0, frustrated: 0 }), "");
    const wasExperience = experience(rum.reduce((sum, row) => ({ satisfied: sum.satisfied + num(row.prev_satisfied), tolerating: sum.tolerating + num(row.prev_tolerating), frustrated: sum.frustrated + num(row.prev_frustrated) }), { satisfied: 0, tolerating: 0, frustrated: 0 }), "");
    kpi.push([t.kpi.rumUsers, fmt(users), prevUsers > 0 ? fmt(prevUsers) : "-", "-", prevUsers > 0 ? usersCall : "-"]);
    kpi.push([t.kpi.rumErrors, fmt(pct(errorsTotal, requestsTotal)) + "%", prevRequests > 0 ? fmt(pct(prevErrors, prevRequests)) + "%" : "-", "-", errorCall]);
    if (nowExperience) kpi.push([t.kpi.rumFrustrated, fmt(nowExperience.frustrated) + "%", wasExperience ? fmt(wasExperience.frustrated) + "%" : "-", "-", frustratedCall]);

    // Core Web Vitals from a sample of page views: the metrics' own percentiles came out bucketed
    // (CLS 2004 for 0.087 on tenant B), so they are worked out from the page summaries.
    const vitals = rowsOf("rum_vitals");
    const GRADE = { lcp_ms: [2500, 4000], inp_ms: [200, 500], cls: [0.1, 0.25] };
    const vitalName = { lcp_ms: "LCP", inp_ms: "INP", cls: "CLS" };
    const WORSE_BY = { lcp_ms: 500, inp_ms: 100, cls: 0.05 };
    const gradeOf = (key, value) => !isNum(value) ? null : num(value) <= GRADE[key][0] ? "good" : num(value) <= GRADE[key][1] ? "fair" : "poor";
    const RANK = { good: 0, fair: 1, poor: 2 };
    const vitalText = (key, value) => !isNum(value) ? "-" : key === "cls" ? String(Math.round(num(value) * 1000) / 1000) : fmt(value);
    const both = (key, now, was) => (was ? vitalText(key, was[key]) : "-") + " → " + vitalText(key, now[key]);
    userParts.push(r.vitals);
    if (!vitals) userParts.push(t.failed);
    else {
      const vitalSampling = num((vitals[0] || {}).sampling) || sampling;
      const at = (app, page, period) => vitals.find((row) => row.application === app && row.page === page && row.period === period);
      const appRows = vitals.filter((row) => row.page === "*" && row.period === "current").sort((a, b) => num(b.views) - num(a.views));
      if (appRows.length === 0) userParts.push(r.noVitals);
      else {
        userParts.push(r.vitalsNote(vitalSampling) + NL + NL + table(r.vitalHeaders, appRows.slice(0, 10).map((row) => {
          const was = at(row.application, "*", "previous");
          const worst = ["lcp_ms", "inp_ms", "cls"].map((key) => gradeOf(key, row[key])).filter(Boolean).sort((a, b) => RANK[b] - RANK[a])[0];
          return [row.application, both("lcp_ms", row, was), both("inp_ms", row, was), both("cls", row, was), r.grades[worst || "none"], fmt(num(row.views) * vitalSampling)];
        })));
        for (const row of appRows) {
          if (num(row.views) < 20) continue;
          const was = at(row.application, "*", "previous");
          const poorNow = [];
          for (const key of ["lcp_ms", "inp_ms", "cls"]) {
            const now = gradeOf(key, row[key]), before = was && num(was.views) >= 20 ? gradeOf(key, was[key]) : null;
            if (!now || !before) continue;
            const worse = num(row[key]) >= RULES.rumVitalWorse * num(was[key]) && num(row[key]) - num(was[key]) >= WORSE_BY[key];
            if (RANK[now] > RANK[before] || (now !== "good" && worse)) add("warning", 8, t.f.rumVital(row.application, vitalName[key], vitalText(key, was[key]), vitalText(key, row[key]) + (key === "cls" ? "" : " ms")));
            else if (now === "poor" && before === "poor") poorNow.push(vitalName[key] + " " + vitalText(key, row[key]) + (key === "cls" ? "" : " ms"));
          }
          if (poorNow.length > 0) add("note", 25, t.f.rumVitalUsual(row.application, poorNow.join(", ")));
        }
        const top = appRows[0];
        kpi.push([t.kpi.rumLcp, vitalText("lcp_ms", top.lcp_ms) + " ms", (() => { const was = at(top.application, "*", "previous"); return was ? vitalText("lcp_ms", was.lcp_ms) + " ms" : "-"; })(), "-", r.grades[gradeOf("lcp_ms", top.lcp_ms) || "none"]]);
        // Slow pages: a poor LCP, or one that slowed against last week, among pages with 20+ samples.
        const pages = vitals.filter((row) => row.page !== "*" && row.period === "current" && num(row.views) >= 20).map((row) => {
          const was = at(row.application, row.page, "previous");
          const slower = was && num(was.views) >= 20 && num(row.lcp_ms) >= RULES.rumPageSlower * num(was.lcp_ms) && num(row.lcp_ms) - num(was.lcp_ms) >= RULES.rumPageSlowerMs;
          return { row, was, slower, poor: gradeOf("lcp_ms", row.lcp_ms) === "poor" };
        }).filter((item) => item.slower || item.poor).sort((a, b) => (Number(b.slower) - Number(a.slower)) || (num(b.row.views) - num(a.row.views)));
        userParts.push(r.pages + NL + NL + (pages.length === 0 ? r.noPages : table(r.pageHeaders, pages.slice(0, 10).map((item) => [short(item.row.page, 60), item.row.application, fmt(num(item.row.views) * vitalSampling), (item.was ? fmt(item.was.lcp_ms) : "-") + " → " + fmt(item.row.lcp_ms), vitalText("inp_ms", item.row.inp_ms), vitalText("cls", item.row.cls)]))));
        for (const item of pages.filter((entry) => entry.slower).slice(0, 2)) add("warning", 9, t.f.rumPage(item.row.application, short(item.row.page, 50), num(item.was.lcp_ms), num(item.row.lcp_ms)));
      }
    }

    // Where it concentrates: a segment far worse than its own app.
    const segments = rowsOf("rum_segments");
    userParts.push(r.segments);
    if (!segments) userParts.push(t.failed);
    else {
      const appOf = new Map(apps.map((app) => [app.row.application, app]));
      const outliers = segments.map((row) => {
        const app = appOf.get(row.application);
        if (!app) return null;
        const share = pct(row.requests, app.row.requests);
        const weightShare = app.now ? pct(row.weight, app.now.total) : null;
        const rate = pct(row.errors, row.requests);
        const frustrated = num(row.weight) > 0 ? pct(row.frustrated, row.weight) : null;
        const errorHigh = share >= RULES.segmentShare && num(row.errors) >= 100 && app.rate > 0 && rate >= RULES.segmentErrors * app.rate;
        const frustratedHigh = weightShare !== null && weightShare >= RULES.segmentShare && num(row.weight) >= 100 && app.now && frustrated - app.now.frustrated >= RULES.segmentFrustrated;
        if (!errorHigh && !frustratedHigh) return null;
        const score = (errorHigh ? rate / app.rate : 0) + (frustratedHigh ? (frustrated - app.now.frustrated) / 10 : 0);
        return { row, app, share, rate, frustrated, score };
      }).filter(Boolean).sort((a, b) => b.score - a.score);
      userParts.push(r.segmentsNote + NL + NL + (outliers.length === 0 ? r.noSegments : table(r.segmentHeaders, outliers.slice(0, 8).map((item) => [item.row.application, r.dims[item.row.dimension] || item.row.dimension, item.row.value, fmt(item.share), fmt(item.rate) + " (" + fmt(item.app.rate) + ")", (item.frustrated === null ? "-" : fmt(item.frustrated)) + " (" + (item.app.now ? fmt(item.app.now.frustrated) : "-") + ")"]))));
    }

    // Error kinds against the same weekday last week, own domain and exceptions apart from other domains.
    const rumErrors = rowsOf("rum_errors");
    userParts.push(r.errors);
    if (!rumErrors) userParts.push(t.failed);
    else {
      const errorSampling = num((rumErrors[0] || {}).sampling) || sampling;
      // Bot-protection scripts load from random paths that change with each release ("/H#xIOqKfnl.../FQI/tanJNH#"
      // on tenant B): a path with two or more mixed-case segments carrying a digit is one kind, "domain/*".
      const randomSegment = (segment) => segment.includes("#") && /[a-z]/.test(segment) && /[A-Z]/.test(segment);
      const pathKind = (message) => { const parts = String(message || "").split("/"); return parts.slice(1).filter(randomSegment).length >= 2 ? parts[0] + "/*" : String(message || ""); };
      const key = (row) => [row.application, row.type, row.provider, row.reason, pathKind(row.message).replace(/[A-Za-z0-9_#-]*#[A-Za-z0-9_#-]*/g, "#")].join("|");
      const fold = (rows) => {
        const merged = new Map();
        for (const row of rows) {
          const entry = merged.get(key(row));
          if (entry) { entry.count += num(row.count); entry.pages = Math.max(entry.pages, num(row.pages)); }
          else merged.set(key(row), { ...row, message: pathKind(row.message), count: num(row.count), pages: num(row.pages) });
        }
        return merged;
      };
      const own = (row) => row.provider !== "third_party";
      const current = rumErrors.filter((row) => row.period === "current");
      const past = fold(rumErrors.filter((row) => row.period === "previous" && own(row)));
      const ORDER = { new: 0, spike: 1, usual: 2, rare: 3 };
      const kinds = [...fold(current.filter(own)).values()].map((row) => {
        const before = past.get(key(row));
        const count = row.count * errorSampling, previous = before ? before.count * errorSampling : 0;
        const kind = !before ? (count >= RULES.newMin && row.count >= 3 ? "new" : "rare")
          : row.count >= 3 && count >= RULES.spike * previous && count - previous >= RULES.spikeMin ? "spike" : "usual";
        return { row, count, previous, kind };
      }).sort((a, b) => (ORDER[a.kind] - ORDER[b.kind]) || (b.count - a.count));
      const counted = (kind) => kinds.filter((item) => item.kind === kind).length;
      const third = current.filter((row) => !own(row));
      const thirdSampled = third.reduce((sum, row) => sum + num(row.count), 0);
      const lines = [];
      const thirdCount = rum.reduce((sum, row) => sum + num(row.third_party_errors), 0);
      if (thirdCount > 0 && thirdSampled > 0) {
        const domains = new Map();
        for (const row of third) { const domain = String(row.message || "-").split("/")[0]; domains.set(domain, (domains.get(domain) || 0) + num(row.count)); }
        const top = [...domains.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([domain]) => domain).join(", ");
        const aborts = third.filter((row) => row.reason === "abort").reduce((sum, row) => sum + num(row.count), 0);
        lines.push(r.thirdLine(thirdCount, pct(thirdCount, thirdCount + errorsTotal), pct(aborts, thirdSampled), top));
      }
      if (kinds.length === 0) lines.push(r.noErrors);
      else lines.push(r.errorsLine(kinds.length, counted("new"), counted("spike")) + NL + NL
        + table(r.errorHeaders, kinds.slice(0, 12).map((item) => [item.row.application, r.types[item.row.type] || item.row.type, code(short(item.row.message, 110)), fmt(item.count), fmt(item.previous), t.kindLabels[item.kind], fmt(item.row.pages), short(item.row.page, 40)])));
      userParts.push(lines.join(NL + NL));
      for (const item of kinds.filter((entry) => entry.kind === "spike").slice(0, 2)) add("warning", 7, t.f.rumErrorSpike(item.row.application, short(item.row.message, 90), item.previous, item.count));
      for (const item of kinds.filter((entry) => entry.kind === "new").slice(0, 2)) add("warning", 7, t.f.rumErrorNew(item.row.application, short(item.row.message, 90), item.count));
    }
  }

  // 5. Notable changes
  const changeParts = [t.sub.serviceChanges];
  if (!services) changeParts.push(t.failed);
  else if (services.length === 0) changeParts.push(t.noData);
  else {
    const moved = services.filter((row) => num(row.prev_requests) >= CHANGE_MIN && Math.abs(change(num(row.requests), num(row.prev_requests))) >= THRESHOLDS.changePercent)
      .sort((a, b) => Math.abs(change(num(b.requests), num(b.prev_requests))) - Math.abs(change(num(a.requests), num(a.prev_requests))));
    const fresh = services.filter((row) => num(row.prev_requests) === 0 && num(row.requests) >= CHANGE_MIN);
    changeParts.push(t.changesLine(moved.length) + (fresh.length > 0 ? t.newServices(fresh.length) : ""));
    if (moved.length > 0) changeParts.push(table(t.changeHeaders, moved.slice(0, 10).map((row) => [row.service, fmt(row.prev_requests), fmt(row.requests), signed(change(num(row.requests), num(row.prev_requests)))])));
    for (const row of moved.slice(0, 2)) add("warning", 11, t.f.volume(row.service, num(row.prev_requests), num(row.requests), change(num(row.requests), num(row.prev_requests))));
  }
  changeParts.push(t.sub.bizevents);
  const biz = rowsOf("bizevents");
  if (!biz) changeParts.push(t.failed);
  else if (biz.length === 0) changeParts.push(t.noData);
  else {
    const sum = biz.reduce((total, row) => total + num(row.current), 0);
    const prev = biz.reduce((total, row) => total + num(row.previous), 0);
    const moved = biz.filter((row) => num(row.previous) >= CHANGE_MIN_EVENTS && Math.abs(change(num(row.current), num(row.previous))) >= THRESHOLDS.changePercent);
    changeParts.push(t.bizLine(biz.length, sum, prev) + t.bizChanged(moved.length));
    changeParts.push(table(t.bizHeaders, biz.slice(0, 10).map((row) => [row["event.provider"], row["event.type"], fmt(row.previous), fmt(row.current), num(row.previous) > 0 ? signed(change(num(row.current), num(row.previous))) : "-"])));
    for (const row of moved.slice(0, 2)) add("warning", 12, t.f.biz(row["event.type"], num(row.previous), num(row.current), change(num(row.current), num(row.previous))));
  }

  // Where signals meet: one host or service with two or more kinds of signal.
  const met = [...signals.values()].filter((entry) => entry.kinds.size >= 2).sort((a, b) => b.kinds.size - a.kinds.size);
  for (const entry of met.slice(0, 2)) add("warning", 3, t.f.converge(entry.label, [...entry.kinds].map((kind) => t.kinds[kind]).join(", ")));

  // The call and what is not as usual.
  const ranked = findings.slice().sort((a, b) => a.rank - b.rank);
  const critical = ranked.filter((item) => item.level === "critical");
  const warning = ranked.filter((item) => item.level === "warning");
  const notes = ranked.filter((item) => item.level === "note");
  const level = critical.length > 0 ? "critical" : warning.length > 0 ? "warning" : "ok";
  const top = [t.verdictTitle + ": " + t.verdicts[level], t.verdictLine(critical.length, warning.length)];
  if (critical.length + warning.length > 0) top.push(t.differentTitle + NL + NL + [...critical, ...warning].slice(0, 8).map((item) => "- " + (item.level === "critical" ? "**" + item.text + "**" : item.text)).join(NL));
  if (met.length > 0) top.push(t.convergeTitle + NL + NL + t.convergeNote + NL + NL + met.slice(0, 5).map((entry) => "- **" + entry.label + "**: " + [...entry.kinds].map((kind) => t.kinds[kind]).join(", ") + (entry.notes.length > 0 ? " (" + entry.notes.join(", ") + ")" : "")).join(NL));
  if (notes.length > 0) top.push(t.usualTitle + NL + NL + notes.slice(0, 5).map((item) => "- " + item.text).join(NL));

  const sections = [
    { key: "problems", title: t.sections.problems, body: problemParts.join(NL + NL) },
    { key: "services", title: t.sections.services, body: serviceParts.join(NL + NL) },
    { key: "infrastructure", title: t.sections.infrastructure, body: infraParts.join(NL + NL) },
    { key: "users", title: t.sections.users, body: userParts.join(NL + NL) },
    { key: "changes", title: t.sections.changes, body: changeParts.join(NL + NL) },
  ];
  return {
    level,
    top: top.join(NL + NL),
    kpi: t.kpiTitle + NL + NL + table(t.kpiHeaders, kpi),
    sections,
    candidates: [...critical, ...warning].map((item) => item.text),
  };
}

/** Every number in a text, commas dropped ("1,234.5" -> "1234.5"). */
const numbersIn = (text) => (String(text).match(/\d[\d,]*(\.\d+)?/g) || []).map((value) => value.replace(/,/g, ""));

// Assist's sign-offs - its English-only note (it closed the first diw85600 run's key actions, after a
// rule) and its Agentic AI promotion - go, with the blank lines and rule they leave behind.
const LANGUAGE_NOTE = /^(?=.*Dynatrace Assist)(?=.*(영어|English))(?=.*(지원|support)).*$|^.*(영어로?만 지원|only (officially )?supported in English).*$/gim;
const ASSIST_PROMO = /^.*(enable Agentic AI|Agentic AI(를|을)? 활성화).*$/gim;
const tidy = (text) => String(text || "").replace(LANGUAGE_NOTE, "").replace(ASSIST_PROMO, "").replace(/\n{3,}/g, "\n\n").replace(/\n+---[ \t]*\s*$/, "").trim();

/**
 * The AI's key actions, if every number in them is one of the candidates' numbers; otherwise null and
 * the candidates go out as they are - a number the data does not hold must not reach the briefing.
 */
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
const forWindow = (query, window) => {
  const values = { FROM: window.from, TO: window.to, PREV_FROM: window.prevFrom, PREV_TO: window.prevTo, SAMPLING: window.sampling, BASE_SAMPLING: window.baseSampling };
  return query.replace(/\\{([A-Z_]+)\\}/g, (match, key) => key in values ? String(values[key]) : match);
};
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
      + "**" + t.baseline + ":** " + t.baselineValue + "  " + NL
      + "**" + t.sampling + ":** " + t.samplingValue(Number(window.sampling) || 1, Number(window.baseSampling) || 1000) + "  " + NL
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
  // The 7 days before are the usual; their logs read ten times sparser (7 days cost 0.7 of one).
  return { day, from: iso(start), to: iso(start + 86400000), prevFrom: iso(start - 7 * 86400000), prevTo: iso(start - 6 * 86400000), sampling, baseSampling: Math.min(10000, sampling * 10) };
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
  const sections = [markdown(header), markdown(briefing.top), markdown(briefing.kpi), markdown(t.summaryTitle + NL + NL + summary)];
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
  const parts = [header + (notebookUrl ? "  " + NL + "**" + t.notebook + ":** [" + t.notebookLink + "](" + notebookUrl + ")" : ""), briefing.top, briefing.kpi, t.summaryTitle + NL + NL + summary];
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

const SUMMARY_PROMPT = `Below are the findings of yesterday's operations briefing of a Dynatrace environment: what crossed a hard limit or differed from the environment's own usual (the same weekday last week and the 7 days before), ranked - crashes and long-open problems first, then signals meeting on one host or service, problems open at midnight, new or spiking problems and errors, service regressions, CPU, traffic changes. Each starts with its area in brackets and carries its numbers.

Pick the 3 to 5 that matter most for today and write each as one short bullet: what to look at first and why it stands out, keeping the item names and numbers exactly as given. Add no number, cause or item that is not in the findings, and do not call a cause certain.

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
  const values: Record<string, string> = { FROM: window("from"), TO: window("to"), PREV_FROM: window("prevFrom"), PREV_TO: window("prevTo"), SAMPLING: window("sampling"), BASE_SAMPLING: window("baseSampling") };
  return {
    action: "dynatrace.automations:execute-dql-query",
    description: QUERY_TITLES[name].English,
    input: { query: MB_QUERIES[name].replace(/\{([A-Z_]+)\}/g, (match, key: string) => values[key] ?? match) },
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
  "storage:entities:read", "storage:user.events:read", "davis-copilot:conversations:execute", "email:emails:send", "document:documents:write", "automation:workflows:read",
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
