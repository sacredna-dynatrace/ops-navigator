import { useCallback, useMemo, useState } from "react";
import { getAppVersion, getCurrentUserDetails } from "@dynatrace-sdk/app-environment";
import { businessEventsClient } from "@dynatrace-sdk/client-classic-environment-v2";
import { useAppStates, useSetAppState, useSetUserAppState, useUserAppState } from "@dynatrace-sdk/react-hooks";

import type { SecFinding } from "../securitySignals";

/**
 * Who handled which security signal, kept in two places:
 * - app state (shared across users): the current state the page shows - at once, with no expiry and
 *   no Grail write permission needed. One key per signal, so two people marking two signals at once
 *   do not overwrite each other.
 * - Grail, a business event per change (TRIAGE_EVENT_TYPE): the history - who changed what to what,
 *   when, with the note - for DQL, dashboards and audits. It needs the user's storage:events:write
 *   permission and lives as long as the bizevents bucket keeps it (35 days by default); without the
 *   permission the state is still saved and the page says the history was not.
 */
export type TriageStatus = "ack" | "working" | "done" | "normal";
export type Triage = { status: TriageStatus; by: string; at: string; note: string; finding: string };

export const TRIAGE_LABELS: Record<TriageStatus | "new", string> = {
  new: "미확인",
  ack: "확인함",
  working: "조치 중",
  done: "조치 완료",
  normal: "정상(오탐)",
};
export const TRIAGE_ORDER: TriageStatus[] = ["ack", "working", "done", "normal"];

const PREFIX = "security-triage:";
export const TRIAGE_EVENT_TYPE = "ops-navigator.security.triage";

/** A triage change as a business event. Arrays become JSON text in Grail, so hosts are joined. */
export const triageEvent = (finding: SecFinding, triage: Triage, previous: TriageStatus | "new", id: string, appVersion: string) => ({
  specversion: "1.0",
  id,
  source: "ops-navigator",
  type: TRIAGE_EVENT_TYPE,
  time: new Date(triage.at),
  data: {
    "app.version": appVersion,
    "finding.key": finding.key,
    "finding.kind": finding.kind,
    "finding.title": finding.title,
    "finding.subject": finding.subject,
    "finding.severity": finding.severity,
    "finding.group": finding.group,
    "finding.hosts": finding.hosts.slice(0, 20).join(", "),
    "finding.count": Math.round(finding.count),
    "finding.last": finding.last,
    "triage.status": triage.status,
    "triage.previous_status": previous,
    "triage.by": triage.by,
    "triage.note": triage.note,
  },
});

/** FNV-1a: app state keys must stay short; a finding key holds log paths and account names. */
const hash = (text: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
};
export const triageKey = (findingKey: string) => PREFIX + hash(findingKey);

const parse = (value: unknown): Triage | null => {
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value) as Partial<Triage>;
    return parsed && typeof parsed.status === "string" && TRIAGE_ORDER.includes(parsed.status) ? { status: parsed.status, by: String(parsed.by ?? ""), at: String(parsed.at ?? ""), note: String(parsed.note ?? ""), finding: String(parsed.finding ?? "") } : null;
  } catch {
    return null;
  }
};

const currentUser = () => {
  try {
    const user = getCurrentUserDetails();
    return user.name || user.email || user.id;
  } catch {
    return "unknown";
  }
};

export const useSecurityTriage = () => {
  const states = useAppStates({ filter: `key starts-with '${PREFIX}'`, addFields: "value" });
  const setState = useSetAppState();
  // Saved here at once, so the page shows a change before the list comes back.
  const [local, setLocal] = useState<Record<string, Triage>>({});
  const byKey = useMemo(() => {
    const map: Record<string, Triage> = {};
    for (const entry of states.data ?? []) {
      const triage = parse(entry.value);
      if (triage) map[entry.key] = triage;
    }
    return { ...map, ...local };
  }, [states.data, local]);

  const triageOf = useCallback((findingKey: string): Triage | null => byKey[triageKey(findingKey)] ?? null, [byKey]);

  // Grail history: the events sent from this page that a query may not return yet, and the last failure.
  const [pending, setPending] = useState<{ id: string; finding: string; triage: Triage; previous: TriageStatus | "new" }[]>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const save = useCallback(async (finding: SecFinding, status: TriageStatus, note: string) => {
    const triage: Triage = { status, by: currentUser(), at: new Date().toISOString(), note: note.trim().slice(0, 500), finding: finding.key };
    const key = triageKey(finding.key);
    const previous = byKey[key]?.status ?? "new";
    const id = `ops-navigator-triage-${hash(finding.key)}-${String(Date.now())}`;
    setLocal((value) => ({ ...value, [key]: triage }));
    setPending((value) => [...value, { id, finding: finding.key, triage, previous }]);
    let version: string;
    try {
      version = getAppVersion();
    } catch {
      version = "";
    }
    // The two writes stand apart: a user without Grail write permission still saves the state.
    const [state, history] = await Promise.allSettled([
      setState.execute({ key, body: { value: JSON.stringify(triage) } }),
      businessEventsClient.ingest({ type: "application/cloudevent+json", body: triageEvent(finding, triage, previous, id, version) }),
    ]);
    setHistoryError(history.status === "rejected" ? (history.reason instanceof Error ? history.reason.message : String(history.reason)) : null);
    if (state.status === "rejected") throw state.reason instanceof Error ? state.reason : new Error(String(state.reason));
  }, [setState, byKey]);

  // One object while nothing changed: the page's table drops its active row when its data is rebuilt.
  const isLoading = states.isLoading;
  const error = states.error?.message ?? setState.error?.message ?? null;
  const isSaving = setState.isLoading;
  return useMemo(() => ({ triageOf, save, isLoading, error, isSaving, pending, historyError }), [triageOf, save, isLoading, error, isSaving, pending, historyError]);
};

/** The user's own choices on the page: what to group by, where a host without it goes, and which groups are theirs. Per user. */
export type SecurityPrefs = { groupBy: string; fallback?: string; myGroups: string[] };
const PREFS_KEY = "security-prefs";

export const useSecurityPrefs = () => {
  const state = useUserAppState({ key: PREFS_KEY });
  const setState = useSetUserAppState();
  const [local, setLocal] = useState<SecurityPrefs | null>(null);
  const stored = useMemo<SecurityPrefs>(() => {
    try {
      const parsed = JSON.parse(state.data?.value ?? "{}") as Partial<SecurityPrefs>;
      return { groupBy: typeof parsed.groupBy === "string" ? parsed.groupBy : "", fallback: typeof parsed.fallback === "string" ? parsed.fallback : "", myGroups: Array.isArray(parsed.myGroups) ? parsed.myGroups.map(String) : [] };
    } catch {
      return { groupBy: "", myGroups: [] };
    }
  }, [state.data]);
  const prefs = local ?? stored;
  const update = useCallback((next: SecurityPrefs) => {
    setLocal(next);
    void setState.execute({ key: PREFS_KEY, body: { value: JSON.stringify(next) } });
  }, [setState]);
  return { prefs, update };
};
