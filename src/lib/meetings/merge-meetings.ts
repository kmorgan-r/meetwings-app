import type { RangeEvents } from "@/hooks/useCalendarRange";
import {
  buildSnapshot,
  type CalendarSnapshot,
  type SnapshotSource,
} from "@/lib/calendar/calendar-snapshot";
import { insideEvent, isDeclined, isMeetingEvent } from "@/lib/calendar/current-meeting";
import type { SummaryDigest } from "@/lib/database/summary-digest.action";
import type { CalendarEvent, ConversationListItem, TitleSource } from "@/types";
import {
  flatPeople,
  participantGroups,
  participantLine,
  type ParticipantGroups,
  type ParticipantView,
} from "./participants";
import { addLocalDays, allDayLocalSpan, localDayKey, startOfLocalDay } from "./ranges";

export type MeetingKind = "recording" | "upcoming" | "notRecorded";

export interface MeetingItem {
  /** The conversation id, or "g:<id>", "o:<id>", "go:<googleId>" for a collapsed pair. */
  key: string;
  kind: MeetingKind;
  conversationId: string | null;
  /** "(No title)" when the subject is null or blank. */
  title: string;
  startMs: number;
  endMs: number;
  isAllDay: boolean;
  /** Recordings: the updatedAt day. Others: the start day. */
  dayKey: string;
  /** Recordings: updatedAt. Others: startMs. */
  sortMs: number;
  sourceLabel: "" | "G" | "O" | "GO";
  people: readonly ParticipantView[];
  groups: ParticipantGroups | null;
  participantsText: string;
  participantsFromTranscript: boolean;
  summaryLine: string;
  aiSuggestedTitle: string | null;
  /** The first 3. */
  actionItems: readonly string[];
  messageCount: number;
  updatedAt: number;
  titleSource: TitleSource | null;
  /** False only for an unlinked recording with no digest (a quick AI chat). */
  inGrid: boolean;
  searchText: string;
  /** JSON of every other field; equal sig means the previous object is reused. */
  sig: string;
}

export interface MergeInput {
  conversations: ConversationListItem[];
  snapshots: Map<string, CalendarSnapshot>;
  digests: Map<string, SummaryDigest>;
  google: RangeEvents | null;
  outlook: RangeEvents | null;
  now: number;
}

export interface DayGroup {
  dayKey: string;
  items: MeetingItem[];
}

type ItemFields = Omit<MeetingItem, "sig">;
type Span = { startMs: number; endMs: number };

interface Who {
  people: ParticipantView[];
  groups: ParticipantGroups | null;
  fromTranscript: boolean;
  addresses: string[];
}

/** One calendar meeting; a cross-provider pair keeps the Google event. */
interface CalendarEntry {
  key: string;
  event: CalendarEvent;
  provider: SnapshotSource;
  ownAddress: string | null;
  sourceLabel: "G" | "O" | "GO";
}

const NO_TITLE = "(No title)";
/** Bound on an unlinked chat's fallback span: an old chat appended weeks later. */
const MAX_FALLBACK_SPAN_MS = 2 * 60 * 60 * 1000;
const HIDDEN_GOOGLE_TYPES = new Set(["workingLocation", "outOfOffice"]);
const HIDDEN_OUTLOOK_ALL_DAY = new Set(["oof", "workingElsewhere"]);
const LETTER = { google: "G", outlook: "O" } as const;

export function isShownEvent(event: CalendarEvent, provider: SnapshotSource): boolean {
  if (provider === "google" && HIDDEN_GOOGLE_TYPES.has(event.eventType ?? "")) return false;
  // isMeetingEvent rejects every all-day event, and all-day events show whatever their size.
  if (!event.isAllDay) return isMeetingEvent(event);
  if (event.isCancelled || isDeclined(event)) return false;
  // showAs is a free/busy flag a real timed meeting can carry, so only all-day reads it.
  return !(provider === "outlook" && HIDDEN_OUTLOOK_ALL_DAY.has(event.showAs ?? ""));
}

/** Shown events, all-day bounds moved to local midnights. */
function shownEvents(range: RangeEvents | null, provider: SnapshotSource): CalendarEvent[] {
  if (range === null) return [];
  return range.events
    .filter((e) => isShownEvent(e, provider))
    .map((e) => (e.isAllDay ? { ...e, ...allDayLocalSpan(e.startMs, e.endMs) } : e));
}

const dedupeKey = (e: CalendarEvent) =>
  `${e.startMs}|${e.endMs}|${(e.subject ?? "").trim().toLowerCase()}`;

