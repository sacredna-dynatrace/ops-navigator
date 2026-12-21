/**
 * "처음 보는 패턴 찾기" compares the window with the span before it (3 days, or the window's length when
 * longer). Reading that span was the cost: Grail reads about as much for a rare Windows event as for
 * every log line (tenant D, 6 hours: 2.9 GB for 108 lines, 4.2 GB for every auth line), so a search read
 * the window and 3 days - about 40 GB. The page now keeps each pattern's count per hour in app state for
 * every user (pattern_hours.dql) and reads only the window and the hours since the last search.
 *
 * No imports: scripts/security-check.mjs runs this file as it is.
 *
 * What is kept: complete hours only (a window starting at 12:28 stores up to 12:00), for the last 10
 * days, at most 5000 patterns (more, and nothing is stored). A stored span made with other settings (/var/log/messages, buckets) is
 * not used. A read that stopped at the scan limit or the record cap is used for this search but not
 * stored, so a gap never sits inside the stored hours.
 */
const HOUR = 3_600_000;

export const PATTERN_STATE_KEY = "security-pattern-hours";
/** Hours kept: a 7-day window and its 7 days before need 14; 10 days covers the 3-day span with room. */
export const PATTERN_KEEP_HOURS = 10 * 24;
export const PATTERN_MAX_KEYS = 5000;
/** pattern_hours.dql ends in `limit 50000`: a result this long may have lost hours. */
export const PATTERN_HOURS_CAP = 50_000;

/** The stored hours: [from, to) as hour numbers (ms / 1 hour); per pattern, a known-line flag and counts by hour. */
export type PatternHoursState = {
  v: 2; settings: string; from: number; to: number; keys: Record<string, { k?: 1; h: Record<string, number> }>;
  /** Windows hosts with any line in the stored hours: the first and last hour. */
  hosts: Record<string, [number, number]>;
};

/** What one search reads: the stored hours it reuses, and the gap [gapFrom, gapTo) it queries (ms). */
export type PatternRead = { reuse: PatternHoursState | null; baseFrom: number; gapFrom: number; gapTo: number };

type Row = Record<string, unknown>;

const num = (value: unknown) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const text = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");

/** One pattern: the program or Windows log, the template or event id, a System log event's provider, and the host group. */
export const patternKey = (row: Row) => [text(row.prog), text(row.t), text(row.provider), text(row.group)].join("\t");
const names = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item !== "") : []);

/** The settings a stored span depends on: lines read with other settings are other counts. */
export const patternSettings = (patternMessages: boolean, buckets: string[]) => JSON.stringify([patternMessages, [...buckets].sort()]);

export const parsePatternHours = (value: unknown): PatternHoursState | null => {
  try {
    const parsed = (typeof value === "string" ? JSON.parse(value) : value) as Partial<PatternHoursState> | null;
    if (!parsed || parsed.v !== 2 || typeof parsed.hosts !== "object" || parsed.hosts === null || typeof parsed.settings !== "string" || !Number.isInteger(parsed.from) || !Number.isInteger(parsed.to) || typeof parsed.keys !== "object" || parsed.keys === null) return null;
    return parsed as PatternHoursState;
  } catch {
    return null;
  }
};

/**
 * The stored hours are used when made with the same settings and reaching back to the span's first hour
 * without a hole; then only the hours after them are read. Otherwise the whole span is read.
 */
export const planPatternRead = (stored: PatternHoursState | null, settings: string, fromMs: number, baseFromMs: number): PatternRead => {
  const firstHour = Math.floor(baseFromMs / HOUR);
  const usable = stored !== null && stored.settings === settings && stored.from <= firstHour && stored.to >= firstHour;
  const gapFrom = usable ? Math.min(fromMs, stored.to * HOUR) : Math.min(fromMs, firstHour * HOUR);
  return { reuse: usable ? stored : null, baseFrom: firstHour * HOUR, gapFrom, gapTo: fromMs };
};

const hourOf = (value: unknown) => {
  const ms = typeof value === "number" ? value : Date.parse(text(value));
  return Number.isFinite(ms) ? Math.floor(ms / HOUR) : NaN;
};

