import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { rangeEvents, type ProviderRange, type RangeEvents } from "@/hooks/useCalendarRange";
import {
  buildSnapshot,
  type CalendarSnapshot,
  type SnapshotSource,
} from "@/lib/calendar/calendar-snapshot";
import type { SummaryDigest } from "@/lib/database/summary-digest.action";
import {
  isShownEvent,
  mergeMeetings,
  nextBoundary,
  splitList,
  type MeetingItem,
  type MergeInput,
} from "@/lib/meetings/merge-meetings";
import { listRange } from "@/lib/meetings/ranges";
import type { CalendarEvent, ConversationListItem, GoogleErrorCode } from "@/types";

const ME = "me@acme.com";

/** Local wall-clock time, read under whatever TZ is set when it is called. */
const local = (y: number, mo: number, d: number, h = 0, mi = 0) =>
  new Date(y, mo, d, h, mi).getTime();
/** December 2026, local time; the 15th (a Tuesday) by default. */
const at = (h: number, mi = 0, d = 15) => local(2026, 11, d, h, mi);
/** An all-day event's bounds as both providers send them: UTC midnights. */
const utcDay = (d: number) => Date.UTC(2026, 11, d);

function ev(id: string, startMs: number, endMs: number, over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id,
    subject: `Meeting ${id}`,
    startMs,
    endMs,
    isCancelled: false,
    isAllDay: false,
    ownResponse: "accepted",
    hasMeetLink: false,
    participants: [
      { address: ME, name: "Me", type: "required", isOrganizer: true },
      { address: "ann@client.io", name: "Ann", type: "required", isOrganizer: false },
    ],
    ...over,
  };
}

function conv(
  id: string,
  createdAt: number,
  updatedAt: number,
  over: Partial<ConversationListItem> = {}
): ConversationListItem {
  return { id, title: `Recording ${id}`, createdAt, updatedAt, messageCount: 3, ...over };
}

function snapFor(event: CalendarEvent, source: SnapshotSource | null = "google"): CalendarSnapshot {
  return { ...buildSnapshot(event, ME, "google"), source };
}

function digest(over: Partial<SummaryDigest> = {}): SummaryDigest {
  return {
    summary: "We agreed on the plan.",
    title: null,
    participants: [],
    actionItems: [],
    meetingStartedAt: null,
    meetingEndedAt: null,
    ...over,
  };
}

const range = (...events: CalendarEvent[]): RangeEvents => ({ events, ownAddress: ME });

function input(over: Partial<MergeInput> = {}): MergeInput {
  return {
    conversations: [],
    snapshots: new Map(),
    digests: new Map(),
    google: null,
    outlook: null,
    now: at(12),
    ...over,
  };
}

const keys = (items: MeetingItem[]) => items.map((i) => i.key).sort();
const find = (items: MeetingItem[], key: string) => {
  const item = items.find((i) => i.key === key);
  if (!item) throw new Error(`no item ${key} in ${keys(items).join(", ")}`);
  return item;
};

function withTZ(tz: string) {
  let original: string | undefined;
  beforeAll(() => {
    original = process.env.TZ;
    process.env.TZ = tz;
  });
  afterAll(() => {
    // Assigning undefined would write the string "undefined".
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });
}

