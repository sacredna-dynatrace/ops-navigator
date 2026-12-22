import { useMemo } from "react";
import { useDql } from "@dynatrace-sdk/react-hooks";
import { LIFECYCLE_QUERY, SECURITY_QUERIES, type SecurityQueryName } from "../securityGenerated";
import { buildLifecycleFindings, type LifecycleStats } from "../securityLifecycle";
import { useLifecycleReference } from "./useLifecycleReference";
import { buildSecurityFindings, postureSummary, hostIndex, tagKeys, type SecFinding, type SecHostIndex, type SecRecord } from "../securitySignals";

/**
 * The Security page's window, from the same timeframe selector as the other pages (6 hours unless
 * changed). The access logs are the cost: read by exact file name (useWebSources) an hour of them was
 * 3.5 GB on tenant D, so a window up to 6 hours reads every line, up to 2 days 1 record in 10 and
 * anything longer 1 in 100 - counts become estimates and a rare attempt can be missed, which the page
 * says. The auth queries filter on exact fields and always read everything. Every query stops at the
 * administrator's scan limit (useSecuritySettings).
 */
export const webSamplingFor = (hours: number) => (hours <= 6 ? 1 : hours <= 48 ? 10 : 100);

/** new_patterns.dql's comparison span: the 3 days before the window, or the window's own length when longer. */
const BASE_SPAN_MIN = 3 * 24 * 3600000;
/** windows_auth.dql's span before the window: 24 hours, or the window's length when longer - per hour. */
const PREV_SPAN_MIN = 24 * 3600000;

export type ResolvedSecurityWindow = { from: string; to: string; prevFrom: string; prevHours: number; baseFrom: string; baseHours: number; hours: number; webSampling: number };

/** A resolved timeframe as the queries need it: the span before it is the "usual" to compare with. */
export const securityWindowOf = (timeframe: { from: string; to: string }): ResolvedSecurityWindow => {
  const fromMs = Date.parse(timeframe.from);
  const toMs = Date.parse(timeframe.to);
  const span = Math.max(60000, toMs - fromMs);
  const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
  const hours = span / 3600000;
  const base = Math.max(BASE_SPAN_MIN, span);
  const prev = Math.max(PREV_SPAN_MIN, span);
  return { from: iso(fromMs), to: iso(toMs), prevFrom: iso(fromMs - prev), prevHours: prev / 3600000, baseFrom: iso(fromMs - base), baseHours: base / 3600000, hours, webSampling: webSamplingFor(hours) };
};

/** "6시간", "3일" - the window's length for the sampling note. */
export const spanLabel = (hours: number) => (hours < 48 ? `${Math.round(hours * 10) / 10}시간` : `${Math.round((hours / 24) * 10) / 10}일`);

/** What the administrator set and the access log files found - the queries' other placeholders. */
export type SecurityQueryOptions = { scanLimitGB: number; patternMessages: boolean; webSources: string[]; authBuckets: string[] };
const DEFAULT_OPTIONS: SecurityQueryOptions = { scanLimitGB: 50, patternMessages: false, webSources: [], authBuckets: [] };

/** {AUTH_BUCKETS}: the auth log queries read only these buckets; none, every bucket. */
export const bucketParameter = (buckets: string[]) => (buckets.length > 0 ? `, bucket: {${buckets.map((name) => JSON.stringify(name)).join(", ")}}` : "");

/** web_access.dql's {WEB_SOURCES}: the file names as DQL strings; none matches nothing. */
export const sourceList = (sources: string[]) => (sources.length > 0 ? sources.map((source) => JSON.stringify(source)).join(", ") : '""');

export const forSecurityWindow = (query: string, window: ResolvedSecurityWindow, options: SecurityQueryOptions = DEFAULT_OPTIONS) => {
  const values: Record<string, string> = {
    FROM: window.from, TO: window.to, PREV_FROM: window.prevFrom, BASE_FROM: window.baseFrom, WEB_SAMPLING: String(window.webSampling),
    SCAN_LIMIT: String(options.scanLimitGB), WEB_SOURCES: sourceList(options.webSources), PATTERN_MESSAGES: options.patternMessages ? ', "/var/log/messages"' : "", AUTH_BUCKETS: bucketParameter(options.authBuckets),
  };
  return query.replace(/\{([A-Z_]+)\}/g, (match, key: string) => values[key] ?? match);
};

