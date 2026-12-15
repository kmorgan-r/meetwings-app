import { memo, useMemo } from "react";
import { Button } from "@/components";
import { matchesSearch, type DayGroup } from "@/lib/meetings/merge-meetings";
import { CalendarRow } from "./CalendarRow";
import { DayHeading } from "./DateGroup";

export interface UpcomingSectionProps {
  /** splitList's `upcoming`: soonest day first, all-day items first in a day. */
  groups: DayGroup[];
  search: string;
  canShowMore: boolean;
  onShowMore: () => void;
  /** `YYYY-MM-DD` of the page's clock, for the "Today" heading. */
  todayKey: string;
}

/**
 * The calendar meetings still to come, above the past list. Search filters it
 * the same way as the past list and drops days left empty; the heading and
 * "Show more upcoming" stay.
 */
function UpcomingSectionInner({ groups, search, canShowMore, onShowMore, todayKey }: UpcomingSectionProps) {
  const shown = useMemo(() => {
    const term = search.toLowerCase();
    if (term === "") return groups;
    return groups
      // Calendar-only items: no conversation, so no who name to match.
      .map((g) => ({ dayKey: g.dayKey, items: g.items.filter((item) => matchesSearch(item, term)) }))
      .filter((g) => g.items.length > 0);
  }, [groups, search]);

  return (
    <section aria-label="Upcoming" className="flex flex-col gap-3">
      <p className="text-sm font-medium select-none">Upcoming</p>
      {shown.map((group) => (
        <div key={group.dayKey} className="flex flex-col gap-3">
          <DayHeading dayKey={group.dayKey} isToday={group.dayKey === todayKey} />
          <div className="grid grid-cols-1 gap-3">
            {group.items.map((item) => (
              <CalendarRow
                key={item.key}
                itemKey={item.key}
                title={item.title}
                startMs={item.startMs}
                endMs={item.endMs}
                isAllDay={item.isAllDay}
                kind="upcoming"
                sourceLabel={item.sourceLabel}
                participantsJson={JSON.stringify(item.people)}
              />
            ))}
          </div>
        </div>
      ))}
      {canShowMore && (
        <Button size="sm" variant="ghost" className="self-start" onClick={onShowMore}>
          Show more upcoming
        </Button>
      )}
    </section>
  );
}

export const UpcomingSection = memo(UpcomingSectionInner);