/** Rule 1: collapse cross-provider pairs, indexed by "google:<id>" and "outlook:<id>". */
function calendarEntries(input: MergeInput): {
  entries: CalendarEntry[];
  byId: Map<string, CalendarEntry>;
} {
  const google = shownEvents(input.google, "google");
  const outlook = shownEvents(input.outlook, "outlook");
  const unpaired = new Map<string, CalendarEvent[]>();
  for (const o of outlook) {
    const k = dedupeKey(o);
    unpaired.set(k, [...(unpaired.get(k) ?? []), o]);
  }

  const entries: CalendarEntry[] = [];
  const byId = new Map<string, CalendarEntry>();
  const paired = new Set<CalendarEvent>();
  for (const g of google) {
    const twin = unpaired.get(dedupeKey(g))?.shift();
    const entry: CalendarEntry = {
      key: twin ? `go:${g.id}` : `g:${g.id}`,
      event: g,
      provider: "google",
      ownAddress: input.google?.ownAddress ?? null,
      sourceLabel: twin ? "GO" : "G",
    };
    entries.push(entry);
    byId.set(`google:${g.id}`, entry);
    if (twin) {
      paired.add(twin);
      byId.set(`outlook:${twin.id}`, entry);
    }
  }
  for (const o of outlook) {
    if (paired.has(o)) continue;
    const entry: CalendarEntry = {
      key: `o:${o.id}`,
      event: o,
      provider: "outlook",
      ownAddress: input.outlook?.ownAddress ?? null,
      sourceLabel: "O",
    };
    entries.push(entry);
    byId.set(`outlook:${o.id}`, entry);
  }
  return { entries, byId };
}

function fromSnapshot(snapshot: CalendarSnapshot): Who {
  const groups = participantGroups(snapshot);
  return {
    people: flatPeople(groups),
    groups,
    fromTranscript: false,
    addresses: snapshot.participants.map((p) => p.address),
  };
}

function fromTranscript(names: string[]): Who {
  const people = names.map((label) => ({ label, you: false, tentative: false }));
  return { people, groups: null, fromTranscript: people.length > 0, addresses: [] };
}

const displayTitle = (title: string | null) =>
  title === null || title.trim() === "" ? NO_TITLE : title;

const fold = (s: string) => s.trim().toLowerCase();

/** Fields every item derives the same way from its title and people. */
function shared(title: string, who: Who) {
  return {
    title,
    people: who.people,
    groups: who.groups,
    participantsText: participantLine(who.people),
    participantsFromTranscript: who.fromTranscript,
    searchText: [title, ...who.people.map((p) => p.label), ...who.addresses]
      .join("\n")
      .toLowerCase(),
  };
}

function recordingItem(
  c: ConversationListItem,
  digest: SummaryDigest | undefined,
  span: Span,
  who: Who,
  sourceLabel: MeetingItem["sourceLabel"],
  linked: boolean
): ItemFields {
  const titleSource = c.titleSource ?? null;
  const aiTitle = digest?.title ?? null;
  return {
    key: c.id,
    kind: "recording",
    conversationId: c.id,
    startMs: span.startMs,
    endMs: span.endMs,
    isAllDay: false,
    dayKey: localDayKey(c.updatedAt),
    sortMs: c.updatedAt,
    sourceLabel,
    summaryLine: digest?.summary ?? "",
    aiSuggestedTitle:
      titleSource === "calendar" &&
      aiTitle !== null &&
      fold(aiTitle) !== "" &&
      fold(aiTitle) !== fold(c.title)
        ? aiTitle
        : null,
    actionItems: digest?.actionItems.slice(0, 3) ?? [],
    messageCount: c.messageCount,
    updatedAt: c.updatedAt,
    titleSource,
    inGrid: linked || digest !== undefined,
    ...shared(displayTitle(c.title), who),
  };
}

/** Rule 3: the digest's meeting span, else createdAt–updatedAt capped at 2 h. */
function unlinkedSpan(c: ConversationListItem, digest: SummaryDigest | undefined): Span {
  if (typeof digest?.meetingStartedAt === "number" && typeof digest.meetingEndedAt === "number") {
    return { startMs: digest.meetingStartedAt, endMs: digest.meetingEndedAt };
  }
  const endMs =
    c.updatedAt - c.createdAt > MAX_FALLBACK_SPAN_MS ? c.createdAt + MAX_FALLBACK_SPAN_MS : c.updatedAt;
  return { startMs: c.createdAt, endMs };
}

/** Rule 4: Upcoming while the end is after now, Not recorded once it ended. */
function calendarItem(entry: CalendarEntry, now: number): ItemFields {
  const e = entry.event;
  return {
    key: entry.key,
    kind: e.endMs > now ? "upcoming" : "notRecorded",
    conversationId: null,
    startMs: e.startMs,
    endMs: e.endMs,
    isAllDay: e.isAllDay,
    dayKey: localDayKey(e.startMs),
    sortMs: e.startMs,
    sourceLabel: entry.sourceLabel,
    summaryLine: "",
    aiSuggestedTitle: null,
    actionItems: [],
    messageCount: 0,
    updatedAt: 0,
    titleSource: null,
    inGrid: true,
    ...shared(displayTitle(e.subject), fromSnapshot(buildSnapshot(e, entry.ownAddress, entry.provider))),
  };
}

