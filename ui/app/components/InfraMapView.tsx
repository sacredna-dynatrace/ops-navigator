import React, { useState } from "react";
import type { Timeframe } from "@dynatrace/strato-components/core";
import { ToggleButtonGroup } from "@dynatrace/strato-components/forms";
import { Button } from "@dynatrace/strato-components/buttons";
import { SegmentSelector } from "@dynatrace/strato-components/filters";
import { useSearchParams } from "react-router-dom";
import { useFullScreen } from "../hooks/useFullScreen";
import { useInfraTagOptions } from "../hooks/useInfraTags";
import { useTagFilter } from "./SharedFilters";
import { TagControl } from "./TagControl";
import { InfraProcesses } from "./InfraProcesses";
import { InfraServers, type ServerRef } from "./InfraServers";
import { InfraWorkloads } from "./InfraWorkloads";
import type { RefreshControlProps } from "./RefreshControl";

/** The URL value that opens the Topology page on this view, as in /topology?view=infra. */
export const INFRA_VIEW = "infra";
/** `&show=` picks the layer; without it the servers. */
export const LAYERS = [{ value: "servers", label: "Servers" }, { value: "kubernetes", label: "Kubernetes" }, { value: "processes", label: "Processes" }] as const;
export type InfraLayer = (typeof LAYERS)[number]["value"];
type Layer = InfraLayer;
/** A workload the traffic map knows by namespace and name only; the layer finds it among its own. */
export const WORKLOAD_BY_NAME = "find:";
/**
 * The query string that opens the infra map on a layer with something selected - a host or node id,
 * `find:<namespace>/<workload>`, or a process group id - as the traffic map's details panel links to it.
 */
export const infraSearch = (layer: Layer, select: string) => `?${new URLSearchParams({ view: INFRA_VIEW, ...(layer === "servers" ? {} : { show: layer }), select }).toString()}`;

/**
 * The Topology page's third view: the infrastructure one layer at a time - servers, Kubernetes
 * workloads, processes - as blocks grouped by where they belong. Together they would be thousands of
 * blocks (tenant A: 212 servers, 474 pods, 3,741 processes), too small to carry a name. The layers hand
 * a selection to each other instead: a selected server narrows the other two to what runs on it, and a
 * workload or a process group leads back to its servers.
 *
 * The traffic map draws only the servers its busiest services reach; this is all of them. See "Infra
 * map" in the notes. Mounted only while the view is open. It takes the page's timeframe and refresh.
 *
 * The segment and the tags narrow each layer to what is in them; the queries themselves stay outside
 * the segment (see useSegmentMembers), and tags are the infrastructure's own (see useInfraTags).
 */
export const InfraMapView = ({ timeframe, refresh, onOpenService }: { timeframe: Timeframe; refresh: RefreshControlProps; onOpenService: (id: string) => void }) => {
  const [params, setParams] = useSearchParams();
  const full = useFullScreen();
  const layer = LAYERS.find((option) => option.value === params.get("show"))?.value ?? "servers";
  // A selection that came with the link. The servers layer fills in the rest of the server once it has it.
  const linked = params.get("select");
  const [server, setServer] = useState<ServerRef | null>(() => (layer === "servers" && linked ? { id: linked, nodeId: null, name: "", cluster: null } : null));
  /** The selected workload or process group. */
  const [selected, setSelected] = useState<string | null>(() => (layer !== "servers" ? linked : null));
  const show = (next: Layer, selection: string | null) => {
    setSelected(selection);
    setParams({ view: INFRA_VIEW, ...(next === "servers" ? {} : { show: next }) });
  };

  const layerSwitch = <ToggleButtonGroup value={layer} onChange={(value) => { const next = LAYERS.find((option) => option.value === value); if (next) show(next.value, null); }} aria-label="Infrastructure layer">
    {LAYERS.map((option) => <ToggleButtonGroup.Item key={option.value} value={option.value}>{option.label}</ToggleButtonGroup.Item>)}
  </ToggleButtonGroup>;
  const { tags, setTags } = useTagFilter();
  const tagOptions = useInfraTagOptions();
  // The control drops a pick it has no option for; a service tag from another page stays until changed here.
  const foreign = tagOptions.length > 0 && tags.some((tag) => !tagOptions.some((option) => option.tag === tag));
  const filters = <><SegmentSelector variant="compact" /><TagControl options={tagOptions} value={tags} onChange={setTags} />{foreign && <Button onClick={() => setTags([])}>Clear tags</Button>}</>;
  const common = { timeframe, refresh, full, layerSwitch, filters, onOpenService };
  const onOpenServer = (next: ServerRef) => { setServer(next); show("servers", null); };
  // Opened from a server's details it is shown among all of them, not only that server's.
  const open = (next: Layer) => (id: string) => { setServer(null); show(next, id); };

  if (layer === "servers") return <InfraServers {...common} selected={server} onSelect={setServer} onOpenWorkload={open("kubernetes")} onOpenProcess={open("processes")} />;
  // A server outside Kubernetes has no workloads to narrow down to.
  if (layer === "kubernetes") return <InfraWorkloads {...common} server={server?.nodeId ? server : null} onClearServer={() => setServer(null)} selectedKey={selected} onSelect={setSelected} onOpenServer={onOpenServer} />;
  return <InfraProcesses {...common} server={server} onClearServer={() => setServer(null)} selectedId={selected} onSelect={setSelected} onOpenServer={onOpenServer} />;
};
