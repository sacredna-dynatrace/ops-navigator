import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@dynatrace/strato-components/buttons";
import { Chip } from "@dynatrace/strato-components/content";
import { Checkbox, FieldSet, FormField, Label, TextInput, ToggleButtonGroup } from "@dynatrace/strato-components/forms";
import { ExternalLinkIcon } from "@dynatrace/strato-icons";
import { workflowLink } from "../analyzeWorkflow";
import { INFRA_WORKFLOW_PERMISSIONS, checkInfraData, createGithubWorkflowLink, createInfraWorkflowLink, createMorningWorkflowLink, createSecurityWorkflowLink, executionLink, findGithubWorkflows, findInfraWorkflows, findMorningWorkflows, findSecurityWorkflows, type CreatedWorkflow, type InfraDataAvailability, type LastRun } from "../automationWorkflows";
import {
  DEFAULT_SB_DAY,
  DEFAULT_SB_INPUT,
  DEFAULT_SB_TIME,
  SB_DAYS,
  SB_SCAN_LIMITS,
  SB_TEMPLATE_VERSION,
  SB_WEB_SAMPLINGS,
  SB_WORKFLOW_PERMISSIONS,
  SB_WORKFLOW_TITLE,
  type SbDelivery,
  type SbLanguage,
} from "../securityBriefingWorkflow";
import {
  DEFAULT_MB_INPUT,
  DEFAULT_MB_TIME,
  LOG_SAMPLINGS,
  MB_TEMPLATE_VERSION,
  MB_WORKFLOW_PERMISSIONS,
  MB_WORKFLOW_TITLE,
  TIME_PATTERN,
  type MbDelivery,
  type MbLanguage,
} from "../morningBriefingWorkflow";
import {
  DEFAULT_GITHUB_INPUT,
  GITHUB_TEMPLATE_VERSION,
  GITHUB_WORKFLOW_PERMISSIONS,
  GITHUB_WORKFLOW_TITLE,
  OWNER_PATTERN,
  REPOSITORY_PATTERN,
  isLabel,
  parseLabels,
  type GithubLanguage,
} from "../githubIssueWorkflow";
import { useReloadOnReturn } from "../hooks/useReloadOnReturn";
import {
  DEFAULT_INFRA_INPUT,
  INFRA_DOMAINS,
  INFRA_TEMPLATE_VERSION,
  INFRA_WORKFLOW_TITLE,
  isEmailAddress,
  parseRecipients,
  type InfraDelivery,
  type InfraDomain,
  type InfraLanguage,
} from "../infraOptimizationWorkflow";
import { paletteVars } from "../theme/colors";

const DOMAIN_LABELS: Record<InfraDomain, { label: string; hint: string }> = {
  kubernetes: { label: "Kubernetes", hint: "클러스터·워크로드의 CPU/메모리 requests·limits (7일 p95)" },
  host: { label: "호스트", hint: "미사용·과다·과소 프로비저닝, 짧은 피크 호스트 (30일 p90)" },
  disk: { label: "디스크", hint: "가득 찰 위험이 있거나 줄여도 되는 50GB 이상 디스크 (30일)" },
  network: { label: "네트워크", hint: "포화·up/down 인터페이스 - 네트워크 장비 extension이 있어야 결과가 있습니다" },
};

const TRIGGERS: Record<string, string> = { Manual: "수동", Schedule: "스케줄", Event: "이벤트" };
const RUN_STATES: Record<string, string> = { SUCCESS: "성공", ERROR: "실패", RUNNING: "실행 중", CANCELLED: "취소됨", PAUSED: "일시 중지", UNKNOWN: "알 수 없음" };
const RUN_COLORS: Record<string, "success" | "critical" | "primary" | "neutral"> = { SUCCESS: "success", ERROR: "critical", RUNNING: "primary" };

const formatTime = (iso: string) =>
  new Date(iso).toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

/** Opens in a new tab: the Workflows app or a notebook, while this page stays as it was. */
const NewTabLink = ({ href, children, emphasized }: { href: string; children: React.ReactNode; emphasized?: boolean }) => (
  <Button as="a" href={href} target="_blank" rel="noopener noreferrer" variant={emphasized ? "emphasized" : "default"} color={emphasized ? "primary" : "neutral"}>
    {children}
    <Button.Suffix><ExternalLinkIcon /></Button.Suffix>
  </Button>
);

type Found = { kind: "loading" } | { kind: "ready"; workflows: CreatedWorkflow[] } | { kind: "unknown"; message: string };

/** The workflows this app made from one template; reread when the tab comes back, without blanking what is shown. */
const useCreatedWorkflows = (find: () => Promise<CreatedWorkflow[]>) => {
  const [found, setFound] = useState<Found>({ kind: "loading" });
  const load = useCallback(async (quiet: boolean) => {
    if (!quiet) setFound({ kind: "loading" });
    try {
      setFound({ kind: "ready", workflows: await find() });
    } catch (error) {
      setFound({ kind: "unknown", message: error instanceof Error ? error.message : String(error) });
    }
  }, [find]);
  useEffect(() => { void load(false); }, [load]);
  const reloadQuietly = useCallback(() => { void load(true); }, [load]);
  useReloadOnReturn(reloadQuietly);
  return { found, reload: () => void load(false) };
};

const LastRunLine = ({ run }: { run: LastRun | null }) => {
  if (!run) return <span>마지막 실행: 아직 실행하지 않았습니다. Workflows 앱에서 <b>Run</b>으로 시험해 보세요.</span>;
  return (
    <span className="automation-run">
      마지막 실행:
      <Chip size="condensed" color={RUN_COLORS[run.state] ?? "neutral"}>{RUN_STATES[run.state] ?? run.state}</Chip>
      <a href={executionLink(run.id)} target="_blank" rel="noopener noreferrer">{run.startedAt ? formatTime(run.startedAt) : "실행 기록"} <ExternalLinkIcon /></a>
      {run.cleaned > 0 && <span className="automation-note">· 이전 버전 {run.cleaned}개를 휴지통으로 정리했습니다</span>}
      {run.cleanupFailed > 0 && <span className="automation-warning">· 이전 버전 {run.cleanupFailed}개를 정리하지 못했습니다 (workflow 권한에 automation:workflows:write 필요)</span>}
    </span>
  );
};

/** What differs between templates in a created workflow's row. */
type RowNotes = { outdated: (version: number) => React.ReactNode; draft: React.ReactNode };
const INFRA_NOTES: RowNotes = {
  outdated: (version) => <>이전 템플릿(v{version})입니다. v{INFRA_TEMPLATE_VERSION}를 만들어 처음 실행하면 이 workflow는 자동으로 휴지통(Trash)으로 정리됩니다.</>,
  draft: <>Draft 상태입니다. Run으로 실행은 되지만, 스케줄 트리거를 쓰려면 Workflows 앱에서 <b>Deploy</b>하세요.</>,
};
const GITHUB_NOTES: RowNotes = {
  outdated: (version) => <>이전 템플릿(v{version})입니다. v{GITHUB_TEMPLATE_VERSION}를 만든 뒤 이 workflow는 Workflows 앱에서 끄거나 지우세요. 둘 다 켜 두면 한 문제에 이슈가 두 번 만들어질 수 있습니다.</>,
  draft: <>Draft 상태입니다. problem_id를 넣어 Run으로 시험할 수 있지만, 문제가 생길 때 자동으로 동작하려면 Workflows 앱에서 <b>Deploy</b>하세요.</>,
};

