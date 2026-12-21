import { stateClient } from "@dynatrace-sdk/client-state";
import { forSecurityWindow, scanOf, type ResolvedSecurityWindow, type SecurityQueryOptions, type SecurityScan } from "./hooks/useSecuritySignals";
import { SECURITY_QUERIES } from "./securityGenerated";
import {
  nextPatternHours, parsePatternHours, patternBaseline, patternHostsSeen, patternSettings, planPatternRead, withPatternBaseline,
  PATTERN_HOURS_CAP, PATTERN_STATE_KEY,
} from "./securityPatternBaseline";

type RunQuery = (query: string, maxResultRecords: number, maxResultBytes?: number) => Promise<{ records: Record<string, unknown>[]; metadata?: { grail?: { scannedBytes?: number } } }>;

export type PatternScanResult = {
  records: Record<string, unknown>[];
  /** Both queries together: what the search read, and whether either stopped at the scan limit. */
  scan: SecurityScan | null;
  /** Hours of the span before the window read now (the rest came from the stored hours). */
  gapHours: number;
  /** Whether the stored hours were used, and whether this search stored new ones. */
  reused: boolean;
  stored: boolean;
};

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * "처음 보는 패턴 찾기": new_patterns.dql over the window only, and pattern_hours.dql over the hours
 * before it that are not stored yet (securityPatternBaseline.ts). The first search on an environment
 * reads the window and the 3 days before it, as before; the next ones the window and the gap since.
 * A user who may not write app state still gets the search, only not the saving.
 */
export const scanPatterns = async (window: ResolvedSecurityWindow, options: SecurityQueryOptions, runQuery: RunQuery): Promise<PatternScanResult> => {
  const settings = patternSettings(options.patternMessages, options.authBuckets);
  const stored = await stateClient.getAppState({ key: PATTERN_STATE_KEY }).then((state) => parsePatternHours(state.value), () => null);
  const read = planPatternRead(stored, settings, Date.parse(window.from), Date.parse(window.baseFrom));
  const hasGap = read.gapFrom < read.gapTo;
  const [current, gap] = await Promise.all([
    runQuery(forSecurityWindow(SECURITY_QUERIES.new_patterns, { ...window, baseFrom: window.from }, options), 1000),
    hasGap
      ? runQuery(forSecurityWindow(SECURITY_QUERIES.pattern_hours, { ...window, from: iso(read.gapFrom), to: iso(read.gapTo) }, options), PATTERN_HOURS_CAP, 50_000_000)
      : Promise.resolve({ records: [], metadata: undefined }),
  ]);
  const currentScan = scanOf("new_patterns", current.metadata, options.scanLimitGB);
  const gapScan = hasGap ? scanOf("pattern_hours", gap.metadata, options.scanLimitGB) : null;
  const complete = !gapScan?.capped && gap.records.length < PATTERN_HOURS_CAP;
  const baseline = patternBaseline(read, gap.records);
  const next = nextPatternHours(read, gap.records, settings, complete, stored);
  const saved = next
    ? await stateClient.setAppState({ key: PATTERN_STATE_KEY, body: { value: JSON.stringify(next) } }).then(() => true, () => false)
    : false;
  const scans = [currentScan, gapScan].filter((scan): scan is SecurityScan => scan !== null);
  return {
    records: withPatternBaseline(current.records, baseline, complete ? patternHostsSeen(read, gap.records) : null),
    scan: scans.length > 0 ? { name: "new_patterns", gb: scans.reduce((sum, scan) => sum + scan.gb, 0), capped: scans.some((scan) => scan.capped) || !complete } : null,
    gapHours: (read.gapTo - read.gapFrom) / 3_600_000,
    reused: read.reuse !== null,
    stored: saved,
  };
};
