import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { rangeEvents, useCalendarRange } from "@/hooks/useCalendarRange";
import type { NotionBadge } from "@/hooks/useNotionQueue";
import type { CalendarSnapshot } from "@/lib/calendar/calendar-snapshot";
import type { SummaryDigest } from "@/lib/database/summary-digest.action";
import { mergeMeetings, type MeetingItem } from "@/lib/meetings/merge-meetings";
import { addLocalDays, weekRange } from "@/lib/meetings/ranges";
import type { ConversationListItem } from "@/types";
import { CalendarErrorLine } from "./CalendarErrorLine";
import { WeekGrid } from "./WeekGrid";
import { WeekGridPanel } from "./WeekGridPanel";

export interface CalendarViewProps {
  conversations: ConversationListItem[];
  snapshots: Map<string, CalendarSnapshot>;
  digests: Map<string, SummaryDigest>;
  /** The page's boundary clock. */
  now: number;
  search: string;
  badges: ReadonlyMap<string, { status: string; count: number }>;
  whoNames: ReadonlyMap<string, string>;
  notionBadges: ReadonlyMap<string, NotionBadge>;
  onSendToOdoo: ((id: string) => Promise<string | null>) | null;
  onSendToNotion: ((id: string) => Promise<string | null>) | null;
}

/**
 * The Calendar view: the week grid and its panel. Mounted only in Calendar
 * mode, so its range read lives exactly as long as the grid is on screen.
 */
export function CalendarView({
  conversations,
  snapshots,
  digests,
  now,
  search,
  badges,
  whoNames,
  notionBadges,
  onSendToOdoo,
  onSendToNotion,
}: CalendarViewProps) {
  const [weekStart, setWeekStart] = useState(() => weekRange(now).startMs);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  // Local midnights, so the range key is stable for the whole week.
  const weekEnd = addLocalDays(weekStart, 7);
  // No keepPrevious: the grid never shows another week's events.
  const cal = useCalendarRange(weekStart, weekEnd);

  // Its own merge and prev ref: the List's items come from another range.
  const prevItemsRef = useRef<MeetingItem[]>([]);
  const items = useMemo(
    () =>
      mergeMeetings(
        {
          conversations,
          snapshots,
          digests,
          google: rangeEvents(cal.google),
          outlook: rangeEvents(cal.outlook),
          now,
        },
        prevItemsRef.current
      ),
    [conversations, snapshots, digests, cal, now]
  );
  useEffect(() => {
    prevItemsRef.current = items;
  }, [items]);

  // The merge holds every recording; the grid and the panel show this week's.
  const weekItems = useMemo(
    () =>
      items.filter(
        (item) => item.startMs < weekEnd && (item.endMs > weekStart || item.startMs >= weekStart)
      ),
    [items, weekStart, weekEnd]
  );

  const goTo = useCallback(
    (startMs: number) => {
      if (startMs === weekStart) return;
      setWeekStart(startMs);
      setSelectedKey(null);
    },
    [weekStart]
  );
  const onPrev = useCallback(() => goTo(addLocalDays(weekStart, -7)), [goTo, weekStart]);
  const onNext = useCallback(() => goTo(weekEnd), [goTo, weekEnd]);
  const onToday = useCallback(() => goTo(weekRange(now).startMs), [goTo, now]);

  return (
    <div className="flex flex-col gap-3">
      <CalendarErrorLine google={cal.google} outlook={cal.outlook} />
      <div className="grid grid-cols-[minmax(0,1fr)_20rem] items-start gap-4">
        <WeekGrid
          items={weekItems}
          weekStartMs={weekStart}
          search={search}
          whoNames={whoNames}
          selectedKey={selectedKey}
          onSelect={setSelectedKey}
          onPrev={onPrev}
          onToday={onToday}
          onNext={onNext}
        />
        <WeekGridPanel
          items={weekItems}
          selectedKey={selectedKey}
          onSelect={setSelectedKey}
          badges={badges}
          whoNames={whoNames}
          notionBadges={notionBadges}
          onSendToOdoo={onSendToOdoo}
          onSendToNotion={onSendToNotion}
        />
      </div>
    </div>
  );
}
