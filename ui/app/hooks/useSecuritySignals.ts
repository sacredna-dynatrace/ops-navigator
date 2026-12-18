import { useMemo } from "react";
import { useDql } from "@dynatrace-sdk/react-hooks";
import { SECURITY_QUERIES, type SecurityQueryName } from "../securityGenerated";
import { buildSecurityFindings, hostIndex, tagKeys, type SecFinding, type SecHostIndex, type SecRecord } from "../securitySignals";

/**
 * The Security page's window, from the same timeframe selector as the other pages. The access logs
 * are the cost: a day of them was 113 GB to read on tenant D (36 GB at 1/10 with the line split), so
 * a window up to 6 hours reads every line, up to 2 days 1 record in 10 and anything longer 1 in 100 -
 * counts become estimates and a rare attempt can be missed, which the page says. The auth queries
 * filter on exact fields and always read everything.
 */
export const webSamplingFor = (hours: number) => (hours <= 6 ? 1 : hours <= 48 ? 10 : 100);

export type ResolvedSecurityWindow = { from: string; to: string; prevFrom: string; hours: number; webSampling: number };

/** A resolved timeframe as the queries need it: the span before it is the "usual" to compare with. */
export const securityWindowOf = (timeframe: { from: string; to: string }): ResolvedSecurityWindow => {
  const fromMs = Date.parse(timeframe.from);
  const toMs = Date.parse(timeframe.to);
  const span = Math.max(60000, toMs - fromMs);
  const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
  const hours = span / 3600000;
  return { from: iso(fromMs), to: iso(toMs), prevFrom: iso(fromMs - span), hours, webSampling: webSamplingFor(hours) };
};

/** "6시간", "3일" - the window's length for the sampling note. */
export const spanLabel = (hours: number) => (hours < 48 ? `${Math.round(hours * 10) / 10}시간` : `${Math.round((hours / 24) * 10) / 10}일`);

export const forSecurityWindow = (query: string, window: ResolvedSecurityWindow) => {
  const values: Record<string, string> = { FROM: window.from, TO: window.to, PREV_FROM: window.prevFrom, WEB_SAMPLING: String(window.webSampling) };
  return query.replace(/\{([A-Z_]+)\}/g, (match, key: string) => values[key] ?? match);
};

/** Each finding query's cap: the DQL ends in `limit 1000`, so a full result may have lost its tail. */
const FINDING_CAP = 1000;
const FINDING_LIMITS = { maxResultRecords: FINDING_CAP, maxResultBytes: 50_000_000 } as const;
const HOST_LIMITS = { maxResultRecords: 25000, maxResultBytes: 50_000_000 } as const;

export const SECURITY_QUERY_LABELS: Record<SecurityQueryName, string> = {
  web_access: "웹 접근 로그",
  windows_auth: "Windows 보안 로그",
  linux_auth: "Linux 인증 로그",
  appsec: "Application Security",
  hosts: "호스트 태그",
};

const recordsOf = (data: { records?: unknown[] } | undefined): SecRecord[] | null => (data ? ((data.records ?? []).filter((record): record is SecRecord => typeof record === "object" && record !== null)) : null);

export type SecuritySignals = {
  findings: SecFinding[];
  index: SecHostIndex;
  tagOptions: { key: string; hosts: number }[];
  isLoading: boolean;
  errors: Partial<Record<SecurityQueryName, string>>;
  truncated: SecurityQueryName[];
  refetch: () => void;
};

/**
 * The page's findings. Each query fails on its own: a tenant without Windows hosts, or without access
 * to security events, still shows the rest. The host query stays outside any segment - it only names
 * groups, and a segment that filtered hosts away would leave findings without their owner.
 */
export const useSecuritySignals = (window: ResolvedSecurityWindow): SecuritySignals => {
  const web = useDql({ query: forSecurityWindow(SECURITY_QUERIES.web_access, window), ...FINDING_LIMITS });
  const windows = useDql({ query: forSecurityWindow(SECURITY_QUERIES.windows_auth, window), ...FINDING_LIMITS });
  const linux = useDql({ query: forSecurityWindow(SECURITY_QUERIES.linux_auth, window), ...FINDING_LIMITS });
  const appsec = useDql({ query: forSecurityWindow(SECURITY_QUERIES.appsec, window), ...FINDING_LIMITS });
  const hosts = useDql({ query: SECURITY_QUERIES.hosts, ...HOST_LIMITS, filterSegments: [] });

  const findings = useMemo(() => buildSecurityFindings({
    web: recordsOf(web.data) ?? [],
    windows: recordsOf(windows.data) ?? [],
    linux: recordsOf(linux.data) ?? [],
    appsec: recordsOf(appsec.data) ?? [],
    hours: window.hours,
  }, "Korean").findings, [web.data, windows.data, linux.data, appsec.data, window.hours]);
  const index = useMemo(() => hostIndex(recordsOf(hosts.data) ?? []), [hosts.data]);
  const tagOptions = useMemo(() => tagKeys(index), [index]);

  const results = { web_access: web, windows_auth: windows, linux_auth: linux, appsec, hosts };
  const errors: Partial<Record<SecurityQueryName, string>> = {};
  const truncated: SecurityQueryName[] = [];
  for (const [name, result] of Object.entries(results) as [SecurityQueryName, typeof web][]) {
    if (result.error) errors[name] = result.error.message;
    const count = result.data?.records?.length ?? 0;
    if (name !== "hosts" && count >= FINDING_CAP) truncated.push(name);
  }
  return {
    findings,
    index,
    tagOptions,
    isLoading: web.isLoading || windows.isLoading || linux.isLoading || appsec.isLoading,
    errors,
    truncated,
    refetch: () => {
      void web.refetch();
      void windows.refetch();
      void linux.refetch();
      void appsec.refetch();
    },
  };
};
