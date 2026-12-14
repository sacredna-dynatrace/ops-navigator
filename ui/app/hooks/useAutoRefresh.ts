import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The auto-refresh schedule of one page. Each refresh is timed from the last one, whoever asked for
 * it: pressing Refresh, or picking another timeframe, starts the wait over, so a page never reruns
 * all its queries seconds after the user just did.
 */
export const useAutoRefresh = (refreshedAt: number, refresh: () => void) => {
  const [schedule, setSchedule] = useState<{ intervalMs: number | null; since: number }>({ intervalMs: null, since: 0 });
  const { intervalMs, since } = schedule;
  /** When the next refresh is due, epoch ms. Turning it on counts from that moment, not from an old load. */
  const nextAt = intervalMs === null ? null : Math.max(since, refreshedAt) + intervalMs;

  // Through a ref: `refresh` is a new function on most renders, and must not restart the wait.
  const refreshRef = useRef(refresh);
  useEffect(() => { refreshRef.current = refresh; }, [refresh]);
  useEffect(() => {
    if (nextAt === null) return undefined;
    const timer = setTimeout(() => refreshRef.current(), Math.max(0, nextAt - Date.now()));
    return () => clearTimeout(timer);
  }, [nextAt]);

  const setIntervalMs = useCallback((value: number | null) => setSchedule({ intervalMs: value, since: Date.now() }), []);
  return { intervalMs, setIntervalMs, nextAt };
};
