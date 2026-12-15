import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarSnapshot } from "@/lib/calendar/calendar-snapshot";
import type { SummaryDigest } from "@/lib/database/summary-digest.action";
import type { ConversationListItem } from "@/types/completion";

const listCalendarSnapshots = vi.hoisted(() => vi.fn());
vi.mock("@/lib/database/calendar-snapshot.action", () => ({ listCalendarSnapshots }));

const listSummaryDigests = vi.hoisted(() => vi.fn());
vi.mock("@/lib/database/summary-digest.action", () => ({ listSummaryDigests }));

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

import { useMeetingSources } from "@/hooks/useMeetingSources";

type Reload = ConversationListItem[] | null;
type Snapshots = Map<string, CalendarSnapshot> | null;
type Digests = Map<string, SummaryDigest> | null;

/** Pending calls, oldest first; each test resolves them by index. */
const pending = {
  reload: [] as Array<{ resolve: (v: Reload) => void; reject: (e: unknown) => void }>,
  snapshots: [] as Array<(v: Snapshots) => void>,
  digests: [] as Array<(v: Digests) => void>,
};
const reloadConversations = vi.fn(
  () => new Promise<Reload>((resolve, reject) => pending.reload.push({ resolve, reject }))
);

const snapshot = (label: string): CalendarSnapshot => ({
  key: label,
  subject: label,
  startMs: 0,
  endMs: 1,
  ownAddress: null,
  participants: [],
});
const digest = (label: string): SummaryDigest => ({
  summary: label,
  title: null,
  participants: [],
  actionItems: [],
  meetingStartedAt: null,
  meetingEndedAt: null,
});
const snapshots = (label: string) => new Map([["c1", snapshot(label)]]);
const digests = (label: string) => new Map([["c1", digest(label)]]);

/** What the hook holds, by fixture label; undefined for an empty map. */
const labels = (r: ReturnType<typeof useMeetingSources>) => ({
  snapshot: r.snapshots.get("c1")?.key,
  digest: r.digests.get("c1")?.summary,
});

