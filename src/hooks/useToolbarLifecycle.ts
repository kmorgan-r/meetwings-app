import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";

import {
  getFileDialogOpen,
  getToolbarOpen,
  setFileDialogOpen,
  setToolbarCloseHandler,
  subscribeToToolbarOpen,
} from "@/lib/overlay-capsule.store";
import { closeToolbar, takeWindowDrag, useWindowFocus } from "./useWindow";

export interface ToolbarLifecycleInput {
  askExpanded: boolean;
  collapseAsk: () => void; // clears picker/files flags itself
  input: string;
  isLoading: boolean;
  isScreenshotLoading: boolean;
  recording: boolean;
  messageHistoryOpen: boolean;
  setMessageHistoryOpen: (open: boolean) => void;
  isContactPickerOpen: boolean;
  isFilesPopoverOpen: boolean;
  setIsContactPickerOpen: (open: boolean) => void;
  setIsFilesPopoverOpen: (open: boolean) => void;
  setMeetingPanelHidden: (hidden: boolean) => void;
  setMeetingTranscriptHidden: (hidden: boolean) => void;
}

const noop = () => {};
/** For the setup-incomplete branch, where Completion is not mounted. */
export const IDLE_LIFECYCLE_INPUT: ToolbarLifecycleInput = {
  askExpanded: false,
  collapseAsk: noop,
  input: "",
  isLoading: false,
  isScreenshotLoading: false,
  recording: false,
  messageHistoryOpen: false,
  setMessageHistoryOpen: noop,
  isContactPickerOpen: false,
  isFilesPopoverOpen: false,
  setIsContactPickerOpen: noop,
  setIsFilesPopoverOpen: noop,
  setMeetingPanelHidden: noop,
  setMeetingTranscriptHidden: noop,
};

export function useToolbarLifecycle(i: ToolbarLifecycleInput): { escStep: () => void } {
  const ref = useRef(i);
  ref.current = i;

  const open = useSyncExternalStore(subscribeToToolbarOpen, getToolbarOpen);

  useEffect(() => {
    setToolbarCloseHandler(() => {
      const c = ref.current;
      c.setIsContactPickerOpen(false);
      c.setIsFilesPopoverOpen(false);
      c.setMessageHistoryOpen(false);
      if (c.askExpanded && c.input === "" && !c.isLoading) c.collapseAsk();
    });
    return () => setToolbarCloseHandler(null);
  }, []);

  const escStep = useCallback(() => {
    if (!getToolbarOpen()) return;
    if (ref.current.askExpanded) ref.current.collapseAsk();
    else closeToolbar();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || !getToolbarOpen()) return;
      const c = ref.current;
      if (c.isContactPickerOpen || c.isFilesPopoverOpen || c.messageHistoryOpen) return;
      escStep();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [escStep]);

  const onFocusLost = useCallback(() => {
    const c = ref.current;
    if (takeWindowDrag() || !getToolbarOpen()) return;
    if (
      c.input !== "" ||
      c.isLoading ||
      c.isScreenshotLoading ||
      getFileDialogOpen() ||
      c.messageHistoryOpen ||
      c.isContactPickerOpen ||
      c.isFilesPopoverOpen
    )
      return;
    closeToolbar();
  }, []);
  const onFocusGained = useCallback(() => {
    setFileDialogOpen(false);
    takeWindowDrag();
  }, []);
  useWindowFocus({ onFocusLost, onFocusGained });

  // false -> true edge only: the first render has no previous edge.
  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    const opened = open && !wasOpen.current;
    wasOpen.current = open;
    if (!opened) return;
    ref.current.setMeetingPanelHidden(false);
    if (ref.current.recording) ref.current.setMeetingTranscriptHidden(false);
  }, [open]);

  return { escStep };
}
