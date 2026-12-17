import React, { useEffect, useMemo, useRef, useState } from "react";
import type { Timeframe } from "@dynatrace/strato-components/core";
import { NumberInputV2, Select, Switch, ToggleButtonGroup } from "@dynatrace/strato-components/forms";
import { SegmentSelector } from "@dynatrace/strato-components/filters";
import { Button } from "@dynatrace/strato-components/buttons";
import { Text } from "@dynatrace/strato-components/typography";
import { ExternalLinkIcon, FormatListNumberedIcon, MaximizeIcon, MinimizeIcon, XmarkIcon } from "@dynatrace/strato-icons";
import { useSearchParams } from "react-router-dom";
import { buildEntityLink } from "./TileLinks";
import { StatusIcon } from "./StatusMark";
import { DEFAULT_ALERT, ServiceFlowGraph, alertLabel, buildServiceFlow, isAlerted, isQuiet, relatedOnly, relatedTo, describeRate, formatFailed, formatMs, serviceTypeLabel, slowRule, type AlertRule, type FlowRate, type FlowStart } from "./ServiceFlowGraph";
import { ServiceFlowOverview } from "./ServiceFlowOverview";
import type { FlowApp, FlowHealth, FlowService } from "../hooks/useServiceFlowData";
import { NodeAnalyze } from "./NodeAnalyze";
import type { FlagReason, Neighbour } from "../nodeAnalysis";
import { useServiceFlowData, type FlowQueryKey } from "../hooks/useServiceFlowData";
import { RefreshControl, type RefreshControlProps } from "./RefreshControl";
import { FullScreenButton, ZoomControl, useZoom } from "./ZoomControl";
import { useFullScreen } from "../hooks/useFullScreen";
import { segmentServicesQuery, useSegmentMembers } from "../hooks/useSegmentMembers";
import { hasAnyTag } from "../hooks/useInfraTags";
import { useTagFilter } from "./SharedFilters";
import { TagControl } from "./TagControl";
import { STATUS, TIER, VIRTUAL } from "../theme/colors";

/** The URL value that opens the Topology page on this view, as in /topology?view=flow. */
export const FLOW_VIEW = "flow";
/**
 * Why a service is red under the chosen rule, in figures - what the details panel says and what the
 * Assist analysis leads with. A failure share over a handful of requests is called a small sample:
 * one failure in nine requests is 11% and red, and not worth an investigation on its own.
 */
const flowFlag = (rule: AlertRule, health: FlowHealth | undefined, hasProblem: boolean, red: boolean): FlagReason => {
  const problem = hasProblem ? " · an open Davis problem" : "";
  const requests = health?.requests ?? 0;
  const failed = Math.round((requests * (health?.failureRate ?? 0)) / 100);
  const counts = `${failed.toLocaleString("en-US")} of ${requests.toLocaleString("en-US")} requests failed`;
  if (!red) return { focus: hasProblem ? "problem" : null, text: `not red under "${alertLabel(rule)}" · ${health ? `${counts}, p95 ${health.p95 === null ? "no data" : formatMs(health.p95)}` : "no request data"}${problem}` };
  if (rule.kind === "problem") return { focus: "problem", text: `an open Davis problem${health ? ` · ${counts}` : ""}` };
  const slow = slowRule(rule);
  if (slow) {
    const micros = health?.[slow.percentile] ?? null;
    return { focus: slow.percentile, text: `${slow.percentile} ${micros === null ? "no data" : formatMs(micros)} ≥ ${slow.ms.toLocaleString("en-US")} ms over ${requests.toLocaleString("en-US")} requests${problem}` };
  }
  const small = failed < 10 || requests < 100 ? ", a small sample" : "";
  return { focus: "failure", text: `failure rate ${(health?.failureRate ?? 0).toFixed(1)}% ≥ ${rule.percent}% (${counts}${small})${problem}` };
};

/** The query string that opens the flow from one RUM application or service. */
export const flowSearch = (start: { app: string } | { service: string } | null) => {
  const params = new URLSearchParams({ view: FLOW_VIEW });
  if (start && "app" in start) params.set("app", start.app);
  if (start && "service" in start) params.set("service", start.service);
  return `?${params.toString()}`;
};

