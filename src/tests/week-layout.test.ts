import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addLocalDays, allDayLocalSpan, weekRange } from "@/lib/meetings/ranges";
import {
  daySegments,
  initialScrollMinute,
  layoutLanes,
  segmentKey,
  visibleDays,
  type Segment,
} from "@/lib/meetings/week-layout";

const local = (y: number, mo: number, d: number, h = 0, mi = 0) =>
  new Date(y, mo, d, h, mi).getTime();

function withTZ(tz: string) {
  let original: string | undefined;
  beforeAll(() => {
    original = process.env.TZ;
    process.env.TZ = tz;
  });
  afterAll(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });
}

const week = (anyMs: number) => {
  const start = weekRange(anyMs).startMs;
  return Array.from({ length: 7 }, (_, i) => addLocalDays(start, i));
};

const seg = (key: string, startMin: number, endMin: number, dayIndex = 0): Segment => ({
  key,
  dayIndex,
  startMin,
  endMin,
});

describe("week layout (Europe/Amsterdam)", () => {
  withTZ("Europe/Amsterdam");

  it("touching events do not overlap", () => {
    const m = layoutLanes([seg("a", 540, 600), seg("b", 600, 660)]);
    expect(m.get("a")).toEqual({ lane: 0, lanes: 1 });
    expect(m.get("b")).toEqual({ lane: 0, lanes: 1 });
  });

  it("chained overlaps share a lane count", () => {
    const m = layoutLanes([seg("a", 540, 600), seg("b", 570, 630), seg("c", 615, 660)]);
    expect(m.get("a")).toEqual({ lane: 0, lanes: 2 });
    expect(m.get("b")).toEqual({ lane: 1, lanes: 2 });
    expect(m.get("c")).toEqual({ lane: 0, lanes: 2 });
  });

  it("three-way overlap uses three lanes", () => {
    const m = layoutLanes([seg("a", 540, 660), seg("b", 550, 660), seg("c", 560, 660)]);
    expect([...m.values()].map((v) => v.lane).sort()).toEqual([0, 1, 2]);
    expect([...m.values()].every((v) => v.lanes === 3)).toBe(true);
  });

  it("lanes are computed per day", () => {
    const m = layoutLanes([seg("a", 540, 600, 0), seg("b", 540, 600, 1)]);
    expect(m.get("a")).toEqual({ lane: 0, lanes: 1 });
    expect(m.get("b")).toEqual({ lane: 0, lanes: 1 });
  });

  it("an item crossing midnight is clipped per day", () => {
    const days = week(local(2026, 11, 15));
    const item = { key: "x", startMs: local(2026, 11, 14, 23), endMs: local(2026, 11, 15, 1), isAllDay: false };
    expect(daySegments(item, days)).toEqual([
      { key: "x@0", dayIndex: 0, startMin: 1380, endMin: 1440 },
      { key: "x@1", dayIndex: 1, startMin: 0, endMin: 60 },
    ]);
  });

  it("a 3-day all-day event fills each covered day", () => {
    const days = week(local(2026, 11, 15));
    const item = { key: "ad", startMs: local(2026, 11, 15), endMs: local(2026, 11, 18), isAllDay: true };
    const segs = daySegments(item, days);
    expect(segs.map((s) => s.dayIndex)).toEqual([1, 2, 3]);
    expect(segs.every((s) => s.startMin === 0 && s.endMin === 1440)).toBe(true);
    expect(new Set(segs.map((s) => s.key)).size).toBe(3);
  });

  it("block minutes on the DST day are wall-clock", () => {
    const days = week(local(2026, 2, 29));
    const item = { key: "d", startMs: local(2026, 2, 29, 9), endMs: local(2026, 2, 29, 10), isAllDay: false };
    expect(daySegments(item, days)).toEqual([{ key: "d@6", dayIndex: 6, startMin: 540, endMin: 600 }]);
  });

  it("weekend columns only when an event falls there", () => {
    const start = weekRange(local(2026, 11, 15)).startMs;
    expect(visibleDays(start, [])).toHaveLength(5);
    const sat = { startMs: local(2026, 11, 19, 10), endMs: local(2026, 11, 19, 11) };
    const sun = { startMs: local(2026, 11, 20, 10), endMs: local(2026, 11, 20, 11) };
    expect(visibleDays(start, [sat])).toHaveLength(6);
    expect(visibleDays(start, [sun])).toEqual([0, 1, 2, 3, 4, 6].map((i) => addLocalDays(start, i)));
    expect(visibleDays(start, [sat, sun])).toHaveLength(7);
  });

  it("initial scroll is 08:00 or the earliest earlier event", () => {
    expect(initialScrollMinute([])).toBe(480);
    expect(initialScrollMinute([seg("a", 600, 660)])).toBe(480);
    expect(initialScrollMinute([seg("a", 600, 660), seg("b", 390, 420)])).toBe(390);
  });

  it("segmentKey joins item key and day", () => {
    expect(segmentKey("k", 3)).toBe("k@3");
  });

  describe("America/Los_Angeles", () => {
    withTZ("America/Los_Angeles");

    it("a merged all-day item lands on its own date", () => {
      const days = week(local(2026, 11, 14));
      const span = allDayLocalSpan(Date.UTC(2026, 11, 16), Date.UTC(2026, 11, 17));
      const segs = daySegments({ key: "w", ...span, isAllDay: true }, days);
      expect(segs).toEqual([{ key: "w@2", dayIndex: 2, startMin: 0, endMin: 1440 }]);
    });

    it("an all-day Monday item next week adds no Sunday column", () => {
      const start = weekRange(local(2026, 11, 14)).startMs;
      const span = allDayLocalSpan(Date.UTC(2026, 11, 21), Date.UTC(2026, 11, 22));
      expect(visibleDays(start, [span])).toHaveLength(5);
    });
  });
});
