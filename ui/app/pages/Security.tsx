import React, { useMemo, useState } from "react";
import { Button } from "@dynatrace/strato-components/buttons";
import { Chip } from "@dynatrace/strato-components/content";
import { SegmentSelector } from "@dynatrace/strato-components/filters";
import { Select, TextInput, ToggleButtonGroup } from "@dynatrace/strato-components/forms";
import { DataTable, type DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { Text } from "@dynatrace/strato-components/typography";
import { ExternalLinkIcon } from "@dynatrace/strato-icons";
import { getEnvironmentUrl } from "@dynatrace-sdk/app-environment";
import { getIntentLink } from "@dynatrace-sdk/navigation";
import { Link } from "react-router-dom";
import { RefreshControl } from "../components/RefreshControl";
import { useAutoRefresh } from "../hooks/useAutoRefresh";
import { SECURITY_QUERY_LABELS, SECURITY_WINDOWS, resolveSecurityWindow, useSecuritySignals, type ResolvedSecurityWindow, type SecurityWindow } from "../hooks/useSecuritySignals";
import { TRIAGE_LABELS, TRIAGE_ORDER, useSecurityPrefs, useSecurityTriage, type Triage, type TriageStatus } from "../hooks/useSecurityTriage";
import { SEC_CATEGORIES, SEC_CATEGORY_TITLES, ownerOf, type SecCategory, type SecFinding, type SecSeverity } from "../securitySignals";
import { paletteVars } from "../theme/colors";

const SEVERITY_LABELS: Record<SecSeverity, string> = { high: "높음", medium: "중간", low: "낮음" };
const SEVERITY_COLORS: Record<SecSeverity, "critical" | "warning" | "neutral"> = { high: "critical", medium: "warning", low: "neutral" };
const TRIAGE_COLORS: Record<TriageStatus | "new", "neutral" | "primary" | "warning" | "success"> = { new: "neutral", ack: "primary", working: "warning", done: "success", normal: "success" };

type StatusFilter = "open" | "all" | "closed";
type LevelFilter = "important" | "all";

const fmt = (value: number) => Math.round(value).toLocaleString("ko-KR");
const kst = (iso: string) => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }) : "-";
};

/** Done or normal, unless the signal came back after it was marked. */
const isClosed = (triage: Triage | null, finding: SecFinding) => triage !== null && (triage.status === "done" || triage.status === "normal") && !(finding.last > triage.at);
const cameBack = (triage: Triage | null, finding: SecFinding) => triage !== null && (triage.status === "done" || triage.status === "normal") && finding.last > triage.at;

const appLink = (appId: string) => `${getEnvironmentUrl().replace(/\/$/, "")}/ui/apps/${appId}`;
/** Dynatrace's own security apps - deeper than a log signal: investigations, attacks, vulnerabilities. */
const RELATED_APPS = [
  { id: "dynatrace.security.investigator", name: "Investigations", text: "로그 기반 침해 조사: 증거 목록을 모으고 쿼리를 이어 가며 경로를 추적합니다." },
  { id: "dynatrace.security.threats.exploits", name: "Threats & Exploits", text: "Runtime Application Protection이 탐지·차단한 공격(SQLi, JNDI, 명령 실행)." },
  { id: "dynatrace.security.vulnerabilities", name: "Vulnerabilities", text: "실행 중인 코드의 취약점과 실제 노출 여부(Runtime Vulnerability Analytics)." },
  { id: "dynatrace.security.posturemanagement", name: "Security Posture Management", text: "Kubernetes·클라우드 설정의 보안 기준 준수." },
];

/** A DQL string literal. */
const dqlString = (value: string) => JSON.stringify(value);