const QUERY_LABELS: Record<FlowQueryKey, string> = { services: "Service call graph", frontends: "RUM-to-service", health: "Service health", problems: "Open problems" };

type Canvas = "overview" | "fit";

/**
 * Past this many services drawn, the view opens on the overview: tenant A's 467 services ran
 * thousands of pixels tall even shrunk to the panel's width. Tenant D's 160 still read node by node.
 */
const OVERVIEW_FROM = 200;
/**
 * "Hide idle" drops services below this many requests a minute. On tenant A that is 68 of 467 -
 * health checks and batch endpoints that ran a handful of times. A service with no request data at
 * all counts as idle too. Its callees stay: one with another caller keeps it, one without becomes
 * an entry point.
 */
const IDLE_PER_MINUTE = 0.1;

/**
 * Services drawn per column. This view draws every service by default - the point is the whole
 * flow - unlike the map's Top N, so it keeps its own remembered choice. 0 means all.
 */
const CAP_OPTIONS = [0, 10, 20, 30] as const;
const CAP_KEY = "ops-navigator.flow.perColumn";
/** The per-column cap remembered under `key`; 0 is every node. The traffic map's "Fit to width" keeps its own. */
export const readCap = (key: string = CAP_KEY): number => {
  try {
    const stored = window.localStorage.getItem(key);
    const value = Number(stored);
    return stored !== null && (CAP_OPTIONS as readonly number[]).includes(value) ? value : 0;
  } catch {
    return 0;
  }
};
const capLabel = (value: number) => (value === 0 ? "All services" : `Top ${value}`);
export const CapControl = ({ value, onChange, storageKey = CAP_KEY, noun = "services" }: { value: number; onChange: (value: number) => void; storageKey?: string; noun?: string }) => (
  <Select name="flow-per-column" aria-label={`${noun[0].toUpperCase()}${noun.slice(1)} drawn per column`} value={String(value)} onChange={(next) => {
    const count = Number(next);
    if (!(CAP_OPTIONS as readonly number[]).includes(count)) return;
    try { window.localStorage.setItem(storageKey, String(count)); } catch { /* the choice just is not remembered */ }
    onChange(count);
  }}>
    <Select.Trigger>
      <Select.DisplayValue>
        <Select.Prefix><FormatListNumberedIcon /></Select.Prefix>
        <Text as="p">{value === 0 ? `All ${noun}` : capLabel(value)}</Text>
      </Select.DisplayValue>
    </Select.Trigger>
    <Select.Content width="220px">
      {CAP_OPTIONS.map((count) => <Select.Option key={count} value={String(count)}>{count === 0 ? `All ${noun} per column` : `Top ${count} per column`}</Select.Option>)}
    </Select.Content>
  </Select>
);