/** One created workflow: what it is set to, how it last ran, and links to open it and its result. */
const CreatedRow = ({ workflow, notes }: { workflow: CreatedWorkflow; notes: RowNotes }) => (
  <div className={`automation-created${workflow.outdated ? " automation-created-old" : ""}`}>
    <div className="automation-created-title">
      <strong>{workflow.title}</strong>
      {!workflow.deployed && <Chip size="condensed" color="warning">Draft</Chip>}
      <span className="automation-note">
        {workflow.isPrivate ? "Private" : "Public"} · 트리거: {TRIGGERS[workflow.triggerType] ?? workflow.triggerType} · 템플릿 v{workflow.version}
      </span>
    </div>
    {workflow.outdated && <span className="automation-warning">{notes.outdated(workflow.version)}</span>}
    {!workflow.outdated && !workflow.deployed && <span className="automation-warning">{notes.draft}</span>}
    <span>저장된 설정: {workflow.settings ?? "Workflows 앱에서 Input을 직접 바꿨습니다"}</span>
    <LastRunLine run={workflow.lastRun} />
    <div className="automation-actions">
      <NewTabLink href={workflowLink(workflow.id)} emphasized={!workflow.outdated}>Workflows 앱에서 열기</NewTabLink>
      {workflow.lastRun?.notebookUrl && <NewTabLink href={workflow.lastRun.notebookUrl}>최근 리포트 열기</NewTabLink>}
      {workflow.lastRun?.issueUrl && <NewTabLink href={workflow.lastRun.issueUrl}>최근 이슈 열기</NewTabLink>}
    </div>
  </div>
);

/** The card's status: whether a current-template workflow exists here, and whether it is deployed. */
const StatusChip = ({ found }: { found: Found }) => {
  if (found.kind === "loading") return <Chip color="neutral">확인 중</Chip>;
  if (found.kind === "unknown") return <Chip color="neutral">상태 알 수 없음</Chip>;
  const { workflows } = found;
  const current = workflows.filter((workflow) => !workflow.outdated);
  if (current.length === 0) return workflows.length > 0 ? <Chip color="warning">이전 템플릿</Chip> : <Chip color="neutral">미생성</Chip>;
  const deployed = current.some((workflow) => workflow.deployed);
  return <Chip color={deployed ? "success" : "warning"}>생성됨{deployed ? "" : " · Draft"}{workflows.length > 1 ? ` (${workflows.length})` : ""}</Chip>;
};

