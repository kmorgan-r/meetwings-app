import { Fragment, memo, useMemo } from "react";
import moment from "moment";
import { Badge, Card } from "@/components";
import { useNow } from "@/hooks/useNow";
import type { ParticipantView } from "@/lib/meetings/participants";
import { addLocalDays, startOfLocalDay } from "@/lib/meetings/ranges";
import { cn } from "@/lib/utils";

const SOURCES = { G: "Google Calendar", O: "Outlook" } as const;

/** Small "G" / "O" glyphs for the provider(s) an item came from. */
export function SourceIcons({ label }: { label: "" | "G" | "O" | "GO" }) {
  return (
    <>
      {([...label] as ("G" | "O")[]).map((letter) => (
        <span
          key={letter}
          aria-label={SOURCES[letter]}
          title={SOURCES[letter]}
          className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm border text-[10px] font-medium text-muted-foreground"
        >
          {letter}
        </span>
      ))}
    </>
  );
}

/** Tentative guests in italics with "?"; nothing when the list is empty. */
export function ParticipantsLine({ json, fromTranscript = false }: { json: string; fromTranscript?: boolean }) {
  const people = useMemo(() => JSON.parse(json) as ParticipantView[], [json]);
  if (people.length === 0) return null;
  return (
    <p className="truncate text-xs text-muted-foreground">
      {people.map((p, i) => (
        <Fragment key={i}>
          {i > 0 && ", "}
          {p.tentative ? <em>{p.label}?</em> : <span>{p.label}</span>}
        </Fragment>
      ))}
      {fromTranscript && " · from transcript"}
    </p>
  );
}

function pillText(startMs: number, endMs: number, isAllDay: boolean, now: number): string {
  if (isAllDay) return "All day";
  // Until the page re-splits it to Not recorded at the next boundary.
  if (now >= endMs) return "Ended";
  if (startMs <= now) return "Now";
  const tomorrow = addLocalDays(startOfLocalDay(now), 1);
  if (startMs >= tomorrow) return "Upcoming";
  const minutes = Math.ceil((startMs - now) / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `In ${m} min`;
  return m === 0 ? `In ${h} h` : `In ${h} h ${m} min`;
}

function RelativePill({ startMs, endMs, isAllDay }: { startMs: number; endMs: number; isAllDay: boolean }) {
  const now = useNow(60_000);
  return (
    <Badge variant="outline" className="text-xs">
      {pillText(startMs, endMs, isAllDay, now)}
    </Badge>
  );
}

export interface CalendarRowProps {
  itemKey: string;
  title: string;
  startMs: number;
  endMs: number;
  isAllDay: boolean;
  kind: "upcoming" | "notRecorded";
  sourceLabel: "" | "G" | "O" | "GO";
  participantsJson: string;
}

/** A calendar event with no recording: no rename, badges or buttons. */
function CalendarRowInner({
  itemKey,
  title,
  startMs,
  isAllDay,
  endMs,
  kind,
  sourceLabel,
  participantsJson,
}: CalendarRowProps) {
  const notRecorded = kind === "notRecorded";
  return (
    <Card
      data-calendar-item={itemKey}
      className={cn(
        "shadow-none select-none gap-0 !bg-black/5 dark:!bg-white/5",
        // All-day rows are thin, like Not recorded ones.
        notRecorded || isAllDay ? "p-2" : "p-4",
        notRecorded && "opacity-60"
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-1">
            {/* An Upcoming all-day row says so in its pill. */}
            {(notRecorded || !isAllDay) && (
              <span className="shrink-0 text-xs text-muted-foreground">
                {isAllDay ? "All day" : moment(startMs).format("hh:mm A")}
              </span>
            )}
            <p className="line-clamp-1 text-sm">{title}</p>
            <SourceIcons label={sourceLabel} />
          </div>
          <ParticipantsLine json={participantsJson} />
        </div>
        {notRecorded ? (
          <Badge variant="outline" className="text-xs">
            Not recorded
          </Badge>
        ) : (
          <RelativePill startMs={startMs} endMs={endMs} isAllDay={isAllDay} />
        )}
      </div>
    </Card>
  );
}

export const CalendarRow = memo(CalendarRowInner);
