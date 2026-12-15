import { memo, useLayoutEffect, useMemo, useRef } from "react";
import moment from "moment";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Button } from "@/components";
import { useNow } from "@/hooks/useNow";
import { matchesSearch, type MeetingItem } from "@/lib/meetings/merge-meetings";
import type { ParticipantView } from "@/lib/meetings/participants";
import { addLocalDays, localDayKey, startOfLocalDay } from "@/lib/meetings/ranges";
import {
  daySegments,
  initialScrollMinute,
  layoutLanes,
  visibleDays,
  type Segment,
} from "@/lib/meetings/week-layout";
import { cn } from "@/lib/utils";
import { MeetingHoverCard } from "./MeetingHoverCard";

const HOUR_PX = 64;
const MIN_PX = HOUR_PX / 60;
const MIN_BLOCK_PX = 20;
const HOUR_LINES = `repeating-linear-gradient(to bottom, transparent 0 ${HOUR_PX - 1}px, var(--border) ${HOUR_PX - 1}px ${HOUR_PX}px)`;

type BlockState = "recorded" | "adhoc" | "missed" | "upcoming";

function stateOf(item: MeetingItem): BlockState {
  // A recording with no calendar source is one no event was linked to.
  if (item.kind === "recording") return item.sourceLabel === "" ? "adhoc" : "recorded";
  return item.kind === "upcoming" ? "upcoming" : "missed";
}

// Translucent palette tints over the theme background, so light and dark both read.
const STATE_CLASS: Record<BlockState, string> = {
  recorded: "bg-green-500/15 border-green-500/50 text-green-900 dark:text-green-100",
  adhoc: "bg-violet-500/15 border-violet-500/50 border-dashed text-violet-900 dark:text-violet-100",
  missed:
    "bg-muted bg-[repeating-linear-gradient(45deg,transparent_0_6px,var(--border)_6px_12px)] border-border text-muted-foreground",
  upcoming: "bg-blue-500/15 border-blue-500/50 text-blue-900 dark:text-blue-100",
};

const initials = (label: string) =>
  label
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0].toUpperCase())
    .join("");

/** Up to 3 initials circles plus "+N"; "You" is left out. */
export function Avatars({ people }: { people: readonly ParticipantView[] }) {
  const others = people.filter((p) => !p.you);
  if (others.length === 0) return null;
  return (
    <span className="flex items-center">
      {others.slice(0, 3).map((p, i) => (
        <span
          key={i}
          data-testid="avatar"
          title={p.label}
          className="-mr-1 inline-flex size-4 items-center justify-center rounded-full border border-background bg-muted text-[8px] font-semibold text-foreground"
        >
          {initials(p.label)}
        </span>
      ))}
      {others.length > 3 && <span className="ml-2 text-[10px]">{`+${others.length - 3}`}</span>}
    </span>
  );
}

/** The red now-line, on today's column only; its own minute clock re-renders nothing else. */
function NowLine({ dayStartMs }: { dayStartMs: number }) {
  const now = useNow(60_000);
  if (startOfLocalDay(now) !== dayStartMs) return null;
  const d = new Date(now);
  return (
    <div
      data-now-line
      className="pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-destructive"
      style={{ top: (d.getHours() * 60 + d.getMinutes()) * MIN_PX }}
    />
  );
}

export interface WeekGridProps {
  items: MeetingItem[];
  weekStartMs: number;
  search: string;
  /** Conversation id -> Odoo contact name; searchable, as in the List. */
  whoNames: ReadonlyMap<string, string>;
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onPrev: () => void;
  onToday: () => void;
  onNext: () => void;
}

interface Placed {
  item: MeetingItem;
  segment: Segment;
}

