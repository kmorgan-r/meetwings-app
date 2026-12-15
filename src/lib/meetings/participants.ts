import {
  displayOf,
  groupParticipants,
  isTentative,
  type CalendarSnapshot,
  type SnapshotParticipant,
} from "@/lib/calendar/calendar-snapshot";
import { normalizeAddress } from "@/lib/calendar/match-attendees";

export interface ParticipantView {
  label: string;
  you: boolean;
  tentative: boolean;
}

export type ParticipantGroups = ReturnType<typeof groupParticipants<ParticipantView>>;

/**
 * groupAttendees' grouping, with the user labelled "You" and first in team.
 * With no ownAddress match (Outlook's UPN claim), "You" is simply absent.
 */
export function participantGroups(snapshot: CalendarSnapshot): ParticipantGroups {
  const own = snapshot.ownAddress === null ? null : normalizeAddress(snapshot.ownAddress);
  const isOwn = (p: SnapshotParticipant) => own !== null && normalizeAddress(p.address) === own;
  // Reordered before grouping, so the cap on a large team never drops "You".
  const participants = [
    ...snapshot.participants.filter(isOwn),
    ...snapshot.participants.filter((p) => !isOwn(p)),
  ];
  return groupParticipants({ ...snapshot, participants }, (p, you) => ({
    label: you ? "You" : displayOf(p),
    you,
    tentative: isTentative(p.response),
  }));
}

/** Team, then external domains A–Z, then other guests. */
export function flatPeople(groups: ParticipantGroups): ParticipantView[] {
  return [...groups.team, ...groups.external.flatMap((g) => g.people), ...groups.otherGuests];
}

export function participantLine(people: readonly ParticipantView[]): string {
  return people.map((p) => (p.tentative ? `${p.label}?` : p.label)).join(", ");
}