/** Infrastructure Optimization Agent: whether it exists, then scope, delivery and language to create one. */
const InfraOptimizationCard = () => {
  const { found, reload } = useCreatedWorkflows(findInfraWorkflows);
  const [scope, setScope] = useState(DEFAULT_INFRA_INPUT.scope);
  // Which domains have data here. Domains without any are unticked once it arrives - unless the
  // user already changed the selection, which then stands.
  const [available, setAvailable] = useState<InfraDataAvailability | null>(null);
  const scopeTouched = useRef(false);
  useEffect(() => {
    let cancelled = false;
    void checkInfraData().then((result) => {
      if (cancelled) return;
      setAvailable(result);
      if (!scopeTouched.current) setScope((value) => Object.fromEntries(INFRA_DOMAINS.map((domain) => [domain, value[domain] && result[domain] !== false])) as typeof value);
    });
    return () => { cancelled = true; };
  }, []);
  // Two independent choices, stored as one workflow input: "email", "notebook" or "both".
  const [byEmail, setByEmail] = useState(DEFAULT_INFRA_INPUT.delivery !== "notebook");
  const [byNotebook, setByNotebook] = useState(DEFAULT_INFRA_INPUT.delivery !== "email");
  const delivery: InfraDelivery | null = byEmail && byNotebook ? "both" : byEmail ? "email" : byNotebook ? "notebook" : null;
  const [language, setLanguage] = useState<InfraLanguage>(DEFAULT_INFRA_INPUT.language);
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");

  const workflows = found.kind === "ready" ? found.workflows : [];
  const current = workflows.filter((workflow) => !workflow.outdated);
  const hasCurrent = current.length > 0;

  const recipients = useMemo(() => ({ to: parseRecipients(to), cc: parseRecipients(cc), bcc: parseRecipients(bcc) }), [to, cc, bcc]);
  const invalid = [...recipients.to, ...recipients.cc, ...recipients.bcc].filter((address) => !isEmailAddress(address));
  const problems = [
    !INFRA_DOMAINS.some((domain) => scope[domain]) && "분석 범위를 하나 이상 고르세요.",
    delivery === null && "결과 전달 방식을 하나 이상 고르세요.",
    byEmail && recipients.to.length === 0 && "받는 사람(To)을 한 명 이상 입력하세요.",
    byEmail && invalid.length > 0 && `이메일 주소 형식이 아닙니다: ${invalid.join(", ")}`,
  ].filter((problem): problem is string => typeof problem === "string");

  // The whole definition goes into the link, so it is rebuilt only when an option changes.
  const createLink = useMemo(
    () => createInfraWorkflowLink({ scope, delivery: delivery ?? "email", language, emails: byEmail ? recipients : { to: [], cc: [], bcc: [] } }),
    [scope, delivery, byEmail, language, recipients],
  );

  const chip = <StatusChip found={found} />;

  const form = (
    <>
      <div className="automation-form">
        {/* A FieldSet, not a FormField: a FormField gives the one id it holds to every control inside,
            so all four labels pointed at the first checkbox - clicking Network toggled Kubernetes. */}
        <FieldSet>
          <FieldSet.Legend>분석 범위</FieldSet.Legend>
          <div className="automation-scope">
            {INFRA_DOMAINS.map((domain) => (
              <div key={domain}>
                <Checkbox id={`automation-scope-${domain}`} name={`scope-${domain}`} value={scope[domain]} onChange={(checked: boolean) => { scopeTouched.current = true; setScope((value) => ({ ...value, [domain]: checked })); }}>
                  {DOMAIN_LABELS[domain].label}
                </Checkbox>
                <span className="automation-note">{DOMAIN_LABELS[domain].hint}</span>
                {available?.[domain] === false && (
                  <span className="automation-warning">이 환경에는 데이터가 없습니다. 선택하면 이 영역은 리포트에 &quot;수집하지 못함&quot;으로 나옵니다.</span>
                )}
              </div>
            ))}
          </div>
        </FieldSet>

        <FieldSet>
          <FieldSet.Legend>결과 전달 (하나 이상)</FieldSet.Legend>
          <div className="automation-scope">
            <div>
              <Checkbox id="automation-delivery-email" name="delivery-email" value={byEmail} onChange={(checked: boolean) => setByEmail(checked)}>이메일</Checkbox>
              <span className="automation-note">모든 리포트를 하나로 묶은 메일 한 통. 제목에 분석 범위가 들어갑니다.</span>
            </div>
            <div>
              <Checkbox id="automation-delivery-notebook" name="delivery-notebook" value={byNotebook} onChange={(checked: boolean) => setByNotebook(checked)}>노트북 생성</Checkbox>
              <span className="automation-note">모든 리포트와 원본 데이터 쿼리를 담은 노트북 하나 (workflow 실행자 이름으로 생성).</span>
            </div>
          </div>
          {byEmail && byNotebook && <p className="automation-note">둘 다 고르면 노트북을 먼저 만들고, 메일 맨 위에 그 노트북 링크를 넣습니다.</p>}
        </FieldSet>

        {byEmail && (
          <div className="automation-emails">
            <FormField>
              <Label>받는 사람 (To)</Label>
              <TextInput value={to} onChange={setTo} placeholder="ops@example.com, sre@example.com" />
            </FormField>
            <FormField>
              <Label>참조 (CC)</Label>
              <TextInput value={cc} onChange={setCc} />
            </FormField>
            <FormField>
              <Label>숨은 참조 (BCC)</Label>
              <TextInput value={bcc} onChange={setBcc} />
            </FormField>
            <p className="automation-note">여러 명은 쉼표로 구분합니다.</p>
          </div>
        )}

        <FormField>
          <Label>리포트 언어</Label>
          <ToggleButtonGroup value={language} onChange={(value: string) => setLanguage(value === "English" ? "English" : "Korean")}>
            <ToggleButtonGroup.Item value="Korean">한국어</ToggleButtonGroup.Item>
            <ToggleButtonGroup.Item value="English">English</ToggleButtonGroup.Item>
          </ToggleButtonGroup>
        </FormField>
      </div>

      {problems.length > 0 && <ul className="automation-problems">{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>}

      <div className="automation-actions">
        {problems.length > 0
          ? <Button variant={hasCurrent ? "default" : "emphasized"} color="primary" disabled>{hasCurrent ? "하나 더 만들기" : "워크플로 만들기"}</Button>
          : <Button as="a" href={createLink} target="_blank" rel="noopener noreferrer" variant={hasCurrent ? "default" : "emphasized"} color="primary">
              {hasCurrent ? "하나 더 만들기" : workflows.length > 0 ? `v${INFRA_TEMPLATE_VERSION}로 다시 만들기` : "워크플로 만들기"}
              <Button.Suffix><ExternalLinkIcon /></Button.Suffix>
            </Button>}
        <span className="automation-note">Workflows 앱이 새 탭에서 열립니다. 저장하고 이 탭으로 돌아오면 상태가 바뀝니다.</span>
      </div>
    </>
  );

  return (
    <article className="automation-card">
      <header className="automation-card-header">
        <div>
          <h2>{INFRA_WORKFLOW_TITLE}</h2>
          <p className="automation-note">
            Grail에서 Kubernetes·호스트·디스크·네트워크 사용률을 조회해 비용을 줄이고 위험을 낮추는 최적화 리포트를 만들고, Dynatrace 생성형 AI가 핵심 조치를 요약합니다.
            리포트는 이메일로 보내거나 노트북 하나로 저장합니다.
          </p>
        </div>
        {/* Kept at its full width: in the flex row the chip shrank to "미...". */}
        <span className="automation-card-status">{chip}</span>
      </header>

      <section className={`automation-banner automation-banner-${hasCurrent ? "ok" : workflows.length > 0 ? "old" : "none"}`}>
        {found.kind === "loading" && <span>이 환경에 만들어져 있는지 확인하는 중…</span>}
        {found.kind === "unknown" && <span>workflow 목록을 읽지 못했습니다 ({found.message}). 만들기는 그대로 쓸 수 있습니다.</span>}
        {found.kind === "ready" && workflows.length === 0 && <span>아직 이 환경에 만들어지지 않았습니다. 아래에서 옵션을 고르고 만드세요.</span>}
        {hasCurrent && <strong className="automation-banner-title">✓ 이 환경에 만들어져 있습니다</strong>}
        {workflows.map((workflow) => <CreatedRow key={workflow.id} workflow={workflow} notes={INFRA_NOTES} />)}
        <div className="automation-banner-footer">
          <Button size="condensed" onClick={reload}>새로 고침</Button>
        </div>
      </section>

      {hasCurrent
        ? <details className="automation-more"><summary>다른 설정으로 하나 더 만들기</summary>{form}</details>
        : form}

      <details className="automation-details">
        <summary>만든 뒤 할 일</summary>
        <ol>
          <li><b>워크플로 만들기</b>를 누르면 Workflows 앱이 새 탭에서 정의가 채워진 상태로 열립니다. 저장하면 만든 사람의 권한으로 실행되는 <b>Private</b> workflow가 됩니다. 공유하려면 Workflows 앱에서 Public으로 바꾸세요.</li>
          <li>저장한 workflow는 <b>Draft</b>입니다. <b>Run</b>으로 한 번 시험해 본 뒤 Trigger를 일간·주간 스케줄로 바꾸고 <b>Deploy</b>하세요. Draft로는 스케줄이 동작하지 않습니다.</li>
          <li>처음 실행할 때 이 앱이 만든 이전 버전 workflow를 휴지통(Trash)으로 옮깁니다. Dynatrace 원본 템플릿과 같은 버전으로 더 만든 workflow는 그대로 둡니다.</li>
          <li>범위·전달 방식·언어·수신자는 workflow의 <b>Input</b>(<code>scope</code>, <code>delivery</code>, <code>language</code>, <code>emails</code>)에 들어 있어 다시 만들지 않고 바꿀 수 있습니다.</li>
          <li>Authorization settings를 맞춤 선택으로 제한했다면 다음 권한을 허용하세요: <code>{INFRA_WORKFLOW_PERMISSIONS.join(", ")}</code>.</li>
        </ol>
      </details>
    </article>
  );
};

const MORNING_NOTES: RowNotes = {
  outdated: (version) => <>이전 템플릿(v{version})입니다. v{MB_TEMPLATE_VERSION}로 다시 만들면, 새 workflow가 처음 실행될 때 이 workflow를 휴지통으로 옮깁니다. 그 전까지 둘 다 켜 두면 브리핑이 두 번 옵니다.</>,
  draft: <>Draft 상태입니다. Run으로 시험할 수 있지만, 정한 시각에 매일 실행하려면 Workflows 앱에서 <b>Deploy</b>하세요.</>,
};

const SAMPLING_LABELS: Record<number, string> = { 1: "전체", 10: "1/10", 100: "1/100", 1000: "1/1000" };

/**
 * Morning Briefing: yesterday (KST) in five sections every day at the time the customer picks, as a
 * notebook and/or an email. The time goes into the schedule trigger; everything else into the input.
 */
const MorningBriefingCard = () => {
  const { found, reload } = useCreatedWorkflows(findMorningWorkflows);
  const [time, setTime] = useState(DEFAULT_MB_TIME);
  const [byEmail, setByEmail] = useState(DEFAULT_MB_INPUT.delivery !== "notebook");
  const [byNotebook, setByNotebook] = useState(DEFAULT_MB_INPUT.delivery !== "email");
  const delivery: MbDelivery | null = byEmail && byNotebook ? "both" : byEmail ? "email" : byNotebook ? "notebook" : null;
  const [language, setLanguage] = useState<MbLanguage>(DEFAULT_MB_INPUT.language);
  const [sampling, setSampling] = useState<number>(DEFAULT_MB_INPUT.logSampling);
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");

  const workflows = found.kind === "ready" ? found.workflows : [];
  const hasCurrent = workflows.some((workflow) => !workflow.outdated);
  const recipients = useMemo(() => ({ to: parseRecipients(to), cc: parseRecipients(cc), bcc: parseRecipients(bcc) }), [to, cc, bcc]);
  const invalid = [...recipients.to, ...recipients.cc, ...recipients.bcc].filter((address) => !isEmailAddress(address));
  const problems = [
    !TIME_PATTERN.test(time.trim()) && "실행 시각을 HH:MM 형식(예: 08:00)으로 입력하세요.",
    delivery === null && "결과 전달 방식을 하나 이상 고르세요.",
    byEmail && recipients.to.length === 0 && "받는 사람(To)을 한 명 이상 입력하세요.",
    byEmail && invalid.length > 0 && `이메일 주소 형식이 아닙니다: ${invalid.join(", ")}`,
  ].filter((problem): problem is string => typeof problem === "string");

  const createLink = useMemo(
    () => createMorningWorkflowLink(
      { delivery: delivery ?? "notebook", language, emails: byEmail ? recipients : { to: [], cc: [], bcc: [] }, date: "", logSampling: sampling },
      TIME_PATTERN.test(time.trim()) ? time.trim() : DEFAULT_MB_TIME,
    ),
    [delivery, language, byEmail, recipients, sampling, time],
  );

  const form = (
    <>
      <div className="automation-form">
        <FormField>
          <Label>실행 시각 (KST, 매일)</Label>
          <TextInput value={time} onChange={setTime} placeholder="08:00" />
        </FormField>
        <p className="automation-note">매일 이 시각에 <b>어제(KST 00:00~24:00)</b>를 브리핑합니다. 시각은 나중에 Workflows 앱의 트리거에서 바꿀 수 있습니다.</p>

        <FieldSet>
          <FieldSet.Legend>결과 전달 (하나 이상)</FieldSet.Legend>
          <div className="automation-scope">
            <div>
              <Checkbox id="morning-delivery-email" name="morning-delivery-email" value={byEmail} onChange={(checked: boolean) => setByEmail(checked)}>이메일</Checkbox>
              <span className="automation-note">다섯 섹션과 핵심 조치를 담은 메일 한 통. 제목 앞에 tenant ID가 붙습니다.</span>
            </div>
            <div>
              <Checkbox id="morning-delivery-notebook" name="morning-delivery-notebook" value={byNotebook} onChange={(checked: boolean) => setByNotebook(checked)}>노트북 생성</Checkbox>
              <span className="automation-note">같은 내용과, 그날의 절대 시각으로 고정된 쿼리를 담은 노트북 하나.</span>
            </div>
          </div>
          {byEmail && byNotebook && <p className="automation-note">둘 다 고르면 노트북을 먼저 만들고, 메일 맨 위에 그 노트북 링크를 넣습니다.</p>}
        </FieldSet>

        {byEmail && (
          <div className="automation-emails">
            <FormField>
              <Label>받는 사람 (To)</Label>
              <TextInput value={to} onChange={setTo} placeholder="ops@example.com, sre@example.com" />
            </FormField>
            <FormField>
              <Label>참조 (CC)</Label>
              <TextInput value={cc} onChange={setCc} />
            </FormField>
            <FormField>
              <Label>숨은 참조 (BCC)</Label>
              <TextInput value={bcc} onChange={setBcc} />
            </FormField>
            <p className="automation-note">여러 명은 쉼표로 구분합니다.</p>
          </div>
        )}

        <FormField>
          <Label>로그·RUM 이벤트 샘플링</Label>
          <ToggleButtonGroup value={String(sampling)} onChange={(value: string) => setSampling(Number(value) || 100)}>
            {LOG_SAMPLINGS.map((value) => <ToggleButtonGroup.Item key={value} value={String(value)}>{SAMPLING_LABELS[value]}</ToggleButtonGroup.Item>)}
          </ToggleButtonGroup>
        </FormField>
        <p className="automation-note">
          로그 쿼리는 어제 하루치와, 비교용으로 지난 7일치(10배 더 성기게)를 읽습니다. 로그가 많은 환경은 비용이 큽니다.
          한 환경은 하루 로그가 126GB인데, 1/100이면 네 쿼리를 합쳐 약 6.5GB였습니다. 1/100에서도 건수 추정치는 전수와 1% 안쪽으로 맞았습니다. 로그가 적으면 <b>전체</b>를 고르세요.
          같은 비율로 RUM 이벤트(user.events)에서 Web Vitals와 오류 유형을 어제와 지난주 같은 요일 이틀치 읽습니다. 사용자 66만 명인 환경에서 1/100이면 약 1.6GB였고, 오류 건수 추정치는 지표의 정확한 값과 4% 안쪽으로 맞았습니다.
        </p>

        <FormField>
          <Label>리포트 언어</Label>
          <ToggleButtonGroup value={language} onChange={(value: string) => setLanguage(value === "English" ? "English" : "Korean")}>
            <ToggleButtonGroup.Item value="Korean">한국어</ToggleButtonGroup.Item>
            <ToggleButtonGroup.Item value="English">English</ToggleButtonGroup.Item>
          </ToggleButtonGroup>
        </FormField>
      </div>

      {problems.length > 0 && <ul className="automation-problems">{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>}

      <div className="automation-actions">
        {problems.length > 0
          ? <Button variant={hasCurrent ? "default" : "emphasized"} color="primary" disabled>{hasCurrent ? "하나 더 만들기" : "워크플로 만들기"}</Button>
          : <Button as="a" href={createLink} target="_blank" rel="noopener noreferrer" variant={hasCurrent ? "default" : "emphasized"} color="primary">
              {hasCurrent ? "하나 더 만들기" : workflows.length > 0 ? `v${MB_TEMPLATE_VERSION}로 다시 만들기` : "워크플로 만들기"}
              <Button.Suffix><ExternalLinkIcon /></Button.Suffix>
            </Button>}
        <span className="automation-note">Workflows 앱이 새 탭에서 열립니다. 저장한 뒤 <b>Deploy</b>해야 매일 실행됩니다.</span>
      </div>
    </>
  );

  return (
    <article className="automation-card">
      <header className="automation-card-header">
        <div>
          <h2>{MB_WORKFLOW_TITLE}</h2>
          <p className="automation-note">
            매일 정한 시각에 어제 하루(KST)를 이 환경의 평소(지난주 같은 요일, 직전 7일 평균)와 비교해 맨 위에 판단(정상·주의·위험)과 평소와 다른 점, 여러 신호가 겹친 곳을 보여 줍니다.
            그 아래 Problem, 서비스와 로그, 인프라, 사용자, 특이 변동 다섯 섹션이 이어지고, Dynatrace 생성형 AI가 핵심 조치를 고릅니다. 노트북과 이메일로 받습니다.
          </p>
        </div>
        <span className="automation-card-status"><StatusChip found={found} /></span>
      </header>

      <section className={`automation-banner automation-banner-${hasCurrent ? "ok" : workflows.length > 0 ? "old" : "none"}`}>
        {found.kind === "loading" && <span>이 환경에 만들어져 있는지 확인하는 중…</span>}
        {found.kind === "unknown" && <span>workflow 목록을 읽지 못했습니다 ({found.message}). 만들기는 그대로 쓸 수 있습니다.</span>}
        {found.kind === "ready" && workflows.length === 0 && <span>아직 이 환경에 만들어지지 않았습니다. 아래에서 시각과 전달 방식을 정하고 만드세요.</span>}
        {hasCurrent && <strong className="automation-banner-title">✓ 이 환경에 만들어져 있습니다</strong>}
        {workflows.map((workflow) => <CreatedRow key={workflow.id} workflow={workflow} notes={MORNING_NOTES} />)}
        <div className="automation-banner-footer">
          <Button size="condensed" onClick={reload}>새로 고침</Button>
        </div>
      </section>

      {hasCurrent
        ? <details className="automation-more"><summary>다른 설정으로 하나 더 만들기</summary>{form}</details>
        : form}

      <details className="automation-details">
        <summary>만든 뒤 할 일과 판단 기준</summary>
        <ol>
          <li>저장한 workflow는 <b>Draft</b>입니다. <b>Run</b>으로 한 번 시험한 뒤 <b>Deploy</b>하세요. Draft로는 스케줄이 동작하지 않습니다.</li>
          <li>터미널이나 채팅(모닝 브리핑 skill)에서는 <code>dtctl exec workflow &lt;id&gt; --params date=2026-11-28 --params delivery=notebook</code>처럼 실행하면 그 실행만 날짜·전달 방식·언어(<code>language</code>)·샘플링(<code>logSampling</code>)이 바뀝니다. 메일 없이 노트북만 만들 때 쓰세요(v4부터).</li>
          <li>실행할 때마다 이 앱이 만든 <b>이전 버전</b> 모닝 브리핑 workflow를 휴지통(Trash)으로 옮깁니다. 30일 안에는 Workflows 앱의 Trash에서 복원할 수 있습니다. 같은 버전으로 더 만든 workflow는 그대로 둡니다.</li>
          <li>지난 날짜를 다시 보려면 Run할 때 Input의 <code>date</code>에 <code>2026-11-28</code>처럼 KST 날짜를 넣으세요. 비워 두면 어제입니다. 쿼리가 절대 시각으로 고정되어 있어 다시 실행해도 같은 숫자가 나옵니다.</li>
          <li><b>평소와 비교</b>: Problem은 제목과 대상(근본 원인)으로 묶어 지난 7일과 비교합니다. 지난 7일에 없던 것은 <b>새 유형</b>, 평소의 3배 이상이면 <b>급증</b>, 7일 중 5일 이상 나온 것은 <b>만성</b>입니다. ERROR 로그 유형도 같은 방식으로 나눕니다. 서비스는 지난주 같은 요일보다 실패율이 2%p 이상 오르거나 응답이 1.5배 이상 느려지면 <b>나빠진 서비스</b>로 봅니다.</li>
          <li><b>사용자(RUM)</b>: 실사용자만 셉니다. 오류율은 자사 도메인 요청 오류와 스크립트 예외만 보고, 광고·분석 스크립트 같은 외부 도메인 요청의 오류는 따로 셉니다. 지난주 같은 요일과 비교해 사용자가 30% 이상 줄거나, 자사 오류율이 2배(0.2%p 이상) 오르거나, 불만(frustrated) 비율이 5%p 이상 오르거나, Core Web Vitals(LCP·INP·CLS p75)가 한 등급 나빠지거나 25% 이상 느려지면 주의입니다. 처음 나온 자사 오류 유형과 3배 이상 늘어난 유형, 지난주보다 1.5배(1초 이상) 느려진 페이지, 앱 평균보다 오류율이 2배이거나 불만 비율이 10%p 높은 기기·브라우저·OS·국가도 보여 줍니다.</li>
          <li><b>판단</b>: 프로세스 크래시, 7일 이상 열린 Problem, 평균 CPU 70% 초과 호스트, 새로 5% 이상 실패하기 시작한 서비스가 있으면 위험입니다. 평소와 다른 항목이 있으면 주의, 없으면 정상입니다. 만성 알림처럼 평소대로인 것은 따로 &quot;평소대로인 것&quot;에 모읍니다.</li>
          <li>고정 기준: 호스트 평균 CPU 30% 미만 정상, 30~70% 주의, 70% 초과 위험 · ERROR 로그 비율 0.1% 초과 주목(50% 넘으면 로그 레벨 설정 점검) · 같은 프로세스 재시작 10회 이상 · 요청·비즈니스 이벤트가 지난주 같은 요일보다 50% 이상 변하면 특이 변동.</li>
          <li>오류의 원인은 단정하지 않습니다. 코드 버그일 수도, 인증서·설정·외부 연동 문제일 수도 있습니다.</li>
          <li>전달 방식·언어·수신자·로그 샘플링은 workflow의 <b>Input</b>(<code>delivery</code>, <code>language</code>, <code>emails</code>, <code>logSampling</code> - RUM 이벤트에도 같이 씀)에 있어 다시 만들지 않고 바꿀 수 있습니다.</li>
          <li>Authorization settings를 맞춤 선택으로 제한했다면 다음 권한을 허용하세요: <code>{MB_WORKFLOW_PERMISSIONS.join(", ")}</code>.</li>
        </ol>
      </details>
    </article>
  );
};

const SECURITY_NOTES: RowNotes = {
  outdated: (version) => <>이전 템플릿(v{version})입니다. v{SB_TEMPLATE_VERSION}로 다시 만들면, 새 workflow가 처음 실행될 때 이 workflow를 휴지통으로 옮깁니다. 그 전까지 둘 다 켜 두면 브리핑이 두 번 옵니다.</>,
  draft: <>Draft 상태입니다. Run으로 시험할 수 있지만, 정한 요일·시각에 매주 실행하려면 Workflows 앱에서 <b>Deploy</b>하세요.</>,
};

/**
 * Security Briefing: last week's security signals from logs, by owner group with a review agenda, every
 * week on the day and time the customer picks - the input of a weekly security review with the
 * developers and owners. The same judgement as the Security page.
 */
const SecurityBriefingCard = () => {
  const { found, reload } = useCreatedWorkflows(findSecurityWorkflows);
  const [day, setDay] = useState<string>(DEFAULT_SB_DAY);
  const [time, setTime] = useState(DEFAULT_SB_TIME);
  const [byEmail, setByEmail] = useState(DEFAULT_SB_INPUT.delivery !== "notebook");
  const [byNotebook, setByNotebook] = useState(DEFAULT_SB_INPUT.delivery !== "email");
  const delivery: SbDelivery | null = byEmail && byNotebook ? "both" : byEmail ? "email" : byNotebook ? "notebook" : null;
  const [language, setLanguage] = useState<SbLanguage>(DEFAULT_SB_INPUT.language);
  const [sampling, setSampling] = useState<number>(DEFAULT_SB_INPUT.webSampling);
  const [scanLimit, setScanLimit] = useState<number>(DEFAULT_SB_INPUT.scanLimitGB);
  const [patternMessages, setPatternMessages] = useState(DEFAULT_SB_INPUT.patternMessages);
  const [groupBy, setGroupBy] = useState("");
  const [groupByFallback, setGroupByFallback] = useState("");
  const [authBuckets, setAuthBuckets] = useState(DEFAULT_SB_INPUT.authBuckets);
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");

  const workflows = found.kind === "ready" ? found.workflows : [];
  const hasCurrent = workflows.some((workflow) => !workflow.outdated);
  const recipients = useMemo(() => ({ to: parseRecipients(to), cc: parseRecipients(cc), bcc: parseRecipients(bcc) }), [to, cc, bcc]);
  const invalid = [...recipients.to, ...recipients.cc, ...recipients.bcc].filter((address) => !isEmailAddress(address));
  const problems = [
    !TIME_PATTERN.test(time.trim()) && "실행 시각을 HH:MM 형식(예: 09:00)으로 입력하세요.",
    delivery === null && "결과 전달 방식을 하나 이상 고르세요.",
    byEmail && recipients.to.length === 0 && "받는 사람(To)을 한 명 이상 입력하세요.",
    byEmail && invalid.length > 0 && `이메일 주소 형식이 아닙니다: ${invalid.join(", ")}`,
  ].filter((problem): problem is string => typeof problem === "string");

  const createLink = useMemo(
    () => createSecurityWorkflowLink(
      { delivery: delivery ?? "notebook", language, emails: byEmail ? recipients : { to: [], cc: [], bcc: [] }, webSampling: sampling, groupBy: groupBy.trim(), groupByFallback: groupByFallback.trim(), weekEnding: "", scanLimitGB: scanLimit, patternMessages, authBuckets: authBuckets.trim() },
      day,
      TIME_PATTERN.test(time.trim()) ? time.trim() : DEFAULT_SB_TIME,
    ),
    [delivery, language, byEmail, recipients, sampling, scanLimit, patternMessages, authBuckets, groupBy, groupByFallback, day, time],
  );

  const form = (
    <>
      <div className="automation-form">
        <FormField>
          <Label>실행 요일 (매주)</Label>
          <ToggleButtonGroup value={day} onChange={(value: string) => setDay(value || DEFAULT_SB_DAY)}>
            {SB_DAYS.map((option) => <ToggleButtonGroup.Item key={option.value} value={option.value}>{option.label}</ToggleButtonGroup.Item>)}
          </ToggleButtonGroup>
        </FormField>
        <FormField>
          <Label>실행 시각 (KST)</Label>
          <TextInput value={time} onChange={setTime} placeholder="09:00" />
        </FormField>
        <p className="automation-note">실행한 날 0시(KST) 직전의 <b>7일</b>을 보고합니다. 월요일 09:00이면 지난주 월~일입니다. 리뷰 회의 직전 시각으로 정하세요.</p>

        <FormField>
          <Label>담당 그룹 기준 (호스트 태그 키, 비우면 호스트 그룹)</Label>
          <TextInput value={groupBy} onChange={setGroupBy} placeholder="예: [AWS]Team, owner" />
        </FormField>
        <FormField>
          <Label>그 값이 없는 호스트의 담당 (호스트 태그 키, 태그로 묶을 때 @hostgroup은 호스트 그룹, 비우면 "-")</Label>
          <TextInput value={groupByFallback} onChange={setGroupByFallback} placeholder="예: [AWS]Service" />
        </FormField>

        <FieldSet>
          <FieldSet.Legend>결과 전달 (하나 이상)</FieldSet.Legend>
          <div className="automation-scope">
            <div>
              <Checkbox id="security-delivery-email" name="security-delivery-email" value={byEmail} onChange={(checked: boolean) => setByEmail(checked)}>이메일</Checkbox>
              <span className="automation-note">요약, 리뷰 안건, 담당 그룹별 현황, 신호 상세를 담은 메일 한 통.</span>
            </div>
            <div>
              <Checkbox id="security-delivery-notebook" name="security-delivery-notebook" value={byNotebook} onChange={(checked: boolean) => setByNotebook(checked)}>노트북 생성</Checkbox>
              <span className="automation-note">같은 내용과, 그 주의 절대 시각으로 고정된 쿼리를 담은 노트북 하나.</span>
            </div>
          </div>
        </FieldSet>

        {byEmail && (
          <div className="automation-emails">
            <FormField>
              <Label>받는 사람 (To)</Label>
              <TextInput value={to} onChange={setTo} placeholder="security@example.com, dev-leads@example.com" />
            </FormField>
            <FormField>
              <Label>참조 (CC)</Label>
              <TextInput value={cc} onChange={setCc} />
            </FormField>
            <FormField>
              <Label>숨은 참조 (BCC)</Label>
              <TextInput value={bcc} onChange={setBcc} />
            </FormField>
            <p className="automation-note">여러 명은 쉼표로 구분합니다. 개발 리드와 보안 담당자를 함께 넣으세요.</p>
          </div>
        )}

        <FormField>
          <Label>웹 접근 로그 샘플링</Label>
          <ToggleButtonGroup value={String(sampling)} onChange={(value: string) => setSampling(Number(value) || 10)}>
            {SB_WEB_SAMPLINGS.map((value) => <ToggleButtonGroup.Item key={value} value={String(value)}>1/{value}</ToggleButtonGroup.Item>)}
          </ToggleButtonGroup>
        </FormField>
        <p className="automation-note">
          웹 접근 로그는 먼저 그 주의 access log 파일 이름을 1/1000 표본으로 찾고, 그 파일만 읽습니다(와일드카드보다 약 1/8). 한 큰 환경에서 접근 로그는 하루 약 63GB라, 1/10이면 한 주에 약 45GB입니다. 1/100이면 몇 번뿐인 시도가 빠질 수 있습니다.
          Windows 보안 로그와 Linux 인증 로그는 필드로 걸러 전부 읽습니다(같은 환경에서 한 주 각각 약 100GB).
        </p>

        <FormField>
          <Label>쿼리당 읽기 상한</Label>
          <ToggleButtonGroup value={String(scanLimit)} onChange={(value: string) => setScanLimit(Number(value) || DEFAULT_SB_INPUT.scanLimitGB)}>
            {SB_SCAN_LIMITS.map((value) => <ToggleButtonGroup.Item key={value} value={String(value)}>{value} GB</ToggleButtonGroup.Item>)}
          </ToggleButtonGroup>
        </FormField>
        <p className="automation-note">
          쿼리마다 이만큼 읽으면 멈추고, 그때까지 읽은 것으로 리포트를 씁니다. 리포트에 읽은 양과 상한에 걸린 쿼리를 적습니다. 상한에 자주 걸리면 workflow Input의 <code>scanLimitGB</code>를 올리세요.
        </p>
        <Checkbox name="sb-pattern-messages" value={patternMessages} onChange={setPatternMessages}>처음 보는 패턴에 /var/log/messages 포함</Checkbox>
        <p className="automation-note">
          sshd·sudo·audit 줄을 /var/log/messages에만 쓰는 배포판이 있습니다. 이 파일은 통째로 읽어야 해서 큰 환경에서 하루 약 15GB, 이번 주와 이전 주를 합쳐 약 200GB가 늘 수 있습니다. 끄면 /var/log/secure·auth.log만 비교합니다. 다른 Linux 신호는 어느 쪽이든 messages를 읽습니다.
        </p>
        <FormField>
          <Label>인증 로그 버킷 (비우면 전체)</Label>
          <TextInput value={authBuckets} onChange={setAuthBuckets} placeholder="예: security_logs" />
        </FormField>
        <p className="automation-note">
          Grail은 인증 로그만 골라 읽지 못하고 그 시간의 로그 블록을 함께 읽습니다(6시간에 인증 로그 30MB를 찾으려고 약 4GB). OpenPipeline에서 Windows Security·System Log와 /var/log/secure·auth.log(·messages)를 전용 버킷으로 보내고 그 이름을 적으면, Windows·Linux·패턴 쿼리가 그 버킷만 읽습니다. 이 로그 중 하나라도 다른 버킷에 남아 있으면 그 버킷도 적어야 합니다.
        </p>

        <FormField>
          <Label>리포트 언어</Label>
          <ToggleButtonGroup value={language} onChange={(value: string) => setLanguage(value === "English" ? "English" : "Korean")}>
            <ToggleButtonGroup.Item value="Korean">한국어</ToggleButtonGroup.Item>
            <ToggleButtonGroup.Item value="English">English</ToggleButtonGroup.Item>
          </ToggleButtonGroup>
        </FormField>
      </div>

      {problems.length > 0 && <ul className="automation-problems">{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>}

      <div className="automation-actions">
        {problems.length > 0
          ? <Button variant={hasCurrent ? "default" : "emphasized"} color="primary" disabled>{hasCurrent ? "하나 더 만들기" : "워크플로 만들기"}</Button>
          : <Button as="a" href={createLink} target="_blank" rel="noopener noreferrer" variant={hasCurrent ? "default" : "emphasized"} color="primary">
              {hasCurrent ? "하나 더 만들기" : workflows.length > 0 ? `v${SB_TEMPLATE_VERSION}로 다시 만들기` : "워크플로 만들기"}
              <Button.Suffix><ExternalLinkIcon /></Button.Suffix>
            </Button>}
        <span className="automation-note">Workflows 앱이 새 탭에서 열립니다. 저장한 뒤 <b>Deploy</b>해야 매주 실행됩니다.</span>
      </div>
    </>
  );

  return (
    <article className="automation-card">
      <header className="automation-card-header">
        <div>
          <h2>{SB_WORKFLOW_TITLE}</h2>
          <p className="automation-note">
            매주 정한 요일·시각에 지난 7일의 로그 기반 보안 신호(웹 공격 시도, 401/403 반복, 로그온 실패, 계정·권한 변경, 서비스 설치·로그 삭제, Application Security)를 담당 그룹별로 정리합니다.
            맨 위의 <b>리뷰 안건</b>은 평소와 다른 높음·중간 신호와 그 조치입니다. 개발자·담당자와 함께하는 주간 보안 리뷰의 자료로 쓰세요. 앱의 Security 페이지와 같은 기준으로 판단합니다.
          </p>
        </div>
        <span className="automation-card-status"><StatusChip found={found} /></span>
      </header>

      <section className={`automation-banner automation-banner-${hasCurrent ? "ok" : workflows.length > 0 ? "old" : "none"}`}>
        {found.kind === "loading" && <span>이 환경에 만들어져 있는지 확인하는 중…</span>}
        {found.kind === "unknown" && <span>workflow 목록을 읽지 못했습니다 ({found.message}). 만들기는 그대로 쓸 수 있습니다.</span>}
        {found.kind === "ready" && workflows.length === 0 && <span>아직 이 환경에 만들어지지 않았습니다. 아래에서 요일·시각과 전달 방식을 정하고 만드세요.</span>}
        {hasCurrent && <strong className="automation-banner-title">✓ 이 환경에 만들어져 있습니다</strong>}
        {workflows.map((workflow) => <CreatedRow key={workflow.id} workflow={workflow} notes={SECURITY_NOTES} />)}
        <div className="automation-banner-footer">
          <Button size="condensed" onClick={reload}>새로 고침</Button>
        </div>
      </section>

      {hasCurrent
        ? <details className="automation-more"><summary>다른 설정으로 하나 더 만들기</summary>{form}</details>
        : form}

      <details className="automation-details">
        <summary>만든 뒤 할 일과 판단 기준</summary>
        <ol>
          <li>저장한 workflow는 <b>Draft</b>입니다. <b>Run</b>으로 한 번 시험한 뒤 <b>Deploy</b>하세요. Draft로는 스케줄이 동작하지 않습니다.</li>
          <li>지난 주를 다시 보려면 Run할 때 Input의 <code>weekEnding</code>에 <code>2026-12-14</code>처럼 KST 날짜를 넣으세요. 그 날 0시 직전 7일을 보고합니다. <code>dtctl exec workflow &lt;id&gt; --params weekEnding=2026-12-14 --params delivery=notebook</code>이면 메일 없이 노트북만 만듭니다.</li>
          <li><b>심각도</b>: 공격 도구(sqlmap, nikto, nuclei 등), 2xx로 응답한 인젝션 시도, 외부 IP의 시간당 300회 이상 401/403, 계정 생성, 관리자 그룹 추가, 감사 로그 삭제, root 직접 로그온, 외부에서 온 로그온 실패는 <b>높음</b>입니다. 시간당 50회 이상 401/403, 민감 파일 탐색, 서비스·예약 작업 생성, 암호 재설정, 계정 변경은 <b>중간</b>입니다.</li>
          <li><b>낮춤</b>: 내부 IP의 401/403(git 클라이언트, 내부 도구), 모두 4xx로 거부된 탐색, zgrab·masscan 같은 인터넷 전체 스캐너, 이전 주에도 비슷하게 있던 Windows 이벤트(평소 패턴)는 한 단계 낮춥니다. 같은 /24 대역에서 함께 온 웹 시도와, 여러 호스트에 같은 계정·서비스로 퍼진 변경은 하나로 묶습니다.</li>
          <li>한 주 동안 처리 상태(확인·조치 중·조치 완료·정상)는 앱의 <b>Security</b> 페이지에 남기세요. 리포트는 신호를 보여 주고, 처리 기록은 페이지에 쌓입니다.</li>
          <li>전달 방식·언어·수신자·샘플링·담당 그룹 기준은 workflow의 <b>Input</b>(<code>delivery</code>, <code>language</code>, <code>emails</code>, <code>webSampling</code>, <code>scanLimitGB</code>, <code>patternMessages</code>, <code>authBuckets</code>, <code>groupBy</code>, <code>groupByFallback</code>)에 있어 다시 만들지 않고 바꿀 수 있습니다.</li>
          <li>Authorization settings를 맞춤 선택으로 제한했다면 다음 권한을 허용하세요: <code>{SB_WORKFLOW_PERMISSIONS.join(", ")}</code>.</li>
        </ol>
      </details>
    </article>
  );
};

/**
 * Problem → GitHub Issue: the repository the issues go to, their labels and the report language. The
 * GitHub connection is picked in the Workflows editor - the app cannot list connections.
 */
const GithubIssueCard = () => {
  const { found, reload } = useCreatedWorkflows(findGithubWorkflows);
  const [owner, setOwner] = useState("");
  const [repository, setRepository] = useState("");
  const [labelText, setLabelText] = useState(DEFAULT_GITHUB_INPUT.labels.join(", "));
  const [language, setLanguage] = useState<GithubLanguage>(DEFAULT_GITHUB_INPUT.language);

  const workflows = found.kind === "ready" ? found.workflows : [];
  const hasCurrent = workflows.some((workflow) => !workflow.outdated);
  const labels = useMemo(() => parseLabels(labelText), [labelText]);
  const problems = [
    !OWNER_PATTERN.test(owner.trim()) && "Owner를 입력하세요 (GitHub 사용자 또는 조직 이름: 영문·숫자·하이픈).",
    !REPOSITORY_PATTERN.test(repository.trim()) && "Repository를 입력하세요 (영문·숫자·. _ -).",
    labels.some((label) => !isLabel(label)) && "라벨은 50자 이하여야 합니다.",
  ].filter((problem): problem is string => typeof problem === "string");
  const createLink = useMemo(
    () => createGithubWorkflowLink({ owner: owner.trim(), repository: repository.trim(), labels, language }),
    [owner, repository, labels, language],
  );

  const form = (
    <>
      <div className="automation-form">
        <div className="automation-emails">
          <FormField>
            <Label>Owner</Label>
            <TextInput value={owner} onChange={setOwner} placeholder="my-org" />
          </FormField>
          <FormField>
            <Label>Repository</Label>
            <TextInput value={repository} onChange={setRepository} placeholder="my-service" />
          </FormField>
          <FormField>
            <Label>라벨</Label>
            <TextInput value={labelText} onChange={setLabelText} />
          </FormField>
          <p className="automation-note">라벨은 쉼표로 구분합니다. <code>dynatrace-problem</code>은 dtctl-ai-bug-demo의 GitHub Action이 조사를 시작하는 라벨입니다. 레포에 없는 라벨은 GitHub가 새로 만듭니다.</p>
        </div>
        <FormField>
          <Label>분석 언어</Label>
          <ToggleButtonGroup value={language} onChange={(value: string) => setLanguage(value === "English" ? "English" : "Korean")}>
            <ToggleButtonGroup.Item value="Korean">한국어</ToggleButtonGroup.Item>
            <ToggleButtonGroup.Item value="English">English</ToggleButtonGroup.Item>
          </ToggleButtonGroup>
        </FormField>
      </div>

      {problems.length > 0 && <ul className="automation-problems">{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>}

      <div className="automation-actions">
        {problems.length > 0
          ? <Button variant={hasCurrent ? "default" : "emphasized"} color="primary" disabled>{hasCurrent ? "하나 더 만들기" : "워크플로 만들기"}</Button>
          : <Button as="a" href={createLink} target="_blank" rel="noopener noreferrer" variant={hasCurrent ? "default" : "emphasized"} color="primary">
              {hasCurrent ? "하나 더 만들기" : workflows.length > 0 ? `v${GITHUB_TEMPLATE_VERSION}로 다시 만들기` : "워크플로 만들기"}
              <Button.Suffix><ExternalLinkIcon /></Button.Suffix>
            </Button>}
        <span className="automation-note">Workflows 앱이 새 탭에서 열립니다. <b>create_issue</b> 태스크에서 GitHub connection을 고른 뒤 저장하세요.</span>
      </div>
    </>
  );

  return (
    <article className="automation-card">
      <header className="automation-card-header">
        <div>
          <h2>{GITHUB_WORKFLOW_TITLE}</h2>
          <p className="automation-note">
            Davis가 오류(Error) 문제를 열면 SRE agent의 분석과 그 문제의 에러 로그(스택 트레이스)를 담은 GitHub 이슈를 만들고, 문제에 이슈 링크를 남깁니다.
            이슈를 받은 코딩 에이전트(GitHub Action의 Claude, Copilot 등)가 원인을 찾아 PR을 열 수 있습니다. 한 문제에는 이슈를 한 번만 만듭니다.
          </p>
        </div>
        <span className="automation-card-status"><StatusChip found={found} /></span>
      </header>

      <section className={`automation-banner automation-banner-${hasCurrent ? "ok" : workflows.length > 0 ? "old" : "none"}`}>
        {found.kind === "loading" && <span>이 환경에 만들어져 있는지 확인하는 중…</span>}
        {found.kind === "unknown" && <span>workflow 목록을 읽지 못했습니다 ({found.message}). 만들기는 그대로 쓸 수 있습니다.</span>}
        {found.kind === "ready" && workflows.length === 0 && <span>아직 이 환경에 만들어지지 않았습니다. 아래에서 레포지토리를 정하고 만드세요.</span>}
        {hasCurrent && <strong className="automation-banner-title">✓ 이 환경에 만들어져 있습니다</strong>}
        {workflows.map((workflow) => <CreatedRow key={workflow.id} workflow={workflow} notes={GITHUB_NOTES} />)}
        <div className="automation-banner-footer">
          <Button size="condensed" onClick={reload}>새로 고침</Button>
        </div>
      </section>

      {hasCurrent
        ? <details className="automation-more"><summary>다른 레포지토리로 하나 더 만들기</summary>{form}</details>
        : form}

      <details className="automation-details">
        <summary>만들기 전에, 그리고 만든 뒤 할 일</summary>
        <ol>
          <li><b>GitHub connection</b>: Settings → Connections → GitHub에서 레포지토리에 Issues 읽기·쓰기 권한이 있는 토큰으로 만듭니다. Settings → General → External requests에 <code>api.github.com</code>을 허용해야 합니다. Fork한 레포는 Issues가 꺼져 있으니 GitHub의 Settings → General → Features에서 <b>Issues</b>를 켜세요.</li>
          <li><b>대상 좁히기</b>: 트리거는 이 환경의 모든 오류 문제입니다. 저장 전에 Workflows 앱의 트리거에서 <b>Entity tags</b>로 이 레포지토리의 서비스만 고르세요. 그러지 않으면 관계없는 문제마다 이슈가 생깁니다.</li>
          <li>저장한 workflow는 <b>Draft</b>입니다. <b>Run</b>에 <code>problem_id</code>(예: <code>P-2611886</code>)를 넣어 한 번 시험한 뒤 <b>Deploy</b>하세요.</li>
          <li><b>보안</b>: 이슈에는 애플리케이션 로그가 그대로 들어갑니다. 비공개 레포지토리를 쓰고, 이슈를 읽는 코딩 에이전트에는 로그를 지시가 아닌 데이터로 다루게 하세요.</li>
          <li>SRE agent를 쓰므로 AI 사용량이 듭니다. Analyze Problem (auto)도 켜져 있으면 같은 문제를 두 번 분석합니다.</li>
          <li>에러 로그는 Ops Navigator 앱이 이 버전 이상일 때만 붙습니다. 이전 버전이면 이슈에 그렇다고 적힙니다.</li>
          <li>Authorization settings를 맞춤 선택으로 제한했다면 다음 권한을 허용하세요: <code>{GITHUB_WORKFLOW_PERMISSIONS.join(", ")}</code>.</li>
        </ol>
      </details>
    </article>
  );
};

/** Automation: ready-made workflows to create in this environment, one card each. */
export const Automation = () => (
  <main className="dashboard-page" style={paletteVars as React.CSSProperties}>
    <section className="dashboard-heading">
      <div>
        <p className="eyebrow">AUTOMATION</p>
        <h1>Automation (자동화)</h1>
        <p className="dashboard-description">
          운영에 바로 쓸 수 있는 Dynatrace workflow를 이 환경에 만듭니다. 옵션을 고르고 만들기를 누르면 Workflows 앱이 새 탭에서 열리고, 거기서 확인하고 저장합니다.
        </p>
      </div>
    </section>
    <div className="automation-list">
      <InfraOptimizationCard />
      <GithubIssueCard />
      <MorningBriefingCard />
      <SecurityBriefingCard />
    </div>
  </main>
);
