import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { Timeframe } from "@dynatrace/strato-components/core";
import { TimeframeSelector, TIMEFRAME_SELECTOR_PRESETS } from "@dynatrace/strato-components/filters";
import { MessageContainer } from "@dynatrace/strato-components/content";
import { Button } from "@dynatrace/strato-components/buttons";
import { Switch, ToggleButtonGroup } from "@dynatrace/strato-components/forms";
import { TopologyGraph, formatEdgeValue, formatNodeValue, formatThroughput, type TopologyNode, type TopologySort } from "../components/TopologyGraph";
import { NodeAnalyze } from "../components/NodeAnalyze";
import type { AnalysisTarget, FlagReason, Neighbour } from "../nodeAnalysis";
import { buildTileLinks, buildEntityLink, buildProcessLink } from "../components/TileLinks";
import { SortControl } from "../components/SortControl";
import { PerColumnControl, readPerColumn } from "../components/PerColumnControl";
import { TagControl } from "../components/TagControl";
import { useTagFilter } from "../components/SharedFilters";
import { SegmentSelector, useSegments } from "@dynatrace/strato-components/filters";
import { StatusIcon } from "../components/StatusMark";
import { paletteVars } from "../theme/colors";
import { CheckmarkIcon, CopyIcon, ExternalLinkIcon, XmarkIcon } from "@dynatrace/strato-icons";
import { useTopologyData, type TopologyQueryKey } from "../hooks/useTopologyData";
import { Link as RouterLink, useSearchParams } from "react-router-dom";
import { Link } from "@dynatrace/strato-components/typography";
import { FLOW_VIEW, ServiceFlowView, flowSearch } from "../components/ServiceFlowView";
import { TrafficFit, TrafficLegend, TrafficOverview, nodeKindLabel, trafficOverviewLayout } from "../components/TrafficOverview";
import { CapControl, readCap } from "../components/ServiceFlowView";
import { FullScreenButton, ZoomControl, useZoom } from "../components/ZoomControl";
import { relatedOnly } from "../components/ServiceFlowGraph";
import { useFullScreen } from "../hooks/useFullScreen";
import { RefreshControl } from "../components/RefreshControl";
import { INFRA_VIEW, InfraMapView, WORKLOAD_BY_NAME, infraSearch, type InfraLayer } from "../components/InfraMapView";
import { useAutoRefresh } from "../hooks/useAutoRefresh";
import { useNodeForecast, FORECAST_HORIZON_HOURS } from "../hooks/useNodeForecast";

// Read from the manifest at runtime so the badge cannot drift from app.config.json.

/** Forecast values are plain numbers, so they are formatted here rather than through a node. */
const formatForecast = (value: number, unit: string) => `${value.toLocaleString("en-US", { maximumFractionDigits: value >= 100 ? 0 : 2 })} ${unit}`;

const QUERY_LABELS: Record<TopologyQueryKey, string> = {
  rum: "RUM applications",
  service: "Services",
  infrastructure: "Infrastructure",
  problems: "Problems",
  serviceProcess: "Service → process → host placement",
  serviceProcessTraffic: "Service-to-process-group traffic",
  pods: "Kubernetes pods",
  podHost: "Pod-to-host placement",
  podHealth: "Pod utilization",
  podInventory: "Kubernetes pod inventory",
  rumService: "RUM-to-service",
  serviceHealth: "Service latency & failures",
  hostHealth: "Host resource usage",
  rumHealth: "RUM application metrics",
  rumErrors: "RUM error breakdown",
  affectedEntities: "Entities with open problems",
  serviceWorkload: "Service-to-workload traffic",
  entryServices: "Entry services (no service caller)",
};

/** `dt.service.request.response_time` is microseconds; step up the unit so it stays readable. */
const formatLatency = (micros: number) => {
  if (!Number.isFinite(micros) || micros <= 0) return "—";
  if (micros < 1000) return `${micros.toFixed(0)} µs`;
  if (micros < 1_000_000) return `${(micros / 1000).toFixed(micros < 10_000 ? 2 : 1)} ms`;
  return `${(micros / 1_000_000).toFixed(2)} s`;
};

const formatPercent = (value: number) => Number.isFinite(value) ? `${value.toFixed(1)}%` : "—";

/** Kubernetes CPU figures arrive as millicores; keep sub-10 values from rounding to a flat zero. */
const formatMcore = (mcore: number) => Number.isFinite(mcore) ? `${mcore.toFixed(mcore < 10 ? 1 : 0)} mcore` : "—";

