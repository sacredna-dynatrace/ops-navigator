import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type React from "react";

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;
export const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.abs(zoom - 1) < 0.02 ? 1 : zoom));

export type FlowZoom = {
  /** 1 is the canvas as its view lays it out; more is that picture, enlarged. */
  zoom: number;
  onZoom: (change: (zoom: number) => number) => void;
  /** A plain wheel zooms. Off outside full screen, where it scrolls the page and Ctrl + wheel zooms. */
  wheelZooms: boolean;
};

/** One wheel notch is about 100 px of delta; a trackpad pinch arrives as Ctrl + wheel in steps of a few px. */
const WHEEL_RATE = 0.002;
const PINCH_RATE = 0.01;
const MAX_WHEEL_STEP = 0.25;
const LINE_PX = 33;
/** Further than this and a press is a drag, not a click on a service. */
const DRAG_FROM = 4;

/**
 * The scrolling frame both Service flow canvases sit in: its measured size, wheel zoom around the
 * pointer and panning by drag.
 *
 * The size holds still while zoomed in. A scrollbar or the details panel appearing would otherwise
 * lay the flow out again under the pointer of someone reading one corner of it.
 */
export const useFlowViewport = ({ zoom, onZoom, wheelZooms }: FlowZoom) => {
  const frameRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const zoomRef = useRef(zoom);
  /** Where the frame was scrolled before a zoom: shrinking the canvas clamps the live value first. */
  const scrolled = useRef({ left: 0, top: 0 });
  /** The frame point that keeps its place in the next zoom; the middle, unless the wheel set it. */
  const anchor = useRef<{ x: number; y: number } | null>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const dragged = useRef(false);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (zoomRef.current === 1) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    const before = zoomRef.current;
    if (!frame || before === zoom) return;
    zoomRef.current = zoom;
    const at = anchor.current ?? { x: frame.clientWidth / 2, y: frame.clientHeight / 2 };
    anchor.current = null;
    const ratio = zoom / before;
    frame.scrollLeft = (scrolled.current.left + at.x) * ratio - at.x;
    frame.scrollTop = (scrolled.current.top + at.y) * ratio - at.y;
    scrolled.current = { left: frame.scrollLeft, top: frame.scrollTop };
    if (zoom !== 1) return;
    // Catch up with what was ignored while zoomed in.
    const style = getComputedStyle(frame);
    const width = frame.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const height = frame.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    setSize((current) => (current.width === width && current.height === height ? current : { width, height }));
  }, [zoom]);

  // Not React's onWheel: that listener is passive, and could not keep the page from scrolling too.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return undefined;
    const onWheel = (event: WheelEvent) => {
      const withKey = event.ctrlKey || event.metaKey;
      // Shift + wheel and a sideways swipe still scroll.
      if (!withKey && (!wheelZooms || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))) return;
      event.preventDefault();
      const delta = event.deltaY * (event.deltaMode === 1 ? LINE_PX : 1);
      const step = Math.min(MAX_WHEEL_STEP, Math.max(-MAX_WHEEL_STEP, -delta * (withKey ? PINCH_RATE : WHEEL_RATE)));
      const box = frame.getBoundingClientRect();
      anchor.current = { x: event.clientX - box.left, y: event.clientY - box.top };
      onZoom((current) => clampZoom(current * Math.exp(step)));
    };
    frame.addEventListener("wheel", onWheel, { passive: false });
    return () => frame.removeEventListener("wheel", onWheel);
  }, [onZoom, wheelZooms]);

  const onScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    scrolled.current = { left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop };
  }, []);

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    dragged.current = false;
    const frame = event.currentTarget;
    const box = frame.getBoundingClientRect();
    const onScrollbar = event.clientX - box.left >= frame.clientWidth || event.clientY - box.top >= frame.clientHeight;
    // Touch already pans by itself.
    if (event.pointerType !== "mouse" || event.button !== 0 || onScrollbar) return;
    drag.current = { x: event.clientX, y: event.clientY, left: frame.scrollLeft, top: frame.scrollTop, moved: false };
  }, []);
  const onPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const from = drag.current;
    if (!from) return;
    // Released outside the window before the drag had hold of the pointer.
    if (event.buttons === 0) { drag.current = null; return; }
    const frame = event.currentTarget;
    const x = event.clientX - from.x;
    const y = event.clientY - from.y;
    if (!from.moved) {
      if (Math.hypot(x, y) < DRAG_FROM) return;
      from.moved = true;
      dragged.current = true;
      frame.setPointerCapture(event.pointerId);
    }
    frame.scrollLeft = from.left - x;
    frame.scrollTop = from.top - y;
  }, []);
  const onPointerEnd = useCallback(() => { drag.current = null; }, []);
  /** The click that ends a drag must not select a service, or clear the selection. */
  const onClickCapture = useCallback((event: React.MouseEvent) => {
    if (!dragged.current) return;
    dragged.current = false;
    event.stopPropagation();
  }, []);

  return {
    size,
    frameRef,
    frameProps: { className: `flow-scroll${zoom > 1 || wheelZooms ? " is-pannable" : ""}`, onScroll, onPointerDown, onPointerMove, onPointerUp: onPointerEnd, onPointerCancel: onPointerEnd, onClickCapture },
  };
};
