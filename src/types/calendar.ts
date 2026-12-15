import type { OdooContact } from "./odoo";

/** Every failure this feature can surface. Mirrors OdooErrorCode's shape. */
export type GraphErrorCode =
  | "GRAPH_NOT_CONNECTED"
  | "GRAPH_CONSENT_REQUIRED"
  | "GRAPH_AUTH_CANCELLED"
  | "GRAPH_AUTH_EXPIRED"
  | "GRAPH_AUTH_REJECTED"
  | "GRAPH_BAD_RESPONSE"
  | "GRAPH_THROTTLED"
  | "GRAPH_NETWORK"
  | "GRAPH_NO_KEYCHAIN";

/** Every failure the Google calendar read can surface. Bare codes from Rust. */
export type GoogleErrorCode =
  | "GOOGLE_NOT_CONNECTED"
  | "GOOGLE_CONSENT_REQUIRED"
  | "GOOGLE_AUTH_CANCELLED"
  | "GOOGLE_AUTH_EXPIRED"
  | "GOOGLE_AUTH_REJECTED"
  | "GOOGLE_BAD_RESPONSE"
  | "GOOGLE_THROTTLED"
  | "GOOGLE_NETWORK"
  | "GOOGLE_NO_KEYCHAIN";

/**
 * Graph puts rooms and equipment in the same `attendees[]` array as people,
 * distinguished only by `type: "resource"`. They are dropped before any rule
 * sees them - see participantsOf.
 *
 * NOT EXHAUSTIVE, on purpose - documented here rather than widened, because
 * widening it (e.g. to `AttendeeType | (string & {})`) would cost every
 * existing call site (matches, tests, mocks) the autocomplete and typo
 * protection these three known values give, for a risk that is narrow and
 * specific: mod.rs deliberately keeps `r#type` a plain `String`, so an
 * unknown value from Graph forwards verbatim rather than failing the whole
 * response (see the comment there), and calendar.rs forwards it unchanged
 * too. `participantsOf`'s only read of this field is `type === "resource"`,
 * which is safe against a value outside this union - but an EXHAUSTIVE
 * `switch` with an `assertNever` default, added later, would throw on
 * exactly the value Rust forwards by design. Do not write one over this
 * type; treat any value other than the three below as "not a resource".
 */
export type AttendeeType = "required" | "optional" | "resource";

export interface CalendarParticipant {
  address: string;
  name: string | null;
  type: AttendeeType;
  /**
   * Graph carries the organizer in a separate `organizer` property and
   * generally does NOT repeat them in `attendees`. Rust unions both; this flag
   * says which side a participant came from.
   */
  isOrganizer: boolean;
  /** The provider's per-guest response, raw: Google responseStatus, Graph status.response (organizer stays null). */
  response?: string | null;
}

/**
 * One event, already normalized by Rust.
 *
 * `startMs`/`endMs` are epoch milliseconds, NOT strings. Graph sends
 * `dateTime` with no offset suffix alongside a separate `timeZone`, so
 * `new Date(ev.start.dateTime)` in the webview reads it as LOCAL time and
 * shifts the entire acceptance window by the UTC offset.
 */
export interface CalendarEvent {
  id: string;
  subject: string | null;
  startMs: number;
  endMs: number;
  isCancelled: boolean;
  isAllDay: boolean;
  /** The signed-in user's own responseStatus.response, verbatim from Graph. */
  ownResponse: string;
  /** Graph showAs, verbatim; Google leaves it null. */
  showAs?: string | null;
  /** Google eventType (e.g. workingLocation, outOfOffice); Graph leaves it null. */
  eventType?: string | null;
  /** organizer + attendees, unfiltered and undeduped. participantsOf does both. */
  participants: CalendarParticipant[];
  /** Google: Meet link present; Graph: always false. */
  hasMeetLink: boolean;
}

/**
 * NO TOKEN FIELD, EVER. src-tauri/src/graph/mod.rs carries a cargo test that
 * fails if any exposed command's return struct gains a credential field.
 */
export interface GraphStatus {
  connected: boolean;
  /** true when no keychain service was available and the connection is session-only. */
  sessionOnly: boolean;
}