/** What draws a service red - failure share, p50 or p95 response time, or an open problem - remembered per browser. */
const ALERT_KEY = "ops-navigator.flow.highlight";
const ALERT_KINDS: { value: AlertRule["kind"]; label: string }[] = [
  { value: "failure", label: "Failure rate" },
  { value: "median", label: "Response time (p50)" },
  { value: "slow", label: "Response time (p95)" },
  { value: "problem", label: "Open problem" },
];
const readAlert = (): AlertRule => {
  try {
    const stored = JSON.parse(window.localStorage.getItem(ALERT_KEY) ?? "null") as Partial<AlertRule> | null;
    if (!stored || !ALERT_KINDS.some((kind) => kind.value === stored.kind)) return DEFAULT_ALERT;
    const positive = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback);
    return { kind: stored.kind as AlertRule["kind"], percent: positive(stored.percent, DEFAULT_ALERT.percent), medianMs: positive(stored.medianMs, DEFAULT_ALERT.medianMs), ms: positive(stored.ms, DEFAULT_ALERT.ms) };
  } catch {
    return DEFAULT_ALERT;
  }
};
const AlertControl = ({ value, onChange }: { value: AlertRule; onChange: (value: AlertRule) => void }) => {
  const change = (next: AlertRule) => {
    try { window.localStorage.setItem(ALERT_KEY, JSON.stringify(next)); } catch { /* the choice just is not remembered */ }
    onChange(next);
  };
  return <div className="flow-alert-control">
    <Select name="flow-highlight" aria-label="Highlight services by" value={value.kind} onChange={(next) => {
      const kind = ALERT_KINDS.find((candidate) => candidate.value === next)?.value;
      if (kind) change({ ...value, kind });
    }}>
      <Select.Trigger>
        <Select.DisplayValue>
          <Text as="p">Red: {ALERT_KINDS.find((kind) => kind.value === value.kind)?.label}</Text>
        </Select.DisplayValue>
      </Select.Trigger>
      {/* Its own width: by default the list is as wide as the button, and "Failure rate" cut "Response time (p50)" short. */}
      <Select.Content width="220px">
        {ALERT_KINDS.map((kind) => <Select.Option key={kind.value} value={kind.value}>{kind.label}</Select.Option>)}
      </Select.Content>
    </Select>
    {value.kind !== "problem" && <NumberInputV2 key={value.kind} className="flow-alert-threshold" aria-label={value.kind === "failure" ? "Failure rate threshold in percent" : `${slowRule(value)?.percentile ?? ""} response time threshold in milliseconds`}
      value={slowRule(value)?.ms ?? value.percent} min={value.kind === "failure" ? 0.1 : 1} step={value.kind === "failure" ? 1 : 100}
      onChange={(next: number | null) => {
        if (next === null || !Number.isFinite(next) || next <= 0) return;
        change(value.kind === "failure" ? { ...value, percent: next } : value.kind === "median" ? { ...value, medianMs: next } : { ...value, ms: next });
      }}>
      <NumberInputV2.Suffix>{value.kind === "failure" ? "%" : "ms"}</NumberInputV2.Suffix>
    </NumberInputV2>}
  </div>;
};

/**
 * Where the flow starts: the whole tenant, one RUM application or one service. A searchable select
 * in the graph's heading, so the graph starts near the top of the page instead of under a list.
 */
const StartPicker = ({ apps, services, serviceCount, alerted, rule, rates, value, label, onChange }: {
  apps: FlowApp[]; services: FlowService[]; serviceCount: number; alerted: Set<string>; rule: AlertRule; rates: Map<string, FlowRate>; value: string; label: string; onChange: (value: string) => void;
}) => <Select name="flow-start" aria-label="Start the flow from" value={value} onChange={(next) => { if (typeof next === "string") onChange(next); }}>
  <Select.Trigger>
    <Select.DisplayValue><Text as="p">{label || "Choose where to start"}</Text></Select.DisplayValue>
  </Select.Trigger>
  {/* Not as narrow as the trigger: "All services" left 120px, which cut every service name. */}
  <Select.Content width="420px">
    <Select.EmptyState>No application or service matches.</Select.EmptyState>
    <Select.Filter />
    <Select.Option value="all" textValue="All services">All services <span className="flow-start-meta">{apps.length} RUM app{apps.length === 1 ? "" : "s"} · {serviceCount} services</span></Select.Option>
    {apps.length > 0 && <Select.Group>
      <Select.GroupLabel>RUM applications ({apps.length})</Select.GroupLabel>
      {apps.map((app) => <Select.Option key={app.id} value={`app:${app.id}`} textValue={app.name}>{app.name} <span className="flow-start-meta">{app.entries.length} entry service{app.entries.length === 1 ? "" : "s"}</span></Select.Option>)}
    </Select.Group>}
    <Select.Group>
      <Select.GroupLabel>Services ({serviceCount})</Select.GroupLabel>
      {services.map((service) => <Select.Option key={service.id} value={`service:${service.id}`} textValue={service.name}>
        {alerted.has(service.id) && <StatusIcon problem />}{service.name} <span className="flow-start-meta">{serviceTypeLabel(service.type)} · {describeRate(rates.get(service.id), rule, alerted.has(service.id))}</span>
      </Select.Option>)}
    </Select.Group>
  </Select.Content>
</Select>;