function reuse(fields: ItemFields, prev: Map<string, MeetingItem>): MeetingItem {
  const sig = JSON.stringify(fields);
  const old = prev.get(fields.key);
  return old !== undefined && old.sig === sig ? old : { ...fields, sig };
}

/**
 * Recordings, snapshots, digests and live calendar events as one list (spec
 * §4 rules 1–5). `now` is a parameter; the merge never reads the clock. An
 * item structurally equal to its `prev` namesake is that same object.
 */
export function mergeMeetings(input: MergeInput, prev: readonly MeetingItem[]): MeetingItem[] {
  const { entries, byId } = calendarEntries(input);
  const consumed = new Set<CalendarEntry>();
  const linkedLive = new Set<ItemFields>();

  // Rules 2 and 3. A snapshot whose conversation is gone is never read.
  const recordings = input.conversations.map((c) => {
    const digest = input.digests.get(c.id);
    const snapshot = input.snapshots.get(c.id);
    if (snapshot === undefined) {
      const who = fromTranscript(digest?.participants ?? []);
      return recordingItem(c, digest, unlinkedSpan(c, digest), who, "", false);
    }
    // Only Google was snapshotted before `source` was stored.
    const provider = snapshot.source ?? "google";
    const entry = byId.get(`${provider}:${snapshot.key}`);
    if (entry !== undefined) consumed.add(entry);
    // The snapshot is the truth for what happened, even after the event moved or was deleted.
    const sourceLabel = entry?.sourceLabel ?? LETTER[provider];
    const item = recordingItem(c, digest, snapshot, fromSnapshot(snapshot), sourceLabel, true);
    if (entry !== undefined) linkedLive.add(item);
    return item;
  });

  // Rule 5 hides an event only behind a grid recording that did not link to a live
  // event: one linked to its own event never hides a double-booked one, and a
  // quick chat outside the grid never leaves a hole in it.
  const hiders = recordings.filter((r) => r.inGrid && !linkedLive.has(r));

  // Rules 4 and 5. Every recording sits inside a 24 h span, so all-day items are never hidden.
  const calendar = entries
    .filter((entry) => !consumed.has(entry))
    .filter(
      (entry) =>
        entry.event.isAllDay ||
        !hiders.some((r) => insideEvent({ start: r.startMs, end: r.endMs }, entry.event))
    )
    .map((entry) => calendarItem(entry, input.now));

  const prevByKey = new Map(prev.map((item) => [item.key, item]));
  return [...recordings, ...calendar].map((fields) => reuse(fields, prevByKey));
}

/**
 * The search rule both views share: the item's own text, or the Odoo contact
 * its recording was logged to (`whoNames`, by conversation id).
 */
export function matchesSearch(
  item: Pick<MeetingItem, "searchText" | "conversationId">,
  query: string,
  whoNames?: ReadonlyMap<string, string>
): boolean {
  const term = query.toLowerCase();
  if (item.searchText.includes(term)) return true;
  const who = item.conversationId === null ? undefined : whoNames?.get(item.conversationId);
  return who?.toLowerCase().includes(term) ?? false;
}

/** The next event start or end after `now`, or the next local midnight if sooner. */
export function nextBoundary(input: MergeInput, now: number): number {
  let next = addLocalDays(startOfLocalDay(now), 1);
  for (const e of [...shownEvents(input.google, "google"), ...shownEvents(input.outlook, "outlook")]) {
    for (const t of [e.startMs, e.endMs]) if (t > now && t < next) next = t;
  }
  return next;
}

function groupByDay(
  items: MeetingItem[],
  dayOf: (item: MeetingItem) => string,
  order: (a: MeetingItem, b: MeetingItem) => number
): DayGroup[] {
  const byDay = new Map<string, MeetingItem[]>();
  for (const item of items) {
    const day = dayOf(item);
    byDay.set(day, [...(byDay.get(day) ?? []), item]);
  }
  return [...byDay].map(([dayKey, list]) => ({ dayKey, items: list.sort(order) }));
}

/**
 * Upcoming: soonest day first, all-day items first within a day. Past:
 * recordings and Not recorded items, newest day and newest item first.
 */
export function splitList(
  items: MeetingItem[],
  now: number,
  listEndMs: number
): { upcoming: DayGroup[]; past: DayGroup[] } {
  const today = localDayKey(now);
  const upcoming = groupByDay(
    items.filter((i) => i.kind === "upcoming" && i.startMs < listEndMs),
    // A meeting still running from an earlier day (multi-day all-day, past midnight) is today's.
    (i) => (i.dayKey < today ? today : i.dayKey),
    (a, b) => Number(b.isAllDay) - Number(a.isAllDay) || a.startMs - b.startMs
  ).sort((a, b) => a.dayKey.localeCompare(b.dayKey));
  const past = groupByDay(
    items.filter((i) => i.kind !== "upcoming"),
    (i) => i.dayKey,
    (a, b) => b.sortMs - a.sortMs
  ).sort((a, b) => b.dayKey.localeCompare(a.dayKey));
  return { upcoming, past };
}