/** The raw log lines behind a finding, for the Logs or Notebooks app. */
const evidenceQuery = (finding: SecFinding, window: ResolvedSecurityWindow) => {
  const head = `fetch logs, from: ${dqlString(window.from)}, to: ${dqlString(window.to)}`;
  const hosts = finding.hosts.length > 0 ? `\n| filter in(host.name, {${finding.hosts.slice(0, 20).map(dqlString).join(", ")}})` : "";
  if (finding.category === "web" || finding.category === "denied") {
    const ip = finding.subject.includes("/24") ? finding.subject.split(".").slice(0, 3).join(".") + "." : finding.ips[0] ?? "";
    return `${head}\n| filter log.source == ${dqlString(finding.source)}${hosts}${ip ? `\n| filter contains(content, ${dqlString(ip)})` : ""}\n| sort timestamp desc\n| limit 200`;
  }
  if (finding.source === "Windows Security") {
    const subject = finding.subject !== "-" ? `\n| filter contains(content, ${dqlString(finding.subject)})` : "";
    return `${head}\n| filter log.source == "Windows Security Log"${hosts}${subject}\n| sort timestamp desc\n| limit 200`;
  }
  if (finding.kind === "appsec_vulnerability") return `fetch security.events, from: ${dqlString(window.from)}, to: ${dqlString(window.to)}\n| filter event.type == "VULNERABILITY_FINDING" and component.name == ${dqlString(finding.subject)}\n| summarize { processes = countDistinct(object.id), last = max(timestamp) }, by: { vulnerability.id, vulnerability.title, vulnerability.risk.level, cve = arrayFirst(vulnerability.references.cve), host.name }\n| sort vulnerability.risk.level asc`;
  if (finding.category === "appsec") return `fetch security.events, from: ${dqlString(window.from)}, to: ${dqlString(window.to)}\n| filter event.type != "VULNERABILITY_STATE_REPORT_EVENT" and event.type != "VULNERABILITY_FINDING"\n| sort timestamp desc\n| limit 200`;
  return `${head}\n| filter log.source == ${dqlString(finding.source)}${hosts}\n| sort timestamp desc\n| limit 200`;
};

const NewTab = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <Button as="a" href={href} target="_blank" rel="noopener noreferrer" size="condensed">{children}<Button.Suffix><ExternalLinkIcon /></Button.Suffix></Button>
);

const TriageChip = ({ triage, finding }: { triage: Triage | null; finding: SecFinding }) => {
  if (cameBack(triage, finding)) return <Chip size="condensed" color="critical">다시 발생</Chip>;
  const status = triage?.status ?? "new";
  return <Chip size="condensed" color={TRIAGE_COLORS[status]}>{TRIAGE_LABELS[status]}</Chip>;
};

/** One finding: why it is there, what to do, the evidence, and who handled it. */
const FindingDetails = ({ finding, owner, triage, window, onSave, isSaving }: { finding: SecFinding; owner: string; triage: Triage | null; window: ResolvedSecurityWindow; onSave: (status: TriageStatus, note: string) => void; isSaving: boolean }) => {
  const [note, setNote] = useState(triage?.note ?? "");
  return (
    <section className="security-details" aria-label="신호 상세">
      <header>
        <div className="security-details-title">
          <Chip color={SEVERITY_COLORS[finding.severity]}>{SEVERITY_LABELS[finding.severity]}</Chip>
          <h2>{finding.title}</h2>
          <TriageChip triage={triage} finding={finding} />
          {finding.usual && <Chip size="condensed" color="neutral">평소 패턴</Chip>}
        </div>
        <p className="security-subject">{finding.subject} · {owner} · {fmt(finding.count)}건{finding.before !== null ? ` (이전 기간 ${fmt(finding.before)})` : ""}</p>
      </header>
      <dl className="security-facts">
        <dt>근거</dt><dd>{finding.why}</dd>
        <dt>조치</dt><dd>{finding.action}</dd>
        <dt>호스트</dt><dd>{finding.hosts.length > 0 ? finding.hosts.join(", ") : "-"}</dd>
        {finding.ips.length > 0 && <><dt>출발지 IP</dt><dd>{finding.ips.join(", ")}</dd></>}
        {finding.statuses.length > 0 && <><dt>{finding.category === "appsec" ? "위험도·CVE" : "응답 코드"}</dt><dd>{finding.statuses.join(", ")}</dd></>}
        <dt>로그</dt><dd>{finding.source || "-"}</dd>
        <dt>처음·마지막</dt><dd>{kst(finding.first)} ~ {kst(finding.last)}</dd>
      </dl>
      {finding.sample && <pre className="security-sample">{finding.sample}</pre>}
      <div className="security-links">
        <NewTab href={getIntentLink({ "dt.query": evidenceQuery(finding, window) })}>원본 로그 열기</NewTab>
        {finding.category === "appsec"
          ? <NewTab href={appLink("dynatrace.security.threats.exploits")}>Threats & Exploits</NewTab>
          : <NewTab href={appLink("dynatrace.security.investigator")}>Investigations에서 조사</NewTab>}
      </div>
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
        <p className="automation-note">처리 상태는 이 환경의 모든 사용자에게 보입니다. 조치 완료·정상으로 둔 신호가 그 뒤에 다시 잡히면 &quot;다시 발생&quot;으로 표시됩니다.</p>
      </div>
    </section>
  );
};

