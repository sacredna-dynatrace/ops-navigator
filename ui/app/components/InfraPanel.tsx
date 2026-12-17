import React, { useEffect, useRef } from "react";
import type { Timeframe } from "@dynatrace/strato-components/core";
import { NumberInputV2, Select, Switch } from "@dynatrace/strato-components/forms";
import { Button } from "@dynatrace/strato-components/buttons";
import { Text } from "@dynatrace/strato-components/typography";
import { MaximizeIcon, MinimizeIcon, XmarkIcon } from "@dynatrace/strato-icons";
import { InfraBlocks, type InfraGroup } from "./InfraBlocks";
import { RefreshControl, type RefreshControlProps } from "./RefreshControl";
import { FullScreenButton, ZoomControl, useZoom } from "./ZoomControl";

/** What the infra map's layers - servers, workloads - have in common: the frame, its controls, the details column. */

export const remember = (key: string, value: string) => { try { window.localStorage.setItem(key, value); } catch { /* the choice just is not remembered */ } };
export const recall = (key: string): string | null => {
  try { return window.localStorage.getItem(key); } catch { return null; }
};

export const formatPercent = (value: number | null, none = "no data") => (value === null ? none : `${value.toFixed(value >= 10 ? 0 : 1)}%`);

/** What draws a block red: one kind, and for some a threshold in percent. Every threshold is kept, so switching back restores it. */
export type PercentRule<K extends string> = { kind: K; thresholds: Partial<Record<K, number>> };
export const readPercentRule = <K extends string>(key: string, fallback: PercentRule<K>, kinds: readonly K[]): PercentRule<K> => {
  try {
    const stored = JSON.parse(recall(key) ?? "null") as Partial<PercentRule<K>> | null;
    if (!stored?.kind || !kinds.includes(stored.kind)) return fallback;
    const thresholds = { ...fallback.thresholds };
    for (const kind of Object.keys(thresholds) as K[]) {
      const value = stored.thresholds?.[kind];
      if (typeof value === "number" && value > 0 && value <= 100) thresholds[kind] = value;
    }
    return { kind: stored.kind, thresholds };
  } catch {
    return fallback;
  }
};

export const RuleControl = <K extends string>({ names, value, onChange }: { names: Record<K, string>; value: PercentRule<K>; onChange: (value: PercentRule<K>) => void }) => {
  const { kind } = value;
  const threshold = value.thresholds[kind];
  const kinds = Object.keys(names) as K[];
  return <div className="flow-alert-control">
    <Select name="infra-highlight" aria-label="Highlight by" value={kind} onChange={(next) => {
      const picked = kinds.find((candidate) => candidate === next);
      if (picked) onChange({ ...value, kind: picked });
    }}>
      <Select.Trigger><Select.DisplayValue><Text as="p">Red: {names[kind]}</Text></Select.DisplayValue></Select.Trigger>
      <Select.Content width="220px">
        {kinds.map((option) => <Select.Option key={option} value={option}>{names[option]}</Select.Option>)}
      </Select.Content>
    </Select>
    {threshold !== undefined && <NumberInputV2 key={kind} className="flow-alert-threshold" aria-label={`${names[kind]} threshold in percent`} value={threshold} min={1} max={100} step={5}
      onChange={(next: number | null) => { if (next !== null && next > 0 && next <= 100) onChange({ ...value, thresholds: { ...value.thresholds, [kind]: next } }); }}>
      <NumberInputV2.Suffix>%</NumberInputV2.Suffix>
    </NumberInputV2>}
  </div>;
};

/**
 * A relative timeframe resolves to new timestamps on a refresh, which reruns the queries by itself.
 * A fully absolute one resolves to the same window, so it has to be refetched explicitly.
 */
export const useRefetchOnRefresh = (timeframe: Timeframe, refreshedAt: number, refetch: () => Promise<void>) => {
  const isAbsolute = timeframe.from.type === "iso8601" && timeframe.to.type === "iso8601";
  const lastRefresh = useRef(refreshedAt);
  useEffect(() => {
    if (lastRefresh.current === refreshedAt) return;
    lastRefresh.current = refreshedAt;
    if (isAbsolute) void refetch();
  }, [isAbsolute, refetch, refreshedAt]);
};

const ITEMS_SHOWN = 40;
type SectionProps = { title: string; isLoading: boolean; error: string | null; empty: string; items: React.ReactNode[] };
export const Section = ({ title, isLoading, error, empty, items }: SectionProps) => <div>
  <div className="detail-type">{title}{isLoading || error ? "" : ` (${items.length})`}</div>
  <ul className="flow-relations">
    {items.slice(0, ITEMS_SHOWN)}
    {items.length > ITEMS_SHOWN && <li className="flow-start-meta">+ {items.length - ITEMS_SHOWN} more</li>}
    {items.length === 0 && <li>{isLoading ? "Loading…" : error ? `Could not be read: ${error}` : empty}</li>}
  </ul>
</div>;
export const times = (count: number) => (count > 1 ? <span className="flow-start-meta">× {count}</span> : null);

