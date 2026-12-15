import { useEffect, useLayoutEffect, useRef } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

/**
 * Calls `onFire(now)` once `boundaryMs` is reached, and on window focus so a
 * sleep that delayed the timer is corrected. Re-arms only when the boundary
 * number changes; the caller derives the next boundary from the new `now`.
 */
export function useBoundaryClock(boundaryMs: number, onFire: (now: number) => void): void {
  // Write-only mirror, so neither effect depends on the callback's identity.
  const onFireRef = useRef(onFire);
  useLayoutEffect(() => {
    onFireRef.current = onFire;
  });

  useEffect(() => {
    // Clamped: a timer that runs early by wall clock would report a now below
    // the boundary, the next boundary would equal this one, and it never re-arms.
    const id = setTimeout(
      () => onFireRef.current(Math.max(Date.now(), boundaryMs)),
      Math.max(0, boundaryMs - Date.now())
    );
    return () => clearTimeout(id);
  }, [boundaryMs]);

  useEffect(() => {
    let cancelled = false;
    let un: (() => void) | undefined;
    void getCurrentWebviewWindow()
      .onFocusChanged(({ payload }) => {
        // It fires on blur too.
        if (payload) onFireRef.current(Date.now());
      })
      .then((stop) => {
        // Unmounted while onFocusChanged was pending: release at once.
        if (cancelled) stop();
        else un = stop;
      });
    return () => {
      cancelled = true;
      un?.();
    };
  }, []);
}
