import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { fetchMeetingsBetween } from "@/lib/calendar/fetch-current-meetings";
import { fetchGoogleMeetingsBetween } from "@/lib/calendar/fetch-google-meetings";
import { GOOGLE_CONNECTION_CHANGED_EVENT } from "@/lib/storage/google-config.storage";
import type { CalendarEvent, GoogleErrorCode, GraphErrorCode } from "@/types";

export type RangeEvents = { events: CalendarEvent[]; ownAddress: string | null };

export type ProviderRange<C extends string> =
  | { kind: "loading" }
  | ({ kind: "ok" } & RangeEvents)
  | { kind: "absent" }
  | { kind: "error"; code: C; last: RangeEvents | null };

export type CalendarRanges = {
  google: ProviderRange<GoogleErrorCode>;
  outlook: ProviderRange<GraphErrorCode>;
};

/** Per provider, so the module-level cache cannot grow for the app's lifetime. */
export const MAX_RANGE_ENTRIES = 20;

export function rangeEvents(r: ProviderRange<string>): RangeEvents | null {
  if (r.kind === "ok") return r;
  if (r.kind === "error") return r.last;
  return null;
}

type FetchResult<C extends string> =
  | ({ kind: "ok" } & RangeEvents)
  | { kind: "absent" }
  | { kind: "error"; code: C };

interface ProviderStore<C extends string> {
  /** Never rejects (both fetch leaves guarantee it). */
  read: (startMs: number, endMs: number) => Promise<FetchResult<C>>;
  /** Insertion order is age order: a write re-inserts, the first key is the oldest. */
  entries: Map<string, ProviderRange<C>>;
  /** Bumped on a connection change; a read started under an older gen is dropped. */
  gen: number;
  /** A fresh token per read, so a stale settle never clears a newer read's slot. */
  inflight: Map<string, object>;
}

type RangeRef = { current: { startMs: number; endMs: number } };

interface RangeSnapshot extends CalendarRanges {
  googleGen: number;
  outlookGen: number;
}

const LOADING = { kind: "loading" } as const;
const ABSENT = { kind: "absent" } as const;
/**
 * Set up but signed out (Disconnect keeps the config; a teammate may never sign
 * in): no calendar, not a failed read. Capture-time reads keep their own handling.
 */
const NOT_CONNECTED = new Set<string>(["GOOGLE_NOT_CONNECTED", "GRAPH_NOT_CONNECTED"]);

const google: ProviderStore<GoogleErrorCode> = {
  read: fetchGoogleMeetingsBetween,
  entries: new Map(),
  gen: 0,
  inflight: new Map(),
};
const outlook: ProviderStore<GraphErrorCode> = {
  read: fetchMeetingsBetween,
  entries: new Map(),
  gen: 0,
  inflight: new Map(),
};

const snapshots = new Map<string, RangeSnapshot>();
const subscribers = new Set<() => void>();
const mounted = new Set<RangeRef>();
type Subscription = { cancelled: boolean; stops: Array<() => void> };
/** Mount-gated: live only while some hook is mounted. */
let focusSub: Subscription | null = null;
/**
 * Lifetime: subscribed on the first mount and kept until a reset, because
 * connections change on /integrations while every hook here is unmounted.
 */
let connectionSub: Subscription | null = null;

const rangeKey = (startMs: number, endMs: number) => `${startMs}-${endMs}`;

function remember<V>(map: Map<string, V>, key: string, value: V) {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_RANGE_ENTRIES) map.delete(map.keys().next().value as string);
}

function subscribe(onChange: () => void) {
  subscribers.add(onChange);
  return () => {
    subscribers.delete(onChange);
  };
}

function notify() {
  for (const onChange of subscribers) onChange();
}

/** The same object until an entry or a gen behind it changes. */
function getSnapshot(key: string): RangeSnapshot {
  const g = google.entries.get(key) ?? LOADING;
  const o = outlook.entries.get(key) ?? LOADING;
  let snap = snapshots.get(key);
  if (
    !snap ||
    snap.google !== g ||
    snap.outlook !== o ||
    snap.googleGen !== google.gen ||
    snap.outlookGen !== outlook.gen
  ) {
    snap = { google: g, outlook: o, googleGen: google.gen, outlookGen: outlook.gen };
  }
  // Re-inserted on every read, so a mounted range's snapshot never ages out.
  remember(snapshots, key, snap);
  return snap;
}

function refresh<C extends string>(store: ProviderStore<C>, startMs: number, endMs: number) {
  const key = rangeKey(startMs, endMs);
  if (store.inflight.has(key)) return;
  const token = {};
  store.inflight.set(key, token);
  const gen = store.gen;
  void store.read(startMs, endMs).then((read) => {
    if (store.inflight.get(key) === token) store.inflight.delete(key);
    const result = read.kind === "error" && NOT_CONNECTED.has(read.code) ? ABSENT : read;
    if (store.gen !== gen) return;
    const prev = store.entries.get(key);
    const kept = prev ? rangeEvents(prev) : null;
    remember(
      store.entries,
      key,
      result.kind === "error"
        ? {
            kind: "error",
            code: result.code,
            last: kept && { events: kept.events, ownAddress: kept.ownAddress },
          }
        : result
    );
    notify();
  });
}