function WeekGridInner({
  items,
  weekStartMs,
  search,
  whoNames,
  selectedKey,
  onSelect,
  onPrev,
  onToday,
  onNext,
}: WeekGridProps) {
  const { days, allDay, timed, lanes } = useMemo(() => {
    const shown = items.filter((item) => item.inGrid);
    const days = visibleDays(weekStartMs, shown);
    const allDay: Placed[] = [];
    const timed: Placed[] = [];
    for (const item of shown) {
      for (const segment of daySegments(item, days)) (item.isAllDay ? allDay : timed).push({ item, segment });
    }
    return { days, allDay, timed, lanes: layoutLanes(timed.map((p) => p.segment)) };
  }, [items, weekStartMs]);

  const scrollMinute = useMemo(() => initialScrollMinute(timed.map((p) => p.segment)), [timed]);
  const scrollRef = useRef<HTMLDivElement>(null);
  // On mount and on a week change; again only if an earlier meeting arrives with the week's read.
  useLayoutEffect(() => {
    // A little above the first hour, so its label is not cut in half.
    if (scrollRef.current) scrollRef.current.scrollTop = Math.max(0, scrollMinute * MIN_PX - 8);
  }, [weekStartMs, scrollMinute]);

  const columns = { gridTemplateColumns: `3rem repeat(${days.length}, minmax(0, 1fr))` };

  const blockClass = (item: MeetingItem) =>
    cn(
      "overflow-hidden rounded-md border text-left text-[11px] leading-tight",
      STATE_CLASS[stateOf(item)],
      item.key === selectedKey && "z-20 ring-2 ring-foreground",
      search !== "" && !matchesSearch(item, search, whoNames) && "opacity-30"
    );

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-2">
        <Button size="icon" variant="outline" className="size-8" aria-label="Previous week" onClick={onPrev}>
          <ChevronLeftIcon className="size-4" />
        </Button>
        <Button size="sm" variant="outline" onClick={onToday}>
          Today
        </Button>
        <Button size="icon" variant="outline" className="size-8" aria-label="Next week" onClick={onNext}>
          <ChevronRightIcon className="size-4" />
        </Button>
        <span className="text-sm font-semibold">
          {`${moment(weekStartMs).format("MMM D")} – ${moment(addLocalDays(weekStartMs, 6)).format("MMM D, YYYY")}`}
        </span>
      </div>

      <div className="overflow-hidden rounded-xl border">
        <div className="grid border-b text-xs text-muted-foreground" style={columns}>
          <div />
          {days.map((day) => (
            <div key={day} className="border-l px-1 py-2 text-center">
              {moment(day).format("ddd D")}
            </div>
          ))}
        </div>

        <div className="grid min-h-7 border-b" style={columns}>
          <div className="flex items-center justify-center text-[10px] text-muted-foreground">all day</div>
          {days.map((day, dayIndex) => (
            <div key={day} className="flex min-w-0 flex-col gap-0.5 border-l p-0.5">
              {allDay
                .filter((p) => p.segment.dayIndex === dayIndex)
                .map(({ item, segment }) => (
                  <MeetingHoverCard key={segment.key} item={item}>
                    <button
                      type="button"
                      data-grid-item={item.key}
                      data-state={stateOf(item)}
                      className={cn(blockClass(item), "truncate px-1.5 py-0.5")}
                      onClick={() => onSelect(item.key)}
                    >
                      {item.title}
                    </button>
                  </MeetingHoverCard>
                ))}
            </div>
          ))}
        </div>

        <div ref={scrollRef} data-grid-scroll className="max-h-[560px] overflow-y-auto">
          <div className="grid" style={columns}>
            <div className="relative" style={{ height: 24 * HOUR_PX }}>
              {Array.from({ length: 24 }, (_, h) => (
                <div
                  key={h}
                  className="absolute right-1 -translate-y-1/2 text-[10px] text-muted-foreground first:translate-y-0"
                  style={{ top: h * HOUR_PX }}
                >
                  {`${String(h).padStart(2, "0")}:00`}
                </div>
              ))}
            </div>
            {days.map((day, dayIndex) => (
              <div
                key={day}
                data-grid-day={localDayKey(day)}
                className="relative border-l"
                style={{ height: 24 * HOUR_PX, backgroundImage: HOUR_LINES }}
              >
                {timed
                  .filter((p) => p.segment.dayIndex === dayIndex)
                  .map(({ item, segment }) => {
                    const lane = lanes.get(segment.key) ?? { lane: 0, lanes: 1 };
                    const roomy = segment.endMin - segment.startMin >= 30;
                    return (
                      <MeetingHoverCard key={segment.key} item={item}>
                        <button
                          type="button"
                          data-grid-item={item.key}
                          data-state={stateOf(item)}
                          className={cn(blockClass(item), "absolute flex flex-col gap-0.5 px-1.5 py-0.5")}
                          style={{
                            top: segment.startMin * MIN_PX,
                            height: Math.max(MIN_BLOCK_PX, (segment.endMin - segment.startMin) * MIN_PX - 2),
                            left: `calc(${(lane.lane / lane.lanes) * 100}% + 2px)`,
                            width: `calc(${100 / lane.lanes}% - 4px)`,
                          }}
                          onClick={() => onSelect(item.key)}
                        >
                          {/* shrink-0: a truncated line may otherwise shrink to nothing in a short block. */}
                          <span className="shrink-0 truncate font-semibold">{item.title}</span>
                          {roomy && (
                            <>
                              <span className="shrink-0 truncate opacity-80">
                                {`${moment(item.startMs).format("HH:mm")} – ${moment(item.endMs).format("HH:mm")}`}
                              </span>
                              <Avatars people={item.people} />
                            </>
                          )}
                        </button>
                      </MeetingHoverCard>
                    );
                  })}
                <NowLine dayStartMs={day} />
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">
        {(
          [
            ["recorded", "Recorded"],
            ["adhoc", "Recorded, no calendar event"],
            ["missed", "Past, not recorded"],
            ["upcoming", "Upcoming"],
          ] as const
        ).map(([state, label]) => (
          <span key={state} className="flex items-center gap-1">
            <span className={cn("inline-block h-2.5 w-3 rounded-sm border", STATE_CLASS[state])} />
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

export const WeekGrid = memo(WeekGridInner);
