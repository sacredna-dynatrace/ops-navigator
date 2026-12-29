import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@dynatrace/strato-components/buttons";
import { Accordion, Chip, CodeSnippet } from "@dynatrace/strato-components/content";
import type { Timeframe } from "@dynatrace/strato-components/core";
import { SegmentSelector, TimeframeSelector, TIMEFRAME_SELECTOR_PRESETS } from "@dynatrace/strato-components/filters";
import { Select, TextInput, ToggleButtonGroup } from "@dynatrace/strato-components/forms";
import { DataTable, type DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { Text } from "@dynatrace/strato-components/typography";
import { AiIcon, ExternalLinkIcon, MagnifyingGlassIcon } from "@dynatrace/strato-icons";
import { getAppId, getEnvironmentUrl } from "@dynatrace-sdk/app-environment";
import { queryExecutionClient } from "@dynatrace-sdk/client-query";
import { getIntentLink, sendIntent } from "@dynatrace-sdk/navigation";
import { useDql } from "@dynatrace-sdk/react-hooks";
import { Link, useSearchParams } from "react-router-dom";
import { ASSIST_INTENT, answerLanguage, browserTimeZone, readAnswerLanguage, withContext } from "../assistPrompt";
import { RefreshControl } from "../components/RefreshControl";
import { SecurityTrace } from "../components/SecurityTrace";
import { useAutoRefresh } from "../hooks/useAutoRefresh";
import { useSecuritySettings, useWebSources } from "../hooks/useSecuritySettings";
import { SECURITY_QUERY_LABELS, securityWindowOf, spanLabel, useSecuritySignals, type ResolvedSecurityWindow, type SecurityQueryOptions, type SecurityScan } from "../hooks/useSecuritySignals";
import { resolveTimeframe } from "../hooks/useTopologyData";
import { TRIAGE_EVENT_TYPE, TRIAGE_LABELS, TRIAGE_ORDER, useSecurityPrefs, useSecurityTriage, type Triage, type TriageStatus } from "../hooks/useSecurityTriage";
import { Masker, analysisQueries, findingSection, questionsFor, sectionOf, securityPrompt, securityQuestion, type AnalysisSection } from "../securityAnalysis";
import { evidenceLines, investigationPayload, investigationQueries, remediationUnits, type EvidenceQuery } from "../securityEvidence";
import { traceableIps } from "../securityTrace";
import { scanPatterns, type PatternScanResult } from "../securityPatternScan";
import { OWNER_HOST_GROUP, SEC_CATEGORIES, SEC_CATEGORY_TITLES, ownerOf, type SecCategory, type SecFinding, type SecSeverity } from "../securitySignals";
import { LIFECYCLE_AS_OF, type LifecycleStats } from "../securityLifecycle";
import type { SecuritySignals } from "../hooks/useSecuritySignals";
import { paletteVars } from "../theme/colors";

const SEVERITY_LABELS: Record<SecSeverity, string> = { high: "높음", medium: "중간", low: "낮음" };
const SEVERITY_COLORS: Record<SecSeverity, "critical" | "warning" | "neutral"> = { high: "critical", medium: "warning", low: "neutral" };
const TRIAGE_COLORS: Record<TriageStatus | "new", "neutral" | "primary" | "warning" | "success"> = { new: "neutral", ack: "primary", working: "warning", done: "success", normal: "success" };

type StatusFilter = "open" | "all" | "closed";
type LevelFilter = "important" | "all";

/**
 * The last 6 hours: every access log line read (no sampling), about 30 GB over all queries on a large
 * environment against 60 GB for a day at 1 in 10. Windows events are compared with the 24 hours before.
 */
const initialTimeframe: Timeframe = {
  from: { value: "now()-6h", absoluteDate: "", type: "expression" },
  to: { value: "now()", absoluteDate: "", type: "expression" },
};
// Midnight-to-midnight of the previous day, matching the other pages.
const yesterdayPreset = { from: "now()-1d@d", to: "now()@d" };

const fmt = (value: number) => Math.round(value).toLocaleString("ko-KR");
const kst = (iso: string) => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }) : "-";
};

/** Done or normal, unless the signal came back after it was marked. */
/** The signal categories, then the software lifecycle - the page's own tile (the weekly report does not have it yet). */
const PAGE_CATEGORIES: SecCategory[] = [...SEC_CATEGORIES, "lifecycle"];
const CATEGORY_TITLES: Record<SecCategory, string> = { ...SEC_CATEGORY_TITLES.Korean, lifecycle: "S/W 수명주기" };
const isLifecycle = (finding: SecFinding) => finding.category === "lifecycle";
/** A lifecycle row counts processes (an OS row, hosts); the other signals count events. */
const countText = (finding: SecFinding) => (!isLifecycle(finding) ? `${fmt(finding.count)}건` : finding.key.startsWith("lifecycle|os|") ? `${fmt(finding.count)}대` : `프로세스 ${fmt(finding.count)}개`);

const isClosed = (triage: Triage | null, finding: SecFinding) => triage !== null && (triage.status === "done" || triage.status === "normal") && !(finding.last > triage.at);
const cameBack = (triage: Triage | null, finding: SecFinding) => triage !== null && (triage.status === "done" || triage.status === "normal") && finding.last > triage.at;

/**
 * What a tile and an owner group show. open: high and medium not closed yet - the work left, and what
 * the table lists by default. high/medium/low: everything in the window, handled or not.
 */
type Counts = { high: number; medium: number; low: number; open: number; openHigh: number };
const countFindings = (items: SecFinding[], triageOf: (key: string) => Triage | null): Counts => {
  const counts: Counts = { high: 0, medium: 0, low: 0, open: 0, openHigh: 0 };
  for (const finding of items) {
    counts[finding.severity]++;
    if (finding.severity === "low" || isClosed(triageOf(finding.key), finding)) continue;
    counts.open++;
    if (finding.severity === "high") counts.openHigh++;
  }
  return counts;
};

/** "21 미처리", then what it is out of. Nothing left of some is "모두 처리됨", so it reads apart from nothing found. */
const CountLines = ({ counts, isLoading }: { counts: Counts; isLoading: boolean }) => (
  <>
    <span className="security-open">
      <strong>{isLoading ? "…" : counts.open}</strong>
      <span>{counts.open === 0 && counts.high + counts.medium > 0 ? "모두 처리됨" : "미처리"}</span>
    </span>
    <span className="security-counts"><span className={counts.openHigh > 0 ? "security-high" : undefined}>높음 {counts.high}</span> · 중간 {counts.medium}</span>
    <span className="automation-note">낮음 {counts.low}</span>
  </>
);

const appLink = (appId: string) => `${getEnvironmentUrl().replace(/\/$/, "")}/ui/apps/${appId}`;
/** Dynatrace's own security apps - deeper than a log signal: investigations, attacks, vulnerabilities. */
const RELATED_APPS = [
  { id: "dynatrace.security.investigator", name: "Investigations", text: "로그 기반 침해 조사: 증거 목록을 모으고 쿼리를 이어 가며 경로를 추적합니다." },
  { id: "dynatrace.security.threats.exploits", name: "Threats & Exploits", text: "Runtime Application Protection이 탐지·차단한 공격(SQLi, JNDI, 명령 실행)." },
  { id: "dynatrace.security.vulnerabilities", name: "Vulnerabilities", text: "실행 중인 코드의 취약점과 실제 노출 여부(Runtime Vulnerability Analytics)." },
  { id: "dynatrace.security.posturemanagement", name: "Security Posture Management", text: "Kubernetes·클라우드 설정의 보안 기준 준수." },
];

