import React, { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@dynatrace/strato-components/buttons";
import { AiIcon } from "@dynatrace/strato-icons";
import { queryExecutionClient } from "@dynatrace-sdk/client-query";
import { sendIntent } from "@dynatrace-sdk/navigation";
import { ASSIST_INTENT, answerLanguage, browserTimeZone, readAnswerLanguage } from "../assistPrompt";
import { discover, evidenceOf, firstStage, nodePrompt, nodeQuestion, openProblems, secondStage, thirdStage, type AnalysisTarget, type AnalysisWindow, type Evidence, type FlagReason, type Neighbour } from "../nodeAnalysis";

type DqlRecord = Record<string, unknown>;

/** One query, outside the page's segments: the analysis is about the node, whatever the view is narrowed to. */
const runQuery = async (query: string): Promise<DqlRecord[]> => {
  let result = await queryExecutionClient.queryExecute({ body: { query, requestTimeoutMilliseconds: 30_000, maxResultRecords: 100 } });
  while (result.state === "RUNNING" && result.requestToken) {
    result = await queryExecutionClient.queryPoll({ requestToken: result.requestToken, requestTimeoutMilliseconds: 10_000 });
  }
  return (result.result?.records ?? []).flatMap((record) => (record && typeof record === "object" ? [record as DqlRecord] : []));
};

type State =
  | { kind: "idle" }
  | { kind: "collecting"; done: number; total: number }
  | { kind: "sent"; evidence: Evidence[]; open: string[]; question: string; prompt: string }
  | { kind: "error"; message: string };

/**
 * "Analyze with Assist" in a details panel: gathers the node's evidence with about ten queries - only
 * on the click - and opens Assist on a prompt that starts from it (`nodeAnalysis.ts`). What was
 * gathered stays listed under the button, so the answer can be checked against it, and an open
 * problem found on the way links to its Blast radius.
 */
export const NodeAnalyze = ({ target, reason, window, neighbours = [], callees = [] }: {
  target: AnalysisTarget; reason: FlagReason; window: AnalysisWindow; neighbours?: Neighbour[]; callees?: string[];
}) => {
  const navigate = useNavigate();
  const [state, setState] = useState<State>({ kind: "idle" });
  // Another node or timeframe starts over; a run still going for the old one is ignored when it ends.
  const key = `${JSON.stringify(target)}|${window.from}|${window.to}`;
  const current = useRef(key);
  useEffect(() => { current.current = key; setState({ kind: "idle" }); }, [key]);

  /**
   * The chat shows only the short question; the evidence and the steps go as supplementary context,
   * which Assist reads and does not show. `sendWhole` puts all of it in the message instead - for a
   * tenant where the context is not used.
   */
  const send = (question: string, prompt: string) => sendIntent({ prompt: question, execute: true, contexts: [{ type: "supplementary", value: prompt }] }, ASSIST_INTENT);
  const sendWhole = (prompt: string) => sendIntent({ prompt, execute: true }, ASSIST_INTENT);
  const run = async () => {
    const mine = key;
    const results = new Map<string, DqlRecord[]>();
    const failed = new Map<string, string>();
    const stage = async (steps: { key: string; query: string }[], done: number, total: number) => {
      let finished = done;
      await Promise.all(steps.map(async (step) => {
        try { results.set(step.key, await runQuery(step.query)); } catch (error) { failed.set(step.key, error instanceof Error ? error.message : String(error)); }
        finished += 1;
        if (current.current === mine) setState({ kind: "collecting", done: finished, total });
      }));
    };
    try {
      const first = firstStage(target, window, callees);
      // The second stage is about five queries; the total is an estimate until it is known.
      setState({ kind: "collecting", done: 0, total: first.length + 5 });
      await stage(first, 0, first.length + 5);
      const found = discover(target, window, results);
      const second = secondStage(target, window, found);
      await stage(second, first.length, first.length + second.length);
      // A service's failed cases, each read with its trace and logs.
      const third = thirdStage(results);
      const before = first.length + second.length;
      if (third.length > 0) await stage(third, before, before + third.length);
      if (current.current !== mine) return;
      const evidence = evidenceOf(target, window, found, results, failed);
      const language = answerLanguage(readAnswerLanguage());
      const zone = browserTimeZone();
      const prompt = nodePrompt(target, reason, window, evidence, neighbours, language, zone);
      const question = nodeQuestion(target, reason, window, language, zone);
      setState({ kind: "sent", evidence, open: openProblems(results), question, prompt });
      send(question, prompt);
    } catch (error) {
      if (current.current === mine) setState({ kind: "error", message: error instanceof Error ? error.message : String(error) });
    }
  };

  return <div className="node-analyze">
    <div className="node-analyze-reason"><span>{reason.focus ? "Why it is red" : "State"}</span> {reason.text}</div>
    <Button size="condensed" variant={reason.focus ? "emphasized" : "default"} disabled={state.kind === "collecting"} onClick={() => { void run(); }}>
      <Button.Prefix><AiIcon /></Button.Prefix>
      {state.kind === "collecting" ? `Collecting evidence… ${state.done}/${state.total}` : state.kind === "sent" ? "Analyze again" : "Analyze with Assist"}
    </Button>
    {state.kind === "idle" && <p className="flow-detail-sub">Runs about ten queries on its metrics, failed spans - a few read whole, with their trace and logs - error logs, hosts, events and problems, then asks Assist to explain it from that evidence.</p>}
    {state.kind === "error" && <p className="flow-detail-sub">Could not collect the evidence: {state.message}</p>}
    {state.kind === "sent" && <>
      <p className="flow-detail-sub">Assist is analyzing it. <button type="button" className="node-analyze-resend" onClick={() => send(state.question, state.prompt)}>Open Assist again</button></p>
      <p className="flow-detail-sub">The evidence goes to Assist without showing in the chat. If the answer ignores it, <button type="button" className="node-analyze-resend" onClick={() => sendWhole(state.prompt)}>send it in the message</button>.</p>
      {state.open.length > 0 && <p className="flow-detail-sub">Open problem{state.open.length === 1 ? "" : "s"}: {state.open.map((id) => <button key={id} type="button" className="node-analyze-resend" onClick={() => { void navigate(`/blast-radius?problem=${encodeURIComponent(id)}`); }}>{id} in Blast radius</button>)}</p>}
      <details className="node-analyze-evidence">
        <summary>Evidence sent to Assist ({state.evidence.length} sections)</summary>
        {state.evidence.map((section) => <div key={section.title}><b>{section.title}</b><ul>{section.lines.map((line) => <li key={line}>{line}</li>)}</ul></div>)}
      </details>
    </>}
  </div>;
};
