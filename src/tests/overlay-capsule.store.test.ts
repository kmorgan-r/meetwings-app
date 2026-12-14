import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  autoRecordingStarted,
  autoRecordingStopped,
  RECORDING_CARD_MS,
  resetMeetingCardsForTests,
} from "@/lib/meeting-cards.store";
import {
  getClockTick,
  getMicHealth,
  getRecordingStartedAt,
  getToolbarOpen,
  resetOverlayCapsuleForTests,
  runToolbarCloseHandler,
  setManualStartedAt,
  setMicHealth,
  setToolbarCloseHandler,
  setToolbarOpenFlag,
  subscribeToClockTick,
  subscribeToRecordingStart,
  subscribeToToolbarOpen,
} from "@/lib/overlay-capsule.store";

const noop = () => {};
const startAuto = (now: number, app = "Meet") =>
  autoRecordingStarted({ app, gated: false, stop: noop }, now);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  resetMeetingCardsForTests();
  resetOverlayCapsuleForTests();
});
afterEach(() => {
  resetMeetingCardsForTests();
  resetOverlayCapsuleForTests();
  vi.useRealTimers();
});

describe("overlay capsule store", () => {
  it("toolbar flag notifies once per change", () => {
    const l = vi.fn();
    subscribeToToolbarOpen(l);
    setToolbarOpenFlag(true);
    setToolbarOpenFlag(true);
    expect(l).toHaveBeenCalledTimes(1);
    expect(getToolbarOpen()).toBe(true);
  });

  it("mic health keeps its reference when nothing changes", () => {
    const a = getMicHealth();
    setMicHealth({ listening: true });
    const b = getMicHealth();
    expect(b).not.toBe(a);
    setMicHealth({ listening: true });
    expect(Object.is(getMicHealth(), b)).toBe(true);
  });

  it("close handler runs until cleared", () => {
    const h = vi.fn();
    setToolbarCloseHandler(h);
    runToolbarCloseHandler();
    expect(h).toHaveBeenCalledTimes(1);
    setToolbarCloseHandler(null);
    runToolbarCloseHandler();
    expect(h).toHaveBeenCalledTimes(1);
  });

  describe("getRecordingStartedAt", () => {
    it("is null with no start", () => {
      expect(getRecordingStartedAt()).toBeNull();
    });
    it("uses the manual start alone", () => {
      setManualStartedAt(1000);
      expect(getRecordingStartedAt()).toBe(1000);
    });
    it("keeps the manual start when auto-record adopts later", () => {
      setManualStartedAt(1000);
      startAuto(5000);
      expect(getRecordingStartedAt()).toBe(1000);
    });
    it("uses the auto start alone", () => {
      startAuto(5000);
      expect(getRecordingStartedAt()).toBe(5000);
    });
    it("keeps the original auto start across a quiet restart", () => {
      startAuto(1000);
      autoRecordingStopped({ auto: true }, 2000);
      startAuto(3000);
      setManualStartedAt(3500);
      expect(getRecordingStartedAt()).toBe(1000);
    });
  });

  describe("subscribeToRecordingStart", () => {
    it("fires on manual and auto changes, not after unsubscribe", () => {
      const l = vi.fn();
      const off = subscribeToRecordingStart(l);
      setManualStartedAt(5);
      expect(l).toHaveBeenCalledTimes(1);
      startAuto(10);
      expect(l.mock.calls.length).toBeGreaterThan(1);
      off();
      l.mockClear();
      setManualStartedAt(6);
      startAuto(20, "Teams");
      expect(l).not.toHaveBeenCalled();
    });
    it("fires on a quiet restart", () => {
      startAuto(0);
      autoRecordingStopped({ auto: true }, 100);
      const l = vi.fn();
      subscribeToRecordingStart(l);
      startAuto(200);
      expect(l).toHaveBeenCalled();
    });
    it("fires on a stop after the recording card timed out", () => {
      startAuto(0);
      vi.advanceTimersByTime(RECORDING_CARD_MS + 1);
      const l = vi.fn();
      subscribeToRecordingStart(l);
      autoRecordingStopped({}, Date.now());
      expect(l).toHaveBeenCalled();
    });
  });

  it("clock tick shares one interval", () => {
    const off1 = subscribeToClockTick(() => {});
    const off2 = subscribeToClockTick(() => {});
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(getClockTick()).toBe(1);
    off1();
    expect(vi.getTimerCount()).toBe(1);
    off2();
    expect(vi.getTimerCount()).toBe(0);
  });
});
