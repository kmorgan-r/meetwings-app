import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getMinimizedMock = vi.fn<() => boolean>();
vi.mock("@/lib/overlay-minimize.store", () => ({
  getMinimized: () => getMinimizedMock(),
}));

const invokeMock = vi.fn<(args: Record<string, unknown>) => Promise<void>>();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: Record<string, unknown>) =>
    invokeMock({ cmd, ...args }),
}));

const setFocus = vi.fn(() => Promise.resolve());
const onFocusChanged = vi.fn<(cb: unknown) => Promise<() => void>>();
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main", setFocus, onFocusChanged }),
}));

import { renderHook } from "@testing-library/react";
import {
  closeToolbar,
  openToolbar,
  resizeWindow,
  useWindowFocus,
} from "@/hooks/useWindow";
import {
  autoRecordingStarted,
  BAR_HEIGHT,
  CARD_GAP,
  cardHeight,
  getMeetingCard,
  resetMeetingCardsForTests,
} from "@/lib/meeting-cards.store";
import {
  getToolbarOpen,
  resetOverlayCapsuleForTests,
  setToolbarCloseHandler,
  setToolbarOpenFlag,
  subscribeToToolbarOpen,
} from "@/lib/overlay-capsule.store";

const lastInvoke = () => invokeMock.mock.calls.at(-1)![0];
const startRecording = () =>
  autoRecordingStarted({ app: "google-meet", gated: false, stop: () => {} });

describe("capsule-aware resizeWindow", () => {
  beforeEach(() => {
    resetOverlayCapsuleForTests();
    resetMeetingCardsForTests();
    getMinimizedMock.mockReturnValue(false);
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
    setFocus.mockClear();
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("closed, no card: 320x54 even when expanded", async () => {
    await resizeWindow(true);
    expect(lastInvoke()).toMatchObject({ cmd: "set_window_size", width: 320, height: 54 });
  });

  it("closed with a popper in the DOM: still 320x54 both ways", async () => {
    document.body.innerHTML = '<div data-radix-popper-content-wrapper></div>';
    await resizeWindow(false);
    expect(lastInvoke()).toMatchObject({ width: 320, height: 54 });
    await resizeWindow(true);
    expect(lastInvoke()).toMatchObject({ width: 320, height: 54 });
  });

  it("closed with a card: compact card height", async () => {
    startRecording();
    const card = getMeetingCard();
    await resizeWindow(false);
    expect(lastInvoke()).toMatchObject({
      width: 320,
      height: BAR_HEIGHT + CARD_GAP + cardHeight(card, true),
    });
  });

  it("open: 500x600 expanded, 500x54 collapsed", async () => {
    setToolbarOpenFlag(true);
    await resizeWindow(true);
    expect(lastInvoke()).toMatchObject({ width: 500, height: 600 });
    await resizeWindow(false);
    expect(lastInvoke()).toMatchObject({ width: 500, height: 54 });
  });

  it("open with a popper: resizeWindow(false) does not invoke", async () => {
    setToolbarOpenFlag(true);
    document.body.innerHTML = '<div data-radix-popper-content-wrapper></div>';
    await resizeWindow(false);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("open with a card: full card height", async () => {
    setToolbarOpenFlag(true);
    startRecording();
    const card = getMeetingCard();
    await resizeWindow(false);
    expect(lastInvoke()).toMatchObject({
      width: 500,
      height: BAR_HEIGHT + CARD_GAP + cardHeight(card, false),
    });
  });

  it("openToolbar sends 500x54 and focuses once", () => {
    openToolbar();
    expect(getToolbarOpen()).toBe(true);
    expect(lastInvoke()).toMatchObject({ width: 500, height: 54 });
    expect(setFocus).toHaveBeenCalledTimes(1);
  });

  it("open, open, close: ends on a capsule invoke; two real changes notified", () => {
    const listener = vi.fn();
    subscribeToToolbarOpen(listener);
    openToolbar();
    openToolbar();
    closeToolbar();
    expect(lastInvoke()).toMatchObject({ width: 320 });
    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("closeToolbar runs the close handler while the flag is still open", () => {
    let seen: boolean | null = null;
    setToolbarCloseHandler(() => {
      seen = getToolbarOpen();
    });
    openToolbar();
    closeToolbar();
    expect(seen).toBe(true);
    expect(getToolbarOpen()).toBe(false);
  });

  it("openToolbar while minimised does nothing", () => {
    getMinimizedMock.mockReturnValue(true);
    openToolbar();
    expect(getToolbarOpen()).toBe(false);
    expect(invokeMock).not.toHaveBeenCalled();
  });
});

describe("useWindowFocus listener", () => {
  it("releases an unlisten that resolves after unmount", async () => {
    const unlisten = vi.fn();
    let resolve!: (fn: () => void) => void;
    onFocusChanged.mockReturnValue(new Promise((r) => (resolve = r)));
    const { unmount } = renderHook(() => useWindowFocus());
    unmount();
    resolve(unlisten);
    await Promise.resolve();
    await Promise.resolve();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});
