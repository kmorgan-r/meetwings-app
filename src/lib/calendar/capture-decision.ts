import { buildSnapshot, type CalendarSnapshot } from "./calendar-snapshot";
import { usablePick } from "./current-meeting";
import type { FetchCurrentMeetingsResult } from "./fetch-current-meetings";
import type { FetchGoogleMeetingsResult } from "./fetch-google-meetings";

/** What a capture-time read writes for the conversation; `null` writes nothing. */
export type SnapshotDecision =
  | { kind: "save"; snapshot: CalendarSnapshot }
  | { kind: "delete" }
  | null;

/** The Google snapshot when Google is `ok` with a usable pick, else null. */
export function googleSnapshot(
  google: FetchGoogleMeetingsResult,
  at: number
): CalendarSnapshot | null {
  if (google.kind !== "ok") return null;
  const pick = usablePick(google.events, at);
  return pick ? buildSnapshot(pick, google.ownAddress, "google") : null;
}

/**
 * Google wins, then Outlook. With no pick, a capture read deletes the older
 * snapshot. A reconnect re-read deletes only when both calendars answered
 * (Google `ok`, Outlook `ok` or `absent`): the capture moment has passed, so a
 * failed read must never remove the snapshot saved at capture.
 */
export function decideSnapshot(
  src: "capture" | "reconnect",
  google: FetchGoogleMeetingsResult,
  outlook: FetchCurrentMeetingsResult | "timeout",
  at: number
): SnapshotDecision {
  const early = googleSnapshot(google, at);
  if (early) return { kind: "save", snapshot: early };
  if (outlook !== "timeout" && outlook.kind === "ok") {
    const pick = usablePick(outlook.events, at);
    if (pick) {
      return { kind: "save", snapshot: buildSnapshot(pick, outlook.ownAddress, "outlook") };
    }
  }
  if (src === "capture") return { kind: "delete" };
  if (google.kind === "ok" && outlook !== "timeout" && outlook.kind !== "error") {
    return { kind: "delete" };
  }
  return null;
}