export const Details = ({ name, facts, onClose, children }: { name: string; facts: string; onClose: () => void; children: React.ReactNode }) => (
  <aside className="details-panel flow-details" aria-label={`${name} details`}>
    <div className="panel-heading"><div><h2>{name}</h2><p>{facts}</p></div>
      <Button size="condensed" variant="default" aria-label="Close details" onClick={onClose}><Button.Prefix><XmarkIcon /></Button.Prefix></Button></div>
    <div className="selected-detail flow-detail-body">{children}</div>
  </aside>
);

/** What the selected segment and tags narrowed a layer to. */
export type InfraFiltering = { segment: boolean; tags: boolean };
const filterNames = (by: InfraFiltering) => [by.segment ? "segment" : "", by.tags ? "tags" : ""].filter(Boolean).join(" and ");
/** " · 12 of 219 servers match the tags", or nothing with no filter. */
export const filterPhrase = (by: InfraFiltering, matched: number, total: number, noun: string) => (by.segment || by.tags ? ` · ${matched} of ${total} ${noun} match the ${filterNames(by)}` : "");
/** Said in the graph's place when the filter leaves nothing. A service tag from another page usually matches no infrastructure. */
export const filterNothing = (by: InfraFiltering, noun: string) => `No ${noun} matches the selected ${filterNames(by)}.${by.tags ? " Infrastructure tags are those of hosts, Kubernetes nodes and process groups, not of services." : ""}`;

/** Full screen belongs to the view, not to a layer: switching layers must not leave it. */
export type FullScreen = { isFull: boolean; toggle: () => void };

type InfraPanelProps = {
  full: FullScreen;
  refresh: RefreshControlProps;
  /** The layer switch and the grouping, beside the title. */
  picker: React.ReactNode;
  /** The segment and tag controls, first among the controls. */
  filters: React.ReactNode;
  state: { isLoading: boolean; isFetching: boolean; errors: { label: string; message: string }[]; truncated: string[] };
  /** Whether there is anything to show at all, filters aside. */
  hasData: boolean;
  loadingText: string;
  emptyText: string;
  summary: React.ReactNode;
  legend: React.ReactNode;
  controls: React.ReactNode;
  redOnly: boolean;
  onRedOnly: (value: boolean) => void;
  groups: InfraGroup[];
  /** Said in the graph's place when the filters leave nothing. */
  nothingText: string;
  /** Names the picture, for the zoom: another grouping or filter is drawn whole again. */
  pictureKey: string;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  details: React.ReactNode;
};

export const InfraPanel = ({ full: { isFull, toggle }, refresh, picker, filters, state, hasData, loadingText, emptyText, summary, legend, controls, redOnly, onRedOnly, groups, nothingText, pictureKey, selectedId, onSelect, details }: InfraPanelProps) => {
  const view = useZoom([pictureKey, isFull, redOnly].join("|"), isFull);
  const fullButton = <Button onClick={toggle} aria-pressed={isFull}><Button.Prefix>{isFull ? <MinimizeIcon /> : <MaximizeIcon />}</Button.Prefix>{isFull ? "Exit full screen" : "Full screen"}</Button>;
  // Above the panel, or inside it in full screen, where the panel covers everything else.
  const messages = <>
    {state.errors.length > 0 && <div className="query-message query-error" role="alert"><div className="query-error-list"><strong>{state.errors.length} of the infra map’s queries failed.{hasData ? " What is drawn may be incomplete, or from the last data that loaded." : ""}</strong>{state.errors.map((item) => <span key={item.label}><b>{item.label}:</b> {item.message}</span>)}</div></div>}
    {state.truncated.length > 0 && <div className="query-message" role="status">{state.truncated.join(", ")} hit the result limit, so the map may be incomplete. Narrow the timeframe.</div>}
    {state.isLoading && <div className="query-message" role="status">{loadingText}</div>}
  </>;

  return <>
    {!isFull && messages}
    <section className={`graph-panel flow-panel${isFull ? " is-full" : ""}`}>
      <div className="flow-title infra-title">
        <h2>Infra map</h2>
        {picker}
        {groups.length > 0 && <ZoomControl view={view} />}
        {hasData && !state.isLoading && <FullScreenButton isFull={isFull} onToggle={toggle} />}
        {isFull && <div className="flow-refresh"><RefreshControl {...refresh} isRefreshing={refresh.isRefreshing || state.isFetching} /></div>}
      </div>
      {isFull && messages}
      {hasData && !state.isLoading ? <>
        <div className="panel-heading"><div><p>{summary}</p></div>
          <div className="flow-panel-tools">
            <div className="flow-legend">{legend}</div>
            <div className="flow-controls">
              {filters}
              {controls}
              <Switch value={redOnly} onChange={onRedOnly}>Red only</Switch>
            </div>
          </div>
        </div>
        <div className={`flow-stage${details ? " has-details" : ""}`}>
          <div className="flow-stage-main">
            {groups.length === 0 ? <p className="map-state" role="status">{nothingText}</p> : <InfraBlocks groups={groups} selectedId={selectedId} onSelect={onSelect} fill={isFull} view={view} />}
          </div>
          {details}
        </div>
      </> : <>
        <p className="map-state" role="status">{state.isLoading ? "Loading…" : emptyText}</p>
        {isFull && <div className="flow-title">{fullButton}</div>}
      </>}
    </section>
  </>;
};