const BYTE_UNITS = ["B", "KiB", "MiB", "GiB", "TiB"];
const formatBytes = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${BYTE_UNITS[unit]}`;
};

type HealthRow = { label: string; value: string; critical?: boolean };

/** A DaemonSet can run a pod on every node, so the workload's pod list is capped. */
const WORKLOAD_PODS_SHOWN = 20;

/** Same shape as the Problems tile: total, then the impacted subset picked out in red. */
const withImpacted = ({ total, impacted }: { total: number; impacted: number }) =>
  <>{total}/<span className="metric-critical">{impacted}</span></>;

const initialTimeframe: Timeframe = {
  from: { value: "@d", absoluteDate: "", type: "expression" },
  to: { value: "now()", absoluteDate: "", type: "expression" },
};
// Midnight-to-midnight of the previous day. `-2d`/`-1d` would have been the rolling 24h window
// ending 24h ago, which is not what "Yesterday" means.
const yesterdayPreset = { from: "now()-1d@d", to: "now()@d" };

/**
 * The traffic map's three canvases. "overview" and "fit" draw every node, as the service flow's do;
 * "map" is the original animated map of the top N per column, its traffic bands and particles included.
 * Always opens on the overview; a canvas picked is kept while the page is open, not remembered.
 */
type MapCanvas = "overview" | "fit" | "map";
const FIT_CAP_KEY = "ops-navigator.traffic.fitPerColumn";

export const Home = () => {
  const [timeframe, setTimeframe] = useState<Timeframe>(initialTimeframe);
  const [refreshedAt, setRefreshedAt] = useState(() => Date.now());
  const [selectedNode, setSelectedNode] = useState<TopologyNode | null>(null);
  /**
   * Three views of one page: the traffic map (first tier, Smartscape), the service flow (the whole
   * call chain, classic call graph) and the infra map (every server by group). The view and the flow's start live in the URL, so a link or a
   * reload opens the same view; /service-flow redirects here.
   */
  const [params, setParams] = useSearchParams();
  const flowView = params.get("view") === FLOW_VIEW;
  const infraView = params.get("view") === INFRA_VIEW;
  const mapView = !flowView && !infraView;
  const openFlow = (start: { app: string } | { service: string } | null) => setParams(new URLSearchParams(flowSearch(start)));
  const [selectedQuery, setSelectedQuery] = useState<TopologyQueryKey | null>(null);
  const [sortBy, setSortBy] = useState<TopologySort>("value");
  const [perColumn, setPerColumn] = useState(readPerColumn);
  // Not remembered: tags belong to one tenant, and a stale filter would silently empty the map.
  const { tags, setTags } = useTagFilter();
  const { segments } = useSegments();
  // Collapsed by default: on a large tenant the edge queries hit their cap on every load, so the
  // per-query breakdown would push the tiles below the fold every time somebody opens the page.
  // The headline stays, because a caveat nobody can see is the same as no caveat at all.
  const [truncationDetail, setTruncationDetail] = useState(false);
  /**
   * Feedback for the inspector's copy button. Reset after a moment, and whenever another query is
   * opened, so "Copied" never sits next to a query that was not the one copied.
   */
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => { setCopyState("idle"); }, [selectedQuery]);
  useEffect(() => {
    if (copyState === "idle") return;
    const timer = setTimeout(() => setCopyState("idle"), 2000);
    return () => clearTimeout(timer);
  }, [copyState]);
  const { nodes, edges, map, isLoading, errors, refetch, queries, recordCounts, problems, kubernetes, processes, serviceHealth, hostHealth, rumHealth, podHealth, problemsByEntity, offMap, truncated, orderInQuery, serviceTags, serviceTypes, resolved } = useTopologyData(timeframe, refreshedAt, sortBy);
  /** Every tag on a service, most used first. */
  const tagOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const list of serviceTags.values()) for (const tag of new Set(list)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }, [serviceTags]);
  /** Services carrying any selected tag; null when no tag is selected. */
  const serviceFilter = useMemo(() => tags.length === 0 ? null
    : new Set([...serviceTags].filter(([, list]) => list.some((tag) => tags.includes(tag))).map(([id]) => id)), [serviceTags, tags]);
  /**
   * Services on the map that pass the tag filter. Shown above the map because a filter can change
   * nothing visible: on tenant A the ten busiest entry services all carry k8s.namespace.name:default,
   * so selecting it looked like the filter did not work.
   */
  const filteredServiceCount = useMemo(() => serviceFilter ? map.nodes.filter((node) => node.kind === "service" && serviceFilter.has(node.id)).length : 0, [map.nodes, serviceFilter]);
  /**
   * Databases among them. The map draws databases in the services column; the Services app lists
   * them under "Database queries" instead, so its count for the same tag was lower by exactly these
   * (151 against 143, 8 databases, tenant A). Splitting the number lets the two be compared.
   */
  const filteredDatabaseCount = useMemo(() => serviceFilter ? map.nodes.filter((node) => node.kind === "service" && serviceFilter.has(node.id) && serviceTypes.get(node.id) === "DATABASE_SERVICE").length : 0, [map.nodes, serviceFilter, serviceTypes]);
  const { forecast, isLoading: forecastLoading } = useNodeForecast(selectedNode);
  // Derived once per data change - with 10k nodes these were linear scans on every single render.
  // Pods and workloads both: the panel names the map's workload nodes and lists the pods inside them.
  const nodesById = useMemo(() => new Map([...nodes, ...map.nodes].map((node) => [node.id, node] as const)), [map.nodes, nodes]);
  // Node ids carry a column prefix; the problem map is keyed on the bare Dynatrace entity id.
  const entityIdOf = (nodeId: string) => nodeId.replace(/^(rum|service|paas|infrastructure)-/, "");
  /** Where the infra map shows a selected host, pod, workload or process group; null for the rest. */
  const infraTarget = (node: TopologyNode): { layer: InfraLayer; select: string } | null => {
    if (node.virtual) return null;
    if (node.kind === "infrastructure") return { layer: "servers", select: entityIdOf(node.id) };
    if (node.kind !== "paas") return null;
    if (node.processes && node.entityId) return { layer: "processes", select: node.entityId };
    return node.workload && node.namespace ? { layer: "kubernetes", select: `${WORKLOAD_BY_NAME}${node.namespace}/${node.workload}` } : null;
  };
  const counts = useMemo(() => {
    const tally = (kind: TopologyNode["kind"]) => {
      const ofKind = nodes.filter((node) => node.kind === kind);
      return { total: ofKind.length, impacted: ofKind.filter((node) => problemsByEntity.has(entityIdOf(node.id))).length };
    };
    return { rum: tally("rum"), service: tally("service"), paas: tally("paas"), infrastructure: tally("infrastructure") };
  }, [nodes, problemsByEntity]);
  const nodeName = (id: string) => nodesById.get(id)?.name ?? id;
  /**
   * How many pods have any service on them at all. The tile counts the full Smartscape inventory,
   * and the gap between the two is large enough (1 of 109 on the reference tenant) that the tile
   * has to name it. The map draws fewer still, since it only shows what its anchors reach.
   */
  const connectedPods = useMemo(() => {
    // Service-to-pod edges only: counting any edge took in the pod-to-host "runs on" edges, which
    // nearly every pod has, and showed 464 of 467 pods on a tenant where services ran in 104.
    const linked = new Set(edges.filter((edge) => edge.source.startsWith("service-")).map((edge) => edge.target));
    return nodes.filter((node) => node.kind === "paas" && linked.has(node.id)).length;
  }, [edges, nodes]);
  /**
   * The workloads tile: pods plus the process groups that run services outside any pod. A tenant
   * without Kubernetes (tenant B) showed "0 pods" while its services ran on 41 process groups; one
   * with both (tenant A) has 464 pods and 50 such groups. The meta line names only the side that exists.
   */
  const workloadTile = useMemo(() => {
    const groups = [...processes.groups];
    const impactedGroups = groups.filter(([pgId, group]) => problemsByEntity.has(pgId) || [...group.classic].some((id) => problemsByEntity.has(id))).length;
    const pods = counts.paas.total;
    const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : noun.endsWith("s") ? "es" : "s"}`;
    const podPart = pods > 0 ? [`${plural(pods, "pod")} (${connectedPods} with a service)`, plural(kubernetes.clusters, "cluster"), plural(kubernetes.containers, "container")] : [];
    const processPart = groups.length > 0 ? [plural(groups.length, "process group"), plural(processes.processes, "process")] : [];
    const parts = podPart.length + processPart.length > 0 ? [...podPart, ...processPart] : ["0 pods · 0 process groups"];
    return {
      value: withImpacted({ total: pods + groups.length, impacted: counts.paas.impacted + impactedGroups }),
      meta: `${parts.join(" · ")} · View DQL`,
      // Process groups only: the tile opens their DQL and the process list (it opened the Hosts explorer,
      // which on tenant D read as a mismatch with the process-group count).
      processOnly: pods === 0 && groups.length > 0,
    };
  }, [connectedPods, counts.paas, kubernetes, problemsByEntity, processes]);
  // A single RUM application in scope means the tile's link has an unambiguous target.
  const tileLinks = useMemo(() => {
    const rumNodes = nodes.filter((node) => node.kind === "rum");
    return buildTileLinks(timeframe, rumNodes.length === 1 ? rumNodes[0].entityId ?? null : null);
  }, [nodes, timeframe]);
  /**
   * "Analyze with Assist" for the selected node. The map is red on open problems only, so the reason
   * is the problem count, or the node's own figures when it has none.
   */
  const trafficAnalysis = useMemo(() => {
    if (!selectedNode || selectedNode.virtual) return null;
    const node = selectedNode;
    const bare = node.id.replace(/^(rum|service|paas|infrastructure)-/, "");
    const target: AnalysisTarget | null = node.kind === "rum" ? { kind: "rum", id: bare, name: node.name }
      : node.kind === "service" ? { kind: "service", id: bare, name: node.name }
      : node.kind === "paas" && node.processes && node.entityId ? { kind: "processGroup", id: node.entityId, name: node.name }
      : node.kind === "paas" && node.workload && node.namespace ? { kind: "workload", namespace: node.namespace, workload: node.workload, name: node.name }
      : node.kind === "infrastructure" && bare.startsWith("HOST-") ? { kind: "host", id: bare, name: node.name }
      : null;
    if (!target) return null;
    const health = serviceHealth.get(node.id);
    const figures = health ? `${health.requests.toLocaleString("en-US")} requests, ${health.failureRate.toFixed(2)}% failed, p95 ${(health.p95Micros / 1000).toFixed(0)} ms` : formatNodeValue(node);
    const problemCount = node.problems ?? 0;
    const reason: FlagReason = problemCount > 0
      ? { focus: "problem", text: `${problemCount} open Davis problem${problemCount === 1 ? "" : "s"} · ${figures}` }
      : { focus: null, text: `not red - no open Davis problem · ${figures}` };
    const byId = new Map(map.nodes.map((candidate) => [candidate.id, candidate]));
    const stateOf = (other: TopologyNode) => `${(other.problems ?? 0) > 0 ? `${other.problems ?? 0} open problem(s), ` : ""}${formatNodeValue(other)}`;
    const idOf = (other: TopologyNode) => other.entityId && !other.entityId.startsWith("FRONTEND-") ? other.entityId : other.workload && other.namespace ? `${other.namespace}/${other.workload}` : other.id.replace(/^(rum|service|paas|infrastructure)-/, "");
    const neighbours: Neighbour[] = map.edges.flatMap((edge) => {
      const other = edge.source === node.id ? byId.get(edge.target) : edge.target === node.id ? byId.get(edge.source) : undefined;
      return other && !other.virtual ? [{ relation: edge.source === node.id ? "calls" as const : "called by" as const, id: idOf(other), state: stateOf(other) }] : [];
    });
    const callees = map.edges.filter((edge) => edge.source === node.id && edge.target.startsWith("service-")).map((edge) => edge.target.replace(/^service-/, ""));
    return { target, reason, window: { from: Date.parse(resolved.from), to: Date.parse(resolved.to) }, neighbours, callees };
  }, [map.edges, map.nodes, resolved.from, resolved.to, selectedNode, serviceHealth]);
  /**
   * Map: the top entities per column with their traffic. Overview: every node with a relationship as a
   * small block, to trace a path across the tiers. Remembered per browser.
   */
  const [mapCanvas, setMapCanvas] = useState<MapCanvas>("overview");
  /** On by default, as the service flow shows its no-call services: a node without a relationship is still inventory to see. */
  const [showUnconnected, setShowUnconnected] = useState(true);
  const [fitCap, setFitCap] = useState(() => readCap(FIT_CAP_KEY));
  const overview = useMemo(() => trafficOverviewLayout(map.nodes, map.edges, { serviceFilter, unconnected: showUnconnected, perColumn: mapCanvas === "fit" ? fitCap : 0 }), [fitCap, map.edges, map.nodes, mapCanvas, serviceFilter, showUnconnected]);
  /** With a node selected, Overview and Fit to width draw only its path - as the service flow's switch. Top N already focuses on it. */
  const [pathOnly, setPathOnly] = useState(false);
  const { isFull, toggle: toggleFull } = useFullScreen();
  const pathFocus = pathOnly && mapCanvas !== "map" && selectedNode && overview.layout.nodes.some((node) => node.id === selectedNode.id) ? selectedNode : null;
  const drawnLayout = useMemo(() => (pathFocus ? relatedOnly(overview.layout, pathFocus.id) : overview.layout), [overview.layout, pathFocus]);
  const overviewZoom = useZoom(["traffic", mapCanvas, showUnconnected, tags.join(","), fitCap, isFull, pathFocus?.id ?? ""].join("|"), false);

  // A relative timeframe resolves to new timestamps on every refresh, which reruns the queries by
  // itself. A fully absolute one resolves to the same window, so it has to be refetched explicitly.
  const isAbsolute = timeframe.from.type === "iso8601" && timeframe.to.type === "iso8601";
  const refresh = useCallback(() => {
    setRefreshedAt(Date.now());
    if (isAbsolute) void refetch();
  }, [isAbsolute, refetch]);

  // The same function as the button, so an absolute timeframe is refetched on schedule too.
  const autoRefresh = useAutoRefresh(refreshedAt, refresh);
  /** Shared with the Service flow view, whose full screen covers the heading. */
  const refreshControl = { intervalMs: autoRefresh.intervalMs, nextAt: autoRefresh.nextAt, refreshedAt, onIntervalChange: autoRefresh.setIntervalMs, onRefresh: refresh, isRefreshing: isLoading };

  return <main className="dashboard-page" style={paletteVars as React.CSSProperties}>
    <section className="dashboard-heading topology-heading"><div><p className="eyebrow">SERVICE FLOW / LIVE OVERVIEW</p><h1>Application topology</h1><p className="dashboard-description">Follow request traffic from real users through services to the infrastructure carrying the load.</p></div><div className="dashboard-actions"><ToggleButtonGroup value={flowView ? FLOW_VIEW : infraView ? INFRA_VIEW : "map"} onChange={(value) => { if (value === FLOW_VIEW) openFlow(null); else setParams(value === INFRA_VIEW ? { view: INFRA_VIEW } : {}); }} aria-label="View"><ToggleButtonGroup.Item value="map">Traffic map</ToggleButtonGroup.Item><ToggleButtonGroup.Item value={FLOW_VIEW}>Service flow</ToggleButtonGroup.Item><ToggleButtonGroup.Item value={INFRA_VIEW}>Infra map</ToggleButtonGroup.Item></ToggleButtonGroup><TimeframeSelector value={timeframe} onChange={(value) => { if (value) { setTimeframe(value); setRefreshedAt(Date.now()); setSelectedNode(null); } }}><TimeframeSelector.Presets>{TIMEFRAME_SELECTOR_PRESETS.map((preset) => <TimeframeSelector.PresetItem key={`${preset.from}-${preset.to}`} value={preset} />)}<TimeframeSelector.PresetItem value={yesterdayPreset}>Yesterday</TimeframeSelector.PresetItem></TimeframeSelector.Presets></TimeframeSelector><RefreshControl {...refreshControl} /></div></section>
    {errors.length > 0 && <div className="query-message query-error" role="alert"><div className="query-error-list"><strong>{errors.length} of the dashboard’s queries failed. The rest of the page is still accurate.</strong>{errors.map((item) => <span key={item.label}><b>{item.label}:</b> {item.message}</span>)}</div><button type="button" onClick={refresh}>Retry</button></div>}
    {/* Truncation is silent on the platform side: a capped query returns its maximum and no error.
        A ranking built on a capped result can be wrong without anything on the page looking wrong,
        so it is called out here rather than left for someone to notice in the record counts. */}
    {mapView && truncated.length > 0 && (() => {
      const headline = `${truncated.length === 1 ? "One query hit its result limit" : `${truncated.length} queries hit their result limit`}. Counts and ranking may be incomplete.`;
      return <div className="query-notice"><MessageContainer variant="warning">
        <MessageContainer.Prefix />
        {truncationDetail && <MessageContainer.Title>{headline}</MessageContainer.Title>}
        <MessageContainer.Description>{truncationDetail
          ? <div className="query-error-list">{truncated.map((item) => <span key={item.key}><b>{QUERY_LABELS[item.key]}:</b> returned the maximum {item.cap.toLocaleString()} records, so it was almost certainly cut off.</span>)}{orderInQuery && <span>Sorting now re-runs those queries so the ranking comes from the full data set, which is why the map reloads when you change it.</span>}</div>
          : headline}</MessageContainer.Description>
        <MessageContainer.Actions>
          <Button onClick={() => setTruncationDetail((shown) => !shown)}>{truncationDetail ? "Hide details" : "Show details"}</Button>
        </MessageContainer.Actions>
      </MessageContainer></div>;
    })()}
    {mapView && isLoading && <div className="query-message" role="status">Loading topology traffic...</div>}
    {mapView && !isLoading && errors.length === 0 && nodes.length === 0 && <div className="query-message" role="status"><strong>No metric data found.</strong><span>Try Last 5 minutes or Last hour first. The selected environment may not retain RUM, service, host, or service-mesh metrics for this time range.</span></div>}
    {/* The number links out to the owning Dynatrace app; the footer line opens the DQL inspector.
        Two separate controls rather than an anchor nested inside a button, which is invalid HTML. */}
    <section className="metric-strip" aria-label="Topology summary">
      {([
        { key: "rum" as const, label: "RUM applications", value: withImpacted(counts.rum), href: tileLinks.rum, meta: "Total / with open problems · View DQL", title: "Open Frontend observability" },
        { key: "service" as const, label: "Connected services", value: withImpacted(counts.service), href: tileLinks.service, meta: "Total / with open problems · View DQL", title: "Open Services explorer" },
        { key: workloadTile.processOnly ? "serviceProcess" as const : "pods" as const, label: "Workloads / processes", value: workloadTile.value, href: workloadTile.processOnly ? tileLinks.processes : tileLinks.paas, meta: workloadTile.meta, title: workloadTile.processOnly ? "Open Processes" : "Open Kubernetes" },
        { key: "infrastructure" as const, label: "Infrastructure targets", value: withImpacted(counts.infrastructure), href: tileLinks.infrastructure, meta: "Total / with open problems · View DQL", title: "Open Hosts explorer" },
        { key: "problems" as const, label: "Problems", value: <>{problems.total}/<span className="metric-critical">{problems.active}</span></>, href: tileLinks.problems, meta: "Total / active · View DQL", title: "Open Problems" },
      ]).map((tile) => <div className="metric-tile" key={tile.key}>
        <span>{tile.label}</span>
        <a className="metric-value" href={tile.href} target="_blank" rel="noopener noreferrer" title={tile.title}>{tile.value}<ExternalLinkIcon /></a>
        <button type="button" onClick={() => setSelectedQuery(tile.key)}>{tile.meta}</button>
      </div>)}
    </section>
    {selectedQuery && <section className="query-inspector" aria-label="Executed DQL"><div className="query-inspector-heading"><div><strong>{QUERY_LABELS[selectedQuery]} DQL</strong><span>{recordCounts[selectedQuery]} records returned</span></div><div className="query-inspector-actions"><button type="button" onClick={() => { navigator.clipboard.writeText(queries[selectedQuery]).then(() => setCopyState("copied"), () => setCopyState("failed")); }} aria-label={`Copy ${QUERY_LABELS[selectedQuery]} DQL to clipboard`}>{copyState === "copied" ? <CheckmarkIcon /> : <CopyIcon />}{copyState === "copied" ? "Copied" : copyState === "failed" ? "Copy failed" : "Copy"}</button><button type="button" onClick={() => setSelectedQuery(null)}>Close</button></div></div><pre>{queries[selectedQuery]}</pre></section>}
    {/* The traffic map's segment selector, tags and sort sit in its own panel, so the flow view
        drops them with it: a segment would cut calls out of the call graph. */}
    {flowView ? <ServiceFlowView timeframe={timeframe} refresh={refreshControl} /> : infraView ? <InfraMapView timeframe={timeframe} refresh={refreshControl} onOpenService={(service) => openFlow({ service })} /> : <section className={`traffic-section${isFull ? " is-full" : ""}`}><div className="graph-panel"><div className="flow-title traffic-title"><h2>Traffic map <span className="panel-badge">Smartscape</span></h2><span className="live-indicator"><i /> Live</span>{mapCanvas !== "map" && nodes.length > 0 && <ZoomControl view={overviewZoom} />}<FullScreenButton isFull={isFull} onToggle={toggleFull} />{/* The page heading's own control, covered in full screen. */}{isFull && <div className="flow-refresh"><RefreshControl {...refreshControl} /></div>}</div><div className="panel-heading"><div><p>Services and what connects to them · nodes and rates from metrics, relationships from the Smartscape topology</p><div className="panel-links"><button type="button" onClick={() => setSelectedQuery("rumService")}>RUM → service DQL</button><button type="button" onClick={() => setSelectedQuery("pods")}>Pods DQL</button><button type="button" onClick={() => setSelectedQuery("serviceWorkload")}>Service → workload traffic DQL</button><button type="button" onClick={() => setSelectedQuery("entryServices")}>Entry services DQL</button><button type="button" onClick={() => setSelectedQuery("serviceProcess")}>Service → process → host DQL</button><button type="button" onClick={() => setSelectedQuery("serviceProcessTraffic")}>Service → process traffic DQL</button></div></div><div className="panel-controls">{mapCanvas !== "map" && <><Switch value={showUnconnected} onChange={setShowUnconnected}>Show unconnected</Switch><Switch value={pathOnly} onChange={setPathOnly}>Selected path only</Switch></>}<SegmentSelector variant="compact" /><TagControl options={tagOptions} value={tags} onChange={setTags} />{/* How many per column and in what order shape the map only: the overview draws them all. */}{mapCanvas === "fit" && <CapControl value={fitCap} onChange={setFitCap} storageKey={FIT_CAP_KEY} noun="nodes" />}{mapCanvas === "map" && <><PerColumnControl value={perColumn} onChange={setPerColumn} /><SortControl value={sortBy} onChange={setSortBy} /></>}{/* The service flow's canvas switch, in its order, and the original map last. */}<ToggleButtonGroup value={mapCanvas} onChange={(value) => { const next: MapCanvas = value === "fit" || value === "map" ? value : "overview"; setMapCanvas(next); }} aria-label="Traffic map canvas"><ToggleButtonGroup.Item value="overview">Overview</ToggleButtonGroup.Item><ToggleButtonGroup.Item value="fit">Fit to width</ToggleButtonGroup.Item><ToggleButtonGroup.Item value="map">Top N</ToggleButtonGroup.Item></ToggleButtonGroup></div></div>{/* As in the service flow: the details only while a node is selected, beside the map, which has the whole width otherwise. */}<div className={`flow-stage${selectedNode ? " has-details" : ""}`}><div className="flow-stage-main">{nodes.length === 0 && <p className="map-state" role="status">{isLoading ? "Loading…" : segments.length > 0 ? "No data for the selected segment. Its conditions may not apply to service metrics." : "No data in this timeframe."}</p>}{serviceFilter && !isLoading && <p className="filter-note">{filteredServiceCount > 0 ? `Filtered by tag: ${filteredServiceCount.toLocaleString()} service${filteredServiceCount === 1 ? "" : "s"}${filteredDatabaseCount > 0 ? ` (${(filteredServiceCount - filteredDatabaseCount).toLocaleString()} services + ${filteredDatabaseCount.toLocaleString()} database${filteredDatabaseCount === 1 ? "" : "s"})` : ""}` : "No services with these tags in this timeframe"} · <button type="button" onClick={() => setTags([])}>Clear</button></p>}{!isLoading && offMap.length > 0 && <p className="filter-note">{offMap.length === 1 ? "1 open problem is" : `${offMap.length} open problems are`} on entities this map does not draw ({[...new Set(offMap.flatMap((problem) => problem.types))].join(", ")}): {offMap.slice(0, 5).map((problem, index) => <React.Fragment key={problem.id}>{index > 0 && ", "}<Link as={RouterLink} to={`/blast-radius?problem=${problem.id}`}>{problem.id}</Link></React.Fragment>)}{offMap.length > 5 ? ` and ${offMap.length - 5} more` : ""}</p>}{nodes.length > 0 && mapCanvas !== "map" && <><p className="filter-note">Every node with a relationship · {overview.layout.nodes.length.toLocaleString()} shown{overview.hiddenUnconnected > 0 ? `, ${overview.hiddenUnconnected.toLocaleString()} ${showUnconnected ? "outside the tag filter" : "without one left out"}` : ""}{mapCanvas === "overview" && !pathFocus ? " (column headings: shown / total)" : mapCanvas === "fit" && fitCap > 0 ? `, the top ${fitCap} per column by open problems and traffic` : ""}{pathFocus ? ` · showing the ${drawnLayout.nodes.length.toLocaleString()} in ${pathFocus.name}'s path` : pathOnly ? " · click a node to show only its path" : " · hover or click one to trace its path across the columns"}</p>{mapCanvas === "overview"
        // The headings count by the four columns; a path may leave some out, so it shows its own counts.
        ? <TrafficOverview nodes={map.nodes} layout={drawnLayout} columnCounts={pathFocus ? new Map() : overview.columnCounts} selectedId={selectedNode?.id ?? null} onSelect={setSelectedNode} view={overviewZoom} />
        : <TrafficFit nodes={map.nodes} layout={drawnLayout} selectedId={selectedNode?.id ?? null} onSelect={setSelectedNode} view={overviewZoom} />}<TrafficLegend /></>}{nodes.length > 0 && mapCanvas === "map" && <TopologyGraph nodes={map.nodes} edges={map.edges} sortBy={sortBy} perColumn={perColumn} serviceFilter={serviceFilter} selectedId={selectedNode?.id ?? null} onSelectionChange={setSelectedNode} />}</div>{selectedNode && <aside className="details-panel flow-details" aria-label={`${selectedNode.name} details`}><div className="panel-heading"><div><h2>{selectedNode.name}</h2><p>{selectedNode.subtitle}</p></div><Button size="condensed" variant="default" aria-label="Close details" onClick={() => setSelectedNode(null)}><Button.Prefix><XmarkIcon /></Button.Prefix></Button></div><div className="selected-detail"><div className="detail-type">{nodeKindLabel(selectedNode)}</div><strong>{formatNodeValue(selectedNode)}</strong><span>Selected timeframe</span>{selectedNode.virtual && <p className="virtual-note">No RUM application reaches these services, and no other service is known to call them - OTLP-only services are included because their callers cannot be checked. This stands in for their callers - browsers, API clients, batch jobs - and its rate is the services' own request rate. The map shows the top services only, so the bands drawn add up to less than the total.</p>}{/* Every host of some tenants is infrastructure-only; Kubernetes nodes still link through their pods, so only an unlinked one gets the note. */}{selectedNode.monitoringMode === "INFRASTRUCTURE" && !edges.some((edge) => edge.source === selectedNode.id || edge.target === selectedNode.id) && <p className="virtual-note">Infrastructure-only monitoring: OneAgent reports this host's resources and processes but creates no services from them, so no traffic path reaches it. Its processes are in the infra map; full-stack monitoring would add its services.</p>}{!selectedNode.members && !selectedNode.processes && !selectedNode.virtual && <a className="entity-link" href={buildEntityLink(selectedNode.kind, selectedNode.entityId ?? selectedNode.id.replace(/^(rum|service|paas|infrastructure)-/, ""), timeframe)} target="_blank" rel="noopener noreferrer">Open {selectedNode.name} in Dynatrace<ExternalLinkIcon /></a>}{/* The map draws the first tier only; the whole call chain is the Service flow view. */}{!selectedNode.virtual && (selectedNode.kind === "service" || (selectedNode.kind === "rum" && selectedNode.entityId?.startsWith("FRONTEND-"))) && <button type="button" className="entity-link flow-open" onClick={() => openFlow(selectedNode.kind === "rum" ? { app: selectedNode.entityId ?? "" } : { service: selectedNode.id.replace(/^service-/, "") })}>Show the service flow from here</button>}{trafficAnalysis && <NodeAnalyze {...trafficAnalysis} />}{(() => {
      const target = infraTarget(selectedNode);
      return target && <button type="button" className="entity-link flow-open" onClick={() => setParams(new URLSearchParams(infraSearch(target.layer, target.select)))}>{target.layer === "servers" ? "Show this server in the infra map" : target.layer === "kubernetes" ? "Show this workload in the infra map" : "Show this process group in the infra map"}</button>;
    })()}{(() => {
      const service = serviceHealth.get(selectedNode.id);
      const host = hostHealth.get(selectedNode.id);
      const rum = rumHealth.get(selectedNode.id);
      const pod = podHealth.get(selectedNode.id);
      let rows: HealthRow[] = [];
      let queryKey: TopologyQueryKey = "serviceHealth";
      let podList: React.ReactNode = null;
      if (selectedNode.members) {
        queryKey = "podHealth";
        // Totals across the workload's pods; a pod without utilization data contributes nothing.
        const members = selectedNode.members.flatMap((id) => {
          const node = nodesById.get(id);
          return node ? [{ node, health: podHealth.get(id) }] : [];
        });
        const sum = (pick: (health: NonNullable<typeof members[number]["health"]>) => number) =>
          members.reduce((total, { health }) => total + (health ? pick(health) : 0), 0);
        const running = sum((health) => health.containersRunning);
        const desired = sum((health) => health.containersDesired);
        rows = [
          { label: "Pods", value: `${members.length}` },
          { label: "With open problems", value: `${members.filter(({ node }) => (node.problems ?? 0) > 0).length}`, critical: members.some(({ node }) => (node.problems ?? 0) > 0) },
          { label: "CPU usage", value: formatMcore(sum((health) => health.cpuUsageMcore)) },
          { label: "Memory usage", value: formatBytes(sum((health) => health.memoryUsageBytes)) },
          { label: "Containers running", value: `${running}`, critical: desired > 0 && running < desired },
          { label: "Containers desired", value: `${desired}` },
        ];
        // Problems first, then the busiest, so the pod worth opening is at the top.
        const ordered = [...members].sort((a, b) => (b.node.problems ?? 0) - (a.node.problems ?? 0) || (b.health?.cpuUsageMcore ?? 0) - (a.health?.cpuUsageMcore ?? 0) || a.node.name.localeCompare(b.node.name));
        const shown = ordered.slice(0, WORKLOAD_PODS_SHOWN);
        podList = <><hr /><span>Pods</span><div className="workload-pods">{shown.map(({ node, health }) => <div className="workload-pod" key={node.id}>
          <StatusIcon problem={(node.problems ?? 0) > 0} />
          <a href={buildEntityLink("paas", node.entityId ?? node.name, timeframe)} target="_blank" rel="noopener noreferrer" title={node.name}>{node.name}</a>
          <b>{health ? formatMcore(health.cpuUsageMcore) : formatNodeValue(node)}</b>
        </div>)}{ordered.length > shown.length && <span className="workload-pods-more">+{ordered.length - shown.length} more pods</span>}</div></>;
      } else if (selectedNode.processes) {
        queryKey = "serviceProcess";
        const processes = selectedNode.processes;
        // By id: on tenant D six hosts shared two names, and the tile said 2.
        const hosts = new Set(processes.map((process) => process.hostId || process.host).filter(Boolean));
        rows = [
          { label: "Processes", value: `${processes.length}` },
          { label: "Hosts", value: `${hosts.size}` },
          { label: "With open problems", value: `${processes.filter((process) => process.problems > 0).length}`, critical: processes.some((process) => process.problems > 0) },
        ];
        // Problems first, then by host, so instances on the same machine sit together.
        const ordered = [...processes].sort((a, b) => b.problems - a.problems || a.host.localeCompare(b.host) || a.name.localeCompare(b.name));
        const shown = ordered.slice(0, WORKLOAD_PODS_SHOWN);
        // Each process opens in the infrastructure app (which shows its container too), each host on its host page.
        podList = <><hr /><span>Processes</span><div className="workload-pods">{shown.map((process) => {
          const processHref = buildProcessLink(process.classicId || process.id.replace(/^PROCESS-/, "PROCESS_GROUP_INSTANCE-"), timeframe);
          return <div className="workload-pod workload-process" key={process.id}>
            <StatusIcon problem={process.problems > 0} />
            {processHref ? <a href={processHref} target="_blank" rel="noopener noreferrer" title={`Open process ${process.name} in Dynatrace`}>{process.name}</a> : <span className="workload-process-name" title={process.name}>{process.name}</span>}
            {process.hostId ? <a className="workload-process-host" href={buildEntityLink("infrastructure", process.hostId, timeframe)} target="_blank" rel="noopener noreferrer" title={`Open host ${process.host || process.hostId} in Dynatrace`}>{process.host || process.hostId}</a> : <b>{process.host || "—"}</b>}
          </div>;
        })}{ordered.length > shown.length && <span className="workload-pods-more">+{ordered.length - shown.length} more processes</span>}</div></>;
      } else if (service) {
        rows = [
          { label: "Latency p50", value: formatLatency(service.p50Micros) },
          { label: "Latency p95", value: formatLatency(service.p95Micros) },
          { label: "Failure rate", value: `${service.failureRate.toFixed(2)}%`, critical: service.failureRate > 0 },
          { label: "Requests", value: service.requests.toLocaleString() },
        ];
      } else if (rum) {
        queryKey = "rumHealth";
        rows = [
          { label: "Users", value: rum.users.toLocaleString() },
          { label: "Avg response time", value: rum.durationMillis > 0 ? `${rum.durationMillis.toFixed(0)} ms` : "—" },
          { label: "Sessions", value: rum.sessions.toLocaleString() },
          { label: "Requests", value: rum.requests.toLocaleString() },
          { label: "JS errors", value: rum.jsErrors.toLocaleString(), critical: rum.jsErrors > 0 },
          { label: "HTTP errors", value: rum.httpErrors.toLocaleString(), critical: rum.httpErrors > 0 },
          // CSP violations and anything else Dynatrace classifies as a frontend error.
          { label: "Other errors", value: rum.otherErrors.toLocaleString(), critical: rum.otherErrors > 0 },
          { label: "Total errors", value: (rum.jsErrors + rum.httpErrors + rum.otherErrors).toLocaleString(), critical: rum.jsErrors + rum.httpErrors + rum.otherErrors > 0 },
        ];
      } else if (pod) {
        queryKey = "podHealth";
        // Mirrors the CPU / Memory / Containers cards of the Kubernetes app's pod utilization panel.
        const pair = (request: number | null, limit: number | null, format: (value: number) => string) =>
          request === null && limit === null ? "not set" : `${request === null ? "—" : format(request)} / ${limit === null ? "—" : format(limit)}`;
        rows = [
          { label: "CPU usage", value: formatMcore(pod.cpuUsageMcore) },
          { label: "CPU req / limit", value: pair(pod.cpuRequestsMcore, pod.cpuLimitsMcore, formatMcore) },
          { label: "Memory usage", value: formatBytes(pod.memoryUsageBytes) },
          { label: "Memory req / limit", value: pair(pod.memoryRequestsBytes, pod.memoryLimitsBytes, formatBytes) },
          { label: "Containers running", value: `${pod.containersRunning}`, critical: pod.containersDesired > 0 && pod.containersRunning < pod.containersDesired },
          { label: "Containers desired", value: `${pod.containersDesired}` },
        ];
      } else if (host) {
        queryKey = "hostHealth";
        rows = [
          { label: "Memory usage", value: formatPercent(host.memoryPercent), critical: host.memoryPercent >= 90 },
          { label: "Disk used (max)", value: formatPercent(host.diskUsedPercent), critical: host.diskUsedPercent >= 90 },
          { label: "Network in", value: formatThroughput(host.networkInPerSecond) },
          { label: "Network out", value: formatThroughput(host.networkOutPerSecond) },
        ];
      }
      if (rows.length === 0) return null;
      return <><hr /><div className="health-grid">{rows.map((row) => <div key={row.label}><span>{row.label}</span><b className={row.critical ? "is-critical" : undefined}>{row.value}</b></div>)}</div><button type="button" className="health-link" onClick={() => setSelectedQuery(queryKey)}>View DQL</button>{podList}</>;
    })()}{(forecastLoading || forecast) && <><hr /><span>Davis forecast · next {FORECAST_HORIZON_HOURS} h</span>{forecastLoading
      ? <div className="forecast-pending">Analysing…</div>
      : forecast && <div className="forecast-row"><b>{forecast.trend >= 0 ? "▲" : "▼"} {formatForecast(forecast.predicted, forecast.unit)}</b><span>90% band {formatForecast(forecast.lower, forecast.unit)}–{formatForecast(forecast.upper, forecast.unit)} · predicted from the last 24 h</span></div>}</>}<hr /><span>Connections</span>{map.edges.filter((edge) => edge.source === selectedNode.id || edge.target === selectedNode.id).map((edge) => <div className="connection-row" key={edge.id}><span>{nodeName(edge.source === selectedNode.id ? edge.target : edge.source)}</span><b>{formatEdgeValue(edge)}</b></div>)}</div></aside>}</div></div></section>}
  </main>;
};