/**
 * The Topology page's second view: where requests go after they enter the backend. The whole
 * tenant's call graph by default, or the flow from one RUM application or one service, drawn by call
 * depth. The traffic map shows only the first tier - the services a frontend calls - because
 * Smartscape holds few service-to-service calls; this view reads them from the classic call graph.
 * See "Service flow view" in the notes. Mounted only while the view is open, so its queries do not
 * slow the traffic map. It takes the page's timeframe and refresh.
 *
 * A segment or tag picks services, and the flow keeps every path through them: applied to the call
 * graph itself, a segment would cut calls out of the middle of a chain. See useSegmentMembers.
 */
export const ServiceFlowView = ({ timeframe, refresh }: { timeframe: Timeframe; refresh: RefreshControlProps }) => {
  const { refreshedAt } = refresh;
  const [perColumn, setPerColumn] = useState(readCap);
  const [canvasChoice, setCanvasChoice] = useState<Canvas | null>(null);
  const [alertRule, setAlertRule] = useState(readAlert);
  const [hideIdle, setHideIdle] = useState(false);
  const [hideNoCalls, setHideNoCalls] = useState(false);
  /** With a node selected, draw only its flow - what it calls and what calls it, all the way - and drop the rest. */
  const [pathOnly, setPathOnly] = useState(false);
  const [focusId, setFocusId] = useState<string | null>(null);
  const { isFull, toggle: toggleFull } = useFullScreen();
  const [params, setParams] = useSearchParams();
  const { services, apps, health, problemIds, resolved, isLoading, isFetching, errors, truncated, refetch } = useServiceFlowData(timeframe, refreshedAt);

  const appParam = params.get("app");
  const serviceParam = params.get("service");

  // A relative timeframe resolves to new timestamps on a refresh, which reruns the queries by itself.
  // A fully absolute one resolves to the same window, so it has to be refetched explicitly.
  const isAbsolute = timeframe.from.type === "iso8601" && timeframe.to.type === "iso8601";
  const lastRefresh = useRef(refreshedAt);
  useEffect(() => {
    if (lastRefresh.current === refreshedAt) return;
    lastRefresh.current = refreshedAt;
    if (isAbsolute) void refetch();
  }, [isAbsolute, refetch, refreshedAt]);

  const rates = useMemo(() => {
    const minutes = Math.max(1, resolved.seconds / 60);
    return new Map<string, FlowRate>([...health].map(([id, value]) => [id, { perMinute: value.requests / minutes, failureRate: value.failureRate, p50: value.p50, p95: value.p95 }]));
  }, [health, resolved.seconds]);

  /** The services drawn red under the chosen rule. */
  const alerted = useMemo(() => new Set([...new Set([...services.keys(), ...rates.keys()])].filter((id) => isAlerted(alertRule, rates.get(id), problemIds.has(id)))), [alertRule, problemIds, rates, services]);

  /** Services worth starting from: busiest first, and the ones that call nothing last. */
  const serviceList = useMemo(() => [...services.values()].sort((a, b) =>
    Number(b.calls.length > 0) - Number(a.calls.length > 0) || (rates.get(b.id)?.perMinute ?? 0) - (rates.get(a.id)?.perMinute ?? 0) || a.name.localeCompare(b.name)), [rates, services]);

  // With nothing picked, the whole tenant: every RUM application and every service, the ones no
  // RUM application reaches included.
  const start = useMemo<FlowStart | null>(() => {
    if (appParam) {
      const app = apps.find((candidate) => candidate.id === appParam);
      return app ? { kind: "app", app } : null;
    }
    if (serviceParam) return { kind: "service", id: serviceParam };
    return { kind: "all", apps };
  }, [appParam, apps, serviceParam]);
  const startId = appParam ?? serviceParam ?? null;

  const pick = (kind: "app" | "service" | "all", id = "") => {
    setFocusId(null);
    setParams(new URLSearchParams(flowSearch(kind === "all" ? null : kind === "app" ? { app: id } : { service: id })));
  };

  /** The services the flow is drawn from: all of them, or the ones busy enough when idle ones are hidden. The start always stays. */
  const pool = useMemo(() => {
    if (!hideIdle) return services;
    const keep = (id: string) => (rates.get(id)?.perMinute ?? 0) >= IDLE_PER_MINUTE || id === serviceParam;
    return new Map<string, FlowService>([...services].filter(([id]) => keep(id)).map(([id, service]) => [id, { ...service, calls: service.calls.filter(keep) }]));
  }, [hideIdle, rates, serviceParam, services]);
  const poolStart = useMemo<FlowStart | null>(() => {
    if (!start || !hideIdle || start.kind === "service") return start;
    const busy = (entries: string[]) => entries.filter((id) => pool.has(id));
    return start.kind === "app" ? { kind: "app", app: { ...start.app, entries: busy(start.app.entries) } } : { kind: "all", apps: start.apps.map((app) => ({ ...app, entries: busy(app.entries) })).filter((app) => app.entries.length > 0) };
  }, [hideIdle, pool, start]);
  const idleHidden = services.size - pool.size;
  const wholeLayout = useMemo(() => (poolStart === null || (poolStart.kind === "all" && pool.size === 0) ? null : buildServiceFlow(poolStart, pool, rates, perColumn, { isolated: !hideNoCalls, alerted })), [alerted, hideNoCalls, perColumn, pool, poolStart, rates]);

  // The services the segment and the tags pick; null with neither. Drawn with every path through them.
  const { tags, setTags } = useTagFilter();
  const segment = useSegmentMembers(segmentServicesQuery(resolved));
  const tagOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const service of services.values()) for (const tag of new Set(service.tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }, [services]);
  const picked = useMemo(() => (tags.length === 0 && !segment.members ? null : new Set([...services.values()]
    .filter((service) => (!segment.members || segment.members.has(service.id)) && (tags.length === 0 || hasAnyTag(service.tags, tags))).map((service) => service.id))), [segment.members, services, tags]);
  const pickedHere = useMemo(() => (picked && wholeLayout ? new Set(wholeLayout.nodes.filter((node) => picked.has(node.id)).map((node) => node.id)) : null), [picked, wholeLayout]);
  const layout = useMemo(() => (wholeLayout && pickedHere ? relatedTo(wholeLayout, pickedHere) : wholeLayout), [pickedHere, wholeLayout]);
  const filterNames = [segment.active ? "segment" : "", tags.length > 0 ? "tags" : ""].filter(Boolean).join(" and ");
  const drawnServices = layout ? layout.nodes.filter((node) => node.kind === "service") : [];
  const connectedServices = drawnServices.length - (layout?.isolatedCount ?? 0);
  const failingCount = drawnServices.filter((node) => alerted.has(node.id)).length;
  const hiddenTotal = layout ? layout.hidden.reduce((sum, count) => sum + count, 0) : 0;
  // The selection's path comes from the whole layout, so picking another node in the cut-down
  // graph shows that node's whole path, not what is left of it.
  const shown = useMemo(() => (layout && pathOnly && focusId && layout.nodes.some((node) => node.id === focusId) ? relatedOnly(layout, focusId) : layout), [focusId, layout, pathOnly]);
  const shownServices = shown ? shown.nodes.filter((node) => node.kind === "service").length : 0;
  // From the whole flow, not the selected path: switching to the path keeps the canvas the user was on.
  const canvas: Canvas = canvasChoice ?? (drawnServices.length > OVERVIEW_FROM ? "overview" : "fit");
  const quiet = useMemo(() => Boolean(shown && isQuiet(shown)), [shown]);
  const connectedDepths = layout ? [...layout.columnLabels.values()].filter((label) => label.startsWith("Call depth")).length + 1 : 0;

  const startName = start === null ? "" : start.kind === "all" ? "All services" : start.kind === "app" ? start.app.name : services.get(start.id)?.name ?? start.id;
  const focus = layout?.nodes.find((node) => node.id === focusId) ?? null;
  const focusCalls = useMemo(() => (focus && layout ? layout.edges.filter((edge) => edge.source === focus.id).flatMap((edge) => layout.nodes.filter((node) => node.id === edge.target)) : []), [focus, layout]);
  const focusCallers = useMemo(() => (focus && layout ? layout.edges.filter((edge) => edge.target === focus.id).flatMap((edge) => layout.nodes.filter((node) => node.id === edge.source)) : []), [focus, layout]);
  const focusRate = focus ? rates.get(focus.id) : undefined;
  const analysis = useMemo(() => {
    if (!focus) return null;
    const window = { from: Date.parse(resolved.from), to: Date.parse(resolved.to) };
    const state = (id: string) => `${alerted.has(id) ? "red, " : ""}${describeRate(rates.get(id), alertRule, alerted.has(id))}`;
    if (focus.kind === "app") {
      const app = apps.find((candidate) => `app:${candidate.id}` === focus.id || candidate.id === focus.id);
      const id = app?.classicId ?? focus.id.replace(/^app:/, "");
      return { target: { kind: "rum" as const, id, name: focus.name }, reason: { focus: null, text: `RUM application calling ${focusCalls.length} service${focusCalls.length === 1 ? "" : "s"} in this flow` }, window,
        neighbours: focusCalls.map((node): Neighbour => ({ relation: "calls", id: node.id, state: state(node.id) })) };
    }
    return {
      target: { kind: "service" as const, id: focus.id, name: focus.name },
      reason: flowFlag(alertRule, health.get(focus.id), problemIds.has(focus.id), alerted.has(focus.id)),
      window,
      neighbours: [...focusCalls.map((node): Neighbour => ({ relation: "calls", id: node.id, state: state(node.id) })), ...focusCallers.filter((node) => node.kind === "service").map((node): Neighbour => ({ relation: "called by", id: node.id, state: state(node.id) }))],
      callees: focusCalls.filter((node) => node.kind === "service" && !node.unknown).map((node) => node.id),
    };
  }, [alertRule, alerted, apps, focus, focusCallers, focusCalls, health, problemIds, rates, resolved.from, resolved.to]);
  const focusLink = focus ? (focus.kind === "app" ? buildEntityLink("rum", focus.id.replace(/^app:/, ""), timeframe) : focus.unknown ? null : buildEntityLink("service", focus.id, timeframe)) : null;

  // Zoom belongs to one picture: another start, view or filter is drawn whole again, a refresh is not.
  const pictureKey = [startId, start?.kind, canvas, isFull, perColumn, hideIdle, hideNoCalls, pathOnly ? focusId : "", tags.join(","), segment.active].join("|");
  const view = useZoom(pictureKey, isFull);

  const fullButton = <Button onClick={toggleFull} aria-pressed={isFull}><Button.Prefix>{isFull ? <MinimizeIcon /> : <MaximizeIcon />}</Button.Prefix>{isFull ? "Exit full screen" : "Full screen"}</Button>;

  // Above the panel, or inside it in full screen, where the panel covers everything else.
  const messages = <>
    {errors.length > 0 && <div className="query-message query-error" role="alert"><div className="query-error-list"><strong>{errors.length} of the service flow’s queries failed.{services.size > 0 ? " What is drawn may be from the last data that loaded." : ""}</strong>{errors.map((item) => <span key={item.label}><b>{item.label}:</b> {item.message}</span>)}</div></div>}
    {truncated.length > 0 && <div className="query-message" role="status">{truncated.map((key) => QUERY_LABELS[key]).join(", ")} hit the result limit, so the flow may be incomplete. Narrow the timeframe.</div>}
    {isLoading && <div className="query-message" role="status">Loading the service call graph…</div>}
    {!isLoading && segment.isLoading && <div className="query-message" role="status">Loading the services in the segment…</div>}
    {segment.error && <div className="query-message query-error" role="alert"><div className="query-error-list"><strong>The services in the segment could not be read, so the flow is not narrowed to it.</strong><span>{segment.error}</span></div></div>}
  </>;

  return <>
    {!isFull && messages}
    <section className={`graph-panel flow-panel${isFull ? " is-full" : ""}`}>
      <div className="flow-title">
        <h2>Service flow</h2>
        <StartPicker apps={apps} services={serviceList} serviceCount={services.size} alerted={alerted} rule={alertRule} rates={rates} value={appParam ? `app:${appParam}` : serviceParam ? `service:${serviceParam}` : "all"} label={startName}
          onChange={(value) => { if (value === "all") pick("all"); else if (value.startsWith("app:")) pick("app", value.slice(4)); else if (value.startsWith("service:")) pick("service", value.slice(8)); }} />
        {layout && <ZoomControl view={view} />}
        {layout && start !== null && <FullScreenButton isFull={isFull} onToggle={toggleFull} />}
        {/* The page heading's own control, covered in full screen. */}
        {isFull && <div className="flow-refresh"><RefreshControl {...refresh} isRefreshing={refresh.isRefreshing || isFetching} /></div>}
      </div>
      {isFull && messages}
      {layout && start !== null ? <>
        <div className="panel-heading"><div>
          <p>Every service and who it calls, by call depth, from the service call graph (OneAgent services) · {connectedServices} service{connectedServices === 1 ? "" : "s"} across {connectedDepths} call depth{connectedDepths === 1 ? "" : "s"}{layout.isolatedCount > 0 ? ` · ${layout.isolatedCount} with no service calls` : ""}{failingCount > 0 ? ` · ${failingCount} ${alertLabel(alertRule)}` : ""}{hiddenTotal > 0 ? ` · ${hiddenTotal} not drawn (${capLabel(perColumn)} per column)` : ""}{idleHidden > 0 ? ` · ${idleHidden} idle hidden (<${IDLE_PER_MINUTE}/min)` : ""}{pickedHere ? ` · ${pickedHere.size} service${pickedHere.size === 1 ? "" : "s"} match the ${filterNames}, drawn with every path through them` : ""}{shown !== layout && focus ? ` · showing the ${shownServices} service${shownServices === 1 ? "" : "s"} in ${focus.name}'s flow` : ""}{pathOnly && !focus ? " · click a service to show only its flow" : !focus ? " · click a node for its details" : ""}{layout.deeper ? " · the flow goes deeper than shown" : ""}</p>
        </div>
        <div className="flow-panel-tools">
          <div className="flow-legend">
            <span><b className="flow-swatch" style={{ background: TIER.rum }} />RUM application</span>
            <span><b className="flow-swatch" style={{ background: TIER.service }} />service</span>
            <span><b className="flow-swatch" style={{ background: TIER.paas }} />database</span>
            <span><b className="flow-swatch is-unknown" style={{ background: VIRTUAL.stroke }} />external / unknown</span>
            <span><b className="flow-swatch" style={{ background: STATUS.problem }} />{alertLabel(alertRule)}</span>
            <span className="flow-legend-divider" />
            {canvas === "overview" ? <span>Hover or click a service to trace what it calls and what calls it</span> : <>
              {quiet ? <>
                <span><i className="is-idle" />calls</span>
                <span><i className="is-quiet-failing" />calls into a red service</span>
                <span><i className="is-lit" />path of the node you hover or click (faster dashes = more requests)</span>
              </> : <>
                <span><i className="is-call" />calls (faster dashes = more requests)</span>
                <span><i className="is-idle" />no requests</span>
                <span><i className="is-failing" />calls into a red service</span>
              </>}
              <span><i className="is-back" />↺ calls back to an earlier column (selected node only)</span>
            </>}
          </div>
          <div className="flow-controls">
          <SegmentSelector variant="compact" />
          <TagControl options={tagOptions} value={tags} onChange={setTags} />
          <AlertControl value={alertRule} onChange={setAlertRule} />
          <Switch value={hideIdle} onChange={setHideIdle}>Hide idle</Switch>
          {start.kind === "all" && <Switch value={hideNoCalls} onChange={setHideNoCalls}>Hide no-call services</Switch>}
          <Switch value={pathOnly} onChange={setPathOnly}>Selected path only</Switch>
          <CapControl value={perColumn} onChange={setPerColumn} />
          <ToggleButtonGroup value={canvas} onChange={(value) => setCanvasChoice(value === "fit" ? "fit" : "overview")} aria-label="Canvas size">
            <ToggleButtonGroup.Item value="overview">Overview</ToggleButtonGroup.Item>
            <ToggleButtonGroup.Item value="fit">Fit to width</ToggleButtonGroup.Item>
          </ToggleButtonGroup>
          </div>
        </div>
        </div>
        <div className={`flow-stage${focus ? " has-details" : ""}`}>
        <div className="flow-stage-main">
        {pickedHere?.size === 0 && <p className="map-state" role="status">No service in this flow matches the selected {filterNames}.</p>}
        {pickedHere?.size !== 0 && drawnServices.length <= 1 && layout.edges.length <= 1 && <p className="map-state" role="status">{start.kind === "service" && !services.has(start.id) ? "This service is not in the service call graph (OTLP-only services have no call data), so its flow cannot be drawn." : "No calls from here to other monitored services in this timeframe."}</p>}
        {canvas === "overview"
          ? <ServiceFlowOverview layout={shown ?? layout} rates={rates} alerted={alerted} rule={alertRule} selectedId={focusId} onSelect={setFocusId} fill={isFull} view={view} />
          : <ServiceFlowGraph key={`${start.kind}:${startId ?? ""}`} layout={shown ?? layout} rates={rates} alerted={alerted} rule={alertRule} selectedId={focusId} onSelect={setFocusId} fit view={view} />}
        </div>
        {focus && <aside className="details-panel flow-details" aria-label={`${focus.name} details`}>
          <div className="panel-heading"><div><h2>{focus.name}</h2><p>{focus.kind === "app" ? "RUM application" : serviceTypeLabel(focus.type)}</p></div>
            <Button size="condensed" variant="default" aria-label="Close details" onClick={() => setFocusId(null)}><Button.Prefix><XmarkIcon /></Button.Prefix></Button></div>
          {focus && <div className="selected-detail flow-detail-body">
            <div>
              {focus.kind === "service" && <>
                <div className="detail-type">Requests</div>
                <strong className="flow-detail-rate">{describeRate(focusRate, alertRule, alerted.has(focus.id))}</strong>
                <span className="flow-detail-sub">{/* What the line above leaves out. */}{alertRule.kind !== "failure" && focusRate && focusRate.perMinute > 0 ? `${formatFailed(focusRate)} · ` : ""}{alertRule.kind !== "median" && focusRate?.p50 !== null && focusRate?.p50 !== undefined ? `p50 ${formatMs(focusRate.p50)} · ` : ""}{alertRule.kind !== "slow" && focusRate?.p95 !== null && focusRate?.p95 !== undefined ? `p95 ${formatMs(focusRate.p95)} · ` : ""}{alertRule.kind !== "problem" && problemIds.has(focus.id) ? "open problem · " : ""}{layout?.columnLabels.get(focus.depth) ?? `Call depth ${focus.depth}`}</span>
              </>}
              {focusLink && <a className="entity-link" href={focusLink} target="_blank" rel="noopener noreferrer">Open {focus.name} in Dynatrace<ExternalLinkIcon /></a>}
              {focus.kind === "service" && focus.id !== startId && !focus.unknown && <div className="flow-restart"><Button size="condensed" onClick={() => pick("service", focus.id)}>Start the flow here</Button></div>}
              {focus.unknown && <p className="virtual-note">Not in the classic service model - typically an OTLP-only service - so what it calls is unknown.</p>}
            </div>
            {analysis && <NodeAnalyze {...analysis} />}
            <div>
              <div className="detail-type">Calls ({focusCalls.length}{focus.hiddenCalls > 0 ? ` + ${focus.hiddenCalls} not drawn` : ""})</div>
              <ul className="flow-relations">{focusCalls.map((node) => <li key={node.id}><button type="button" onClick={() => setFocusId(node.id)}>{node.name}</button></li>)}{focusCalls.length === 0 && <li>—</li>}</ul>
            </div>
            <div>
              <div className="detail-type">Called by, in this flow ({focusCallers.length})</div>
              <ul className="flow-relations">{focusCallers.map((node) => <li key={node.id}><button type="button" onClick={() => setFocusId(node.id)}>{node.name}</button></li>)}{focusCallers.length === 0 && <li>—</li>}</ul>
            </div>
          </div>}
          </aside>}
        </div>
      </> : <>
        <p className="map-state" role="status">{isLoading ? "Loading…" : appParam ? "This RUM application calls no monitored service in this timeframe." : "No services in this timeframe."}</p>
        {/* The way out stays on screen even when the picked start has nothing to draw. */}
        {isFull && <div className="flow-title">{fullButton}</div>}
      </>}
    </section>
  </>;
};
