import { useState } from "react";

/**
 * The last result a query gave, held while the next one loads and when it fails. A relative
 * timeframe makes a new query on every refresh, and a new query starts without data: the whole
 * graph would blank out each time.
 */
export const useLastResult = <T>(data: T | undefined): T | undefined => {
  const [last, setLast] = useState(data);
  if (data !== undefined && data !== last) setLast(data);
  return data ?? last;
};

/**
 * As `useLastResult`, but an answer is held only for the selection it was asked under (`key`): through a
 * refresh it stands in, after another segment or tag was picked it does not.
 */
export const useLastResultFor = <T>(data: T | undefined, key: string): T | undefined => {
  const [last, setLast] = useState<{ key: string; data: T } | null>(null);
  if (data !== undefined && (last?.data !== data || last.key !== key)) setLast({ key, data });
  return data ?? (last?.key === key ? last.data : undefined);
};