/** Each finding query's cap: the DQL ends in `limit 1000`, so a full result may have lost its tail. */
const FINDING_CAP = 1000;
const FINDING_LIMITS = { maxResultRecords: FINDING_CAP, maxResultBytes: 50_000_000 } as const;
const HOST_LIMITS = { maxResultRecords: 25000, maxResultBytes: 50_000_000 } as const;
/** lifecycle.dql: one row per runtime process and per host - half a MB for 877 processes on tenant D. */
const LIFECYCLE_CAP = 25000;
const LIFECYCLE_LIMITS = { maxResultRecords: LIFECYCLE_CAP, maxResultBytes: 100_000_000 } as const;

/** The page's queries: the briefing's, and the software lifecycle only the page runs. */
export type SecurityPageQuery = SecurityQueryName | "lifecycle";

export const SECURITY_QUERY_LABELS: Record<SecurityPageQuery, string> = {
  web_access: "웹 접근 로그",
  windows_auth: "Windows 보안 로그",
  linux_auth: "Linux 인증 로그",
  appsec: "Application Security",
  hosts: "호스트 태그",
  new_patterns: "처음 보는 로그 패턴",
  web_sources: "웹 로그 파일 목록",
  pattern_hours: "패턴 비교 기준 (새로 읽은 시간)",
  lifecycle: "S/W 수명주기",
};

/** What one query read, and whether it stopped at the scan limit (Grail returns what it read so far). */
export type SecurityScan = { name: SecurityQueryName; gb: number; capped: boolean };

/** scannedBytes from a query's metadata; the limit hit means scannedBytes reached it. */
export const scanOf = (name: SecurityQueryName, metadata: { grail?: { scannedBytes?: number } } | undefined, scanLimitGB: number): SecurityScan | null => {
  const bytes = Number(metadata?.grail?.scannedBytes);
  if (!Number.isFinite(bytes)) return null;
  return { name, gb: bytes / 1e9, capped: bytes >= scanLimitGB * 1e9 * 0.999 };
};

const recordsOf = (data: { records?: unknown[] } | undefined): SecRecord[] | null => (data ? ((data.records ?? []).filter((record): record is SecRecord => typeof record === "object" && record !== null)) : null);

export type SecuritySignals = {
  findings: SecFinding[];
  /** Security Posture Management's failed rules: not signals here, but the page says they exist. */
  posture: ReturnType<typeof postureSummary>;
  index: SecHostIndex;
  tagOptions: { key: string; hosts: number }[];
  isLoading: boolean;
  errors: Partial<Record<SecurityPageQuery, string>>;
  truncated: SecurityPageQuery[];
  /** What the lifecycle query saw; null until it answered. */
  lifecycle: LifecycleStats | null;
  /** The lifecycle table's refresh from endoflife.date: running, why it failed, and the button's call. */
  lifecycleTable: { isRefreshing: boolean; error: string | null; refresh: () => void };
  /** What each query read this time, for the page's cost line and the scan-limit notice. */
  scans: SecurityScan[];
  refetch: () => void;
};

/**
 * The page's findings. Each query fails on its own: a tenant without Windows hosts, or without access
 * to security events, still shows the rest. The host query stays outside any segment - it only names
 * groups, and a segment that filtered hosts away would leave findings without their owner.
 */
/**
 * `patterns`: new_patterns.dql's records when the page ran it (a click - it reads the window and the
 * comparison span before it), null when it did not.
 */
/**
 * `options`: null while the settings or the access log files are still coming - the queries wait, so
 * they do not run once with the defaults and again. No access log file found: the access-log query
 * does not run and counts as empty.
 */
