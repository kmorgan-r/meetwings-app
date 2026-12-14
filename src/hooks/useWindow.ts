import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useCallback, useEffect } from "react";

import {
  BAR_HEIGHT,
  CARD_GAP,
  cardHeight,
  getMeetingCard,
} from "@/lib/meeting-cards.store";
import { getMinimized } from "@/lib/overlay-minimize.store";
import {
  BAR_WIDTH,
  CAPSULE_WIDTH,
  getToolbarOpen,
  runToolbarCloseHandler,
  setToolbarOpenFlag,
} from "@/lib/overlay-capsule.store";

// Helper function to check if any popover is open in the DOM. Exported: the
// restore sequence re-derives the window height from the CURRENT popover
// state (see the spec's "Restore must re-derive the height").
export const isAnyPopoverOpen = (): boolean => {
  const popoverContents = document.querySelectorAll(
    "[data-radix-popper-content-wrapper]"
  );
  return popoverContents.length > 0;
};

// Module-level, not a hook: the minimized pill calls this directly after
// restoring, and it must not require a useWindowResize() mount (which would
// register a SECOND MutationObserver + document drag listeners alongside
// the instance useCompletion already owns). The gate below is the whole
// feature: arriving transcript segments fire the MutationObserver
// continuously, and without this early-return the pill is yanked back to a
// 600px bar within milliseconds of being minimized. Both expanded values are
// gated - resizeWindow(false) is the stomp, and resizeWindow(true) would
// silently un-minimize the window when a popover opens.
export const resizeWindow = async (expanded: boolean): Promise<void> => {
  if (getMinimized()) return;
  try {
    const window = getCurrentWebviewWindow();

    const card = getMeetingCard();

    // Closed: always the capsule, whatever else is set. This runs before the
    // popover early return so a popover cannot widen or tall-en the capsule.
    if (!getToolbarOpen()) {
      const height = card
        ? BAR_HEIGHT + CARD_GAP + cardHeight(card, true)
        : BAR_HEIGHT;
      await invoke("set_window_size", { window, width: CAPSULE_WIDTH, height });
      return;
    }

    if (!expanded && isAnyPopoverOpen()) {
      return;
    }

    // The bar never shrinks below its card: the MutationObserver and mouseup
    // paths route through here too, so every path agrees on the same height.
    const newHeight = Math.max(
      expanded ? 600 : BAR_HEIGHT,
      card ? BAR_HEIGHT + CARD_GAP + cardHeight(card, false) : BAR_HEIGHT
    );

    await invoke("set_window_size", {
      window,
      width: BAR_WIDTH,
      height: newHeight,
    });
  } catch (error) {
    console.error("Failed to resize window:", error);
  }
};

export const openToolbar = (): void => {
  if (getMinimized() || getToolbarOpen()) return;
  setToolbarOpenFlag(true);
  void resizeWindow(false);
  // getCurrentWebviewWindow() throws synchronously without a Tauri runtime.
  try {
    void getCurrentWebviewWindow()
      .setFocus()
      .catch(() => {});
  } catch {
    // no Tauri runtime
  }
};

export const closeToolbar = (): void => {
  if (!getToolbarOpen()) return;
  runToolbarCloseHandler();
  setToolbarOpenFlag(false);
  void resizeWindow(false);
};

// On Windows a native drag (data-tauri-drag-region) takes focus from WebView2,
// which Tauri reports as a window blur. Closing on that blur resizes inside the
// OS move loop, which keeps the drag-start rect: a closed capsule left 500 wide.
// The mark lasts until that blur, a focus gain, or a mouse move with no button
// held (the drag is over), so a later real click-away still closes.
let windowDragPending = false;
const endWindowDrag = (e: MouseEvent) => {
  if (e.buttons !== 0) return;
  windowDragPending = false;
  document.removeEventListener("mousemove", endWindowDrag);
};
export const markWindowDrag = (): void => {
  windowDragPending = true;
  document.addEventListener("mousemove", endWindowDrag);
};
/** True once for the blur a drag causes; clears the mark. */
export const takeWindowDrag = (): boolean => {
  const was = windowDragPending;
  windowDragPending = false;
  document.removeEventListener("mousemove", endWindowDrag);
  return was;
};

export const toggleToolbar = (): void => {
  if (getToolbarOpen()) closeToolbar();
  else openToolbar();
};

// Thin wrapper: every existing caller (useCompletion, updater) keeps its `const { resizeWindow } = useWindowResize()` line and
// its effect deps unchanged. resizeWindow's identity is now permanently
// stable, which also makes those deps exact.
export const useWindowResize = () => {
  // Setup drag handling and popover monitoring
  useEffect(() => {
    let isDragging = false;

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      const isDragRegion = target.closest('[data-tauri-drag-region="true"]');

      if (isDragRegion) {
        isDragging = true;
      }
    };

    const handleMouseUp = async () => {
      if (isDragging) {
        isDragging = false;

        setTimeout(() => {
          if (!isAnyPopoverOpen()) {
            resizeWindow(false);
          }
        }, 100);
      }
    };

    const observer = new MutationObserver(() => {
      if (!isAnyPopoverOpen()) {
        resizeWindow(false);
      }
    });

    // Observe the body for changes to detect popover open/close
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-state"],
    });

    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("mouseup", handleMouseUp);

    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("mouseup", handleMouseUp);
      observer.disconnect();
    };
  }, []);

  return { resizeWindow };
};

interface UseWindowFocusOptions {
  onFocusLost?: () => void;
  onFocusGained?: () => void;
}

export const useWindowFocus = ({
  onFocusLost,
  onFocusGained,
}: UseWindowFocusOptions = {}) => {
  const handleFocusChange = useCallback(
    async (focused: boolean) => {
      if (focused && onFocusGained) {
        onFocusGained();
      } else if (!focused && onFocusLost) {
        onFocusLost();
      }
    },
    [onFocusLost, onFocusGained]
  );

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;

    const setupFocusListener = async () => {
      try {
        const window = getCurrentWebviewWindow();

        // Listen to focus change events
        const un = await window.onFocusChanged(({ payload: focused }) => {
          handleFocusChange(focused);
        });
        // Unmounted while onFocusChanged was pending: release at once.
        if (cancelled) un();
        else unlisten = un;
      } catch (error) {
        console.error("Failed to setup focus listener:", error);
      }
    };

    setupFocusListener();

    // Cleanup
    return () => {
      cancelled = true;
      if (unlisten) {
        unlisten();
      }
    };
  }, [handleFocusChange]);
};
