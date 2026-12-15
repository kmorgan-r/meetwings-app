import { StrictMode } from "react";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchGoogleMeetingsBetween = vi.hoisted(() => vi.fn());
vi.mock("@/lib/calendar/fetch-google-meetings", () => ({ fetchGoogleMeetingsBetween }));

const fetchMeetingsBetween = vi.hoisted(() => vi.fn());
vi.mock("@/lib/calendar/fetch-current-meetings", () => ({ fetchMeetingsBetween }));

/**
 * One registry for the two Tauri listen surfaces. A handler is live from the
 * moment it is registered (as Tauri's is); the returned unlisten resolves only
 * once `gate` does, so a test can hold it past an unmount.
 */
const tauri = vi.hoisted(() => {
  const handlers = new Map<string, Set<(e: { payload: unknown }) => void>>();
  const state = { gate: Promise.resolve() as Promise<void> };
  const register = (name: string, handler: (e: { payload: unknown }) => void) => {
    const set = handlers.get(name) ?? new Set();
    set.add(handler);
    handlers.set(name, set);
    return state.gate.then(() => () => {
      set.delete(handler);
    });
  };
  return { handlers, state, register };
});
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, handler: (e: { payload: unknown }) => void) => tauri.register(name, handler),
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    onFocusChanged: (handler: (e: { payload: unknown }) => void) => tauri.register("focus", handler),
  }),
}));

import {
  MAX_RANGE_ENTRIES,
  resetCalendarRangeCache,
  useCalendarRange,
  type CalendarRanges,
} from "@/hooks/useCalendarRange";
import { GOOGLE_CONNECTION_CHANGED_EVENT } from "@/lib/storage/google-config.storage";
import type { CalendarEvent } from "@/types";

const GRAPH_EVENT = "graph-connection-changed";

type Resolver = (value: unknown) => void;
const fetches = { google: fetchGoogleMeetingsBetween, outlook: fetchMeetingsBetween };
const reads: Record<"google" | "outlook", Resolver[]> = { google: [], outlook: [] };

function ev(id: string): CalendarEvent {
  return {
    id,
    subject: `Meeting ${id}`,
    startMs: 0,
    endMs: 1,
    isCancelled: false,
    isAllDay: false,
    ownResponse: "accepted",
    hasMeetLink: false,
    participants: [],
  };
}

const ok = (id: string) => ({
  kind: "ok" as const,
  events: [ev(id)],
  ownAddress: "me@example.org",
});
const googleError = (code: string) => ({ kind: "error" as const, code, config: "complete" });
const graphError = (code: string) => ({ kind: "error" as const, code });
const LOADING = { kind: "loading" };

const A = { startMs: 1_000, endMs: 2_000 };
const B = { startMs: 3_000, endMs: 4_000 };

type Props = { startMs: number; endMs: number; keepPrevious?: boolean };

function setup(initialProps: Props, wrapper?: typeof StrictMode) {
  const seen: CalendarRanges[] = [];
  const hook = renderHook(
    (p: Props) => {
      const value = useCalendarRange(p.startMs, p.endMs, { keepPrevious: p.keepPrevious });
      seen.push(value);
      return value;
    },
    { initialProps, wrapper }
  );
  return { ...hook, seen };
}

