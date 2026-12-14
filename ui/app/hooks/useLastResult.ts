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