/** Security signals: attacks, denials, logon and account changes from logs, by owner group, with who handled what. */
export const Security = () => {
  const [windowChoice, setWindowChoice] = useState<SecurityWindow>(SECURITY_WINDOWS[2]);
  const [refreshedAt, setRefreshedAt] = useState(() => Date.now());
  const window = useMemo(() => resolveSecurityWindow(windowChoice, refreshedAt), [windowChoice, refreshedAt]);
  const { findings, index, tagOptions, isLoading, errors, truncated } = useSecuritySignals(window);
  const triage = useSecurityTriage();
  const { prefs, update } = useSecurityPrefs();
  const refresh = () => setRefreshedAt(Date.now());
  const autoRefresh = useAutoRefresh(refreshedAt, refresh);

  const [category, setCategory] = useState<SecCategory | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("open");
  const [levelFilter, setLevelFilter] = useState<LevelFilter>("important");
  const [active, setActive] = useState<string | null>(null);

  const groupBy = prefs.groupBy && tagOptions.some((option) => option.key === prefs.groupBy) ? prefs.groupBy : "";
  const ownerFor = useMemo(() => (finding: SecFinding) => ownerOf(finding, groupBy, index), [groupBy, index]);
  const owners = useMemo(() => Array.from(new Set(findings.map(ownerFor))).sort(), [findings, ownerFor]);
  const myGroups = prefs.myGroups.filter((group) => owners.includes(group));

  const inScope = useMemo(() => findings.filter((finding) => myGroups.length === 0 || myGroups.includes(ownerFor(finding))), [findings, myGroups, ownerFor]);
  const shown = useMemo(() => inScope.filter((finding) => {
    if (category && finding.category !== category) return false;
    if (levelFilter === "important" && finding.severity === "low") return false;
    const closed = isClosed(triage.triageOf(finding.key), finding);
    return statusFilter === "all" || (statusFilter === "open" ? !closed : closed);
  }), [inScope, category, levelFilter, statusFilter, triage]);

  const groupRows = useMemo(() => {
    const rows = new Map<string, { group: string; high: number; medium: number; low: number; open: number }>();
    for (const finding of inScope) {
      const group = ownerFor(finding);
      const row = rows.get(group) ?? { group, high: 0, medium: 0, low: 0, open: 0 };
      row[finding.severity]++;
      if (!isClosed(triage.triageOf(finding.key), finding) && finding.severity !== "low") row.open++;
      rows.set(group, row);
    }
    return Array.from(rows.values()).sort((a, b) => b.high - a.high || b.open - a.open || b.medium - a.medium || a.group.localeCompare(b.group));
  }, [inScope, ownerFor, triage]);

  const columns = useMemo<DataTableColumnDef<SecFinding>[]>(() => [
    { id: "severity", header: "심각도", width: 90, accessor: (row) => ["high", "medium", "low"].indexOf(row.severity), cell: ({ rowData }) => <DataTable.DefaultCell><Chip size="condensed" color={SEVERITY_COLORS[rowData.severity]}>{SEVERITY_LABELS[rowData.severity]}</Chip></DataTable.DefaultCell> },
    { id: "title", header: "신호", accessor: "title", width: "1.2fr", minWidth: 150 },
    { id: "subject", header: "대상", accessor: "subject", width: "1.2fr", minWidth: 140 },
    { id: "owner", header: groupBy ? `담당 (${groupBy})` : "담당 (호스트 그룹)", accessor: (row) => ownerFor(row), width: 140 },
    { id: "hosts", header: "호스트", accessor: (row) => row.hosts.length, alignment: "right", width: 80, cell: ({ rowData }) => <DataTable.DefaultCell>{rowData.hosts.length === 1 ? rowData.hosts[0] : rowData.hosts.length > 1 ? `${rowData.hosts.length}대` : "-"}</DataTable.DefaultCell> },
    { id: "count", header: "건수", accessor: "count", alignment: "right", width: 100, cell: ({ rowData }) => <DataTable.DefaultCell>{fmt(rowData.count)}{rowData.before !== null ? <span className="automation-note"> / {fmt(rowData.before)}</span> : null}</DataTable.DefaultCell> },
    { id: "last", header: "마지막", accessor: "last", width: 120, cell: ({ rowData }) => <DataTable.DefaultCell>{kst(rowData.last)}</DataTable.DefaultCell> },
    { id: "triage", header: "처리", accessor: (row) => triage.triageOf(row.key)?.status ?? "new", width: 100, cell: ({ rowData }) => <DataTable.DefaultCell><TriageChip triage={triage.triageOf(rowData.key)} finding={rowData} /></DataTable.DefaultCell> },
  ], [groupBy, ownerFor, triage]);

  const activeFinding = shown.find((finding) => finding.key === active) ?? null;
  const sampled = window.webSampling > 1;
  const errorEntries = Object.entries(errors).filter(([name]) => name !== "hosts") as [keyof typeof SECURITY_QUERY_LABELS, string][];

  return (
    <main className="dashboard-page" style={paletteVars as React.CSSProperties}>
      <section className="dashboard-heading">
        <div>
          <p className="eyebrow">SECURITY / LOG SIGNALS</p>
          <h1>Security signals</h1>
          <p className="dashboard-description">
            웹 접근 로그, Windows 보안 로그, Linux 인증 로그와 Dynatrace Application Security에서 공격 시도, 반복된 접근 거부, 로그온 실패, 계정·권한 변경을 찾아 담당 그룹별로 보여 줍니다.
            신호마다 확인·조치 상태를 남겨 개발자와 담당자가 함께 처리합니다.
          </p>
        </div>
        <div className="dashboard-actions">
          <SegmentSelector variant="compact" />
          <ToggleButtonGroup value={windowChoice.value} onChange={(value: string) => { const next = SECURITY_WINDOWS.find((option) => option.value === value); if (next) { setWindowChoice(next); setRefreshedAt(Date.now()); setActive(null); } }} aria-label="기간">
            {SECURITY_WINDOWS.map((option) => <ToggleButtonGroup.Item key={option.value} value={option.value}>{option.label}</ToggleButtonGroup.Item>)}
          </ToggleButtonGroup>
          <RefreshControl intervalMs={autoRefresh.intervalMs} nextAt={autoRefresh.nextAt} refreshedAt={refreshedAt} onIntervalChange={autoRefresh.setIntervalMs} onRefresh={refresh} isRefreshing={isLoading} />
        </div>
      </section>

      <div className="security-page">
        {sampled && <div className="query-message" role="status">웹 접근 로그는 {windowChoice.label} 동안 1/{window.webSampling}만 읽습니다. 건수는 추정이고, 몇 번뿐인 시도는 빠질 수 있습니다. 6시간 이하로 보면 전부 읽습니다.</div>}
        {errorEntries.length > 0 && <div className="query-message" role="alert">{errorEntries.map(([name, message]) => `${SECURITY_QUERY_LABELS[name]}: ${message}`).join(" · ")}</div>}
        {truncated.length > 0 && <div className="query-message" role="status">{truncated.map((name) => SECURITY_QUERY_LABELS[name]).join(", ")} 결과가 1,000건 상한에 닿아 건수가 적은 신호가 빠졌을 수 있습니다. 기간을 줄이거나 세그먼트로 좁히세요.</div>}
        {triage.error && <div className="query-message" role="alert">처리 상태를 읽거나 저장하지 못했습니다: {triage.error}</div>}

        <div className="security-tiles">
          {SEC_CATEGORIES.map((item) => {
            const items = inScope.filter((finding) => finding.category === item);
            const high = items.filter((finding) => finding.severity === "high").length;
            const open = items.filter((finding) => finding.severity !== "low" && !isClosed(triage.triageOf(finding.key), finding)).length;
            return (
              <button key={item} type="button" className={`security-tile${category === item ? " security-tile-active" : ""}${high > 0 ? " security-tile-high" : ""}`} onClick={() => setCategory(category === item ? null : item)} aria-pressed={category === item}>
                <span className="security-tile-title">{SEC_CATEGORY_TITLES.Korean[item]}</span>
                <strong>{isLoading && items.length === 0 ? "…" : items.length}</strong>
                <span className="automation-note">높음 {high} · 미처리 {open}</span>
              </button>
            );
          })}
        </div>

        <div className="security-controls">
          <Select name="security-group-by" aria-label="담당 기준" value={groupBy} onChange={(next) => { if (typeof next === "string") update({ groupBy: next, myGroups: [] }); }}>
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
          <Select<string, true> name="security-my-groups" aria-label="내 담당 그룹" multiple value={myGroups} onChange={(next) => update({ groupBy, myGroups: Array.isArray(next) ? next : [] })}>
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
          {category && <Button size="condensed" onClick={() => setCategory(null)}>{SEC_CATEGORY_TITLES.Korean[category]} 필터 해제</Button>}
        </div>

        <div className="security-body">
          <div className="security-main">
            <section className="security-groups" aria-label="담당 그룹별 현황">
              <h2>담당 그룹별 현황</h2>
              {groupRows.length === 0
                ? <p className="automation-note">{isLoading ? "읽는 중…" : "이 기간에는 신호가 없습니다."}</p>
                : <div className="security-group-list">
                    {groupRows.map((row) => (
                      <button key={row.group} type="button" className={`security-group${myGroups.includes(row.group) ? " security-group-mine" : ""}`} onClick={() => update({ groupBy, myGroups: myGroups.includes(row.group) ? myGroups.filter((group) => group !== row.group) : [...myGroups, row.group] })} title="눌러서 내 담당 그룹으로 고르거나 빼기">
                        <strong>{row.group}</strong>
                        <span>{row.high > 0 && <b className="security-high">높음 {row.high}</b>} 중간 {row.medium} · 낮음 {row.low}</span>
                        <span className="automation-note">미처리 {row.open}</span>
                      </button>
                    ))}
                  </div>}
            </section>

            <DataTable data={shown} columns={columns} rowId={(row) => row.key} sortable fullWidth resizable interactiveRows activeRow={activeFinding ? activeFinding.key : null} onActiveRowChange={(row) => setActive(row)} loading={isLoading && findings.length === 0} variant={{ verticalDividers: true }}>
              <DataTable.EmptyState>{isLoading ? "읽는 중…" : statusFilter === "open" ? "미처리 신호가 없습니다." : "조건에 맞는 신호가 없습니다."}</DataTable.EmptyState>
              <DataTable.Pagination defaultPageSize={25} />
            </DataTable>
          </div>

          <aside className="security-side">
            {activeFinding
              ? <FindingDetails key={activeFinding.key} finding={activeFinding} owner={ownerFor(activeFinding)} triage={triage.triageOf(activeFinding.key)} window={window} isSaving={triage.isSaving} onSave={(status, note) => { void triage.save(activeFinding.key, status, note); }} />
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
