import { vi } from "vitest";
import type { CalendarRanges } from "@/hooks/useCalendarRange";
import type { CalendarSnapshot } from "@/lib/calendar/calendar-snapshot";
import type { SummaryDigest } from "@/lib/database/summary-digest.action";

/*
  Module factories for the Meetings page's calendar and batched-read leaves,
  defaulting to "no calendar, no snapshots, no digests". Use as

    vi.mock(path, async () => (await import("./helpers/meetings-page-mocks")).<name>);

  Every function is a vi.fn(), so a suite can override one per test, and
  `mockReset()` brings its default back.
*/

// importActual, not a static import: the static one would resolve to the mock
// this file builds.
const actualRange = await vi.importActual<typeof import("@/hooks/useCalendarRange")>(
  "@/hooks/useCalendarRange"
);

/** One object for every render, so the page's merge input keeps its identity. */
export const ABSENT_RANGES: CalendarRanges = {
  google: { kind: "absent" },
  outlook: { kind: "absent" },
};

export const calendarRangeModule = {
  useCalendarRange: vi.fn(
    (_startMs: number, _endMs: number, _opts?: { keepPrevious?: boolean }): CalendarRanges =>
      ABSENT_RANGES
  ),
  rangeEvents: vi.fn(actualRange.rangeEvents),
  resetCalendarRangeCache: vi.fn(),
};

export const calendarSnapshotActionModule = {
  listCalendarSnapshots: vi.fn(
    async (): Promise<Map<string, CalendarSnapshot> | null> => new Map()
  ),
  saveCalendarSnapshot: vi.fn(async () => {}),
  deleteCalendarSnapshot: vi.fn(async () => {}),
  getCalendarSnapshot: vi.fn(async (): Promise<CalendarSnapshot | null> => null),
  snapshotJsonForSpan: vi.fn(async (): Promise<string | null> => null),
};

export const summaryDigestModule = {
  listSummaryDigests: vi.fn(async (): Promise<Map<string, SummaryDigest> | null> => new Map()),
};
