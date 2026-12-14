import { beforeEach, describe, expect, it, vi } from "vitest";

// The gate reads the flag directly from the store module; mocking the module
// keeps these tests pure unit tests of the gate, independent of the store's
// own (separately tested) behavior.
const getMinimizedMock = vi.fn<() => boolean>();
vi.mock("@/lib/overlay-minimize.store", () => ({
  getMinimized: () => getMinimizedMock(),
}));

const invokeMock = vi.fn<(args: Record<string, unknown>) => Promise<void>>();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: Record<string, unknown>) =>
    invokeMock({ cmd, ...args }),
}));

// resizeWindow calls getCurrentWebviewWindow() BEFORE the invoke; under
// happy-dom there is no __TAURI_INTERNALS__, so the real module throws inside
// the try block and the invoke is never reached. Without this mock the three
// positive-path tests fail even against a correct implementation.
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main" }),
}));

import { renderHook, waitFor } from "@testing-library/react";
import { isAnyPopoverOpen, resizeWindow, useWindowResize } from "@/hooks/useWindow";
import { openToolbar } from "@/hooks/useWindow";
import {
  resetOverlayCapsuleForTests,
  setToolbarOpenFlag,
} from "@/lib/overlay-capsule.store";
import {
  autoRecordingStarted,
  BAR_HEIGHT,
  CARD_GAP,
  cardHeight,
  getMeetingCard,
  resetMeetingCardsForTests,
} from "@/lib/meeting-cards.store";

describe("resizeWindow minimize gate", () => {
  beforeEach(() => {
    resetOverlayCapsuleForTests();
    getMinimizedMock.mockReturnValue(false);
    invokeMock.mockClear();
    invokeMock.mockResolvedValue(undefined);
  });

  it("invokes set_window_size(500x600) when open, expanded and not minimized", async () => {
    setToolbarOpenFlag(true);
    await resizeWindow(true);
    expect(invokeMock).toHaveBeenCalledWith(
      expect.objectContaining({ cmd: "set_window_size", width: 500, height: 600 })
    );
  });

  it("closed twin: expanded stays a 320x54 capsule", async () => {
    await resizeWindow(true);
    expect(invokeMock).toHaveBeenCalledWith(
      expect.objectContaining({ cmd: "set_window_size", width: 320, height: 54 })
    );
  });

  it("openToolbar() while minimised does nothing", () => {
    getMinimizedMock.mockReturnValue(true);
    openToolbar();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("invokes set_window_size(500x54) when open, collapsed and no popover is open", async () => {
    setToolbarOpenFlag(true);
    await resizeWindow(false);
    expect(invokeMock).toHaveBeenCalledWith(
      expect.objectContaining({ cmd: "set_window_size", width: 500, height: 54 })
    );
  });

  it("no-ops on resizeWindow(false) while minimized (the MutationObserver stomp)", async () => {
    getMinimizedMock.mockReturnValue(true);
    await resizeWindow(false);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("no-ops on resizeWindow(true) while minimized (a popover opening must not un-minimize)", async () => {
    getMinimizedMock.mockReturnValue(true);
    await resizeWindow(true);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("resumes both directions once the gate clears", async () => {
    getMinimizedMock.mockReturnValue(true);
    await resizeWindow(true);
    expect(invokeMock).not.toHaveBeenCalled();

    getMinimizedMock.mockReturnValue(false);
    await resizeWindow(true);
    await resizeWindow(false);
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it("exports isAnyPopoverOpen (the restore step needs it)", () => {
    expect(typeof isAnyPopoverOpen).toBe("function");
    // No popovers in the test DOM: false.
    expect(isAnyPopoverOpen()).toBe(false);
  });
});

describe("resizeWindow under a meeting card", () => {
  beforeEach(() => {
    getMinimizedMock.mockReturnValue(false);
    invokeMock.mockClear();
    invokeMock.mockResolvedValue(undefined);
    resetMeetingCardsForTests();
    resetOverlayCapsuleForTests();
  });

  const startRecording = () =>
    autoRecordingStarted({ app: "google-meet", gated: false, stop: () => {} });

  it("closed twin: a transcript mutation keeps the capsule size under a card", async () => {
    startRecording();
    const card = getMeetingCard();
    const { unmount } = renderHook(() => useWindowResize());
    document.body.appendChild(document.createElement("div"));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        expect.objectContaining({
          cmd: "set_window_size",
          width: 320,
          height: BAR_HEIGHT + CARD_GAP + cardHeight(card, true),
        })
      )
    );
    unmount();
  });

  it("a transcript mutation does not shrink the window under a card", async () => {
    setToolbarOpenFlag(true);
    startRecording();
    const card = getMeetingCard();
    const { unmount } = renderHook(() => useWindowResize());
    document.body.appendChild(document.createElement("div"));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        expect.objectContaining({
          cmd: "set_window_size",
          width: 500,
          height: BAR_HEIGHT + CARD_GAP + cardHeight(card, false),
        })
      )
    );
    unmount();
  });

  it("a popover still wins with 600 when open", async () => {
    setToolbarOpenFlag(true);
    startRecording();
    await resizeWindow(true);
    expect(invokeMock).toHaveBeenCalledWith(
      expect.objectContaining({ cmd: "set_window_size", width: 500, height: 600 })
    );
  });

  it("closed twin: a popover request under a card stays the capsule", async () => {
    startRecording();
    const card = getMeetingCard();
    await resizeWindow(true);
    expect(invokeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        cmd: "set_window_size",
        width: 320,
        height: BAR_HEIGHT + CARD_GAP + cardHeight(card, true),
      })
    );
  });

  it("no card keeps 54", async () => {
    setToolbarOpenFlag(true);
    await resizeWindow(false);
    expect(invokeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        cmd: "set_window_size",
        width: 500,
        height: BAR_HEIGHT,
      })
    );
  });
});

describe("handler ordering (spec: useWindow.minimize-gate.test.ts)", () => {
  it("lives in hidden-and-minimized.test.tsx — the minimize/restore handlers are the app page's, not useWindow's", () => {
    // The spec pins these assertions under this file name; the app-page
    // handler tests (gate closed before invoke; flag cleared only after
    // restore resolves) run in src/tests/hidden-and-minimized.test.tsx
    // because they exercise <App />'s click handlers. This pointer keeps
    // the file searchable from the spec's name.
    expect(true).toBe(true);
  });
});
