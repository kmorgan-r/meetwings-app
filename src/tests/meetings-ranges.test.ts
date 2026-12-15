import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MAX_EXTRA_WEEKS,
  allDayLocalSpan,
  listRange,
  localDayKey,
  weekRange,
} from "@/lib/meetings/ranges";

/** Local wall-clock time, read under whatever TZ is set when it is called. */
const local = (y: number, mo: number, d: number, h = 0, mi = 0) =>
  new Date(y, mo, d, h, mi).getTime();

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

describe("meetings ranges (Europe/Amsterdam)", () => {
  withTZ("Europe/Amsterdam");

  it("listRange spans today-14d to tomorrow+7d and grows by 7 days up to 3 times", () => {
    const now = local(2026, 11, 15, 14, 30);
    expect(listRange(now, 0)).toEqual({
      startMs: local(2026, 11, 1),
      endMs: local(2026, 11, 23),
    });
    expect(listRange(now, 1)).toEqual({
      startMs: local(2026, 11, 1),
      endMs: local(2026, 11, 30),
    });
    expect(listRange(now, 3).endMs).toBe(local(2027, 0, 13));
    expect(MAX_EXTRA_WEEKS).toBe(3);
    expect(listRange(now, 4)).toEqual(listRange(now, 3));
    expect(listRange(now, -1)).toEqual(listRange(now, 0));
    // Across the March DST change the start is still local midnight.
    expect(listRange(local(2026, 3, 5, 12), 0).startMs).toBe(local(2026, 2, 22));
  });

  it("weekRange is Monday to Monday", () => {
    const week = { startMs: local(2026, 11, 14), endMs: local(2026, 11, 21) };
    expect(weekRange(local(2026, 11, 15, 9))).toEqual(week); // Tuesday
    expect(weekRange(local(2026, 11, 14))).toEqual(week); // Monday 00:00
    expect(weekRange(local(2026, 11, 20, 23, 59))).toEqual(week); // Sunday
    expect(weekRange(local(2026, 11, 21))).toEqual({
      startMs: local(2026, 11, 21),
      endMs: local(2026, 11, 28),
    });
  });

  it("weekRange across the DST change week is Monday 00:00 to Monday 00:00 local", () => {
    const { startMs, endMs } = weekRange(local(2026, 2, 26, 12));
    expect(startMs).toBe(local(2026, 2, 23));
    expect(endMs).toBe(local(2026, 2, 30));
    expect(new Date(endMs).getHours()).toBe(0);
    expect((endMs - startMs) / 3_600_000).toBe(167);
  });
});

describe("meetings ranges (America/Los_Angeles)", () => {
  withTZ("America/Los_Angeles");

  it("allDayLocalSpan keeps the calendar date under America/Los_Angeles", () => {
    const oneDay = allDayLocalSpan(Date.UTC(2026, 11, 16), Date.UTC(2026, 11, 17));
    expect(oneDay).toEqual({ startMs: local(2026, 11, 16), endMs: local(2026, 11, 17) });
    expect(localDayKey(oneDay.startMs)).toBe("2026-12-16");

    const threeDays = allDayLocalSpan(Date.UTC(2026, 11, 16), Date.UTC(2026, 11, 19));
    expect(threeDays).toEqual({ startMs: local(2026, 11, 16), endMs: local(2026, 11, 19) });
  });
});
