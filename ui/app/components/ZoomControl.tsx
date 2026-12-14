import React, { useCallback, useState } from "react";
import { Button } from "@dynatrace/strato-components/buttons";
import { ZoomInIcon, ZoomOutIcon } from "@dynatrace/strato-icons";
import { MAX_ZOOM, MIN_ZOOM, clampZoom, type FlowZoom } from "../hooks/useFlowViewport";

/** What one press of + or - multiplies the zoom by. */
const ZOOM_STEP = 1.5;

/**
 * The zoom of one picture. `pictureKey` names what is drawn: another start, view or filter is drawn
 * whole again, a refresh of the same one is not.
 */
export const useZoom = (pictureKey: string, wheelZooms: boolean): FlowZoom => {
  const [zoomed, setZoomed] = useState({ key: pictureKey, zoom: 1 });
  const zoom = zoomed.key === pictureKey ? zoomed.zoom : 1;
  const onZoom = useCallback((change: (current: number) => number) => setZoomed((last) => ({ key: pictureKey, zoom: change(last.key === pictureKey ? last.zoom : 1) })), [pictureKey]);
  return { zoom, onZoom, wheelZooms };
};

export const ZoomControl = ({ view: { zoom, onZoom, wheelZooms } }: { view: FlowZoom }) => (
  <div className="flow-zoom" role="group" aria-label="Zoom" title={wheelZooms ? "Scroll over the graph to zoom, drag to move" : "Ctrl + scroll over the graph to zoom, drag to move"}>
    <Button aria-label="Zoom out" disabled={zoom <= MIN_ZOOM} onClick={() => onZoom((current) => clampZoom(current / ZOOM_STEP))}><Button.Prefix><ZoomOutIcon /></Button.Prefix></Button>
    <Button className="flow-zoom-reset" aria-label={`Zoom ${Math.round(zoom * 100)}%, reset to 100%`} disabled={zoom === 1} onClick={() => onZoom(() => 1)}>{Math.round(zoom * 100)}%</Button>
    <Button aria-label="Zoom in" disabled={zoom >= MAX_ZOOM} onClick={() => onZoom((current) => clampZoom(current * ZOOM_STEP))}><Button.Prefix><ZoomInIcon /></Button.Prefix></Button>
  </div>
);