describe("mergeMeetings (Europe/Amsterdam)", () => {
  withTZ("Europe/Amsterdam");
  // A clock years away: any Date.now() read in the merge would show up as a wrong kind.
  beforeAll(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2031-06-01T12:00:00Z"));
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  it("links a recording to its event and consumes the event", () => {
    const e = ev("e1", at(10), at(11));
    const c = conv("c1", at(10, 2), at(10, 58));
    const items = mergeMeetings(
      input({ conversations: [c], snapshots: new Map([["c1", snapFor(e)]]), google: range(e) }),
      []
    );
    expect(keys(items)).toEqual(["c1"]);
    expect(items[0]).toMatchObject({
      kind: "recording",
      conversationId: "c1",
      title: "Recording c1",
      startMs: at(10),
      endMs: at(11),
      isAllDay: false,
      dayKey: "2026-12-15",
      sortMs: at(10, 58),
      sourceLabel: "G",
      participantsText: "You, Ann",
      participantsFromTranscript: false,
      inGrid: true,
    });
    expect(items[0].groups?.team.map((v) => v.label)).toEqual(["You"]);
  });

  it("a null source links as google", () => {
    const e = ev("e1", at(10), at(11));
    const items = mergeMeetings(
      input({
        conversations: [conv("c1", at(10), at(11))],
        snapshots: new Map([["c1", snapFor(e, null)]]),
        google: range(e),
      }),
      []
    );
    expect(keys(items)).toEqual(["c1"]);
    expect(items[0].sourceLabel).toBe("G");
  });

  it("the same id from different providers does not link", () => {
    const google = ev("x1", at(9), at(10));
    const outlookSnap = buildSnapshot(ev("x1", at(14), at(15)), ME, "outlook");
    const items = mergeMeetings(
      input({
        conversations: [conv("c1", at(14), at(15))],
        snapshots: new Map([["c1", outlookSnap]]),
        google: range(google),
      }),
      []
    );
    expect(keys(items)).toEqual(["c1", "g:x1"]);
    expect(find(items, "c1")).toMatchObject({ sourceLabel: "O", startMs: at(14) });
    expect(find(items, "g:x1").kind).toBe("notRecorded");
  });

  it("a linked recording still shows after its event moved or was deleted", () => {
    const snapshots = new Map([["c1", snapFor(ev("e1", at(9), at(10)))]]);
    const conversations = [conv("c1", at(9), at(10))];

    const moved = mergeMeetings(
      input({ conversations, snapshots, google: range(ev("e1", at(15), at(16))) }),
      []
    );
    expect(keys(moved)).toEqual(["c1"]);
    expect(moved[0]).toMatchObject({ startMs: at(9), endMs: at(10), sourceLabel: "G" });

    const deleted = mergeMeetings(input({ conversations, snapshots, google: range() }), []);
    expect(keys(deleted)).toEqual(["c1"]);
    expect(deleted[0]).toMatchObject({
      startMs: at(9),
      endMs: at(10),
      sourceLabel: "G",
      participantsText: "You, Ann",
    });
  });

  describe("cross-provider collapse", () => {
    const pair = () => ({
      g: ev("g1", at(10), at(11), { subject: "Weekly sync" }),
      o: ev("o1", at(10), at(11), { subject: "  weekly SYNC " }),
    });

    it("collapses the same meeting on both calendars before linking: one item, GO, no twin", () => {
      const { g, o } = pair();
      const alone = mergeMeetings(input({ google: range(g), outlook: range(o) }), []);
      expect(keys(alone)).toEqual(["go:g1"]);
      expect(alone[0]).toMatchObject({ kind: "notRecorded", sourceLabel: "GO", title: "Weekly sync" });

      for (const snapshot of [snapFor(o, "outlook"), snapFor(g, "google")]) {
        const items = mergeMeetings(
          input({
            conversations: [conv("c1", at(10), at(11))],
            snapshots: new Map([["c1", snapshot]]),
            google: range(g),
            outlook: range(o),
          }),
          []
        );
        expect(keys(items)).toEqual(["c1"]);
        expect(items[0].sourceLabel).toBe("GO");
      }
    });

    it("near miss: a different name does not collapse", () => {
      const { g } = pair();
      const o = ev("o1", at(10), at(11), { subject: "Weekly sync 2" });
      const items = mergeMeetings(input({ google: range(g), outlook: range(o) }), []);
      expect(keys(items)).toEqual(["g:g1", "o:o1"]);
      expect(find(items, "o:o1").sourceLabel).toBe("O");
    });

    it("near miss: the same name differing only in case and padding collapses", () => {
      const { g, o } = pair();
      expect(keys(mergeMeetings(input({ google: range(g), outlook: range(o) }), []))).toEqual([
        "go:g1",
      ]);
    });

    it("near miss: one differing end does not collapse", () => {
      const { g } = pair();
      const o = ev("o1", at(10), at(11, 30), { subject: "Weekly sync" });
      const items = mergeMeetings(input({ google: range(g), outlook: range(o) }), []);
      expect(keys(items)).toEqual(["g:g1", "o:o1"]);
    });
  });

  it("two same-provider events with identical start, end and name stay two items", () => {
    const g1 = ev("g1", at(10), at(11), { subject: "Standup" });
    const g2 = ev("g2", at(10), at(11), { subject: "Standup" });
    expect(keys(mergeMeetings(input({ google: range(g1, g2) }), []))).toEqual(["g:g1", "g:g2"]);

    // One Outlook twin pairs with one Google event only.
    const o = ev("o1", at(10), at(11), { subject: "Standup" });
    expect(keys(mergeMeetings(input({ google: range(g1, g2), outlook: range(o) }), []))).toEqual([
      "g:g2",
      "go:g1",
    ]);
  });

  it("a snapshot whose conversation was deleted is ignored and its event is calendar-only", () => {
    const e = ev("e1", at(10), at(11));
    const items = mergeMeetings(
      input({ snapshots: new Map([["gone", snapFor(e)]]), google: range(e) }),
      []
    );
    expect(keys(items)).toEqual(["g:e1"]);
    expect(items[0]).toMatchObject({ kind: "notRecorded", conversationId: null });
  });

  it("unlinked placement uses the digest span, then createdAt–updatedAt, then createdAt + 2h when the gap exceeds 2h", () => {
    const items = mergeMeetings(
      input({
        conversations: [
          conv("digest", at(9), at(13)),
          conv("half", at(9), at(10, 15)),
          conv("plain", at(9), at(10, 30)),
          conv("long", at(9), at(8, 0, 17)),
        ],
        digests: new Map([
          ["digest", digest({ meetingStartedAt: at(10), meetingEndedAt: at(10, 45) })],
          ["half", digest({ meetingStartedAt: at(10), meetingEndedAt: null })],
        ]),
      }),
      []
    );
    expect(find(items, "digest")).toMatchObject({ startMs: at(10), endMs: at(10, 45) });
    expect(find(items, "half")).toMatchObject({ startMs: at(9), endMs: at(10, 15) });
    expect(find(items, "plain")).toMatchObject({ startMs: at(9), endMs: at(10, 30) });
    expect(find(items, "long")).toMatchObject({
      startMs: at(9),
      endMs: at(11),
      // The list keeps today's updatedAt grouping and order.
      dayKey: "2026-12-17",
      sortMs: at(8, 0, 17),
      sourceLabel: "",
      groups: null,
    });
  });

  describe("a recording hides its calendar twin", () => {
    const e = () => ev("e1", at(10), at(11));
    /** Rule 5 hides only behind a recording in the grid: a linked one, or one with a summary. */
    const summed = (...ids: string[]) => new Map(ids.map((id) => [id, digest()]));

    it("an unlinked recording with a summary inside an event hides its Not recorded twin", () => {
      const items = mergeMeetings(
        input({
          conversations: [conv("c1", at(10, 5), at(10, 50))],
          digests: summed("c1"),
          google: range(e()),
        }),
        []
      );
      expect(keys(items)).toEqual(["c1"]);
    });

    it("an unlinked conversation with no summary never hides the meeting it overlaps", () => {
      const items = mergeMeetings(
        input({ conversations: [conv("c1", at(10, 5), at(10, 50))], google: range(e()) }),
        []
      );
      expect(keys(items)).toEqual(["c1", "g:e1"]);
      expect(find(items, "c1").inGrid).toBe(false);
      expect(find(items, "g:e1")).toMatchObject({ kind: "notRecorded", inGrid: true });
    });

    it("a linked recording never hides another event it overlaps", () => {
      const a = ev("a", at(10), at(11));
      const b = ev("b", at(10, 30), at(11, 30));
      const items = mergeMeetings(
        input({
          conversations: [conv("c1", at(10), at(11))],
          snapshots: new Map([["c1", snapFor(a)]]),
          digests: summed("c1"),
          google: range(a, b),
        }),
        []
      );
      expect(keys(items)).toEqual(["c1", "g:b"]);
      expect(find(items, "g:b").kind).toBe("notRecorded");

      const before = mergeMeetings(
        input({
          conversations: [conv("c1", at(10), at(10, 20))],
          snapshots: new Map([["c1", snapFor(a)]]),
          google: range(a, b),
          now: at(10, 20),
        }),
        []
      );
      expect(keys(before)).toEqual(["c1", "g:b"]);
      expect(find(before, "g:b").kind).toBe("upcoming");
    });

    it("exactly half overlap hides", () => {
      const half = mergeMeetings(
        input({
          conversations: [conv("c1", at(10, 30), at(11, 30))],
          digests: summed("c1"),
          google: range(e()),
        }),
        []
      );
      expect(keys(half)).toEqual(["c1"]);

      const less = mergeMeetings(
        input({
          conversations: [conv("c1", at(10, 31), at(11, 31))],
          digests: summed("c1"),
          google: range(e()),
        }),
        []
      );
      expect(keys(less)).toEqual(["c1", "g:e1"]);
    });

    it("an empty span hides nothing", () => {
      const items = mergeMeetings(
        input({
          conversations: [conv("c1", at(10, 30), at(10, 30))],
          digests: summed("c1"),
          google: range(e()),
        }),
        []
      );
      expect(keys(items)).toEqual(["c1", "g:e1"]);
    });

    it("a stale-linked recording hides the event by its snapshot span", () => {
      const items = mergeMeetings(
        input({
          conversations: [conv("c1", at(14), at(14, 30))],
          snapshots: new Map([["c1", snapFor(ev("old", at(10), at(11)))]]),
          google: range(ev("new", at(10), at(11))),
        }),
        []
      );
      expect(keys(items)).toEqual(["c1"]);
      expect(items[0]).toMatchObject({ startMs: at(10), endMs: at(11), sourceLabel: "G" });
    });

    it("an in-progress unlinked recording with no summary yet keeps the Now Upcoming item", () => {
      const now = at(10, 20);
      const alone = mergeMeetings(input({ google: range(e()), now }), []);
      expect(alone[0]).toMatchObject({ key: "g:e1", kind: "upcoming" });

      const items = mergeMeetings(
        input({ conversations: [conv("c1", at(10, 2), at(10, 20))], google: range(e()), now }),
        []
      );
      expect(keys(items)).toEqual(["c1", "g:e1"]);
      expect(find(items, "g:e1").kind).toBe("upcoming");
    });

    it("a recording never hides an all-day event", () => {
      const allDay = ev("ad", utcDay(15), utcDay(16), {
        isAllDay: true,
        participants: [{ address: ME, name: "Me", type: "required", isOrganizer: true }],
      });
      const items = mergeMeetings(
        input({
          conversations: [conv("c1", at(10), at(11))],
          digests: summed("c1"),
          google: range(allDay),
        }),
        []
      );
      expect(keys(items)).toEqual(["c1", "g:ad"]);
    });
  });

  it("upcoming while end is after now, Not recorded after it ends", () => {
    const items = mergeMeetings(
      input({
        google: range(
          ev("past", at(9), at(10)),
          ev("endsNow", at(11), at(12)),
          ev("inProgress", at(11, 30), at(12, 30)),
          ev("later", at(14), at(15))
        ),
        now: at(12),
      }),
      []
    );
    expect(Object.fromEntries(items.map((i) => [i.key, i.kind]))).toEqual({
      "g:past": "notRecorded",
      "g:endsNow": "notRecorded",
      "g:inProgress": "upcoming",
      "g:later": "upcoming",
    });
  });

  it("all-day events are kept on their calendar date", () => {
    const allDay = ev("ad", utcDay(16), utcDay(17), { isAllDay: true });
    const [item] = mergeMeetings(input({ google: range(allDay) }), []);
    expect(item).toMatchObject({
      dayKey: "2026-12-16",
      isAllDay: true,
      startMs: local(2026, 11, 16),
      endMs: local(2026, 11, 17),
      sortMs: local(2026, 11, 16),
    });
  });

  it("hides Google workingLocation and outOfOffice, all-day Outlook oof and workingElsewhere, but keeps a timed Outlook meeting with showAs oof", () => {
    const allDay = (id: string, over: Partial<CalendarEvent>) =>
      ev(id, utcDay(15), utcDay(16), { isAllDay: true, ...over });

    expect(isShownEvent(allDay("w", { eventType: "workingLocation" }), "google")).toBe(false);
    expect(isShownEvent(ev("o", at(9), at(17), { eventType: "outOfOffice" }), "google")).toBe(false);
    expect(isShownEvent(allDay("d", { eventType: "default" }), "google")).toBe(true);

    expect(isShownEvent(allDay("oof", { showAs: "oof" }), "outlook")).toBe(false);
    expect(isShownEvent(allDay("we", { showAs: "workingElsewhere" }), "outlook")).toBe(false);
    expect(isShownEvent(allDay("free", { showAs: "free" }), "outlook")).toBe(true);
    expect(isShownEvent(ev("t", at(10), at(11), { showAs: "oof" }), "outlook")).toBe(true);

    const items = mergeMeetings(
      input({
        google: range(allDay("w", { eventType: "workingLocation" })),
        outlook: range(allDay("oof", { showAs: "oof" }), ev("t", at(10), at(11), { showAs: "oof" })),
      }),
      []
    );
    expect(keys(items)).toEqual(["o:t"]);
  });

  it("hides cancelled, declined and solo timed events", () => {
    const solo = [{ address: ME, name: "Me", type: "required" as const, isOrganizer: true }];
    const shown = (e: CalendarEvent) => isShownEvent(e, "google");

    expect(shown(ev("c", at(10), at(11), { isCancelled: true }))).toBe(false);
    expect(shown(ev("d", at(10), at(11), { ownResponse: "declined" }))).toBe(false);
    expect(shown(ev("s", at(10), at(11), { participants: solo }))).toBe(false);
    expect(shown(ev("ok", at(10), at(11)))).toBe(true);

    // All-day: shown whatever the participant count, still hidden when cancelled or declined.
    const allDay = (over: Partial<CalendarEvent>) =>
      ev("ad", utcDay(15), utcDay(16), { isAllDay: true, participants: solo, ...over });
    expect(shown(allDay({}))).toBe(true);
    expect(shown(allDay({ isCancelled: true }))).toBe(false);
    expect(shown(allDay({ ownResponse: "Declined" }))).toBe(false);

    const items = mergeMeetings(
      input({
        google: range(
          ev("c", at(10), at(11), { isCancelled: true }),
          ev("d", at(10), at(11), { ownResponse: "declined" }),
          ev("s", at(10), at(11), { participants: solo })
        ),
      }),
      []
    );
    expect(items).toEqual([]);
  });

  it("an unlinked conversation with no summary has inGrid false and stays in the list", () => {
    const e = ev("e1", at(8), at(9));
    const items = mergeMeetings(
      input({
        conversations: [
          conv("chat", at(10), at(10, 5)),
          conv("summed", at(11), at(11, 30)),
          conv("linked", at(8), at(9)),
        ],
        digests: new Map([["summed", digest()]]),
        snapshots: new Map([["linked", snapFor(e)]]),
      }),
      []
    );
    expect(find(items, "chat").inGrid).toBe(false);
    expect(find(items, "summed").inGrid).toBe(true);
    expect(find(items, "linked").inGrid).toBe(true);

    const { past } = splitList(items, at(12), listRange(at(12), 0).endMs);
    expect(past.flatMap((g) => g.items.map((i) => i.key))).toContain("chat");
  });

  it("transcript participants are marked from transcript", () => {
    const e = ev("e1", at(8), at(9));
    const items = mergeMeetings(
      input({
        conversations: [conv("c1", at(10), at(11)), conv("c2", at(8), at(9)), conv("c3", at(13), at(14))],
        digests: new Map([
          ["c1", digest({ participants: ["Ann Smith", "Bob"] })],
          ["c2", digest({ participants: ["Somebody Else"] })],
          ["c3", digest({ participants: [] })],
        ]),
        snapshots: new Map([["c2", snapFor(e)]]),
      }),
      []
    );
    expect(find(items, "c1")).toMatchObject({
      participantsText: "Ann Smith, Bob",
      participantsFromTranscript: true,
      groups: null,
    });
    expect(find(items, "c1").searchText).toContain("ann smith");
    // A linked recording takes its people from the snapshot, never the transcript.
    expect(find(items, "c2")).toMatchObject({
      participantsText: "You, Ann",
      participantsFromTranscript: false,
    });
    expect(find(items, "c3")).toMatchObject({ participantsText: "", participantsFromTranscript: false });
  });

  it("no calendar connected gives recordings only", () => {
    const items = mergeMeetings(
      input({
        conversations: [conv("c1", at(9), at(10)), conv("c2", at(11), at(11, 30))],
        snapshots: new Map([["c1", snapFor(ev("e1", at(9), at(10)))]]),
      }),
      []
    );
    expect(keys(items)).toEqual(["c1", "c2"]);
    expect(items.every((i) => i.kind === "recording")).toBe(true);
  });

  it("a calendar error's last events are used", () => {
    const e = ev("e1", at(14), at(15));
    const failed: ProviderRange<GoogleErrorCode> = {
      kind: "error",
      code: "GOOGLE_NETWORK",
      last: { events: [e], ownAddress: ME },
    };
    const items = mergeMeetings(input({ google: rangeEvents(failed) }), []);
    expect(keys(items)).toEqual(["g:e1"]);
    expect(items[0].kind).toBe("upcoming");

    const empty: ProviderRange<GoogleErrorCode> = { kind: "error", code: "GOOGLE_NETWORK", last: null };
    expect(mergeMeetings(input({ google: rangeEvents(empty) }), [])).toEqual([]);
  });

  it("a null or blank subject renders as (No title) and is searchable by participant", () => {
    const items = mergeMeetings(
      input({
        google: range(
          ev("null", at(14), at(15), { subject: null }),
          ev("blank", at(16), at(17), { subject: "   " })
        ),
      }),
      []
    );
    for (const item of items) {
      expect(item.title).toBe("(No title)");
      expect(item.participantsText).toBe("You, Ann");
      expect(item.searchText).toContain("ann");
      expect(item.searchText).toContain("ann@client.io");
    }
    expect(items).toHaveLength(2);
  });

  it("aiSuggestedTitle only for calendar-named rows whose summary title differs", () => {
    const named = (id: string, titleSource: ConversationListItem["titleSource"]) =>
      conv(id, at(9), at(10), { title: "Weekly sync", titleSource });
    const items = mergeMeetings(
      input({
        conversations: [
          named("differs", "calendar"),
          named("same", "calendar"),
          named("auto", "auto"),
          named("noTitle", "calendar"),
          named("blankTitle", "calendar"),
          named("legacy", undefined),
        ],
        digests: new Map([
          ["differs", digest({ title: "Budget review" })],
          ["same", digest({ title: "  weekly SYNC " })],
          ["auto", digest({ title: "Budget review" })],
          ["noTitle", digest({ title: null })],
          ["blankTitle", digest({ title: "   " })],
          ["legacy", digest({ title: "Budget review" })],
        ]),
      }),
      []
    );
    expect(find(items, "differs")).toMatchObject({
      aiSuggestedTitle: "Budget review",
      titleSource: "calendar",
      title: "Weekly sync",
    });
    for (const key of ["same", "auto", "noTitle", "blankTitle", "legacy"]) {
      expect(find(items, key).aiSuggestedTitle).toBeNull();
    }
    expect(find(items, "legacy").titleSource).toBeNull();
  });

  it("carries the digest's summary line and first 3 action items", () => {
    const items = mergeMeetings(
      input({
        conversations: [conv("c1", at(9), at(10), { messageCount: 7 })],
        digests: new Map([["c1", digest({ actionItems: ["a", "b", "c", "d"] })]]),
      }),
      []
    );
    expect(items[0]).toMatchObject({
      summaryLine: "We agreed on the plan.",
      actionItems: ["a", "b", "c"],
      messageCount: 7,
      updatedAt: at(10),
    });
  });

  it("structural reuse keeps item identity when nothing changed", () => {
    const build = (messageCount: number) => {
      const e = ev("e1", at(10), at(11));
      return input({
        conversations: [conv("c1", at(10), at(11), { messageCount }), conv("c2", at(13), at(14))],
        snapshots: new Map([["c1", snapFor(e)]]),
        digests: new Map([["c2", digest({ actionItems: ["x"] })]]),
        google: range(e, ev("e2", at(15), at(16))),
      });
    };
    const first = mergeMeetings(build(3), []);
    const second = mergeMeetings(build(3), first);
    expect(second).toHaveLength(first.length);
    for (const item of second) expect(item).toBe(find(first, item.key));

    const third = mergeMeetings(build(4), second);
    expect(find(third, "c1")).not.toBe(find(second, "c1"));
    expect(find(third, "c1").messageCount).toBe(4);
    expect(find(third, "c2")).toBe(find(second, "c2"));
    expect(find(third, "g:e2")).toBe(find(second, "g:e2"));
  });

  it("nextBoundary is the next start or end, else local midnight", () => {
    const now = at(12);
    expect(nextBoundary(input({ now }), now)).toBe(local(2026, 11, 16));
    expect(
      nextBoundary(input({ google: range(ev("past", at(9), at(10)), ev("run", at(11, 30), at(12, 30))) }), now)
    ).toBe(at(12, 30));
    expect(
      nextBoundary(
        input({
          google: range(ev("run", at(11, 30), at(12, 30))),
          outlook: range(ev("soon", at(12, 10), at(13))),
        }),
        now
      )
    ).toBe(at(12, 10));
    // An event that starts exactly now is not a future boundary; its end is.
    expect(nextBoundary(input({ google: range(ev("n", at(12), at(13))) }), now)).toBe(at(13));
    // Nothing before midnight: midnight wins.
    expect(nextBoundary(input({ google: range(ev("t", at(9, 0, 16), at(10, 0, 16))) }), now)).toBe(
      local(2026, 11, 16)
    );
  });

  it("splitList orders upcoming soonest first with all-day first and past newest first", () => {
    const now = at(12);
    const items = mergeMeetings(
      input({
        conversations: [
          conv("c1", at(10, 30), at(11)),
          conv("c2", at(7, 30), at(8)),
          // Placed on Dec 10, listed on its updatedAt day (Dec 14).
          conv("c3", at(10, 0, 10), at(16, 0, 14)),
        ],
        google: range(
          ev("e1", at(9), at(10)),
          ev("e5", at(10, 0, 14), at(10, 30, 14)),
          ev("e2", at(14), at(15)),
          ev("e3", at(9, 0, 16), at(10, 0, 16)),
          ev("ad", utcDay(16), utcDay(17), { isAllDay: true }),
          ev("tooFar", at(10, 0, 23), at(11, 0, 23))
        ),
      }),
      []
    );
    const { upcoming, past } = splitList(items, now, listRange(now, 0).endMs);
    const shape = (groups: { dayKey: string; items: MeetingItem[] }[]) =>
      groups.map((g) => [g.dayKey, g.items.map((i) => i.key)]);

    expect(shape(upcoming)).toEqual([
      ["2026-12-15", ["g:e2"]],
      ["2026-12-16", ["g:ad", "g:e3"]],
    ]);
    expect(shape(past)).toEqual([
      ["2026-12-15", ["c1", "g:e1", "c2"]],
      ["2026-12-14", ["c3", "g:e5"]],
    ]);
  });

  it("splitList puts an upcoming event that started on an earlier day under today", () => {
    const now = at(12);
    const items = mergeMeetings(
      input({ google: range(ev("conf", utcDay(14), utcDay(18), { isAllDay: true })) }),
      []
    );
    expect(items[0]).toMatchObject({ kind: "upcoming", dayKey: "2026-12-14" });
    const { upcoming } = splitList(items, now, listRange(now, 0).endMs);
    expect(upcoming.map((g) => g.dayKey)).toEqual(["2026-12-15"]);
  });

  describe("under America/Los_Angeles", () => {
    withTZ("America/Los_Angeles");

    it("all-day events are kept on their calendar date", () => {
      const allDay = ev("ad", utcDay(16), utcDay(17), { isAllDay: true });
      const before = mergeMeetings(input({ google: range(allDay), now: local(2026, 11, 16, 23, 59) }), []);
      expect(before[0]).toMatchObject({
        dayKey: "2026-12-16",
        startMs: local(2026, 11, 16),
        endMs: local(2026, 11, 17),
        kind: "upcoming",
      });
      const after = mergeMeetings(input({ google: range(allDay), now: local(2026, 11, 17) }), []);
      expect(after[0].kind).toBe("notRecorded");
    });

    it("nextBoundary reads all-day bounds as local midnights", () => {
      // Raw, the Dec 16 start would be Dec 15 16:00 here.
      const allDay = ev("ad", utcDay(16), utcDay(17), { isAllDay: true });
      const now = local(2026, 11, 15, 12);
      expect(nextBoundary(input({ google: range(allDay), now }), now)).toBe(local(2026, 11, 16));
    });
  });
});
