import { useState } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Focus handlers are live from registration, as Tauri's are. */
const focus = vi.hoisted(() => new Set<(e: { payload: boolean }) => void>());
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    onFocusChanged: (handler: (e: { payload: boolean }) => void) => {
      focus.add(handler);
      return Promise.resolve(() => {
        focus.delete(handler);
      });
    },
  }),
}));

import { useBoundaryClock } from "@/hooks/useBoundaryClock";
import { useNow } from "@/hooks/useNow";
import { addLocalDays, startOfLocalDay } from "@/lib/meetings/ranges";

/** Local wall-clock time on December 2026, read under the TZ set below. */
const at = (d: number, h: number, mi = 0) => new Date(2026, 11, d, h, mi).getTime();

function fireFocus(payload: boolean) {
  act(() => {
    for (const handler of [...focus]) handler({ payload });
  });
}

let originalTZ: string | undefined;
beforeAll(() => {
  originalTZ = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
});
afterAll(() => {
  // Assigning undefined would write the string "undefined".
  if (originalTZ === undefined) delete process.env.TZ;
  else process.env.TZ = originalTZ;
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(at(15, 23, 50));
  focus.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useNow", () => {
  it("useNow ticks every interval", () => {
    const start = Date.now();
    const { result } = renderHook(() => useNow(60_000));
    expect(result.current).toBe(start);
    act(() => {
      vi.advanceTimersByTime(59_999);
    });
    expect(result.current).toBe(start);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(start + 60_000);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current).toBe(start + 120_000);
  });
});

describe("useBoundaryClock", () => {
  it("useBoundaryClock fires once at the boundary and not before", () => {
    const onFire = vi.fn();
    const boundary = Date.now() + 5 * 60_000;
    renderHook(() => useBoundaryClock(boundary, onFire));
    act(() => {
      vi.advanceTimersByTime(boundary - 1 - Date.now());
    });
    expect(onFire).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onFire).toHaveBeenCalledTimes(1);
    expect(onFire).toHaveBeenCalledWith(boundary);
  });

  it("useBoundaryClock crosses midnight", () => {
    // The page's shape: it owns now and derives the next boundary from it.
    const fired: number[] = [];
    const { result } = renderHook(() => {
      const [now, setNow] = useState(() => Date.now());
      useBoundaryClock(addLocalDays(startOfLocalDay(now), 1), (t) => {
        fired.push(t);
        setNow(t);
      });
      return now;
    });
    act(() => {
      vi.advanceTimersByTime(at(16, 0) - Date.now());
    });
    expect(result.current).toBe(at(16, 0));
    act(() => {
      vi.advanceTimersByTime(at(17, 0) - Date.now());
    });
    expect(result.current).toBe(at(17, 0));
    expect(fired).toEqual([at(16, 0), at(17, 0)]);
  });

  it("useBoundaryClock resets on focus", async () => {
    const onFire = vi.fn();
    renderHook(() => useBoundaryClock(at(16, 0), onFire));
    await act(async () => {});
    vi.setSystemTime(at(16, 3)); // a sleep: wall time moved, the timer did not run
    fireFocus(false); // blur
    expect(onFire).not.toHaveBeenCalled();
    fireFocus(true);
    expect(onFire).toHaveBeenCalledTimes(1);
    expect(onFire).toHaveBeenCalledWith(at(16, 3));
  });

  it("useBoundaryClock re-arms when the boundary moves earlier", () => {
    const onFire = vi.fn();
    const { rerender } = renderHook((p: { boundary: number }) => useBoundaryClock(p.boundary, onFire), {
      initialProps: { boundary: at(16, 0) },
    });
    const tenMinutes = Date.now() + 10 * 60_000;
    rerender({ boundary: tenMinutes }); // calendar events arrived after mount
    act(() => {
      vi.advanceTimersByTime(10 * 60_000);
    });
    expect(onFire).toHaveBeenCalledTimes(1);
    expect(onFire).toHaveBeenCalledWith(tenMinutes);
    act(() => {
      vi.advanceTimersByTime(at(16, 0) - Date.now());
    });
    expect(onFire).toHaveBeenCalledTimes(1); // the midnight timer was cleared
  });

  it("useBoundaryClock does not re-arm on a re-render with the same boundary", () => {
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const onFire = vi.fn();
    const { rerender } = renderHook((p: { boundary: number }) => useBoundaryClock(p.boundary, onFire), {
      initialProps: { boundary: at(16, 0) },
    });
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
    rerender({ boundary: at(16, 0) });
    rerender({ boundary: at(16, 0) });
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
  });

  it("useBoundaryClock fires a past boundary once after 0 ms and does not loop", () => {
    const onFire = vi.fn();
    const past = Date.now() - 60_000;
    const { rerender } = renderHook((p: { boundary: number }) => useBoundaryClock(p.boundary, onFire), {
      initialProps: { boundary: past },
    });
    expect(onFire).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(onFire).toHaveBeenCalledTimes(1);
    expect(onFire).toHaveBeenCalledWith(Date.now());
    rerender({ boundary: past });
    act(() => {
      vi.advanceTimersByTime(60 * 60_000);
    });
    expect(onFire).toHaveBeenCalledTimes(1);
  });

  it("useBoundaryClock never reports a now before the boundary", () => {
    const onFire = vi.fn();
    const boundary = at(16, 0);
    renderHook(() => useBoundaryClock(boundary, onFire));
    // The timer runs a little early by wall clock.
    vi.spyOn(Date, "now").mockReturnValue(boundary - 1);
    act(() => {
      vi.advanceTimersByTime(10 * 60_000);
    });
    expect(onFire).toHaveBeenCalledTimes(1);
    expect(onFire).toHaveBeenCalledWith(boundary);
  });

  it("useBoundaryClock clears its timer on unmount", async () => {
    const onFire = vi.fn();
    renderHook(() => useBoundaryClock(at(16, 0), onFire)).unmount();
    // Unmounted before onFocusChanged resolved: unlistened once it does.
    await act(async () => {});
    expect(focus.size).toBe(0);

    const h = renderHook(() => useBoundaryClock(at(16, 0), onFire));
    await act(async () => {});
    expect(focus.size).toBe(1);
    h.unmount();
    expect(focus.size).toBe(0);
    act(() => {
      vi.advanceTimersByTime(at(17, 0) - Date.now());
    });
    expect(onFire).not.toHaveBeenCalled();
  });
});
