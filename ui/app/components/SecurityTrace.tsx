import React, { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@dynatrace/strato-components/buttons";
import { Chip } from "@dynatrace/strato-components/content";
import { Select } from "@dynatrace/strato-components/forms";
import { Text } from "@dynatrace/strato-components/typography";
import { ExternalLinkIcon } from "@dynatrace/strato-icons";
import { getIntentLink } from "@dynatrace-sdk/navigation";
import { forSecurityWindow, securityWindowOf, type SecurityQueryOptions } from "../hooks/useSecuritySignals";
import { TRACE_CAP, TRACE_HOURS, buildTrace, traceQuery, traceWindow, traceableIps, type TraceStep } from "../securityTrace";
import type { SecFinding } from "../securitySignals";

type Metadata = { grail?: { scannedBytes?: number } } | undefined;
type RunQuery = (query: string, maxResultRecords: number, maxResultBytes?: number) => Promise<{ records: Record<string, unknown>[]; metadata: Metadata }>;
type State = { kind: "idle" } | { kind: "running"; ip: string } | { kind: "error"; message: string } | { kind: "done"; ip: string; from: string; to: string; query: string; records: Record<string, unknown>[]; gb: number; capped: boolean };

const time = (iso: string, seconds: boolean) => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" as const } : {}), hour12: false }) : "-";
};
const clock = (iso: string) => new Date(iso).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const span = (step: TraceStep) => (clock(step.first) === clock(step.last) ? time(step.first, true) : `${time(step.first, true)} ~ ${clock(step.last)}`);

const StepRow = ({ step }: { step: TraceStep }) => (
  <li className={step.mark ? `security-trace-step is-${step.mark}` : "security-trace-step"}>
    <span className="security-evidence-meta">{span(step)} · {step.host}</span>
    <span className="security-trace-title">
      <strong>{step.title}</strong> {step.count.toLocaleString("ko-KR")}건{step.posts > 0 ? ` (POST ${step.posts.toLocaleString("ko-KR")})` : ""}
      {step.statuses.length > 0 && <span className="automation-note">응답 {step.statuses.join(", ")}</span>}
      {step.mark && <Chip size="condensed" color={step.mark}>{step.kind === "logon succeeded" ? (step.mark === "critical" ? "실패 뒤 성공" : "외부 로그온") : step.mark === "critical" ? "성공 흔적" : "2xx 응답"}</Chip>}
    </span>
    {step.details.length > 0 && <span className="security-evidence-content">{step.details.join("  ")}</span>}
    <span className="automation-note">{step.source}</span>
  </li>
);

/**
 * "IP 행적 보기": one address across the access logs, the auth logs and the Windows logons, in order.
 * On a click only - it reads the page's logs again for six hours (`securityTrace.ts`).
 */