/** Each pattern's lines in the span before the window, and whether any of them is one the other queries judge. */
export const patternBaseline = (read: PatternRead, gapRows: Row[]): Map<string, { before: number; known: boolean }> => {
  const baseline = new Map<string, { before: number; known: boolean }>();
  const add = (key: string, count: number, known: boolean) => {
    const current = baseline.get(key) ?? { before: 0, known: false };
    baseline.set(key, { before: current.before + count, known: current.known || known });
  };
  if (read.reuse) {
    const first = read.baseFrom / HOUR;
    const end = read.gapFrom / HOUR;
    for (const [key, entry] of Object.entries(read.reuse.keys)) {
      let count = 0;
      for (const [hour, value] of Object.entries(entry.h)) if (Number(hour) >= first && Number(hour) < end) count += num(value);
      if (count > 0) add(key, count, entry.k === 1);
    }
  }
  for (const row of gapRows) add(patternKey(row), num(row.n), num(row.known) > 0);
  return baseline;
};

/** The Windows hosts that logged anything in the span before the window. */
export const patternHostsSeen = (read: PatternRead, gapRows: Row[]): Set<string> => {
  const seen = new Set(gapRows.flatMap((row) => names(row.hosts)));
  if (read.reuse) {
    const first = read.baseFrom / HOUR;
    const end = read.gapFrom / HOUR;
    for (const [host, [from, to]] of Object.entries(read.reuse.hosts)) if (from < end && to >= first) seen.add(host);
  }
  return seen;
};

/**
 * new_patterns.dql's window records (read with BASE_FROM = FROM, so "before" is 0) with the span before
 * them from the baseline. A pattern known in the span counts as known, as in the query over both. Of
 * the window's hosts, newHosts keeps those without a line in the span; `seen` null (the span was not
 * read whole) keeps none.
 */
export const withPatternBaseline = (records: Row[], baseline: Map<string, { before: number; known: boolean }>, seen: Set<string> | null): Row[] =>
  records.map((record) => {
    const base = baseline.get(patternKey(record));
    const newHosts = seen ? names(record.newHosts).filter((host) => !seen.has(host)) : [];
    return base ? { ...record, newHosts, before: base.before, knownLines: num(record.knownLines) + (base.known ? 1 : 0) } : { ...record, newHosts };
  });

/**
 * The hours to store after a search, or null to keep what is stored: the read was incomplete, it adds
 * nothing, or it would move a newer stored span back (a window in the past).
 */
export const nextPatternHours = (read: PatternRead, gapRows: Row[], settings: string, complete: boolean, current: PatternHoursState | null): PatternHoursState | null => {
  if (!complete) return null;
  const to = Math.floor(read.gapTo / HOUR);
  const from0 = read.reuse ? read.reuse.from : Math.floor(read.gapFrom / HOUR);
  if (to <= from0) return null;
  if (current && current.settings === settings && current.to >= to) return null;
  const from = Math.max(from0, to - PATTERN_KEEP_HOURS);
  const keys: Record<string, { k?: 1; h: Record<string, number> }> = {};
  const put = (key: string, hour: number, count: number, known: boolean) => {
    if (!(hour >= from && hour < to) || count <= 0) return;
    const entry = keys[key] ?? (keys[key] = { h: {} });
    entry.h[hour] = (entry.h[hour] ?? 0) + count;
    if (known) entry.k = 1;
  };
  if (read.reuse) for (const [key, entry] of Object.entries(read.reuse.keys)) for (const [hour, count] of Object.entries(entry.h)) put(key, Number(hour), num(count), entry.k === 1);
  for (const row of gapRows) put(patternKey(row), hourOf(row.hour), num(row.n), num(row.known) > 0);
  // Dropping a pattern would make it "new" again: too many, and the next search reads the span again.
  if (Object.keys(keys).length > PATTERN_MAX_KEYS) return null;
  const hosts: Record<string, [number, number]> = {};
  const see = (host: string, first: number, last: number) => {
    if (last < from || first >= to) return;
    const known = hosts[host];
    hosts[host] = known ? [Math.min(known[0], first), Math.max(known[1], last)] : [first, last];
  };
  if (read.reuse) for (const [host, [first, last]] of Object.entries(read.reuse.hosts)) see(host, first, last);
  for (const row of gapRows) for (const host of names(row.hosts)) see(host, hourOf(row.hour), hourOf(row.hour));
  return { v: 2, settings, from, to, keys, hosts };
};
