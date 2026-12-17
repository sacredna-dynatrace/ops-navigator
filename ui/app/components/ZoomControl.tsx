import React, { useCallback, useState } from "react";
import { Button } from "@dynatrace/strato-components/buttons";
import { Tooltip } from "@dynatrace/strato-components/overlays";
import { MaximizeIcon, MinimizeIcon, ZoomInIcon, ZoomOutIcon } from "@dynatrace/strato-icons";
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

/**
 * Full screen as an icon at the end of the title line, beside the zoom: on the controls line it was
 * the last item and the first to wrap onto a line of its own once the segment and tag filters came.
 */
export const FullScreenButton = ({ isFull, onToggle }: { isFull: boolean; onToggle: () => void }) => (
  <span className="flow-full">
    <Tooltip text={isFull ? "Exit full screen (Esc)" : "Full screen"}>
      <Button aria-label={isFull ? "Exit full screen" : "Full screen"} aria-pressed={isFull} onClick={onToggle}><Button.Prefix>{isFull ? <MinimizeIcon /> : <MaximizeIcon />}</Button.Prefix></Button>
    </Tooltip>
  </span>
);