/** Run `fn` (usually a resolver), then let every settled promise commit. */
async function settle(fn?: () => void) {
  await act(async () => {
    fn?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function fireFocus(payload: boolean) {
  await settle(() => {
    for (const handler of [...focus]) handler({ payload });
  });
}

/** Mount and let the first refresh commit `label` in both maps. */
async function mounted(label: string) {
  const h = renderHook(() => useMeetingSources(reloadConversations));
  await settle(() => pending.reload[0].resolve([]));
  await settle(() => {
    pending.snapshots[0](snapshots(label));
    pending.digests[0](digests(label));
  });
  expect(labels(h.result.current)).toEqual({ snapshot: label, digest: label });
  return h;
}

beforeEach(() => {
  focus.clear();
  pending.reload.length = 0;
  pending.snapshots.length = 0;
  pending.digests.length = 0;
  reloadConversations.mockClear();
  listCalendarSnapshots.mockReset();
  listCalendarSnapshots.mockImplementation(() => new Promise((r) => pending.snapshots.push(r)));
  listSummaryDigests.mockReset();
  listSummaryDigests.mockImplementation(() => new Promise((r) => pending.digests.push(r)));
});

describe("useMeetingSources", () => {
  it("useMeetingSources reloads conversations then maps on mount", async () => {
    const h = renderHook(() => useMeetingSources(reloadConversations));
    await settle();
    expect(reloadConversations).toHaveBeenCalledTimes(1);
    expect(listCalendarSnapshots).not.toHaveBeenCalled();
    expect(listSummaryDigests).not.toHaveBeenCalled();
    await settle(() => pending.reload[0].resolve([]));
    expect(listCalendarSnapshots).toHaveBeenCalledTimes(1);
    expect(listSummaryDigests).toHaveBeenCalledTimes(1);
    await settle(() => {
      pending.snapshots[0](snapshots("mount"));
      pending.digests[0](digests("mount"));
    });
    expect(labels(h.result.current)).toEqual({ snapshot: "mount", digest: "mount" });
    h.unmount();

    // A mount reload that resolves null commits no maps.
    pending.reload.length = 0;
    const failed = renderHook(() => useMeetingSources(reloadConversations));
    await settle(() => pending.reload[0].resolve(null));
    expect(listCalendarSnapshots).toHaveBeenCalledTimes(1);
    expect(labels(failed.result.current)).toEqual({ snapshot: undefined, digest: undefined });
  });

  it("a focus during the mount read wins", async () => {
    const h = renderHook(() => useMeetingSources(reloadConversations));
    await settle(() => pending.reload[0].resolve([]));
    expect(pending.snapshots).toHaveLength(1); // the mount reads are in flight
    await fireFocus(true);
    await settle(() => pending.reload[1].resolve([]));
    await settle(() => {
      pending.snapshots[1](snapshots("focus"));
      pending.digests[1](digests("focus"));
    });
    expect(labels(h.result.current)).toEqual({ snapshot: "focus", digest: "focus" });
    await settle(() => {
      pending.snapshots[0](snapshots("mount"));
      pending.digests[0](digests("mount"));
    });
    expect(labels(h.result.current)).toEqual({ snapshot: "focus", digest: "focus" });
  });

  it("useMeetingSources commits maps only after the conversation reload settles", async () => {
    // Mount.
    const h = renderHook(() => useMeetingSources(reloadConversations));
    await settle();
    expect(listCalendarSnapshots).not.toHaveBeenCalled();
    expect(labels(h.result.current)).toEqual({ snapshot: undefined, digest: undefined });
    await settle(() => pending.reload[0].resolve([]));
    await settle(() => {
      pending.snapshots[0](snapshots("mount"));
      pending.digests[0](digests("mount"));
    });
    expect(labels(h.result.current)).toEqual({ snapshot: "mount", digest: "mount" });

    // Focus. A blur does nothing.
    await fireFocus(false);
    expect(reloadConversations).toHaveBeenCalledTimes(1);
    await fireFocus(true);
    expect(reloadConversations).toHaveBeenCalledTimes(2);
    expect(listCalendarSnapshots).toHaveBeenCalledTimes(1);
    expect(listSummaryDigests).toHaveBeenCalledTimes(1);
    await settle(() => pending.reload[1].resolve([]));
    expect(listCalendarSnapshots).toHaveBeenCalledTimes(2);
    expect(listSummaryDigests).toHaveBeenCalledTimes(2);
    await settle(() => {
      pending.snapshots[1](snapshots("focus"));
      pending.digests[1](digests("focus"));
    });
    expect(labels(h.result.current)).toEqual({ snapshot: "focus", digest: "focus" });
  });

  it("a stale refresh is discarded", async () => {
    const h = await mounted("mount");
    await fireFocus(true);
    await settle(() => pending.reload[1].resolve([]));
    await fireFocus(true);
    await settle(() => pending.reload[2].resolve([]));
    expect(pending.snapshots).toHaveLength(3); // both focus reads are in flight
    await settle(() => {
      pending.snapshots[2](snapshots("second"));
      pending.digests[2](digests("second"));
    });
    expect(labels(h.result.current)).toEqual({ snapshot: "second", digest: "second" });
    // The first focus resolves last.
    await settle(() => {
      pending.snapshots[1](snapshots("first"));
      pending.digests[1](digests("first"));
    });
    expect(labels(h.result.current)).toEqual({ snapshot: "second", digest: "second" });
  });

  it("a failed conversation reload does not commit new maps", async () => {
    const h = await mounted("mount");
    await fireFocus(true);
    await settle(() => pending.reload[1].resolve(null));
    expect(listCalendarSnapshots).toHaveBeenCalledTimes(1);
    expect(listSummaryDigests).toHaveBeenCalledTimes(1);
    expect(labels(h.result.current)).toEqual({ snapshot: "mount", digest: "mount" });

    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await fireFocus(true);
    await settle(() => pending.reload[2].reject(new Error("db locked")));
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
    expect(listCalendarSnapshots).toHaveBeenCalledTimes(1);
    expect(listSummaryDigests).toHaveBeenCalledTimes(1);
    expect(labels(h.result.current)).toEqual({ snapshot: "mount", digest: "mount" });
  });

  it("a failed map read keeps that map's previous value and the other still updates", async () => {
    const h = await mounted("mount");
    await fireFocus(true);
    await settle(() => pending.reload[1].resolve([]));
    await settle(() => {
      pending.snapshots[1](null);
      pending.digests[1](digests("focus"));
    });
    expect(labels(h.result.current)).toEqual({ snapshot: "mount", digest: "focus" });
  });

  it("a failed first map read gives an empty map", async () => {
    const h = renderHook(() => useMeetingSources(reloadConversations));
    await settle(() => pending.reload[0].resolve([]));
    await settle(() => {
      pending.snapshots[0](null);
      pending.digests[0](digests("mount"));
    });
    expect(h.result.current.snapshots.size).toBe(0);
    expect(labels(h.result.current)).toEqual({ snapshot: undefined, digest: "mount" });
  });

  it("unmount mid-flight commits nothing", async () => {
    // During the conversation reload: the map reads never start.
    const early = renderHook(() => useMeetingSources(reloadConversations));
    await settle();
    early.unmount();
    expect(focus.size).toBe(0);
    await settle(() => pending.reload[0].resolve([]));
    expect(listCalendarSnapshots).not.toHaveBeenCalled();
    expect(listSummaryDigests).not.toHaveBeenCalled();

    // During the map reads: a late commit would be a render after unmount.
    let renders = 0;
    const late = renderHook(() => {
      renders++;
      return useMeetingSources(reloadConversations);
    });
    await settle(() => pending.reload[1].resolve([]));
    const before = renders;
    late.unmount();
    await settle(() => {
      pending.snapshots[0](snapshots("late"));
      pending.digests[0](digests("late"));
    });
    expect(renders).toBe(before);
    expect(labels(late.result.current)).toEqual({ snapshot: undefined, digest: undefined });
  });
});