/** A link back to one finding on this page: Investigations keeps it as the investigation's origin. */
const findingUrl = (finding: SecFinding) => `${appLink(getAppId())}/security?finding=${encodeURIComponent(finding.key)}`;

/** Lines: the log lines, newest first. Application Security: its summary, as a small table. */
const EVIDENCE_LIMITS = { maxResultRecords: 100, maxResultBytes: 5_000_000, defaultScanLimitGbytes: 50 } as const;

const EvidenceRows = ({ evidence }: { evidence: EvidenceQuery }) => {
  const { data, error, isLoading } = useDql({ query: evidence.query, ...EVIDENCE_LIMITS });
  const records = (data?.records ?? []).filter((record) => record !== null);
  const show = (value: unknown) => (value === null || value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value));
  const columns = records.length > 0 ? Object.keys(records[0]).filter((key) => key !== "timestamp" && key !== "content") : [];
  return (
    <div className="security-evidence">
      <p className="security-evidence-title"><strong>{evidence.name}</strong> <span className="automation-note">{evidence.note} · {kst(evidence.from)} ~ {kst(evidence.to)}</span></p>
      {isLoading && <p className="automation-note">불러오는 중...</p>}
      {error && <p className="automation-note">불러오지 못했습니다: {error.message}</p>}
      {!isLoading && !error && records.length === 0 && <p className="automation-note">이 시간에 맞는 줄이 없습니다. 아래 조사 쿼리로 기간을 넓혀 보세요.</p>}
      {records.length > 0 && (
        <ol className="security-evidence-lines">
          {records.map((record, index) => (
            <li key={index}>
              <span className="security-evidence-meta">{record.timestamp ? kst(show(record.timestamp)) : ""}{columns.map((key) => ` · ${show(record[key])}`).join("")}</span>
              {record.content !== undefined && <span className="security-evidence-content">{show(record.content)}</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
};

/**
 * A vulnerable library: one row per vulnerability, each opening that vulnerability in the
 * Vulnerabilities app (its view_vulnerability_via_vulnerability_id intent) - the place to read
 * exposure, affected processes and the fixed version. Investigations adds nothing here.
 * The intent takes the app's own id (app.id, from the state report events), not the DTV id the
 * finding events carry under the same field name; app.display_id is the S-number the app shows.
 */
const VULNERABILITIES_APP = "dynatrace.security.vulnerabilities";
const vulnerabilityLink = (id: string, evidence: EvidenceQuery) =>
  getIntentLink({ "vulnerability.id": id, "dt.timeframe": { from: evidence.from, to: evidence.to } }, VULNERABILITIES_APP, "view_vulnerability_via_vulnerability_id");

/** "jackson-databind 2.9.9.3 in tomcat backend-* (backend-5f46544d4d-skzsx)": the group's name, without the instance. */
const groupName = (value: unknown) => (typeof value === "string" ? value.replace(/ \([^()]*\)$/, "") : "-");

/**
 * What fixing takes: per library version, the vulnerabilities one upgrade clears and the
 * applications (process groups) that each need it - the finding's count is not the work.
 */
const RemediationUnits = ({ evidence, kubernetes }: { evidence: EvidenceQuery; kubernetes: boolean }) => {
  const unit = kubernetes ? "클러스터" : "애플리케이션";
  const { data, error, isLoading } = useDql({ query: evidence.query, ...EVIDENCE_LIMITS });
  const records = (data?.records ?? []).filter((record) => record !== null);
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const versions = new Map<string, { vulnerabilities: number; fixable: number; groups: string[] }>();
  for (const record of records) {
    const version = text(record.version) || "버전 미상";
    const entry = versions.get(version) ?? { vulnerabilities: 0, fixable: 0, groups: [] };
    entry.vulnerabilities = Math.max(entry.vulnerabilities, Number(text(record.vulnerabilities)) || 0);
    entry.fixable = Math.max(entry.fixable, Number(text(record.fixable)) || 0);
    entry.groups.push(groupName(record.name) + (text(record.namespace) ? ` (${text(record.namespace)})` : ""));
    versions.set(version, entry);
  }
  const groups = Array.from(versions.values()).reduce((sum, entry) => sum + entry.groups.length, 0);
  return (
    <div className="security-evidence">
      <p className="security-evidence-title"><strong>{evidence.name}</strong> <span className="automation-note">{evidence.note} · 버전 하나를 올리면 그 버전의 취약점이 함께 해결됩니다</span></p>
      {isLoading && <p className="automation-note">불러오는 중...</p>}
      {error && <p className="automation-note">불러오지 못했습니다: {error.message}</p>}
      {versions.size > 0 && (
        <ul className="security-remediation">
          {Array.from(versions.entries()).map(([version, entry]) => (
            <li key={version}>
              <strong>버전 {version}</strong> · 취약점 {entry.vulnerabilities}개 (수정 버전 있음 {entry.fixable}개) → 업그레이드할 {unit} {entry.groups.length}개
              <span className="automation-note">{entry.groups.join(", ")}</span>
            </li>
          ))}
        </ul>
      )}
      {versions.size > 0 && (kubernetes
        ? <p className="automation-note">조치: 버전 {versions.size}개 × 클러스터 {groups}개. 각 클러스터의 컨트롤 플레인과 노드를 수정 버전 이상으로 업그레이드하세요. 관리형(GKE, EKS, AKS)은 노드 풀 업그레이드입니다.</p>
        : <p className="automation-note">조치: 버전 {versions.size}개 × 애플리케이션 {groups}개. 각 애플리케이션에서 의존성을 수정 버전 이상으로 올리고 다시 배포하세요. 프레임워크를 통해 들어온 라이브러리면 dependencyManagement(Gradle constraints)로 버전을 고정해야 바뀝니다.</p>)}
    </div>
  );
};

const VulnerabilityRows = ({ evidence }: { evidence: EvidenceQuery }) => {
  const { data, error, isLoading } = useDql({ query: evidence.query, ...EVIDENCE_LIMITS });
  const records = (data?.records ?? []).filter((record) => record !== null);
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  return (
    <div className="security-evidence">
      <p className="security-evidence-title"><strong>{evidence.name}{records.length > 0 ? ` ${records.length}개` : ""}</strong> <span className="automation-note">{evidence.note} · 누르면 Vulnerabilities 앱에서 그 취약점이 열립니다</span></p>
      {isLoading && <p className="automation-note">불러오는 중...</p>}
      {error && <p className="automation-note">불러오지 못했습니다: {error.message}</p>}
      {!isLoading && !error && records.length === 0 && <p className="automation-note">이 기간에 보고된 취약점이 없습니다.</p>}
      {records.length > 0 && (
        <ol className="security-evidence-lines">
          {records.map((record, index) => {
            const id = text(record["app.id"]);
            const dtv = text(record["vulnerability.id"]);
            const hosts = Array.isArray(record.hosts) ? record.hosts.length : 0;
            return (
              <li key={dtv || index}>
                <span className="security-evidence-meta">
                  {text(record["vulnerability.risk.level"])} · {id ? <a href={vulnerabilityLink(id, evidence)} target="_blank" rel="noopener noreferrer">{text(record["app.display_id"]) || dtv}</a> : dtv || "-"}{dtv && id ? ` · ${dtv}` : ""}{text(record.cve) ? ` · ${text(record.cve)}` : ""}{record.nodes !== undefined ? ` · 노드 ${text(record.nodes) || "0"}대` : ` · 프로세스 ${text(record.processes) || "0"}개 · 호스트 ${hosts}대`}
                </span>
                <span className="security-evidence-content">{text(record["vulnerability.title"])}</span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
};

/** The investigation: one button that opens all of it in Investigations, and each query to read or copy. */
const InvestigationQueries = ({ finding, queries }: { finding: SecFinding; queries: EvidenceQuery[] }) => {
  const link = getIntentLink(investigationPayload(finding, queries, { appId: getAppId(), url: findingUrl(finding) }), "dynatrace.security.investigator", "view-multi-query");
  return (
    <div className="security-investigation">
      <div className="security-links">
        <NewTab href={link}>Investigations에서 조사 (쿼리 {queries.length}개)</NewTab>
        {finding.kind === "appsec_attack" && <NewTab href={appLink("dynatrace.security.threats.exploits")}>Threats &amp; Exploits</NewTab>}
      </div>
      <Accordion multiple size="condensed" showDividers>
        {queries.map((item) => (
          <Accordion.Section key={item.id} id={item.id}>
            <Accordion.SectionLabel>{item.name}</Accordion.SectionLabel>
            <Accordion.SectionContent>
              <p className="automation-note">{item.note} · {kst(item.from)} ~ {kst(item.to)}{item.caution ? ` · ${item.caution}` : ""}</p>
              <CodeSnippet language="dql" size="condensed" showCopyAction maxHeight={240} lineBreaks>{item.query}</CodeSnippet>
              <div className="security-links"><NewTab href={getIntentLink({ "dt.query": item.query }, "dynatrace.notebooks", "view-query")}>노트북에서 열기</NewTab></div>
            </Accordion.SectionContent>
          </Accordion.Section>
        ))}
      </Accordion>
    </div>
  );
};

const NewTab = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <Button as="a" href={href} target="_blank" rel="noopener noreferrer" size="condensed">{children}<Button.Suffix><ExternalLinkIcon /></Button.Suffix></Button>
);

const TriageChip = ({ triage, finding }: { triage: Triage | null; finding: SecFinding }) => {
  if (cameBack(triage, finding)) return <Chip size="condensed" color="critical">다시 발생</Chip>;
  const status = triage?.status ?? "new";
  return <Chip size="condensed" color={TRIAGE_COLORS[status]}>{TRIAGE_LABELS[status]}</Chip>;
};

type PendingTriage = { id: string; finding: string; triage: Triage; previous: TriageStatus | "new" };
const statusLabel = (value: unknown) => (typeof value === "string" && value in TRIAGE_LABELS ? TRIAGE_LABELS[value as TriageStatus | "new"] : typeof value === "string" ? value : "-");

/** A finding's triage changes, kept in Grail. The bizevents bucket decides how far back they go. */
const historyQuery = (findingKey: string) => `fetch bizevents, from: now()-400d
| filter event.type == ${JSON.stringify(TRIAGE_EVENT_TYPE)} and finding.key == ${JSON.stringify(findingKey)}
| sort timestamp desc
| fields timestamp, event.id, triage.status, triage.previous_status, triage.by, triage.note
| limit 50`;

/**
 * Who changed this finding's state, from Grail. A change saved here takes up to a minute to come
 * back from a query, so it shows as waiting until then; the query reruns twice after a save.
 */
const TriageHistory = ({ finding, pending, historyError }: { finding: SecFinding; pending: PendingTriage[]; historyError: string | null }) => {
  const query = historyQuery(finding.key);
  const { data, error, isLoading, refetch } = useDql({ query, maxResultRecords: 50 });
  const mine = pending.filter((item) => item.finding === finding.key);
  const records = (data?.records ?? []).filter((record) => record !== null);
  const seen = new Set(records.map((record) => (typeof record["event.id"] === "string" ? record["event.id"] : "")));
  const waiting = mine.filter((item) => !seen.has(item.id)).reverse();
  useEffect(() => {
    if (mine.length === 0) return undefined;
    const timers = [20000, 60000].map((delay) => setTimeout(() => { void refetch(); }, delay));
    return () => timers.forEach(clearTimeout);
  }, [mine.length, refetch]);
  const show = (value: unknown) => (typeof value === "string" ? value : value === null || value === undefined ? "" : JSON.stringify(value));
  return (
    <div className="security-history">
      <p className="security-evidence-title"><strong>처리 이력</strong> <span className="automation-note">Grail에 기록 · 보존 기간은 bizevents 버킷 설정(기본 35일)</span></p>
      {historyError && <p className="automation-note security-history-error">처리 상태는 저장됐지만 Grail 이력은 기록되지 않았습니다(이벤트 쓰기 권한 storage:events:write 필요): {historyError}</p>}
      {error && <p className="automation-note">이력을 읽지 못했습니다: {error.message}</p>}
      {isLoading && records.length === 0 && <p className="automation-note">불러오는 중...</p>}
      {!isLoading && !error && records.length === 0 && waiting.length === 0 && <p className="automation-note">아직 기록된 처리 이력이 없습니다.</p>}
      {(waiting.length > 0 || records.length > 0) && (
        <ol className="security-history-list">
          {waiting.map((item) => (
            <li key={item.id}>{kst(item.triage.at)} · {item.triage.by} · {statusLabel(item.previous)} → <strong>{statusLabel(item.triage.status)}</strong>{item.triage.note ? ` · ${item.triage.note}` : ""} <span className="automation-note">(Grail 반영 대기)</span></li>
          ))}
          {records.map((record) => (
            <li key={show(record["event.id"]) || show(record.timestamp)}>{kst(show(record.timestamp))} · {show(record["triage.by"])} · {statusLabel(record["triage.previous_status"])} → <strong>{statusLabel(record["triage.status"])}</strong>{record["triage.note"] ? ` · ${show(record["triage.note"])}` : ""}</li>
          ))}
        </ol>
      )}
      <div className="security-links"><NewTab href={getIntentLink({ "dt.query": "// 처리 이력: 이 신호의 상태를 누가 언제 바꿨는지\n" + query }, "dynatrace.notebooks", "view-query")}>노트북에서 이력 쿼리 열기</NewTab></div>
    </div>
  );
};

/** One finding: why it is there, what to do, the evidence, and who handled it. */
type AnalyzeState =
  | { kind: "idle" }
  | { kind: "collecting"; done: number; total: number }
  | { kind: "sent"; sections: AnalysisSection[]; question: string; prompt: string }
  | { kind: "error"; message: string };

const runQuery = async (query: string, maxResultRecords: number, maxResultBytes = 5_000_000) => {
  let result = await queryExecutionClient.queryExecute({ body: { query, requestTimeoutMilliseconds: 30_000, maxResultRecords, maxResultBytes } });
  while (result.state === "RUNNING" && result.requestToken) {
    result = await queryExecutionClient.queryPoll({ requestToken: result.requestToken, requestTimeoutMilliseconds: 10_000 });
  }
  const records = (result.result?.records ?? []).flatMap((record) => (record && typeof record === "object" ? [record as Record<string, unknown>] : []));
  return { records, metadata: result.result?.metadata };
};

const runEvidence = async (query: string, maxResultRecords = 100): Promise<Record<string, unknown>[]> => (await runQuery(query, maxResultRecords)).records;

/**
 * "Assist로 분석": runs the panel's evidence queries (not the one over every log) on the click, masks
 * addresses, query strings and e-mails - Assist refuses a prompt over one IP - and opens Assist on it
 * (`securityAnalysis.ts`). What was sent stays listed under the button.
 */
const SecurityAnalyze = ({ finding, owner, window }: { finding: SecFinding; owner: string; window: ResolvedSecurityWindow }) => {
  const [state, setState] = useState<AnalyzeState>({ kind: "idle" });
  const key = `${finding.key}|${window.from}|${window.to}`;
  useEffect(() => { setState({ kind: "idle" }); }, [key]);
  // The chat shows one line; the evidence goes as supplementary context. `sendWhole` puts it all in the message.
  const send = (question: string, prompt: string) => sendIntent(withContext(question, prompt), ASSIST_INTENT);
  const sendWhole = (prompt: string) => sendIntent({ prompt, execute: true }, ASSIST_INTENT);
  const run = async () => {
    const queries = analysisQueries(finding, window);
    let done = 0;
    setState({ kind: "collecting", done, total: queries.length });
    try {
      const results = await Promise.all(queries.map(async (item) => {
        try {
          return { item, records: await runEvidence(item.query), error: null };
        } catch (error) {
          return { item, records: null, error: error instanceof Error ? error.message : String(error) };
        } finally {
          done += 1;
          setState({ kind: "collecting", done, total: queries.length });
        }
      }));
      const mask = new Masker(finding.ips);
      const sections = [findingSection(finding, owner, mask), ...results.map(({ item, records, error }) => sectionOf(item, records, error, mask))];
      const language = answerLanguage(readAnswerLanguage());
      const prompt = securityPrompt(sections, mask.legend, language, browserTimeZone(), questionsFor(finding));
      const question = securityQuestion(finding, mask, language);
      setState({ kind: "sent", sections, question, prompt });
      send(question, prompt);
    } catch (error) {
      setState({ kind: "error", message: error instanceof Error ? error.message : String(error) });
    }
  };
  return (
    <div className="security-analyze">
      <div className="security-links">
        <Button size="condensed" variant="emphasized" disabled={state.kind === "collecting"} onClick={() => { void run(); }}>
          <Button.Prefix><AiIcon /></Button.Prefix>
          {state.kind === "collecting" ? `근거 수집 중… ${state.done}/${state.total}` : state.kind === "sent" ? "다시 분석" : "Assist로 분석"}
        </Button>
        {state.kind === "sent" && <Button size="condensed" onClick={() => send(state.question, state.prompt)}>Assist 다시 열기</Button>}
      </div>
      {state.kind === "idle" && <p className="automation-note">아래 근거 쿼리를 실행해 요약하고, IP·URL 쿼리 문자열·이메일을 가린 뒤 Assist에 판정(공격·스캔·오탐), 성공 여부, 조치를 묻습니다.</p>}
      {state.kind === "error" && <p className="automation-note">근거를 모으지 못했습니다: {state.message}</p>}
      {state.kind === "sent" && (
        <details className="node-analyze-evidence">
          <summary>Assist에 보낸 근거 ({state.sections.length}개 묶음, {state.prompt.length.toLocaleString()}자)</summary>
          <pre className="security-analyze-prompt">{state.prompt}</pre>
        </details>
      )}
      {state.kind === "sent" && <p className="automation-note">근거는 채팅에 보이지 않게 Assist에 전달됩니다. 답변이 근거를 쓰지 않았다면 <button type="button" className="node-analyze-resend" onClick={() => sendWhole(state.prompt)}>메시지에 넣어 보내기</button>.</p>}
    </div>
  );
};

/** new_patterns.dql reads the window and the span before it: the page runs it for windows up to this long. */
const PATTERN_MAX_HOURS = 7 * 24;

type PatternScan =
  | { kind: "idle" }
  | { kind: "running" }
  | ({ kind: "done"; key: string } & PatternScanResult)
  | { kind: "error"; message: string };

/**
 * "처음 보는 패턴 찾기": runs new_patterns.dql on a click - auth log templates and Windows events the
 * comparison span did not have, or far above their rate - and puts what it finds into the table as
 * "처음 보는 로그 패턴" (system changes). Not on every load: the first search reads the window plus 3 days or
 * more before it; it stores the hours before the window (securityPatternScan.ts), so the next searches read
 * the window and the hours since. /var/log/messages only when the administrator switched it on.
 */
const PatternScanButton = ({ window, scan, found, low, onRun, ready }: { window: ResolvedSecurityWindow; scan: PatternScan; found: number; low: number; onRun: () => void; ready: boolean }) => {
  const tooLong = window.hours > PATTERN_MAX_HOURS;
  const status = tooLong ? "기간이 7일 이하일 때만 찾습니다"
    : scan.kind === "running" ? "이 기간과 앞 기간을 비교하는 중…"
    : scan.kind === "done" ? `처음 보는 패턴 ${found}건 → 시스템 변경${low > 0 ? ` (${low === found ? "모두" : `${low}건은`} '낮음': '낮음 포함'에서 보임)` : ""}${scan.scan ? ` · ${scan.scan.gb.toFixed(1)} GB${scan.scan.capped ? " (상한에 걸려 일부만 비교)" : ""}` : ""} · ${baseNote(scan, window)}`
    : scan.kind === "error" ? `찾지 못했습니다: ${scan.message}`
    : `이 기간을 앞 ${Math.round(window.baseHours / 24)}일과 비교 (누를 때만 실행)`;
  return (
    <div className="security-patterns">
      <Button variant="emphasized" color="primary" disabled={!ready || scan.kind === "running" || tooLong} onClick={onRun}>
        <Button.Prefix><MagnifyingGlassIcon /></Button.Prefix>
        {scan.kind === "running" ? "패턴 비교 중…" : scan.kind === "done" ? "처음 보는 패턴 다시 찾기" : "처음 보는 패턴 찾기"}
      </Button>
      <span className={scan.kind === "error" ? "security-status-text is-error" : "security-status-text"}>{status}</span>
    </div>
  );
};

/** Where the span before the window came from: stored hours spare reading 3 days on every search. */
const baseNote = (scan: PatternScanResult, window: ResolvedSecurityWindow) => {
  const span = spanLabel(window.baseHours);
  const gap = scan.gapHours < 0.05 ? "" : `${spanLabel(scan.gapHours)}만 새로 읽음`;
  if (scan.reused) return `앞 ${span}은 저장된 기준 사용${gap ? `, ${gap}` : ""}`;
  return `앞 ${span}을 읽어 비교${scan.stored ? " (기준으로 저장, 다음부터는 새로 쌓인 시간만 읽음)" : ""}`;
};

/** What the pattern search adds to the table. */
const isPattern = (finding: SecFinding) => finding.kind === "new_pattern" || finding.kind === "new_host";

/** "직전 24시간 12" - the span a finding's "before" count covers: new_patterns' 3 days, windows_auth's 24 hours. */
const beforeLabel = (finding: SecFinding, window: ResolvedSecurityWindow) => `직전 ${spanLabel(finding.kind === "new_pattern" ? window.baseHours : window.prevHours)}`;

/** Problems that change what the table shows: a query stopped at the scan limit. Everything else is in the status bar's details. */
const CappedNotice = ({ scans, limit }: { scans: SecurityScan[]; limit: number }) => {
  const capped = scans.filter((scan) => scan.capped);
  if (capped.length === 0) return null;
  return <div className="query-message" role="alert">{capped.map((scan) => SECURITY_QUERY_LABELS[scan.name]).join(", ")}: 쿼리당 읽기 상한({limit} GB)에 걸려 일부만 읽었습니다. 신호가 빠졌을 수 있습니다. 기간을 줄이거나, 관리자가 설정(Settings → Ops Navigator → Security page)에서 상한을 올릴 수 있습니다.</div>;
};

/**
 * One row above the tiles: "처음 보는 패턴 찾기" on the left, what this view read on the right, and the
 * notes that used to stack up as banners (sampling, access log files, Security Posture Management,
 * how the pattern search works) folded under "자세히" - the data starts right below.
 */
const StatusBar = ({ children, scans, limit, sources, window, messages, buckets, posture, lifecycle, lifecycleTable }: {
  children: React.ReactNode; scans: SecurityScan[]; limit: number; sources: ReturnType<typeof useWebSources>; window: ResolvedSecurityWindow; messages: boolean; buckets: string[];
  posture: { rules: number; clusters: string[] } | null; lifecycle: LifecycleStats | null; lifecycleTable: SecuritySignals["lifecycleTable"];
}) => {
  const total = scans.reduce((sum, scan) => sum + scan.gb, 0);
  const found = sources.sources?.length ?? 0;
  const files = messages ? "/var/log/secure·auth.log·messages" : "/var/log/secure·auth.log";
  return (
    <div className="security-status">
      <div className="security-status-row">
        {children}
        <div className="security-status-facts">
          {window.webSampling > 1 && <Chip size="condensed" color="warning">웹 로그 1/{window.webSampling} 표본</Chip>}
          {sources.sources !== null && found === 0 && <Chip size="condensed" color="neutral">웹 로그 파일 없음</Chip>}
          {posture && <Chip size="condensed" color="neutral">SPM 실패 규칙 {posture.rules}</Chip>}
          {lifecycleTable.error && lifecycle?.source === "bundled" && <Chip size="condensed" color="neutral">수명주기 기준표 내장({LIFECYCLE_AS_OF})</Chip>}
          <span className="security-status-text">읽은 양 {total.toFixed(1)} GB · 쿼리당 상한 {limit} GB</span>
        </div>
      </div>
      <details className="security-status-details">
        <summary>자세히</summary>
        <ul>
          <li>쿼리별 읽은 양: {scans.length > 0 ? scans.map((scan) => `${SECURITY_QUERY_LABELS[scan.name]} ${scan.gb.toFixed(1)} GB`).join(" · ") : "-"}. 상한은 관리자가 Settings → Ops Navigator → Security page에서 정합니다.</li>
          {window.webSampling > 1 && <li>웹 접근 로그는 {spanLabel(window.hours)} 동안 1/{window.webSampling}만 읽습니다. 건수는 추정이고, 몇 번뿐인 시도는 빠질 수 있습니다. 6시간 이하로 보면 전부 읽습니다.</li>}
          <li>
            웹 접근 로그 파일 {found}개{sources.updatedAt ? ` (${kst(sources.updatedAt)} 확인)` : ""}{found === 0 && sources.sources !== null ? " - access log, IIS W3SVC 파일을 찾지 못해 웹 신호는 읽지 않았습니다" : " - 이 파일들만 이름으로 읽습니다"}{sources.error ? ` (${sources.error})` : ""}.
            {" "}<Button size="condensed" disabled={sources.isRefreshing} onClick={sources.refresh}>{sources.isRefreshing ? "파일 찾는 중…" : "파일 다시 찾기"}</Button>
          </li>
          <li>처음 보는 패턴 찾기: Linux 인증 로그({files})의 메시지 형태와 Windows 이벤트를 이 기간 앞 {Math.round(window.baseHours / 24)}일과 비교해, 없던 것과 5배 이상 늘어난 것을 '시스템 변경'에 넣습니다. 앞 기간은 시간별로 저장해 두고, 다음 찾기부터는 그 뒤에 쌓인 시간만 읽습니다. 앞 기간에 로그가 없던 Windows 서버는 이벤트마다가 아니라 서버 한 줄로 묶습니다. Linux 패턴, 새로 켜진 서버, 업데이트와 함께 일어난 변경은 '낮음'이라 '낮음 포함'에서 보입니다.</li>
          <li>{buckets.length > 0
            ? `인증 로그(Windows·Linux·패턴)는 버킷 ${buckets.join(", ")}만 읽습니다.`
            : "인증 로그(Windows·Linux·패턴)는 모든 버킷에서 찾습니다. Grail은 그 시간의 로그 블록을 함께 읽어서, 인증 로그를 OpenPipeline으로 전용 버킷에 보내고 Settings → Ops Navigator에 버킷 이름을 적으면 읽는 양이 크게 줄어듭니다."}</li>
          <li>S/W 수명주기: 지금(최근 30분) 실행 중인 런타임 프로세스{lifecycle ? ` ${lifecycle.processes.toLocaleString()}개와 호스트 ${lifecycle.hosts.toLocaleString()}대의 OS` : "와 호스트 OS"}를 endoflife.date 기준표로 판정합니다. 지원이 끝났으면 높음, 6개월 안에 끝나면 중간, 1년 안이면 낮음입니다. 기간 선택과 상관없고 로그를 읽지 않습니다.{lifecycle && lifecycle.osPython > 0 ? ` OS에 포함된 Python(/usr/bin/python) ${lifecycle.osPython}개는 OS의 지원 기간을 따르므로 따로 보지 않습니다.` : ""}
            {" "}기준표: {!lifecycle ? "-" : lifecycle.source === "bundled" ? `앱에 내장된 ${lifecycle.asOf} 표` : `endoflife.date에서 ${lifecycle.asOf}에 받은 표 (일주일마다 다시 받음${lifecycle.failed.length > 0 ? `, ${lifecycle.failed.join(", ")}는 내장 표` : ""})`}{lifecycleTable.error ? ` - 받지 못했습니다(${lifecycleTable.error}). 테넌트가 외부 연결을 제한하면 Settings → General → External requests에 endoflife.date를 추가하세요` : ""}.
            {" "}<Button size="condensed" disabled={lifecycleTable.isRefreshing} onClick={lifecycleTable.refresh}>{lifecycleTable.isRefreshing ? "기준표 받는 중…" : "기준표 다시 받기"}</Button>
          </li>
          {posture && <li>Security Posture Management: 실패한 설정 규칙 {posture.rules}개 ({posture.clusters.join(", ") || "-"}, 기간 끝 2시간). 설정 점검은 이 페이지의 신호가 아닙니다. <NewTab href={appLink("dynatrace.security.posturemanagement")}>Security Posture Management에서 보기</NewTab></li>}
        </ul>
      </details>
    </div>
  );
};

const FindingDetails = ({ finding, owner, triage, window, options, onSave, isSaving, pending, historyError }: { finding: SecFinding; owner: string; triage: Triage | null; window: ResolvedSecurityWindow; options: SecurityQueryOptions | null; onSave: (status: TriageStatus, note: string) => void; isSaving: boolean; pending: PendingTriage[]; historyError: string | null }) => {
  const [note, setNote] = useState(triage?.note ?? "");
  const evidence = useMemo(() => evidenceLines(finding, window), [finding, window]);
  const queries = useMemo(() => investigationQueries(finding, window), [finding, window]);
  const remediation = useMemo(() => remediationUnits(finding, window), [finding, window]);
  return (
    <section className="security-details" aria-label="신호 상세">
      <header>
        <div className="security-details-title">
          <Chip color={SEVERITY_COLORS[finding.severity]}>{SEVERITY_LABELS[finding.severity]}</Chip>
          <h2>{finding.title}</h2>
          <TriageChip triage={triage} finding={finding} />
          {finding.success && <Chip size="condensed" color="critical">성공 흔적</Chip>}
          {finding.usual && <Chip size="condensed" color="neutral">평소 패턴</Chip>}
        </div>
        <p className="security-subject">{finding.subject} · {owner} · {countText(finding)}{finding.before !== null ? ` (${beforeLabel(finding, window)} ${fmt(finding.before)})` : ""}</p>
      </header>
      <dl className="security-facts">
        <dt>근거</dt><dd>{finding.why}</dd>
        <dt>조치</dt><dd>{finding.action}</dd>
        <dt>호스트</dt><dd>{finding.hosts.length > 0 ? finding.hosts.join(", ") : "-"}</dd>
        {finding.ips.length > 0 && <><dt>출발지 IP</dt><dd>{finding.ips.slice(0, 10).join(", ")}{finding.ips.length > 10 ? ` 외 ${finding.ips.length - 10}개` : ""}</dd></>}
        {traceableIps(finding).length > 0 && <><dt>IP 행적</dt><dd><SecurityTrace finding={finding} windowTo={window.to} options={options} runQuery={runQuery} /></dd></>}
        {finding.accountCount !== null && <><dt>시도한 계정</dt><dd>{fmt(finding.accountCount)}개: {finding.accounts.join(", ")}{finding.accountCount > finding.accounts.length ? " …" : ""}</dd></>}
        {finding.xff && <><dt>XFF 전체</dt><dd>{finding.xff} · 앞의 값은 위조 가능</dd></>}
        {finding.requests !== null && <><dt>이 IP의 전체 요청</dt><dd>{finding.requests.toLocaleString()}건 · 성공(2xx) {(finding.served ?? 0).toLocaleString()}건 · 거부(401/403) {finding.count.toLocaleString()}건</dd></>}
        {finding.statuses.length > 0 && <><dt>{finding.category === "appsec" ? "위험도·CVE" : isLifecycle(finding) ? "지원 종료·버전" : "응답 코드"}</dt><dd>{finding.statuses.join(", ")}</dd></>}
        {finding.sizes.length > 0 && <><dt>2xx 응답 크기</dt><dd>{finding.sizes.join(", ")} 바이트{finding.defaultPage ? " · 없는 경로에도 같은 크기 → 기본 페이지로 보임" : ""}</dd></>}
        <dt>{isLifecycle(finding) ? "출처" : "로그"}</dt><dd>{finding.source || "-"}</dd>
        {!isLifecycle(finding) && <><dt>처음·마지막</dt><dd>{kst(finding.first)} ~ {kst(finding.last)}</dd></>}
      </dl>
      <SecurityAnalyze finding={finding} owner={owner} window={window} />
      {remediation !== null ? <><RemediationUnits evidence={remediation} kubernetes={finding.kind === "appsec_kubernetes"} /><VulnerabilityRows evidence={evidence} /></> : <>
        <EvidenceRows evidence={evidence} />
        <InvestigationQueries finding={finding} queries={queries} />
      </>}
      <div className="security-triage">
        <Text as="p" className="security-triage-label">처리 상태 {triage ? <span className="automation-note">· {triage.by}, {kst(triage.at)}{triage.note ? ` - ${triage.note}` : ""}</span> : <span className="automation-note">· 아직 아무도 확인하지 않았습니다</span>}</Text>
        <TextInput value={note} onChange={setNote} placeholder="메모 (선택): 차단 티켓, 담당자, 판단 근거" aria-label="처리 메모" />
        <div className="security-triage-buttons">
          {TRIAGE_ORDER.map((status) => (
            <Button key={status} size="condensed" variant={triage?.status === status ? "emphasized" : "default"} color={status === "normal" || status === "done" ? "success" : "primary"} disabled={isSaving} onClick={() => onSave(status, note)}>
              {TRIAGE_LABELS[status]}
            </Button>
          ))}
        </div>
        <p className="automation-note">처리 상태는 이 환경의 모든 사용자에게 보이고, 바꿀 때마다 Grail에 이력(bizevents, {TRIAGE_EVENT_TYPE}) 한 건이 남습니다. 조치 완료·정상으로 둔 신호가 그 뒤에 다시 잡히면 &quot;다시 발생&quot;으로 표시됩니다.</p>
        <TriageHistory finding={finding} pending={pending} historyError={historyError} />
      </div>
    </section>
  );
};

/** Security signals: attacks, denials, logon and account changes from logs, by owner group, with who handled what. */
export const Security = () => {
  const [timeframe, setTimeframe] = useState<Timeframe>(initialTimeframe);
  const [refreshedAt, setRefreshedAt] = useState(() => Date.now());
  const window = useMemo(() => securityWindowOf(resolveTimeframe(timeframe, refreshedAt)), [timeframe, refreshedAt]);
  const windowKey = `${window.from}|${window.to}`;
  const [scan, setScan] = useState<PatternScan>({ kind: "idle" });
  const patterns = scan.kind === "done" && scan.key === windowKey ? scan.records : null;
  const settings = useSecuritySettings();
  const webSources = useWebSources(settings.scanLimitGB, !settings.isLoading);
  const queryOptions = useMemo<SecurityQueryOptions | null>(
    () => (settings.isLoading || webSources.sources === null ? null : { scanLimitGB: settings.scanLimitGB, patternMessages: settings.patternMessages, webSources: webSources.sources, authBuckets: settings.authBuckets }),
    [settings.isLoading, settings.scanLimitGB, settings.patternMessages, settings.authBuckets, webSources.sources],
  );
  const { findings, posture, index, tagOptions, isLoading, errors, truncated, scans, refetch, lifecycle, lifecycleTable } = useSecuritySignals(window, patterns, queryOptions);
  const runPatterns = useCallback(() => {
    if (!queryOptions) return;
    setScan({ kind: "running" });
    void scanPatterns(window, queryOptions, runQuery).then((result) => {
      setScan({ kind: "done", key: windowKey, ...result });
    }, (error: unknown) => setScan({ kind: "error", message: error instanceof Error ? error.message : String(error) }));
  }, [window, windowKey, queryOptions]);
  // Another window: the last scan was for the old one.
  useEffect(() => { setScan((current) => (current.kind === "done" && current.key !== windowKey ? { kind: "idle" } : current)); }, [windowKey]);
  const triage = useSecurityTriage();
  const { prefs, update } = useSecurityPrefs();
  // A relative timeframe re-resolves on a refresh and reruns the queries; an absolute one has to be refetched.
  const isAbsolute = timeframe.from.type === "iso8601" && timeframe.to.type === "iso8601";
  const refresh = useCallback(() => {
    setRefreshedAt(Date.now());
    if (isAbsolute) refetch();
  }, [isAbsolute, refetch]);
  const autoRefresh = useAutoRefresh(refreshedAt, refresh);

  const [category, setCategory] = useState<SecCategory | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("open");
  const [levelFilter, setLevelFilter] = useState<LevelFilter>("important");
  // ?finding=<key> opens one finding: the link Investigations keeps back to it.
  const [searchParams] = useSearchParams();
  const [active, setActive] = useState<string | null>(() => searchParams.get("finding"));

  const groupBy = prefs.groupBy && tagOptions.some((option) => option.key === prefs.groupBy) ? prefs.groupBy : "";
  // A host without the chosen basis goes to the fallback: a tag (or, grouping by a tag, the host group).
  const fallback = prefs.fallback && prefs.fallback !== groupBy && (prefs.fallback === OWNER_HOST_GROUP ? groupBy !== "" : tagOptions.some((option) => option.key === prefs.fallback)) ? prefs.fallback : "";
  const ownerFor = useMemo(() => (finding: SecFinding) => ownerOf(finding, groupBy, index, fallback), [groupBy, index, fallback]);
  const owners = useMemo(() => Array.from(new Set(findings.map(ownerFor))).sort(), [findings, ownerFor]);
  const myGroups = useMemo(() => prefs.myGroups.filter((group) => owners.includes(group)), [prefs.myGroups, owners]);

  const inScope = useMemo(() => findings.filter((finding) => myGroups.length === 0 || myGroups.includes(ownerFor(finding))), [findings, myGroups, ownerFor]);
  const shown = useMemo(() => inScope.filter((finding) => {
    if (category && finding.category !== category) return false;
    if (levelFilter === "important" && finding.severity === "low") return false;
    const closed = isClosed(triage.triageOf(finding.key), finding);
    return statusFilter === "all" || (statusFilter === "open" ? !closed : closed);
  }), [inScope, category, levelFilter, statusFilter, triage]);

  const groupRows = useMemo(() => {
    const rows = new Map<string, SecFinding[]>();
    for (const finding of inScope) {
      const group = ownerFor(finding);
      const items = rows.get(group);
      if (items) items.push(finding);
      else rows.set(group, [finding]);
    }
    return Array.from(rows, ([group, items]) => ({ group, counts: countFindings(items, triage.triageOf) }))
      .sort((a, b) => b.counts.openHigh - a.counts.openHigh || b.counts.open - a.counts.open || b.counts.high - a.counts.high || b.counts.medium - a.counts.medium || a.group.localeCompare(b.group));
  }, [inScope, ownerFor, triage]);

  const columns = useMemo<DataTableColumnDef<SecFinding>[]>(() => [
    { id: "severity", header: "심각도", width: 90, accessor: (row) => ["high", "medium", "low"].indexOf(row.severity), cell: ({ rowData }) => <DataTable.DefaultCell><Chip size="condensed" color={SEVERITY_COLORS[rowData.severity]}>{SEVERITY_LABELS[rowData.severity]}</Chip></DataTable.DefaultCell> },
    { id: "title", header: "신호", accessor: "title", width: "1.2fr", minWidth: 150, cell: ({ rowData }) => <DataTable.DefaultCell>{rowData.success ? <><Chip size="condensed" color="critical">성공 흔적</Chip> </> : null}{rowData.title}</DataTable.DefaultCell> },
    { id: "subject", header: "대상", accessor: "subject", width: "1.2fr", minWidth: 140 },
    { id: "owner", header: groupBy ? `담당 (${groupBy})` : "담당 (호스트 그룹)", accessor: (row) => ownerFor(row), width: 140 },
    { id: "hosts", header: "호스트", accessor: (row) => row.hosts.length, alignment: "right", width: 80, cell: ({ rowData }) => <DataTable.DefaultCell>{rowData.hosts.length === 1 ? rowData.hosts[0] : rowData.hosts.length > 1 ? `${rowData.hosts.length}대` : "-"}</DataTable.DefaultCell> },
    { id: "count", header: "건수", accessor: "count", alignment: "right", width: category === null || category === "lifecycle" ? 130 : 100, cell: ({ rowData }) => <DataTable.DefaultCell>{isLifecycle(rowData) ? countText(rowData) : fmt(rowData.count)}{rowData.before !== null ? <span className="automation-note"> / {fmt(rowData.before)}</span> : null}</DataTable.DefaultCell> },
    { id: "last", header: category === "lifecycle" ? "지원 종료일" : "마지막", accessor: (row) => isLifecycle(row) ? row.eos ?? "" : row.last, width: 140, cell: ({ rowData }) => <DataTable.DefaultCell>{isLifecycle(rowData) ? (rowData.eos ? (category === "lifecycle" ? rowData.eos : `EOS ${rowData.eos}`) : "-") : kst(rowData.last)}</DataTable.DefaultCell> },
    { id: "triage", header: "처리", accessor: (row) => triage.triageOf(row.key)?.status ?? "new", width: 100, cell: ({ rowData }) => <DataTable.DefaultCell><TriageChip triage={triage.triageOf(rowData.key)} finding={rowData} /></DataTable.DefaultCell> },
  ], [category, groupBy, ownerFor, triage]);

  // A linked finding opens even where the filters hide it from the table.
  // The table clears its active row (no event) whenever its data is rebuilt - a refresh, a triage
  // change: only a click or a key closes the panel, so the onActiveRowChange above ignores those.
  const activeFinding = shown.find((finding) => finding.key === active) ?? (active !== null && active === searchParams.get("finding") ? findings.find((finding) => finding.key === active) ?? null : null);
  const errorEntries = Object.entries(errors).filter(([name]) => name !== "hosts") as [keyof typeof SECURITY_QUERY_LABELS, string][];

  return (
    <main className="dashboard-page" style={paletteVars as React.CSSProperties}>
      <section className="dashboard-heading">
        <div>
          <p className="eyebrow">SECURITY / LOG SIGNALS</p>
          <h1>Security signals</h1>
          <p className="dashboard-description">
            로그와 Application Security에서 공격 시도·접근 거부·로그온 실패·계정 변경을 찾고, 지원이 끝났거나 끝나 가는 S/W·OS를 더해 담당 그룹별로 보여 주며, 처리 상태를 함께 남깁니다.
          </p>
        </div>
        <div className="dashboard-actions">
          <SegmentSelector variant="compact" />
          <TimeframeSelector value={timeframe} onChange={(value) => { if (value) { setTimeframe(value); setRefreshedAt(Date.now()); setActive(null); } }}>
            <TimeframeSelector.Presets>{TIMEFRAME_SELECTOR_PRESETS.map((preset) => <TimeframeSelector.PresetItem key={`${preset.from}-${preset.to}`} value={preset} />)}<TimeframeSelector.PresetItem value={yesterdayPreset}>Yesterday</TimeframeSelector.PresetItem></TimeframeSelector.Presets>
          </TimeframeSelector>
          <RefreshControl intervalMs={autoRefresh.intervalMs} nextAt={autoRefresh.nextAt} refreshedAt={refreshedAt} onIntervalChange={autoRefresh.setIntervalMs} onRefresh={refresh} isRefreshing={isLoading} />
        </div>
      </section>

      <div className="security-page">
        <CappedNotice scans={scans} limit={settings.scanLimitGB} />
        {errorEntries.length > 0 && <div className="query-message" role="alert">{errorEntries.map(([name, message]) => `${SECURITY_QUERY_LABELS[name]}: ${message}`).join(" · ")}</div>}
        {truncated.includes("lifecycle") && <div className="query-message" role="status">S/W 수명주기: 프로세스가 25,000개를 넘어 일부만 판정했습니다. 세그먼트로 좁히세요.</div>}
        {truncated.some((name) => name !== "lifecycle") && <div className="query-message" role="status">{truncated.filter((name) => name !== "lifecycle").map((name) => SECURITY_QUERY_LABELS[name]).join(", ")} 결과가 1,000건 상한에 닿아 건수가 적은 신호가 빠졌을 수 있습니다{truncated.includes("web_access") ? "(웹 접근 로그는 접근 거부가 먼저 빠지고 공격 신호는 남습니다)" : ""}. 기간을 줄이거나 세그먼트로 좁히세요.</div>}
        {triage.error && <div className="query-message" role="alert">처리 상태를 읽거나 저장하지 못했습니다: {triage.error}</div>}

        <StatusBar scans={scans} limit={settings.scanLimitGB} sources={webSources} window={window} messages={settings.patternMessages} buckets={settings.authBuckets} posture={posture} lifecycle={lifecycle} lifecycleTable={lifecycleTable}>
          <PatternScanButton window={window} scan={scan} ready={queryOptions !== null} found={findings.filter(isPattern).length} low={findings.filter((finding) => isPattern(finding) && finding.severity === "low").length} onRun={runPatterns} />
        </StatusBar>
        <div className="security-tiles">
          {PAGE_CATEGORIES.map((item) => {
            const items = inScope.filter((finding) => finding.category === item);
            const counts = countFindings(items, triage.triageOf);
            return (
              <button key={item} type="button" className={`security-tile${category === item ? " security-tile-active" : ""}${counts.openHigh > 0 ? " security-tile-high" : ""}`} onClick={() => setCategory(category === item ? null : item)} aria-pressed={category === item}>
                <span className="security-tile-title">{CATEGORY_TITLES[item]}{item === "lifecycle" && <span className="security-tile-scope"> · 현재 기준</span>}</span>
                <CountLines counts={counts} isLoading={isLoading && items.length === 0} />
              </button>
            );
          })}
        </div>

        <div className="security-controls">
          <Select name="security-group-by" aria-label="담당 기준" value={groupBy} onChange={(next) => { if (typeof next === "string") update({ groupBy: next, fallback, myGroups: [] }); }}>
            <Select.Trigger><Select.DisplayValue><Text as="p">담당 기준: {groupBy || "호스트 그룹"}</Text></Select.DisplayValue></Select.Trigger>
            <Select.Content width="320px">
              <Select.Filter />
              <Select.Option value="" textValue="호스트 그룹">호스트 그룹</Select.Option>
              {tagOptions.length > 0 && <Select.Group>
                <Select.GroupLabel>호스트 태그</Select.GroupLabel>
                {tagOptions.map((option) => <Select.Option key={option.key} value={option.key} textValue={option.key}>{option.key} <span className="flow-start-meta">{option.hosts}대</span></Select.Option>)}
              </Select.Group>}
            </Select.Content>
          </Select>
          {(fallback !== "" || owners.includes("-")) && <Select name="security-group-fallback" aria-label="담당이 없는 호스트" value={fallback} onChange={(next) => { if (typeof next === "string") update({ groupBy, fallback: next, myGroups: [] }); }}>
            <Select.Trigger><Select.DisplayValue><Text as="p">없으면: {fallback === "" ? "-" : fallback === OWNER_HOST_GROUP ? "호스트 그룹" : fallback}</Text></Select.DisplayValue></Select.Trigger>
            <Select.Content width="320px">
              <Select.Filter />
              <Select.Option value="" textValue="-">- (묶지 않음)</Select.Option>
              {groupBy !== "" && <Select.Option value={OWNER_HOST_GROUP} textValue="호스트 그룹">호스트 그룹</Select.Option>}
              {tagOptions.some((option) => option.key !== groupBy) && <Select.Group>
                <Select.GroupLabel>호스트 태그</Select.GroupLabel>
                {tagOptions.filter((option) => option.key !== groupBy).map((option) => <Select.Option key={option.key} value={option.key} textValue={option.key}>{option.key} <span className="flow-start-meta">{option.hosts}대</span></Select.Option>)}
              </Select.Group>}
            </Select.Content>
          </Select>}
          <Select<string, true> name="security-my-groups" aria-label="내 담당 그룹" multiple value={myGroups} onChange={(next) => update({ groupBy, fallback, myGroups: Array.isArray(next) ? next : [] })}>
            <Select.Trigger placeholder="내 담당 그룹: 전체" />
            <Select.Content width="320px">
              <Select.Filter />
              {owners.map((owner) => <Select.Option key={owner} value={owner} textValue={owner}>{owner}</Select.Option>)}
            </Select.Content>
          </Select>
          <ToggleButtonGroup value={levelFilter} onChange={(value: string) => setLevelFilter(value === "all" ? "all" : "important")} aria-label="심각도">
            <ToggleButtonGroup.Item value="important">높음·중간</ToggleButtonGroup.Item>
            <ToggleButtonGroup.Item value="all">낮음 포함</ToggleButtonGroup.Item>
          </ToggleButtonGroup>
          <ToggleButtonGroup value={statusFilter} onChange={(value: string) => setStatusFilter(value === "all" ? "all" : value === "closed" ? "closed" : "open")} aria-label="처리 상태">
            <ToggleButtonGroup.Item value="open">미처리</ToggleButtonGroup.Item>
            <ToggleButtonGroup.Item value="closed">처리됨</ToggleButtonGroup.Item>
            <ToggleButtonGroup.Item value="all">전체</ToggleButtonGroup.Item>
          </ToggleButtonGroup>
          {category && <Button size="condensed" onClick={() => setCategory(null)}>{CATEGORY_TITLES[category]} 필터 해제</Button>}
        </div>

        <div className="security-body">
          <div className="security-main">
            <section className="security-groups" aria-label="담당 그룹별 현황">
              <h2>담당 그룹별 현황</h2>
              {groupRows.length === 0
                ? <p className="automation-note">{isLoading ? "읽는 중…" : "이 기간에는 신호가 없습니다."}</p>
                : <div className="security-group-list">
                    {groupRows.map((row) => (
                      <button key={row.group} type="button" className={`security-group${myGroups.includes(row.group) ? " security-group-mine" : ""}`} onClick={() => update({ groupBy, fallback, myGroups: myGroups.includes(row.group) ? myGroups.filter((group) => group !== row.group) : [...myGroups, row.group] })} title="눌러서 내 담당 그룹으로 고르거나 빼기">
                        <strong>{row.group}</strong>
                        <CountLines counts={row.counts} isLoading={false} />
                      </button>
                    ))}
                  </div>}
            </section>

            <DataTable data={shown} columns={columns} rowId={(row) => row.key} sortable fullWidth resizable interactiveRows activeRow={activeFinding ? activeFinding.key : null} onActiveRowChange={(row, event) => { if (row !== null || event !== undefined) setActive(row); }} loading={isLoading && findings.length === 0} variant={{ verticalDividers: true }}>
              <DataTable.EmptyState>{isLoading ? "읽는 중…" : statusFilter === "open" ? "미처리 신호가 없습니다." : "조건에 맞는 신호가 없습니다."}</DataTable.EmptyState>
              <DataTable.Pagination defaultPageSize={25} pageSizeOptions={[10, 25, 50, 100]} />
            </DataTable>
          </div>

          <aside className="security-side">
            {activeFinding
              ? <FindingDetails key={activeFinding.key} finding={activeFinding} owner={ownerFor(activeFinding)} triage={triage.triageOf(activeFinding.key)} window={window} options={queryOptions} isSaving={triage.isSaving} pending={triage.pending} historyError={triage.historyError} onSave={(status, note) => { void triage.save(activeFinding, status, note); }} />
              : <section className="security-details security-details-empty"><p>표에서 신호를 고르면 근거, 조치, 원본 로그와 처리 상태가 여기에 나옵니다.</p></section>}
            <section className="security-related" aria-label="관련 앱">
              <h2>더 깊이 보기: Dynatrace 보안 앱</h2>
              {RELATED_APPS.map((app) => (
                <a key={app.id} href={appLink(app.id)} target="_blank" rel="noopener noreferrer" className="security-related-app">
                  <strong>{app.name} <ExternalLinkIcon /></strong>
                  <span>{app.text}</span>
                </a>
              ))}
              <p className="automation-note">매주 담당자에게 이 내용을 보내려면 <Link to="/automation">Automation</Link>의 Security Briefing을 만드세요.</p>
            </section>
          </aside>
        </div>
      </div>
    </main>
  );
};
