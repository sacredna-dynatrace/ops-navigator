import React, { useState } from "react";
import type { Timeframe } from "@dynatrace/strato-components/core";
import { ToggleButtonGroup } from "@dynatrace/strato-components/forms";
import { useSearchParams } from "react-router-dom";
import { useFullScreen } from "../hooks/useFullScreen";
import { InfraProcesses } from "./InfraProcesses";
import { InfraServers, type ServerRef } from "./InfraServers";
import { InfraWorkloads } from "./InfraWorkloads";
import type { RefreshControlProps } from "./RefreshControl";

/** The URL value that opens the Topology page on this view, as in /topology?view=infra. */
export const INFRA_VIEW = "infra";
/** `&show=` picks the layer; without it the servers. */
const LAYERS = [{ value: "servers", label: "Servers" }, { value: "kubernetes", label: "Kubernetes" }, { value: "processes", label: "Processes" }] as const;
type Layer = (typeof LAYERS)[number]["value"];

/**
 * The Topology page's third view: the infrastructure one layer at a time - servers, Kubernetes
 * workloads, processes - as blocks grouped by where they belong. Together they would be thousands of
 * blocks (tenant A: 212 servers, 474 pods, 3,741 processes), too small to carry a name. The layers hand
 * a selection to each other instead: a selected server narrows the other two to what runs on it, and a
 * workload or a process group leads back to its servers.
 *
 * The traffic map draws only the servers its busiest services reach; this is all of them. See "Infra
 * map" in the notes. Mounted only while the view is open. It takes the page's timeframe and refresh,
 * and ignores segments like the service flow.
 */
export const InfraMapView = ({ timeframe, refresh, onOpenService }: { timeframe: Timeframe; refresh: RefreshControlProps; onOpenService: (id: string) => void }) => {
  const [params, setParams] = useSearchParams();
  const full = useFullScreen();
  const [server, setServer] = useState<ServerRef | null>(null);
  /** The selected workload or process group. */
  const [selected, setSelected] = useState<string | null>(null);
  const layer = LAYERS.find((option) => option.value === params.get("show"))?.value ?? "servers";
  const show = (next: Layer, selection: string | null) => {
    setSelected(selection);
    setParams({ view: INFRA_VIEW, ...(next === "servers" ? {} : { show: next }) });
  };

  const layerSwitch = <ToggleButtonGroup value={layer} onChange={(value) => { const next = LAYERS.find((option) => option.value === value); if (next) show(next.value, null); }} aria-label="Infrastructure layer">
    {LAYERS.map((option) => <ToggleButtonGroup.Item key={option.value} value={option.value}>{option.label}</ToggleButtonGroup.Item>)}
  </ToggleButtonGroup>;
  const common = { timeframe, refresh, full, layerSwitch, onOpenService };
  const onOpenServer = (next: ServerRef) => { setServer(next); show("servers", null); };
  // Opened from a server's details it is shown among all of them, not only that server's.
  const open = (next: Layer) => (id: string) => { setServer(null); show(next, id); };

  if (layer === "servers") return <InfraServers {...common} selected={server} onSelect={setServer} onOpenWorkload={open("kubernetes")} onOpenProcess={open("processes")} />;
  // A server outside Kubernetes has no workloads to narrow down to.
  if (layer === "kubernetes") return <InfraWorkloads {...common} server={server?.nodeId ? server : null} onClearServer={() => setServer(null)} selectedKey={selected} onSelect={setSelected} onOpenServer={onOpenServer} />;
  return <InfraProcesses {...common} server={server} onClearServer={() => setServer(null)} selectedId={selected} onSelect={setSelected} onOpenServer={onOpenServer} />;
};