/** Run `fn` (usually a resolver), then let every settled read commit. */
async function settle(fn?: () => void) {
  await act(async () => {
    fn?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function fire(name: string, payload?: unknown) {
  await act(async () => {
    for (const handler of [...(tauri.handlers.get(name) ?? [])]) handler({ payload });
  });
}

const live = (name: string) => tauri.handlers.get(name)?.size ?? 0;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  resetCalendarRangeCache();
  tauri.handlers.clear();
  tauri.state.gate = Promise.resolve();
  reads.google.length = 0;
  reads.outlook.length = 0;
  for (const name of ["google", "outlook"] as const) {
    fetches[name].mockReset();
    fetches[name].mockImplementation(() => new Promise((resolve) => reads[name].push(resolve)));
  }
});

describe("useCalendarRange", () => {
  it("out-of-order range changes: slow week A, fast week B, B wins", async () => {
    const h = setup(A);
    h.rerender(B);
    await settle(() => {
      reads.google[1](ok("b"));
      reads.outlook[1](ok("b"));
    });
    expect(h.result.current.google).toEqual(ok("b"));
    expect(h.result.current.outlook).toEqual(ok("b"));

    await settle(() => {
      reads.google[0](ok("a"));
      reads.outlook[0](ok("a"));
    });
    expect(h.result.current.google).toEqual(ok("b"));
    expect(h.result.current.outlook).toEqual(ok("b"));

    // A's late result landed under A's key, and only there.
    h.rerender(A);
    expect(h.result.current.google).toEqual(ok("a"));
    expect(h.result.current.outlook).toEqual(ok("a"));
    h.rerender(B);
    expect(h.result.current.google).toEqual(ok("b"));
  });

  it("never returns the previous week's events after a range change", async () => {
    const h = setup(A);
    await settle(() => {
      reads.google[0](ok("a"));
      reads.outlook[0](ok("a"));
    });
    const first = h.seen.length;
    h.rerender(B);
    expect(h.seen[first].google).toEqual(LOADING);
    expect(h.seen[first].outlook).toEqual(LOADING);
    expect(h.result.current.google).toEqual(LOADING);
  });

  it("going back to a seen week is a cache hit", async () => {
    const h = setup(A);
    await settle(() => {
      reads.google[0](ok("a"));
      reads.outlook[0](ok("a"));
    });
    h.rerender(B);
    await settle(() => {
      reads.google[1](ok("b"));
      reads.outlook[1](ok("b"));
    });
    const first = h.seen.length;
    h.rerender(A);
    expect(h.seen[first].google).toEqual(ok("a"));
    expect(h.seen[first].outlook).toEqual(ok("a"));
    expect(fetchGoogleMeetingsBetween).toHaveBeenCalledTimes(3);
    expect(fetchGoogleMeetingsBetween).toHaveBeenLastCalledWith(A.startMs, A.endMs);
    expect(fetchMeetingsBetween).toHaveBeenCalledTimes(3);
    expect(fetchMeetingsBetween).toHaveBeenLastCalledWith(A.startMs, A.endMs);
  });

  it("dedupes concurrent reads for one provider and range", async () => {
    const one = setup(A);
    const two = setup(A);
    expect(fetchGoogleMeetingsBetween).toHaveBeenCalledTimes(1);
    expect(fetchMeetingsBetween).toHaveBeenCalledTimes(1);
    await settle(() => {
      reads.google[0](ok("a"));
      reads.outlook[0](ok("a"));
    });
    expect(one.result.current.google).toEqual(ok("a"));
    expect(two.result.current.google).toEqual(ok("a"));
  });

  it("refreshes on focus", async () => {
    setup(A);
    await settle(() => {
      reads.google[0](ok("a"));
      reads.outlook[0](ok("a"));
    });
    await fire("focus", false); // blur
    expect(fetchGoogleMeetingsBetween).toHaveBeenCalledTimes(1);
    await fire("focus", true);
    expect(fetchGoogleMeetingsBetween).toHaveBeenCalledTimes(2);
    expect(fetchMeetingsBetween).toHaveBeenCalledTimes(2);
  });

  it("a focus after a range change refreshes the new range", async () => {
    const h = setup(A);
    await settle(() => {
      reads.google[0](ok("a"));
      reads.outlook[0](ok("a"));
    });
    h.rerender(B);
    await settle(() => {
      reads.google[1](ok("b"));
      reads.outlook[1](ok("b"));
    });
    await fire("focus", true);
    expect(fetchGoogleMeetingsBetween).toHaveBeenCalledTimes(3);
    expect(fetchGoogleMeetingsBetween).toHaveBeenLastCalledWith(B.startMs, B.endMs);
    expect(fetchMeetingsBetween).toHaveBeenCalledTimes(3);
    expect(fetchMeetingsBetween).toHaveBeenLastCalledWith(B.startMs, B.endMs);
  });

  it.each([
    { name: "google", other: "outlook", event: GOOGLE_CONNECTION_CHANGED_EVENT },
    { name: "outlook", other: "google", event: GRAPH_EVENT },
  ] as const)(
    "a connection change is not swallowed by an in-flight read ($name)",
    async ({ name, other, event }) => {
      const h = setup(A);
      await settle(() => reads[other][0](ok("other")));
      const otherEntry = h.result.current[other];

      await fire(event);
      expect(fetches[name]).toHaveBeenCalledTimes(2);
      expect(fetches[other]).toHaveBeenCalledTimes(1);

      await settle(() => reads[name][0](ok("stale")));
      expect(h.result.current[name]).toEqual(LOADING);

      await settle(() => reads[name][1](ok("fresh")));
      expect(h.result.current[name]).toEqual(ok("fresh"));
      expect(h.result.current[other]).toBe(otherEntry);
    }
  );

  it("a stale settle after a connection change keeps the new read deduped", async () => {
    setup(A);
    await fire(GOOGLE_CONNECTION_CHANGED_EVENT);
    expect(fetchGoogleMeetingsBetween).toHaveBeenCalledTimes(2);
    await settle(() => reads.google[0](ok("stale")));
    await fire("focus", true);
    expect(fetchGoogleMeetingsBetween).toHaveBeenCalledTimes(2);
  });

  it("one connection change with two hooks mounted bumps once and re-reads each range", async () => {
    const hA = setup(A);
    const hB = setup(B);
    await settle(() => {
      reads.google[0](ok("a"));
      reads.google[1](ok("b"));
    });
    await fire(GOOGLE_CONNECTION_CHANGED_EVENT);
    expect(fetchGoogleMeetingsBetween).toHaveBeenCalledTimes(4);
    expect(fetchGoogleMeetingsBetween.mock.calls[2]).toEqual([A.startMs, A.endMs]);
    expect(fetchGoogleMeetingsBetween.mock.calls[3]).toEqual([B.startMs, B.endMs]);
    await settle(() => {
      reads.google[2](ok("a2"));
      reads.google[3](ok("b2"));
    });
    expect(hA.result.current.google).toEqual(ok("a2"));
    expect(hB.result.current.google).toEqual(ok("b2"));
  });

  it("unmount unlistens the focus listener; the connection listeners live until reset", async () => {
    const h = setup(A);
    await settle();
    expect([live("focus"), live(GOOGLE_CONNECTION_CHANGED_EVENT), live(GRAPH_EVENT)]).toEqual([1, 1, 1]);
    h.unmount();
    expect([live("focus"), live(GOOGLE_CONNECTION_CHANGED_EVENT), live(GRAPH_EVENT)]).toEqual([0, 1, 1]);
    resetCalendarRangeCache();
    expect([live("focus"), live(GOOGLE_CONNECTION_CHANGED_EVENT), live(GRAPH_EVENT)]).toEqual([0, 0, 0]);
  });

  it("a focus listen that resolves after unmount is unlistened at once", async () => {
    const gate = deferred();
    tauri.state.gate = gate.promise;
    const h = setup(A);
    h.unmount();
    await settle(() => gate.resolve());
    expect(live("focus")).toBe(0);
  });

  it("a reset unlistens connection listeners whose listen resolves later", async () => {
    const gate = deferred();
    tauri.state.gate = gate.promise;
    setup(A).unmount();
    resetCalendarRangeCache();
    setup(A); // re-subscribes before the reset listeners' listen() resolves
    expect(fetchGoogleMeetingsBetween).toHaveBeenCalledTimes(2);

    // Both generations of handlers are registered; only the live one may act.
    await fire(GOOGLE_CONNECTION_CHANGED_EVENT);
    expect(fetchGoogleMeetingsBetween).toHaveBeenCalledTimes(3);

    await settle(() => gate.resolve());
    expect([live("focus"), live(GOOGLE_CONNECTION_CHANGED_EVENT), live(GRAPH_EVENT)]).toEqual([1, 1, 1]);
  });

  it.each([
    { name: "google", other: "outlook", event: GOOGLE_CONNECTION_CHANGED_EVENT },
    { name: "outlook", other: "google", event: GRAPH_EVENT },
  ] as const)(
    "a connection change while unmounted drops that provider's cache ($name)",
    async ({ name, other, event }) => {
      setup({ ...A, keepPrevious: true }).unmount();
      await settle(() => {
        reads.google[0](ok("a"));
        reads.outlook[0](ok("a"));
      });
      await fire(event);
      // No hook is mounted, so the event makes no calendar call.
      expect(fetches[name]).toHaveBeenCalledTimes(1);

      const plain = setup(A);
      const kept = setup({ ...A, keepPrevious: true });
      for (const h of [plain, kept]) {
        expect(h.seen[0][name]).toEqual(LOADING);
        expect(h.seen[0][other]).toEqual(ok("a"));
      }
    }
  );

  it("mount, unmount, mount before listen resolves leaves exactly one live listener per event", async () => {
    const gate = deferred();
    tauri.state.gate = gate.promise;
    setup(A, StrictMode);
    expect(fetchGoogleMeetingsBetween).toHaveBeenCalledTimes(1);
    // The connection listeners subscribe once, however often the hook mounts.
    expect([live(GOOGLE_CONNECTION_CHANGED_EVENT), live(GRAPH_EVENT)]).toEqual([1, 1]);

    await fire(GOOGLE_CONNECTION_CHANGED_EVENT);
    expect(fetchGoogleMeetingsBetween).toHaveBeenCalledTimes(2);

    await settle(() => gate.resolve());
    expect([live("focus"), live(GOOGLE_CONNECTION_CHANGED_EVENT), live(GRAPH_EVENT)]).toEqual([1, 1, 1]);
    await fire(GOOGLE_CONNECTION_CHANGED_EVENT);
    expect(fetchGoogleMeetingsBetween).toHaveBeenCalledTimes(3);
  });

  it("no fetch after unmount", async () => {
    const h = setup(A);
    await settle(() => {
      reads.google[0](ok("a"));
      reads.outlook[0](ok("a"));
    });
    // Held past the unmount, so a handler that outlives its subscription shows.
    const captured = ["focus", GOOGLE_CONNECTION_CHANGED_EVENT, GRAPH_EVENT].map(
      (name) => [...(tauri.handlers.get(name) ?? [])]
    );
    h.unmount();
    await act(async () => {
      for (const handlers of captured) for (const handler of handlers) handler({ payload: true });
    });
    expect(fetchGoogleMeetingsBetween).toHaveBeenCalledTimes(1);
    expect(fetchMeetingsBetween).toHaveBeenCalledTimes(1);
  });

  it("keepPrevious keeps the previous range's events until the new range settles", async () => {
    const h = setup({ ...A, keepPrevious: true });
    await settle(() => {
      reads.google[0](ok("a"));
      reads.outlook[0](ok("a"));
    });
    h.rerender({ ...B, keepPrevious: true });
    expect(h.result.current.google).toEqual(ok("a"));
    expect(h.result.current.outlook).toEqual(ok("a"));
    await settle(() => {
      reads.google[1](ok("b"));
      reads.outlook[1](ok("b"));
    });
    expect(h.result.current.google).toEqual(ok("b"));
    expect(h.result.current.outlook).toEqual(ok("b"));
  });

  it("keepPrevious keeps the earlier events when the new range fails", async () => {
    const h = setup({ ...A, keepPrevious: true });
    await settle(() => {
      reads.google[0](ok("a"));
      reads.outlook[0](ok("a"));
    });
    h.rerender({ ...B, keepPrevious: true });
    await settle(() => {
      reads.google[1](googleError("GOOGLE_NETWORK"));
      reads.outlook[1](graphError("GRAPH_NETWORK"));
    });
    const { kind: _kind, ...aEvents } = ok("a");
    expect(h.result.current.google).toEqual({ kind: "error", code: "GOOGLE_NETWORK", last: aEvents });
    expect(h.result.current.outlook).toEqual({ kind: "error", code: "GRAPH_NETWORK", last: aEvents });
  });

  it("keepPrevious drops the held events on a connection change", async () => {
    const h = setup({ ...A, keepPrevious: true });
    await settle(() => {
      reads.google[0](ok("a"));
      reads.outlook[0](ok("a"));
    });
    const outlookBefore = h.result.current.outlook;
    await fire(GOOGLE_CONNECTION_CHANGED_EVENT);
    expect(h.result.current.google).toEqual(LOADING);
    await settle(() => reads.google[1](googleError("GOOGLE_AUTH_EXPIRED")));
    expect(h.result.current.google).toEqual({ kind: "error", code: "GOOGLE_AUTH_EXPIRED", last: null });
    expect(h.result.current.outlook).toBe(outlookBefore);
  });

  it("one provider failing while the other succeeds", async () => {
    const h = setup(A);
    await settle(() => {
      reads.google[0](googleError("GOOGLE_THROTTLED"));
      reads.outlook[0](ok("a"));
    });
    expect(h.result.current.google).toEqual({ kind: "error", code: "GOOGLE_THROTTLED", last: null });
    expect(h.result.current.outlook).toEqual(ok("a"));
  });

  it("a calendar that is set up but not connected reads as absent, not as an error", async () => {
    const h = setup(A);
    await settle(() => {
      reads.google[0](googleError("GOOGLE_NOT_CONNECTED"));
      reads.outlook[0](graphError("GRAPH_NOT_CONNECTED"));
    });
    expect(h.result.current.google).toEqual({ kind: "absent" });
    expect(h.result.current.outlook).toEqual({ kind: "absent" });
  });

  it("a failed refresh keeps the last good events", async () => {
    const h = setup(A);
    await settle(() => {
      reads.google[0](ok("a"));
      reads.outlook[0](ok("a"));
    });
    await fire("focus", true);
    await settle(() => {
      reads.google[1](googleError("GOOGLE_NETWORK"));
      reads.outlook[1](graphError("GRAPH_THROTTLED"));
    });
    const { kind: _kind, ...aEvents } = ok("a");
    expect(h.result.current.google).toEqual({ kind: "error", code: "GOOGLE_NETWORK", last: aEvents });
    expect(h.result.current.outlook).toEqual({ kind: "error", code: "GRAPH_THROTTLED", last: aEvents });
  });

  it("cache keeps at most 20 ranges per provider", async () => {
    expect(MAX_RANGE_ENTRIES).toBe(20);
    const range = (i: number) => ({ startMs: i * 10, endMs: i * 10 + 5 });
    const h = setup(range(0));
    await settle(() => {
      reads.google[0](ok("r0"));
      reads.outlook[0](ok("r0"));
    });
    for (let i = 1; i <= MAX_RANGE_ENTRIES; i++) {
      h.rerender(range(i));
      await settle(() => {
        reads.google[i](ok(`r${i}`));
        reads.outlook[i](ok(`r${i}`));
      });
    }
    // 21 ranges written: the second is now the oldest still cached.
    h.rerender(range(1));
    expect(h.result.current.google).toEqual(ok("r1"));
    expect(h.result.current.outlook).toEqual(ok("r1"));
    h.rerender(range(0));
    expect(h.result.current.google).toEqual(LOADING);
    expect(h.result.current.outlook).toEqual(LOADING);
  });

  it("a re-written range becomes the newest, so it outlives older ones", async () => {
    const range = (i: number) => ({ startMs: i * 10, endMs: i * 10 + 5 });
    const h = setup(range(0));
    await settle(() => reads.google[0](ok("r0")));
    for (let i = 1; i < MAX_RANGE_ENTRIES; i++) {
      h.rerender(range(i));
      await settle(() => reads.google[i](ok(`r${i}`)));
    }
    h.rerender(range(0)); // refresh re-writes range 0
    await settle(() => reads.google[MAX_RANGE_ENTRIES](ok("r0")));
    h.rerender(range(MAX_RANGE_ENTRIES));
    await settle(() => reads.google[MAX_RANGE_ENTRIES + 1](ok("new")));

    h.rerender(range(0));
    expect(h.result.current.google).toEqual(ok("r0"));
    h.rerender(range(1));
    expect(h.result.current.google).toEqual(LOADING);
  });

  it("returns the same reference when nothing changed", async () => {
    const h = setup(A);
    await settle(() => {
      reads.google[0](ok("a"));
      reads.outlook[0](ok("a"));
    });
    const prev = h.result.current;
    h.rerender(A);
    expect(Object.is(prev, h.result.current)).toBe(true);

    // keepPrevious: the held value and the error carrying held events are stable too.
    const k = setup({ ...A, keepPrevious: true });
    k.rerender({ ...B, keepPrevious: true });
    const held = k.result.current;
    k.rerender({ ...B, keepPrevious: true });
    expect(Object.is(held, k.result.current)).toBe(true);
    await settle(() => {
      reads.google[2](googleError("GOOGLE_NETWORK"));
      reads.outlook[2](graphError("GRAPH_NETWORK"));
    });
    const failed = k.result.current;
    expect(failed.google).toMatchObject({ kind: "error", last: { events: [ev("a")] } });
    k.rerender({ ...B, keepPrevious: true });
    expect(Object.is(failed, k.result.current)).toBe(true);
  });
});
