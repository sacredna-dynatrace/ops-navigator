import React, { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@dynatrace/strato-components/buttons";
import { Chip } from "@dynatrace/strato-components/content";
import { ToggleButtonGroup } from "@dynatrace/strato-components/forms";
import { Sheet } from "@dynatrace/strato-components/overlays";
import { DataTable, type DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { ExternalLinkIcon } from "@dynatrace/strato-icons";
import { getIntentLink } from "@dynatrace-sdk/navigation";
import { forSecurityWindow, securityWindowOf, type SecurityQueryOptions } from "../hooks/useSecuritySignals";
import { TRACE_CAP, TRACE_HOURS, buildTraces, filterSteps, summaryText, traceQuery, traceWindow, traceableIps, type IpTrace, type TraceFilter, type TraceStep } from "../securityTrace";
import type { SecFinding } from "../securitySignals";

type Metadata = { grail?: { scannedBytes?: number } } | undefined;
type RunQuery = (query: string, maxResultRecords: number, maxResultBytes?: number) => Promise<{ records: Record<string, unknown>[]; metadata: Metadata }>;
type Result = { ips: string[]; from: string; to: string; query: string; records: Record<string, unknown>[]; gb: number; capped: boolean };

const time = (iso: string, seconds: boolean) => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" as const } : {}), hour12: false }) : "-";
};
const clock = (iso: string) => new Date(iso).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const markLabel = (step: TraceStep) => (step.kind === "logon succeeded" ? (step.mark === "critical" ? "실패 뒤 성공" : "외부 로그온") : step.mark === "critical" ? "성공 흔적" : "2xx 응답");

const n = (value: number) => value.toLocaleString("ko-KR");

const IP_COLUMN: DataTableColumnDef<TraceStep> = { id: "ip", header: "IP", accessor: "ip", width: 140 };
const COLUMNS: DataTableColumnDef<TraceStep>[] = [
  { id: "first", header: "시작", accessor: "first", width: 140, cell: ({ rowData }) => <DataTable.DefaultCell>{time(rowData.first, true)}</DataTable.DefaultCell> },
  { id: "last", header: "끝", accessor: "last", width: 90, cell: ({ rowData }) => <DataTable.DefaultCell>{clock(rowData.last)}</DataTable.DefaultCell> },
  { id: "host", header: "서버", accessor: "host", width: "1fr", minWidth: 130 },
  { id: "title", header: "활동", accessor: "title", width: "1fr", minWidth: 150 },
  { id: "mark", header: "성공 의심", accessor: (row) => (row.mark === "critical" ? 0 : row.mark === "warning" ? 1 : 2), width: 110, cell: ({ rowData }) => <DataTable.DefaultCell>{rowData.mark ? <Chip size="condensed" color={rowData.mark}>{markLabel(rowData)}</Chip> : ""}</DataTable.DefaultCell> },
  { id: "count", header: "건수", accessor: "count", alignment: "right", width: 120, cell: ({ rowData }) => <DataTable.DefaultCell>{rowData.count.toLocaleString("ko-KR")}{rowData.posts > 0 ? ` (POST ${rowData.posts.toLocaleString("ko-KR")})` : ""}</DataTable.DefaultCell> },
  { id: "statuses", header: "응답", accessor: (row) => row.statuses.join(", "), width: 90 },
  { id: "details", header: "경로·계정 (일부)", accessor: (row) => row.details.join("  "), width: "2fr", minWidth: 220 },
  { id: "source", header: "로그", accessor: "source", width: "1fr", minWidth: 140 },
];

const MULTI_COLUMNS = [COLUMNS[0], COLUMNS[1], IP_COLUMN, ...COLUMNS.slice(2)];

const strongest = (trace: IpTrace) => trace.steps.find((step) => step.mark === trace.mark);
/** One row an address, the ones to look at first on top. */
const IP_COLUMNS: DataTableColumnDef<IpTrace>[] = [
  { id: "ip", header: "IP", accessor: "ip", width: "1fr", minWidth: 140 },
  { id: "mark", header: "성공 의심", accessor: (row) => (row.mark === "critical" ? 0 : row.mark === "warning" ? 1 : 2), width: 120, cell: ({ rowData }) => { const step = strongest(rowData); return <DataTable.DefaultCell>{rowData.mark && step ? <Chip size="condensed" color={rowData.mark}>{markLabel(step)}</Chip> : ""}</DataTable.DefaultCell>; } },
  { id: "failed", header: "로그온 실패", accessor: (row) => row.summary.failedLogons, alignment: "right", width: 110, cell: ({ rowData }) => <DataTable.DefaultCell>{n(rowData.summary.failedLogons)}</DataTable.DefaultCell> },
  { id: "logons", header: "로그온 성공", accessor: (row) => row.summary.logons, alignment: "right", width: 110, cell: ({ rowData }) => <DataTable.DefaultCell>{n(rowData.summary.logons)}</DataTable.DefaultCell> },
  { id: "requests", header: "웹 요청", accessor: (row) => row.summary.requests, alignment: "right", width: 100, cell: ({ rowData }) => <DataTable.DefaultCell>{n(rowData.summary.requests)}</DataTable.DefaultCell> },
  { id: "attacks", header: "공격으로 보이는 요청", accessor: (row) => row.summary.attacks, alignment: "right", width: 160, cell: ({ rowData }) => <DataTable.DefaultCell>{n(rowData.summary.attacks)}</DataTable.DefaultCell> },
  { id: "hosts", header: "서버", accessor: (row) => row.summary.hosts.length, width: "1fr", minWidth: 130, cell: ({ rowData }) => <DataTable.DefaultCell>{rowData.summary.hosts.length === 1 ? rowData.summary.hosts[0] : `${rowData.summary.hosts.length}대`}</DataTable.DefaultCell> },
  { id: "first", header: "처음", accessor: "first", width: 140, cell: ({ rowData }) => <DataTable.DefaultCell>{time(rowData.first, true)}</DataTable.DefaultCell> },
  { id: "last", header: "마지막", accessor: "last", width: 140, cell: ({ rowData }) => <DataTable.DefaultCell>{time(rowData.last, true)}</DataTable.DefaultCell> },
];

type Traces = ReturnType<typeof buildTraces>;

const TraceResult = ({ result, traces, noWebFiles }: { result: Result; traces: Traces; noWebFiles: boolean }) => {
  const [chosen, setChosen] = useState<string | null>(null);
  const [filter, setFilter] = useState<TraceFilter>("all");
  const several = result.ips.length > 1;
  const steps = useMemo(() => (chosen === null ? traces.steps : traces.traces.find((trace) => trace.ip === chosen)?.steps ?? []), [traces, chosen]);
  const notable = useMemo(() => filterSteps(steps, "notable"), [steps]);
  const suspect = useMemo(() => filterSteps(steps, "suspect"), [steps]);
  const shown = filter === "all" ? steps : filter === "notable" ? notable : suspect;
  return (
    <>
      <p className="security-evidence-title">
        <strong>{several ? `IP ${result.ips.length}개 중 ${traces.traces.length}개 발견 · ` : ""}{summaryText(traces.summary)}</strong>{" "}
        <span className="automation-note">{time(result.from, false)} ~ {time(result.to, false)} · 읽은 양 {result.gb.toFixed(1)} GB</span>
      </p>
      {result.capped && <p className="automation-note" role="alert">읽기 상한에 걸려 일부만 읽었습니다. 빠진 행적이 있을 수 있습니다.</p>}
      {result.records.length >= TRACE_CAP && <p className="automation-note" role="alert">행이 너무 많아 뒤쪽 시간이 잘렸습니다.</p>}
      {several && <>
        <h3 className="security-trace-heading">IP별 요약 <span className="automation-note">성공 흔적이나 로그온 성공이 있는 IP가 위에 옵니다. 행을 누르면 아래에 그 IP만 나옵니다.</span></h3>
        <DataTable data={traces.traces} columns={IP_COLUMNS} rowId={(row) => row.ip} sortable resizable fullWidth interactiveRows activeRow={chosen} onActiveRowChange={(row, event) => { if (row !== null || event !== undefined) setChosen(row); }}>
          <DataTable.EmptyState>읽은 로그에서 이 IP들을 찾지 못했습니다.</DataTable.EmptyState>
          <DataTable.Pagination defaultPageSize={10} pageSizeOptions={[10, 25, 50]} />
        </DataTable>
        {traces.missing.length > 0 && <p className="automation-note">이 시간에 기록이 없는 IP: {traces.missing.join(", ")}</p>}
      </>}
      <h3 className="security-trace-heading">시간순 행적 <span className="automation-note">{chosen ?? (several ? "모든 IP" : result.ips[0])}</span></h3>
      <div className="security-links">
        {chosen !== null && <Button size="condensed" onClick={() => setChosen(null)}>모든 IP 보기</Button>}
        <ToggleButtonGroup value={filter} onChange={(value) => setFilter(value as TraceFilter)} aria-label="행적 걸러 보기">
          <ToggleButtonGroup.Item value="all">전체 ({n(steps.length)})</ToggleButtonGroup.Item>
          <ToggleButtonGroup.Item value="notable">공격·로그온만 ({n(notable.length)})</ToggleButtonGroup.Item>
          <ToggleButtonGroup.Item value="suspect">성공 의심만 ({n(suspect.length)})</ToggleButtonGroup.Item>
        </ToggleButtonGroup>
        <Button as="a" href={getIntentLink({ "dt.query": result.query }, "dynatrace.notebooks", "view-query")} target="_blank" rel="noopener noreferrer" size="condensed">쿼리를 노트북에서 열기<Button.Suffix><ExternalLinkIcon /></Button.Suffix></Button>
      </div>
      <DataTable data={shown} columns={several ? MULTI_COLUMNS : COLUMNS} sortable resizable fullWidth lineWrap>
        <DataTable.EmptyState>{steps.length === 0 ? "읽은 로그에서 이 IP를 찾지 못했습니다." : "이 조건에 맞는 행이 없습니다."}</DataTable.EmptyState>
        <DataTable.Pagination defaultPageSize={50} pageSizeOptions={[25, 50, 100]} />
      </DataTable>
      <ul className="security-trace-notes">
        <li>공격·로그온만: 공격으로 보이는 요청, 접근 거부(401/403), 로그온과 계정 변경입니다. 일반 요청과 SSH 연결·종료는 숨깁니다.</li>
        <li>성공 의심만: DB 오류를 낸 요청, 웹셸 의심, 2xx로 응답한 공격 요청, 5번 이상 실패한 뒤의 로그온, 외부 IP의 로그온입니다. 괄호 안은 건수가 아니라 묶은 행의 수입니다.</li>
        <li>같은 IP가 같은 서버에서 한 같은 활동은 10분 안에 이어지면 한 줄로 묶습니다.</li>
        <li>여러 사람이 함께 쓰는 IP(회사, 통신사)이면 한 사람의 행적이 아닐 수 있습니다.</li>
        {noWebFiles
          ? <li>이 환경에서는 웹 접근 로그 파일을 찾지 못해 웹 요청은 읽지 않았습니다.</li>
          : <li>한 요청이 프록시와 서버 로그에 각각 남으면 두 번 셉니다. 이 IP가 XFF의 뒤쪽에만 적힌 요청은 넣지 않습니다.</li>}
      </ul>
    </>
  );
};

/**
 * "IP 행적 보기": the finding's addresses across the access logs, the auth logs and the Windows logons, all
 * read at once: a row an address, then their steps in order. It is about the addresses, not the finding, so it opens in a sheet of its own; the panel keeps one line. What was
 * read stays until another finding is opened: opening the sheet again runs nothing (`securityTrace.ts`).
 */
export const SecurityTrace = ({ finding, windowTo, options, runQuery }: { finding: SecFinding; windowTo: string; options: SecurityQueryOptions | null; runQuery: RunQuery }) => {
  const ips = useMemo(() => traceableIps(finding), [finding]);
  const [isOpen, setIsOpen] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isMounted = useRef(true);
  useEffect(() => {
    isMounted.current = true;
    return () => { isMounted.current = false; };
  }, []);
  const traces = useMemo(() => (result ? buildTraces(result.records, result.ips, finding.defaultPage ? finding.source : null) : null), [result, finding.defaultPage, finding.source]);
  if (ips.length === 0) return null;

  const run = async () => {
    if (!options || isRunning) return;
    setIsRunning(true);
    setError(null);
    const { from, to } = traceWindow(finding, windowTo, Date.now());
    const query = forSecurityWindow(traceQuery(ips), securityWindowOf({ from, to }), options);
    try {
      const { records, metadata } = await runQuery(query, TRACE_CAP, 50_000_000);
      const bytes = metadata?.grail?.scannedBytes ?? 0;
      if (isMounted.current) setResult({ ips, from, to, query, records, gb: bytes / 1e9, capped: bytes >= options.scanLimitGB * 1e9 * 0.999 });
    } catch (reason) {
      if (isMounted.current) setError(reason instanceof Error ? reason.message : String(reason));
    }
    if (isMounted.current) setIsRunning(false);
  };
  const open = () => {
    setIsOpen(true);
    if (!result) void run();
  };

  return (
    <div className="security-trace">
      <div className="security-links">
        <Button size="condensed" color="primary" disabled={!options} onClick={open}>{result ? "행적 다시 열기" : ips.length > 1 ? `IP ${ips.length}개의 행적 한 번에 보기` : "IP 행적 보기"}</Button>
      </div>
      <p className="automation-note">{traces ? summaryText(traces.summary) : `신호 앞뒤 ${TRACE_HOURS}시간 동안 여러 서버에서 한 일을 시간순으로 봅니다. 누를 때만 로그를 읽습니다.`}</p>
      <Sheet title={ips.length > 1 ? `IP 행적: ${finding.title} · ${finding.subject}` : `IP 행적: ${ips[0]}`} show={isOpen} onDismiss={() => setIsOpen(false)} actions={<Button onClick={() => setIsOpen(false)}>닫기</Button>}>
        <div className="security-trace-sheet">
          <div className="security-links">
            <Button size="condensed" color="primary" disabled={!options || isRunning} onClick={() => { void run(); }}>{isRunning ? "행적 찾는 중…" : "다시 읽기"}</Button>
          </div>
          {error !== null && <p className="automation-note" role="alert">행적을 읽지 못했습니다: {error}</p>}
          {result && traces && <TraceResult key={result.query} result={result} traces={traces} noWebFiles={options?.webSources.length === 0} />}
        </div>
      </Sheet>
    </div>
  );
};
