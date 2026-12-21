import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { queryExecutionClient } from "@dynatrace-sdk/client-query";
import { useAppState, useSetAppState, useSettingsV2 } from "@dynatrace-sdk/react-hooks";
import { SECURITY_QUERIES } from "../securityGenerated";

/** The app settings schema in settings/schemas/security.schema.json (edited in settings/general.widget.tsx). */
export const SECURITY_SCHEMA_ID = "security";
export const DEFAULT_SCAN_LIMIT_GB = 50;

export type SecuritySettings = {
  /** Each Security page query stops after reading this many GB (scanLimitGBytes). */
  scanLimitGB: number;
  /** Whether new_patterns.dql reads /var/log/messages too (read whole: 15 GB a day on tenant D). */
  patternMessages: boolean;
  /** The buckets holding the auth logs; the auth queries read only these. Empty: every bucket. */
  authBuckets: string[];
  /** True until the settings came back (or failed): the queries wait, so they do not run twice. */
  isLoading: boolean;
};

/**
 * What the customer's administrator set for the Security page. A failed read (no permission, the
 * schema not deployed yet) gives the defaults - the page must still work.
 */
export const useSecuritySettings = (): SecuritySettings => {
  const { data, isLoading, error } = useSettingsV2({ schemaId: SECURITY_SCHEMA_ID });
  const value = data?.items[0]?.value as { scanLimitGB?: unknown; patternMessages?: unknown; authBuckets?: unknown } | undefined;
  const limit = Number(value?.scanLimitGB);
  // One array per setting value: the queries' options depend on it.
  const rawBuckets = typeof value?.authBuckets === "string" ? value.authBuckets : "";
  const authBuckets = useMemo(() => bucketNames(rawBuckets), [rawBuckets]);
  return {
    scanLimitGB: Number.isFinite(limit) && limit >= 1 ? limit : DEFAULT_SCAN_LIMIT_GB,
    patternMessages: value?.patternMessages === true,
    authBuckets,
    isLoading: isLoading && error === undefined,
  };
};

/** Bucket names from the setting ("security_logs, default_logs"); anything else is left out. */
export const bucketNames = (value: unknown): string[] => [...new Set((typeof value === "string" ? value : "").split(/[\s,]+/).filter((name) => /^[A-Za-z0-9_-]{1,100}$/.test(name)))];

const SOURCES_KEY = "security-web-sources";
/** The list is looked for again after a week; a file not seen for 30 days leaves it. */
const REFRESH_MS = 7 * 86400000;
const KEEP_MS = 30 * 86400000;

type StoredSources = { updatedAt: string; sources: Record<string, string> };

const parseStored = (value: string | undefined): StoredSources | null => {
  try {
    const parsed = JSON.parse(value ?? "") as Partial<StoredSources>;
    if (typeof parsed.updatedAt !== "string" || typeof parsed.sources !== "object" || parsed.sources === null) return null;
    return { updatedAt: parsed.updatedAt, sources: Object.fromEntries(Object.entries(parsed.sources).filter(([, seen]) => typeof seen === "string")) };
  } catch {
    return null;
  }
};

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * web_sources.dql for the last 7 days, 1 record in 1000: the access log files by name. On tenant D that
 * was 2.5 GB and 77 files, against 1.6 GB and 64 files for a day at 1 in 100 - a quiet file shows up
 * somewhere in a week.
 */
const findSources = async (scanLimitGB: number): Promise<{ sources: string[]; scannedBytes: number }> => {
  const now = Date.now();
  const query = SECURITY_QUERIES.web_sources.replace("{FROM}", iso(now - 7 * 86400000)).replace("{TO}", iso(now)).replace("{SCAN_LIMIT}", String(scanLimitGB)).replace("{SOURCE_SAMPLING}", "1000");
  let response = await queryExecutionClient.queryExecute({ body: { query, requestTimeoutMilliseconds: 30_000, maxResultRecords: 1000 } });
  while (response.state === "RUNNING" && response.requestToken) {
    response = await queryExecutionClient.queryPoll({ requestToken: response.requestToken, requestTimeoutMilliseconds: 10_000 });
  }
  const sources = (response.result?.records ?? []).flatMap((record) => {
    const source = record?.["log.source"];
    return typeof source === "string" && source !== "" ? [source] : [];
  });
  return { sources, scannedBytes: Number(response.result?.metadata?.grail?.scannedBytes ?? 0) };
};

export type WebSources = {
  /** The access log files web_access.dql reads; null while not known yet. */
  sources: string[] | null;
  updatedAt: string | null;
  isRefreshing: boolean;
  error: string | null;
  /** Look for the files again now (a new server, a renamed log). */
  refresh: () => void;
};

/**
 * The environment's access log files by exact name, kept in app state for every user: web_access.dql
 * filters on them, which reads a fraction of what wildcards read (tenant D: 3.5 GB an hour against 28.5).
 * Looked for again when a week old; files seen before stay for 30 days, so a sample that missed a quiet
 * file once does not drop it.
 */
export const useWebSources = (scanLimitGB: number, enabled: boolean): WebSources => {
  const state = useAppState({ key: SOURCES_KEY });
  const setState = useSetAppState();
  const stored = useMemo(() => parseStored(state.data?.value), [state.data]);
  const [local, setLocal] = useState<StoredSources | null>(null);
  const [isRefreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  const current = local ?? stored;

  const refresh = useCallback(() => {
    setRefreshing(true);
    setError(null);
    findSources(scanLimitGB).then(async ({ sources }) => {
      const now = Date.now();
      const kept = Object.entries(current?.sources ?? {}).filter(([, seen]) => now - Date.parse(seen) < KEEP_MS);
      const next: StoredSources = { updatedAt: iso(now), sources: { ...Object.fromEntries(kept), ...Object.fromEntries(sources.map((source) => [source, iso(now)])) } };
      setLocal(next);
      // A user without app-state write permission still gets the list for this visit.
      await setState.execute({ key: SOURCES_KEY, body: { value: JSON.stringify(next) } }).catch(() => undefined);
    }, (reason: unknown) => {
      setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => setRefreshing(false));
  }, [scanLimitGB, current, setState]);

  // Missing (a 404 is an error here) or a week old: look once per visit, and again on refresh().
  const settled = enabled && !state.isLoading;
  const stale = current === null || Date.now() - Date.parse(current.updatedAt) > REFRESH_MS;
  useEffect(() => {
    if (!settled || !stale || started.current) return;
    started.current = true;
    refresh();
  }, [settled, stale, refresh]);

  const kept = useMemo(() => (current ? Object.keys(current.sources).sort() : []), [current]);
  // A stale list waits for the new one (the access-log query would otherwise run twice); a failed
  // search falls back to what was kept - nothing kept, the query reads no file and the page says why.
  const sources = !settled ? null : !stale ? kept : error !== null ? kept : null;
  return { sources, updatedAt: current?.updatedAt ?? null, isRefreshing, error, refresh };
};
