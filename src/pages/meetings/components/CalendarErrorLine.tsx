import type { CalendarRanges } from "@/hooks/useCalendarRange";
import { GOOGLE_COPY } from "@/lib/calendar/google-errors";
import { OUTLOOK_COPY } from "@/lib/calendar/outlook-errors";

/** One line per calendar that could not be read; nothing when neither failed. */
export function CalendarErrorLine({ google, outlook }: CalendarRanges) {
  return (
    <>
      {google.kind === "error" && (
        <p className="text-sm text-destructive">
          {`Could not read your Google calendar: ${GOOGLE_COPY[google.code]}`}
        </p>
      )}
      {outlook.kind === "error" && (
        <p className="text-sm text-destructive">
          {`Could not read your Outlook calendar: ${OUTLOOK_COPY[outlook.code]}`}
        </p>
      )}
    </>
  );
}