function clearStore<C extends string>(store: ProviderStore<C>) {
  store.gen++;
  store.entries.clear();
  store.inflight.clear();
}

function reconnect<C extends string>(store: ProviderStore<C>) {
  clearStore(store);
  notify();
  for (const range of mounted) refresh(store, range.current.startMs, range.current.endMs);
}

/**
 * Its own cancel flag, never a module one: under StrictMode a second
 * subscription starts before this one's listen() resolves, and only this one
 * may die.
 */
function startSubscription(
  register: (sub: Subscription) => Array<Promise<() => void>>
): Subscription {
  const sub: Subscription = { cancelled: false, stops: [] };
  for (const pending of register(sub)) {
    void pending.then((stop) => {
      if (sub.cancelled) stop();
      else sub.stops.push(stop);
    });
  }
  return sub;
}

function stopSubscription(sub: Subscription | null) {
  if (!sub) return;
  sub.cancelled = true;
  for (const stop of sub.stops) stop();
}

function addMounted(range: RangeRef) {
  mounted.add(range);
  focusSub ??= startSubscription((sub) => [
    getCurrentWebviewWindow().onFocusChanged(({ payload }) => {
      // It fires on blur too.
      if (!payload || sub.cancelled) return;
      for (const ref of mounted) {
        refresh(google, ref.current.startMs, ref.current.endMs);
        refresh(outlook, ref.current.startMs, ref.current.endMs);
      }
    }),
  ]);
  // While nothing is mounted, a change still clears the cache; reconnect
  // re-reads mounted ranges only, so it makes no calendar call.
  connectionSub ??= startSubscription((sub) => [
    listen(GOOGLE_CONNECTION_CHANGED_EVENT, () => {
      if (!sub.cancelled) reconnect(google);
    }),
    listen("graph-connection-changed", () => {
      if (!sub.cancelled) reconnect(outlook);
    }),
  ]);
}

function removeMounted(range: RangeRef) {
  mounted.delete(range);
  if (mounted.size > 0) return;
  stopSubscription(focusSub);
  focusSub = null;
}

/** For tests. The only place the connection listeners are unsubscribed. */
export function resetCalendarRangeCache(): void {
  clearStore(google);
  clearStore(outlook);
  snapshots.clear();
  mounted.clear();
  stopSubscription(focusSub);
  stopSubscription(connectionSub);
  focusSub = null;
  connectionSub = null;
}

type Held<C extends string> = { entry: ProviderRange<C>; gen: number; value: ProviderRange<C> };

/**
 * keepPrevious: while the entry is loading, the last non-loading value this
 * hook returned stands in, and an error with no events of its own carries the
 * events last shown. Nothing held crosses a gen change (a connection change).
 */
function useHeld<C extends string>(
  entry: ProviderRange<C>,
  gen: number,
  keep: boolean
): ProviderRange<C> {
  const [held, setHeld] = useState<Held<C>>({ entry, gen, value: entry });
  if (!keep) return entry;
  if (held.entry === entry && held.gen === gen) return held.value;
  const prev = held.gen === gen && held.value.kind !== "loading" ? held.value : null;
  let value = entry;
  if (prev && entry.kind === "loading") value = prev;
  else if (prev && entry.kind === "error" && entry.last === null) {
    const last = rangeEvents(prev);
    if (last) value = { ...entry, last: { events: last.events, ownAddress: last.ownAddress } };
  }
  // Stored during render (React's "information from previous renders"
  // pattern), so the re-render returns this same object.
  setHeld({ entry, gen, value });
  return value;
}

export function useCalendarRange(
  startMs: number,
  endMs: number,
  opts?: { keepPrevious?: boolean }
): CalendarRanges {
  const keep = opts?.keepPrevious ?? false;
  const key = rangeKey(startMs, endMs);
  const snap = useSyncExternalStore(subscribe, () => getSnapshot(key));
  // The module listeners read the range from here, never from a mount-time closure.
  const range = useRef({ startMs, endMs });

  useEffect(() => {
    addMounted(range);
    return () => removeMounted(range);
  }, []);

  useEffect(() => {
    range.current = { startMs, endMs };
    refresh(google, startMs, endMs);
    refresh(outlook, startMs, endMs);
  }, [startMs, endMs]);

  const g = useHeld(snap.google, snap.googleGen, keep);
  const o = useHeld(snap.outlook, snap.outlookGen, keep);
  return useMemo(() => ({ google: g, outlook: o }), [g, o]);
}
