import { useCallback, useMemo, useState } from "react";
import { getCurrentUserDetails } from "@dynatrace-sdk/app-environment";
import { useAppStates, useSetAppState, useSetUserAppState, useUserAppState } from "@dynatrace-sdk/react-hooks";

/**
 * Who handled which security signal, kept for everyone (app state, shared across users): the
 * developers and owners see each other's "in progress" and "done". One key per signal, so two people
 * marking two signals at once do not overwrite each other. No expiry is set - states stay until
 * changed.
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

  const save = useCallback(async (findingKey: string, status: TriageStatus, note: string) => {
    const triage: Triage = { status, by: currentUser(), at: new Date().toISOString(), note: note.trim().slice(0, 500), finding: findingKey };
    const key = triageKey(findingKey);
    setLocal((value) => ({ ...value, [key]: triage }));
    await setState.execute({ key, body: { value: JSON.stringify(triage) } });
  }, [setState]);

  return {
    triageOf,
    save,
    isLoading: states.isLoading,
    error: states.error?.message ?? setState.error?.message ?? null,
    isSaving: setState.isLoading,
  };
};

/** The user's own choices on the page: what to group by and which groups are theirs. Per user. */
export type SecurityPrefs = { groupBy: string; myGroups: string[] };
const PREFS_KEY = "security-prefs";

export const useSecurityPrefs = () => {
  const state = useUserAppState({ key: PREFS_KEY });
  const setState = useSetUserAppState();
  const [local, setLocal] = useState<SecurityPrefs | null>(null);
  const stored = useMemo<SecurityPrefs>(() => {
    try {
      const parsed = JSON.parse(state.data?.value ?? "{}") as Partial<SecurityPrefs>;
      return { groupBy: typeof parsed.groupBy === "string" ? parsed.groupBy : "", myGroups: Array.isArray(parsed.myGroups) ? parsed.myGroups.map(String) : [] };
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