export const useSecuritySignals = (window: ResolvedSecurityWindow, patterns: SecRecord[] | null, options: SecurityQueryOptions | null): SecuritySignals => {
  const ready = options !== null;
  const settings = options ?? DEFAULT_OPTIONS;
  const hasWeb = ready && settings.webSources.length > 0;
  const web = useDql({ query: forSecurityWindow(SECURITY_QUERIES.web_access, window, settings), ...FINDING_LIMITS }, { enabled: hasWeb });
  const windows = useDql({ query: forSecurityWindow(SECURITY_QUERIES.windows_auth, window, settings), ...FINDING_LIMITS }, { enabled: ready });
  const linux = useDql({ query: forSecurityWindow(SECURITY_QUERIES.linux_auth, window, settings), ...FINDING_LIMITS }, { enabled: ready });
  const appsec = useDql({ query: forSecurityWindow(SECURITY_QUERIES.appsec, window, settings), ...FINDING_LIMITS }, { enabled: ready });
  const hosts = useDql({ query: SECURITY_QUERIES.hosts, ...HOST_LIMITS, filterSegments: [] });
  // Not the window's: what runs now. Judged against today, so a version's end date passing shows on the next refresh.
  const lifecycleResult = useDql({ query: LIFECYCLE_QUERY, ...LIFECYCLE_LIMITS });
  const lifecycleTable = useLifecycleReference();
  const lifecycle = useMemo(() => {
    const records = recordsOf(lifecycleResult.data);
    return records && !lifecycleTable.isLoading ? buildLifecycleFindings(records, Date.now(), "Korean", lifecycleTable.reference) : null;
  }, [lifecycleResult.data, lifecycleTable.isLoading, lifecycleTable.reference]);

  const findings = useMemo(() => buildSecurityFindings({
    web: hasWeb ? recordsOf(web.data) ?? [] : [],
    windows: recordsOf(windows.data) ?? [],
    linux: recordsOf(linux.data) ?? [],
    appsec: recordsOf(appsec.data) ?? [],
    hours: window.hours,
    patterns: patterns ?? [],
    baseHours: window.baseHours,
    prevHours: window.prevHours,
  }, "Korean").findings.concat(lifecycle?.findings ?? []), [hasWeb, web.data, windows.data, linux.data, appsec.data, window.hours, patterns, window.baseHours, window.prevHours, lifecycle]);
  const index = useMemo(() => hostIndex(recordsOf(hosts.data) ?? []), [hosts.data]);
  const posture = useMemo(() => postureSummary(recordsOf(appsec.data)), [appsec.data]);
  const tagOptions = useMemo(() => tagKeys(index), [index]);

  const results = { ...(hasWeb ? { web_access: web } : {}), windows_auth: windows, linux_auth: linux, appsec, hosts };
  const errors: Partial<Record<SecurityPageQuery, string>> = {};
  const truncated: SecurityPageQuery[] = [];
  if (lifecycleResult.error) errors.lifecycle = lifecycleResult.error.message;
  if ((lifecycleResult.data?.records?.length ?? 0) >= LIFECYCLE_CAP) truncated.push("lifecycle");
  for (const [name, result] of Object.entries(results) as [SecurityQueryName, typeof web][]) {
    if (result.error) errors[name] = result.error.message;
    const count = result.data?.records?.length ?? 0;
    if (name !== "hosts" && count >= FINDING_CAP) truncated.push(name);
  }
  const scans = (Object.entries(results) as [SecurityQueryName, typeof web][])
    .filter(([name]) => name !== "hosts")
    .flatMap(([name, result]) => {
      const scan = result.data ? scanOf(name, result.data.metadata, settings.scanLimitGB) : null;
      return scan ? [scan] : [];
    });
  return {
    findings,
    posture,
    index,
    tagOptions,
    isLoading: !ready || (hasWeb && web.isLoading) || windows.isLoading || linux.isLoading || appsec.isLoading || lifecycleResult.isLoading || lifecycleTable.isLoading,
    errors,
    truncated,
    lifecycle: lifecycle?.stats ?? null,
    lifecycleTable: { isRefreshing: lifecycleTable.isRefreshing, error: lifecycleTable.error, refresh: lifecycleTable.refresh },
    scans,
    refetch: () => {
      if (hasWeb) void web.refetch();
      void windows.refetch();
      void linux.refetch();
      void appsec.refetch();
      void lifecycleResult.refetch();
    },
  };
};
