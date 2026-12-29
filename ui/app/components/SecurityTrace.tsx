import React, { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@dynatrace/strato-components/buttons";
import { Chip } from "@dynatrace/strato-components/content";
import { Select, Switch } from "@dynatrace/strato-components/forms";
import { Sheet } from "@dynatrace/strato-components/overlays";
import { DataTable, type DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { Text } from "@dynatrace/strato-components/typography";
import { ExternalLinkIcon } from "@dynatrace/strato-icons";
import { getIntentLink } from "@dynatrace-sdk/navigation";
import { forSecurityWindow, securityWindowOf, type SecurityQueryOptions } from "../hooks/useSecuritySignals";
import { TRACE_CAP, TRACE_HOURS, buildTrace, summaryText, traceQuery, traceWindow, traceableIps, type TraceStep } from "../securityTrace";
import type { SecFinding } from "../securitySignals";

type Metadata = { grail?: { scannedBytes?: number } } | undefined;
type RunQuery = (query: string, maxResultRecords: number, maxResultBytes?: number) => Promise<{ records: Record<string, unknown>[]; metadata: Metadata }>;
type Result = { from: string; to: string; query: string; records: Record<string, unknown>[]; gb: number; capped: boolean };

const time = (iso: string, seconds: boolean) => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" as const } : {}), hour12: false }) : "-";
};
const clock = (iso: string) => new Date(iso).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const markLabel = (step: TraceStep) => (step.kind === "logon succeeded" ? (step.mark === "critical" ? "실패 뒤 성공" : "외부 로그온") : step.mark === "critical" ? "성공 흔적" : "2xx 응답");

const COLUMNS: DataTableColumnDef<TraceStep>[] = [
  { id: "first", header: "시작", accessor: "first", width: 140, cell: ({ rowData }) => <DataTable.DefaultCell>{time(rowData.first, true)}</DataTable.DefaultCell> },
  { id: "last", header: "끝", accessor: "last", width: 90, cell: ({ rowData }) => <DataTable.DefaultCell>{clock(rowData.last)}</DataTable.DefaultCell> },
  { id: "host", header: "서버", accessor: "host", width: "1fr", minWidth: 130 },
  { id: "title", header: "활동", accessor: "title", width: "1fr", minWidth: 150 },
  { id: "mark", header: "강조", accessor: (row) => (row.mark === "critical" ? 0 : row.mark === "warning" ? 1 : 2), width: 110, cell: ({ rowData }) => <DataTable.DefaultCell>{rowData.mark ? <Chip size="condensed" color={rowData.mark}>{markLabel(rowData)}</Chip> : ""}</DataTable.DefaultCell> },
  { id: "count", header: "건수", accessor: "count", alignment: "right", width: 120, cell: ({ rowData }) => <DataTable.DefaultCell>{rowData.count.toLocaleString("ko-KR")}{rowData.posts > 0 ? ` (POST ${rowData.posts.toLocaleString("ko-KR")})` : ""}</DataTable.DefaultCell> },
  { id: "statuses", header: "응답", accessor: (row) => row.statuses.join(", "), width: 90 },
  { id: "details", header: "경로·계정 (일부)", accessor: (row) => row.details.join("  "), width: "2fr", minWidth: 220 },
  { id: "source", header: "로그", accessor: "source", width: "1fr", minWidth: 140 },
];

const TraceResult = ({ ip, result, finding, noWebFiles }: { ip: string; result: Result; finding: SecFinding; noWebFiles: boolean }) => {
  const [markedOnly, setMarkedOnly] = useState(false);
  const { steps, summary } = useMemo(() => buildTrace(result.records, ip, finding.defaultPage ? finding.source : null), [result, ip, finding.defaultPage, finding.source]);
  const marked = useMemo(() => steps.filter((step) => step.mark !== null), [steps]);
  const shown = markedOnly ? marked : steps;
  return (
    <>
      <p className="security-evidence-title">
        <strong>{summaryText(summary)}</strong>{" "}
        <span className="automation-note">{time(result.from, false)} ~ {time(result.to, false)} · 읽은 양 {result.gb.toFixed(1)} GB</span>
      </p>
      {result.capped && <p className="automation-note" role="alert">읽기 상한에 걸려 일부만 읽었습니다. 빠진 행적이 있을 수 있습니다.</p>}
      {result.records.length >= TRACE_CAP && <p className="automation-note" role="alert">행이 너무 많아 뒤쪽 시간이 잘렸습니다.</p>}
      <div className="security-links">
        <Switch value={markedOnly} onChange={setMarkedOnly} disabled={marked.length === 0}>강조된 것만 보기 ({marked.length})</Switch>
        <Button as="a" href={getIntentLink({ "dt.query": result.query }, "dynatrace.notebooks", "view-query")} target="_blank" rel="noopener noreferrer" size="condensed">쿼리를 노트북에서 열기<Button.Suffix><ExternalLinkIcon /></Button.Suffix></Button>
      </div>
      <DataTable data={shown} columns={COLUMNS} sortable resizable fullWidth lineWrap>
        <DataTable.EmptyState>읽은 로그에서 이 IP를 찾지 못했습니다.</DataTable.EmptyState>
        <DataTable.Pagination defaultPageSize={50} pageSizeOptions={[25, 50, 100]} />
      </DataTable>
      <ul className="security-trace-notes">
        <li>같은 서버의 같은 활동은 10분 안에 이어지면 한 줄로 묶습니다.</li>
        <li>여러 사람이 함께 쓰는 IP(회사, 통신사)이면 한 사람의 행적이 아닐 수 있습니다.</li>
        {noWebFiles
          ? <li>이 환경에서는 웹 접근 로그 파일을 찾지 못해 웹 요청은 읽지 않았습니다.</li>
          : <li>한 요청이 프록시와 서버 로그에 각각 남으면 두 번 셉니다. 이 IP가 XFF의 뒤쪽에만 적힌 요청은 넣지 않습니다.</li>}
      </ul>
    </>
  );
};

/**
 * "IP 행적 보기": one address across the access logs, the auth logs and the Windows logons, in order. It is
 * about the address, not the finding, so it opens in a sheet of its own; the panel keeps one line. What was
 * read stays until another finding is opened: opening the sheet again runs nothing (`securityTrace.ts`).
 */
export const SecurityTrace = ({ finding, windowTo, options, runQuery }: { finding: SecFinding; windowTo: string; options: SecurityQueryOptions | null; runQuery: RunQuery }) => {
  const ips = useMemo(() => traceableIps(finding), [finding]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [results, setResults] = useState<Partial<Record<string, Result>>>({});
  const [running, setRunning] = useState<string | null>(null);
  const [error, setError] = useState<{ ip: string; message: string } | null>(null);
  const isMounted = useRef(true);
  useEffect(() => {
    isMounted.current = true;
    return () => { isMounted.current = false; };
  }, []);
  const ip = chosen !== null && ips.includes(chosen) ? chosen : ips[0];
  const result = results[ip];
  const line = useMemo(() => (result ? summaryText(buildTrace(result.records, ip, finding.defaultPage ? finding.source : null).summary) : null), [result, ip, finding.defaultPage, finding.source]);
  if (ips.length === 0) return null;

  const run = async () => {
    if (!options || running !== null) return;
    setRunning(ip);
    setError(null);
    const { from, to } = traceWindow(finding, windowTo, Date.now());
    const query = forSecurityWindow(traceQuery(ip), securityWindowOf({ from, to }), options);
    try {
      const { records, metadata } = await runQuery(query, TRACE_CAP);
      const bytes = metadata?.grail?.scannedBytes ?? 0;
      if (isMounted.current) setResults((current) => ({ ...current, [ip]: { from, to, query, records, gb: bytes / 1e9, capped: bytes >= options.scanLimitGB * 1e9 * 0.999 } }));
    } catch (reason) {
      if (isMounted.current) setError({ ip, message: reason instanceof Error ? reason.message : String(reason) });
    }
    if (isMounted.current) setRunning(null);
  };
  const open = () => {
    setIsOpen(true);
    if (!result) void run();
  };
  const picker = (name: string) => ips.length > 1 && (
    <Select name={name} aria-label="행적을 볼 IP" value={ip} disabled={running !== null} onChange={(next) => { if (typeof next === "string") setChosen(next); }}>
      <Select.Trigger><Select.DisplayValue><Text as="p">{ip}</Text></Select.DisplayValue></Select.Trigger>
      <Select.Content width="240px">{ips.map((item) => <Select.Option key={item} value={item} textValue={item}>{item}</Select.Option>)}</Select.Content>
    </Select>
  );

  return (
    <div className="security-trace">
      <div className="security-links">
        {picker("security-trace-ip")}
        <Button size="condensed" color="primary" disabled={!options} onClick={open}>{result ? "행적 다시 열기" : "IP 행적 보기"}</Button>
      </div>
      <p className="automation-note">{line ?? `신호 앞뒤 ${TRACE_HOURS}시간 동안 여러 서버에서 한 일을 시간순으로 봅니다. 누를 때만 로그를 읽습니다.`}</p>
      <Sheet title={`IP 행적: ${ip}`} show={isOpen} onDismiss={() => setIsOpen(false)} actions={<Button onClick={() => setIsOpen(false)}>닫기</Button>}>
        <div className="security-trace-sheet">
          <div className="security-links">
            {picker("security-trace-sheet-ip")}
            <Button size="condensed" color="primary" disabled={!options || running !== null} onClick={() => { void run(); }}>{running !== null ? "행적 찾는 중…" : result ? "다시 읽기" : "이 IP의 행적 찾기"}</Button>
          </div>
          {error?.ip === ip && <p className="automation-note" role="alert">행적을 읽지 못했습니다: {error.message}</p>}
          {result
            ? <TraceResult key={ip} ip={ip} result={result} finding={finding} noWebFiles={options?.webSources.length === 0} />
            : running === null && error === null && <p className="automation-note">아직 읽지 않은 IP입니다. 버튼을 누르면 {TRACE_HOURS}시간의 로그를 읽습니다.</p>}
        </div>
      </Sheet>
    </div>
  );
};
