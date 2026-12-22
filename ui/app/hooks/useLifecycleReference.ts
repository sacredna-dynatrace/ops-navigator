import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { functions } from "@dynatrace-sdk/app-utils";
import { useAppState, useSetAppState } from "@dynatrace-sdk/react-hooks";
import { LIFECYCLE_BUNDLED, mergeReference, type LifecycleReference } from "../securityLifecycle";

/** Shared by every user: one fetch a week serves the tenant. */
const KEY = "security-lifecycle-table";
const REFRESH_MS = 7 * 86400000;

type Stored = { asOf: string; fetchedAt: string; tables: unknown };

const parseStored = (value: string | undefined): Stored | null => {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Partial<Stored>;
    return typeof parsed.asOf === "string" && typeof parsed.fetchedAt === "string" ? { asOf: parsed.asOf, fetchedAt: parsed.fetchedAt, tables: parsed.tables } : null;
  } catch {
    return null;
  }
};

export type LifecycleReferenceState = {
  /** The table to judge by: fetched products over the bundled ones; the bundled table until one arrives. */
  reference: LifecycleReference;
  /** Waiting for app state, or for the first fetch when none is stored. */
  isLoading: boolean;
  isRefreshing: boolean;
  /** Why the last fetch failed (outbound connections, endoflife.date down); the stored or bundled table is used. */
  error: string | null;
  refresh: () => void;
};

/**
 * The S/W 수명주기 reference table: endoflife.date fetched by the lifecycle-table app function and kept in
 * app state for every user. Fetched again when a week old; a fetch that fails keeps the last table.
 */
export const useLifecycleReference = (): LifecycleReferenceState => {
  const state = useAppState({ key: KEY });
  const setState = useSetAppState();
  const stored = useMemo(() => parseStored(state.data?.value), [state.data]);
  const [local, setLocal] = useState<Stored | null>(null);
  const [isRefreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  const current = local ?? stored;

  const refresh = useCallback(() => {
    setRefreshing(true);
    setError(null);
    functions.call("lifecycle-table").then(async (response) => {
      const answer = (await response.json()) as { asOf?: string; tables?: Record<string, unknown>; failed?: Record<string, string> };
      const fetched = Object.keys(answer.tables ?? {}).length;
      if (!answer.asOf || fetched === 0) {
        // Nothing came back: most often endoflife.date is not on the tenant's outbound list.
        const first = Object.values(answer.failed ?? {})[0];
        throw new Error(first ?? "no product answered");
      }
      const next: Stored = { asOf: answer.asOf, fetchedAt: new Date().toISOString(), tables: answer.tables };
      setLocal(next);
      // A user without app-state write permission still gets the table for this visit.
      await setState.execute({ key: KEY, body: { value: JSON.stringify(next) } }).catch(() => undefined);
    }).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => setRefreshing(false));
  }, [setState]);

  // Missing (a 404 is an error here) or a week old: fetch once per visit, and again on refresh().
  const settled = !state.isLoading;
  const stale = current === null || Date.now() - Date.parse(current.fetchedAt) > REFRESH_MS;
  useEffect(() => {
    if (!settled || !stale || started.current) return;
    started.current = true;
    refresh();
  }, [settled, stale, refresh]);

  const reference = useMemo(() => (current ? mergeReference(current.asOf, current.tables) : LIFECYCLE_BUNDLED), [current]);
  // Only the first fetch is waited for: a stale stored table judges meanwhile, and a failure falls back.
  const isLoading = !settled || (current === null && isRefreshing);
  return { reference, isLoading, isRefreshing, error, refresh };
};