/**
 * Return of `google_connect`. NO TOKEN FIELD, EVER (same cargo test covers it).
 * `name` is the Google profile name, used once to fill a blank Notion name.
 */
export interface GoogleConnectResult {
  connected: boolean;
  sessionOnly: boolean;
  name: string | null;
}

export interface CurrentMeetings {
  /**
   * The preferred_username (falling back to upn) claim of the ID token, or
   * null when neither is present. BEST-EFFORT by design: both claims are
   * UPN-shaped and in many tenants differ from the primary SMTP address in
   * `attendees[]`. When it resolves to nothing the user's own row is proposed
   * like any other - a visible row they can uncheck, never a silent drop.
   */
  ownAddress: string | null;
  events: CalendarEvent[];
}

/* ----------------------------------------------------------------------------
 * Everything below is shared between `src/lib/calendar/`, `src/hooks/` and
 * `src/pages/`, so it lives HERE rather than in whichever module happens to
 * produce it.
 *
 * That placement is load-bearing, not tidiness. The obvious alternative -
 * declaring `MatchResult` in match-attendees.ts and `CalendarProposalState` in
 * useCalendarProposal.ts - has `src/pages/` and `src/hooks/` importing types out
 * of each other: CalendarProposal.tsx and ContactPicker.tsx would both pull the
 * state union out of the hook, while the hook depends on nothing but @/types and
 * @/lib. Those edges are all `import type`, so they erase at build and the
 * runtime graph stays acyclic - but widening any one of them to a value import
 * later makes it real, and nothing in this repo has a page importing a type back
 * out of a hook.
 * ------------------------------------------------------------------------- */

export interface AttendeeMatch {
  participant: CalendarParticipant;
  contact: OdooContact;
}

export interface UnmatchedAttendee {
  participant: CalendarParticipant;
  /**
   * `archived` is NOT a softer `no-contact`: the record exists, it is just not
   * somewhere new notes should land. The two render differently.
   */
  reason: "no-contact" | "archived";
}

export interface ExcludedAttendee {
  participant: CalendarParticipant;
  /** Excluded from the PROPOSAL, not from what the user may select by hand. */
  reason: "self" | "colleague";
}

export interface MatchResult {
  matched: AttendeeMatch[];
  unmatched: UnmatchedAttendee[];
  excluded: ExcludedAttendee[];
}

export type CurrentMeeting =
  | { kind: "one"; event: CalendarEvent }
  | { kind: "several"; candidates: CalendarEvent[] }
  | { kind: "none" };

export interface CandidateSummary {
  id: string;
  subject: string | null;
  startMs: number;
  endMs: number;
}

export type CalendarProposalState =
  /**
   * Popover closed, or reset. Usually the region is not reserved - but NOT
   * always: an Odoo instance change resets to `idle` while the picker stays
   * open (useCalendarProposal.ts's `odoo-instance-changed` listener), and in
   * that case `present` can still be `true`. The hook deliberately does not
   * refetch to fill it: `useOdooTarget`'s `handleInstanceChanged`
   * (useOdooTarget.ts:652-690) clears `target` and the disclosure cache on an
   * instance change, but never touches `cache` - the contact list `contacts`
   * is read from - so `contacts` still holds the OUTGOING instance's rows,
   * at the same array reference, until the resync that follows resolves. A
   * refetch here would match the new instance's meeting against that stale
   * cache. The region stays reserved but empty until the picker next closes
   * and reopens. Task 14 must render this deliberately, not discover it.
   */
  | { kind: "idle" }
  | { kind: "loading" }
  /**
   * DYNAMICALLY absent: connected, the call ran, no current meeting. Occupies
   * the reserved region, because it resolves after open.
   */
  | { kind: "no-meeting" }
  | { kind: "several"; candidates: CandidateSummary[] }
  | {
      kind: "proposal";
      eventId: string;
      subject: string | null;
      matched: AttendeeMatch[];
      unmatched: UnmatchedAttendee[];
    }
  | { kind: "error"; code: GraphErrorCode };
