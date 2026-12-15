import { useState, type ReactNode } from "react";
import moment from "moment";
import { Popover, PopoverAnchor, PopoverContent } from "@/components";
import type { MeetingItem } from "@/lib/meetings/merge-meetings";
import { ParticipantsLine } from "./CalendarRow";

/** "Mon, Dec 14 · 09:00 – 10:00", or "Mon, Dec 14 · All day". */
export function MeetingWhen({ item }: { item: Pick<MeetingItem, "startMs" | "endMs" | "isAllDay"> }) {
  const day = moment(item.startMs).format("ddd, MMM D");
  if (item.isAllDay) return `${day} · All day`;
  return `${day} · ${moment(item.startMs).format("HH:mm")} – ${moment(item.endMs).format("HH:mm")}`;
}

/**
 * A preview of one grid block on hover. Controlled and anchored, not a
 * PopoverTrigger: the trigger toggles on click, and a click on a block selects it.
 */
export function MeetingHoverCard({ item, children }: { item: MeetingItem; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const recording = item.kind === "recording";
  return (
    <Popover open={open}>
      <PopoverAnchor asChild onPointerEnter={() => setOpen(true)} onPointerLeave={() => setOpen(false)}>
        {children}
      </PopoverAnchor>
      <PopoverContent
        side="right"
        align="start"
        // Hovering never steals focus, and the card never catches the pointer back from its block.
        onOpenAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={() => setOpen(false)}
        className="pointer-events-none flex w-80 flex-col gap-2 p-3 text-xs"
      >
        <p className="text-sm font-medium">{item.title}</p>
        <p className="text-muted-foreground">
          <MeetingWhen item={item} />
        </p>
        <ParticipantsLine json={JSON.stringify(item.people)} fromTranscript={item.participantsFromTranscript} />
        {recording && item.summaryLine !== "" && (
          <p className="rounded-md bg-muted p-2 text-muted-foreground">{item.summaryLine}</p>
        )}
        {recording && item.actionItems.length > 0 && (
          <div>
            <p className="font-medium">Action items</p>
            <ul className="list-disc pl-4 text-muted-foreground">
              {item.actionItems.map((action, i) => (
                <li key={i}>{action}</li>
              ))}
            </ul>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
