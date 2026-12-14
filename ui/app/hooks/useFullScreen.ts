import { useCallback, useEffect, useState } from "react";

const leaveBrowserFullScreen = () => {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
};

/**
 * Full screen for one panel. `isFull` is what the panel's CSS goes by: it covers the whole app
 * frame. The browser's own full screen is asked for on top of that, and may be refused - the app
 * runs in an iframe that has to be allowed it - in which case covering the frame is what remains.
 *
 * The whole document goes full screen, not the panel: selects and menus are drawn at the end of
 * the body, so a full-screen panel would leave them behind it, open but invisible.
 */
export const useFullScreen = () => {
  const [isFull, setIsFull] = useState(false);

  const leave = useCallback(() => {
    setIsFull(false);
    leaveBrowserFullScreen();
  }, []);

  const toggle = useCallback(() => {
    if (isFull) {
      leave();
      return;
    }
    setIsFull(true);
    if (document.fullscreenEnabled) void document.documentElement.requestFullscreen().catch(() => undefined);
  }, [isFull, leave]);

  useEffect(() => {
    if (!isFull) return undefined;
    // Esc in the browser's full screen never reaches the page as a key; it only ends full screen.
    const onChange = () => { if (!document.fullscreenElement) setIsFull(false); };
    // An open select takes its own Esc first.
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) leave(); };
    document.addEventListener("fullscreenchange", onChange);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      window.removeEventListener("keydown", onKey);
    };
  }, [isFull, leave]);

  // Leaving the page must not leave the browser in full screen.
  useEffect(() => leaveBrowserFullScreen, []);

  return { isFull, toggle };
};
