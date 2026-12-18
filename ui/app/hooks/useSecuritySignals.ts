import { useMemo } from "react";
import { useDql } from "@dynatrace-sdk/react-hooks";
import { SECURITY_QUERIES, type SecurityQueryName } from "../securityGenerated";
import { buildSecurityFindings, hostIndex, tagKeys, type SecFinding, type SecHostIndex, type SecRecord } from "../securitySignals";

/**
 * The Security page's windows. The access logs are the cost: a day of them was 113 GB to read on
 * tenant D (36 GB at 1/10 with the line split), so a day reads 1 record in 10 and a week 1 in 100 -
 * counts become estimates and a rare attempt can be missed, which the page says. Up to 6 hours reads
 * every line. The auth queries filter on exact fields and always read everything.
 */
export const SECURITY_WINDOWS = [
  { value: "1h", label: "1시간", hours: 1, webSampling: 1 },
  { value: "6h", label: "6시간", hours: 6, webSampling: 1 },
  { value: "24h", label: "24시간", hours: 24, webSampling: 10 },
  { value: "7d", label: "7일", hours: 168, webSampling: 100 },
] as const;
export type SecurityWindow = (typeof SECURITY_WINDOWS)[number];

export type ResolvedSecurityWindow = { from: string; to: string; prevFrom: string; hours: number; webSampling: number };

/** The window fixed at the moment of the refresh, so every query reads the same span. */
export const resolveSecurityWindow = (window: SecurityWindow, at: number): ResolvedSecurityWindow => {
  const to = Math.floor(at / 60000) * 60000;
  const from = to - window.hours * 3600000;
  const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
  return { from: iso(from), to: iso(to), prevFrom: iso(from - window.hours * 3600000), hours: window.hours, webSampling: window.webSampling };
};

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