export const SecurityTrace = ({ finding, windowTo, options, runQuery }: { finding: SecFinding; windowTo: string; options: SecurityQueryOptions | null; runQuery: RunQuery }) => {
  const ips = useMemo(() => traceableIps(finding), [finding]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [state, setState] = useState<State>({ kind: "idle" });
  const latest = useRef(0);
  useEffect(() => () => { latest.current += 1; }, []);
  const ip = chosen !== null && ips.includes(chosen) ? chosen : ips[0];
  const result = useMemo(() => {
    if (state.kind !== "done") return null;
    return buildTrace(state.records, state.ip, finding.defaultPage ? finding.source : null);
  }, [state, finding.defaultPage, finding.source]);
  if (!ip) return null;

  const run = async () => {
    if (!options) return;
    latest.current += 1;
    const call = latest.current;
    setState({ kind: "running", ip });
    const { from, to } = traceWindow(finding, windowTo, Date.now());
    const window = securityWindowOf({ from, to });
    const query = forSecurityWindow(traceQuery(ip), window, options);
    let next: State;
    try {
      const { records, metadata } = await runQuery(query, TRACE_CAP);
      const bytes = metadata?.grail?.scannedBytes ?? 0;
      next = { kind: "done", ip, from, to, query, records, gb: bytes / 1e9, capped: bytes >= options.scanLimitGB * 1e9 * 0.999 };
    } catch (error) {
      next = { kind: "error", message: error instanceof Error ? error.message : String(error) };
    }
    if (call === latest.current) setState(next);
  };

  return (
    <div className="security-trace">
      <div className="security-links">
        {ips.length > 1 && (
          <Select name="security-trace-ip" aria-label="행적을 볼 IP" value={ip} onChange={(next) => { if (typeof next === "string") setChosen(next); }}>
            <Select.Trigger><Select.DisplayValue><Text as="p">{ip}</Text></Select.DisplayValue></Select.Trigger>
            <Select.Content width="240px">{ips.map((item) => <Select.Option key={item} value={item} textValue={item}>{item}</Select.Option>)}</Select.Content>
          </Select>
        )}
        <Button size="condensed" color="primary" disabled={!options || state.kind === "running"} onClick={() => { void run(); }}>
          {state.kind === "running" ? "행적 찾는 중…" : "IP 행적 보기"}
        </Button>
      </div>
      {state.kind === "idle" && <p className="automation-note">이 IP가 마지막 신호 앞뒤로 {TRACE_HOURS}시간 동안 여러 서버에서 한 일을 시간순으로 보여 줍니다. 웹 접근·Linux 인증·Windows 로그온 로그를 읽으며, 누를 때만 실행합니다.</p>}
      {state.kind === "error" && <p className="automation-note" role="alert">행적을 읽지 못했습니다: {state.message}</p>}
      {state.kind === "done" && result && (
        <>
          <p className="security-evidence-title">
            <strong>{state.ip}의 행적</strong>{" "}
            <span className="automation-note">{time(state.from, false)} ~ {time(state.to, false)} · 읽은 양 {state.gb.toFixed(1)} GB</span>
          </p>
          {state.capped && <p className="automation-note" role="alert">읽기 상한에 걸려 일부만 읽었습니다. 빠진 행적이 있을 수 있습니다.</p>}
          {state.records.length >= TRACE_CAP && <p className="automation-note" role="alert">행이 너무 많아 뒤쪽 시간이 잘렸습니다.</p>}
          {options?.webSources.length === 0 && <p className="automation-note">웹 접근 로그 파일을 찾지 못해 웹 요청은 빠져 있습니다.</p>}
          {result.steps.length === 0
            ? <p className="automation-note">읽은 로그에서 이 IP를 찾지 못했습니다.</p>
            : <>
              <p className="automation-note">
                서버 {result.summary.hosts.length}대에서 {result.summary.events.toLocaleString("ko-KR")}건 · 공격으로 보이는 요청 {result.summary.attacks.toLocaleString("ko-KR")}건(2xx 응답 {result.summary.answeredAttacks.toLocaleString("ko-KR")}건) · 로그온 실패 {result.summary.failedLogons.toLocaleString("ko-KR")}건, 성공 {result.summary.logons.toLocaleString("ko-KR")}건
              </p>
              <ol className="security-evidence-lines security-trace-steps">{result.steps.map((step, index) => <StepRow key={index} step={step} />)}</ol>
              <p className="automation-note">같은 서버의 같은 활동은 10분 안에 이어지면 한 줄로 묶습니다. 한 요청이 프록시와 서버 로그에 각각 남으면 두 번 셉니다. 이 IP가 XFF의 뒤쪽에만 적힌 요청은 넣지 않습니다. 여러 사람이 함께 쓰는 IP(회사, 통신사)이면 한 사람의 행적이 아닐 수 있습니다.</p>
            </>}
          <div className="security-links">
            <Button as="a" href={getIntentLink({ "dt.query": state.query }, "dynatrace.notebooks", "view-query")} target="_blank" rel="noopener noreferrer" size="condensed">쿼리를 노트북에서 열기<Button.Suffix><ExternalLinkIcon /></Button.Suffix></Button>
          </div>
        </>
      )}
    </div>
  );
};
