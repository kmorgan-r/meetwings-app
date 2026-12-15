# Handoff: meetings-calendar-view (design approved, not built)

- **Topic:** Meetings page: List (agenda) + Week grid, calendar names, participants
- **Branch:** `claude/charming-franklin-so64v9`
- **PR:** the pull request that adds this file (docs only, no product code)
- **Spec:** `docs/superpowers/specs/2026-12-15-meetings-calendar-view-design.md`
- **Mockup:** `docs/superpowers/specs/2026-12-15-meetings-calendar-view-mockup.html`
  (open in a browser; the two tabs at the top are the two views)
- **Plan:** not written yet
- **Stage:** brainstorming done, design approved by the user. Next is the
  implementation plan.

## What to do next

1. Read the spec end to end, then the mockup.
2. Write the plan (`superpowers:writing-plans`), or run the `/conduct` pipeline
   against the spec. It takes a committed spec through spec review, plan, plan
   review, implementation and PR.
3. Keep working on this branch, or start a fresh `claude/…` branch from `main`
   once this docs PR is merged.

## What the user asked for (their words, condensed)

> Turn the "Meetings" page into a toggle between the current view and a
> "Calendar" view. Both views should show the summaries (when clicked or
> expanded) and the integrations, as now. You should be able to see past and
> upcoming meetings and who you are meeting with. Right now it takes the AI's
> meeting name; if the calendar event has a name, prioritize the calendar name.
> It must always show the participants, for both the Google and Outlook
> integrations.

## How the design got here (decisions, in order)

1. **First mockups (v1)** showed three options: A, an agenda list; B, a week
   grid; and today's list with participants. The user said:
   > "To me your Agenda is like our current list view. What we need is Agenda
   > (list) + B week grid, but we also need to make sure we can easily see past
   > meeting summaries."

   So the toggle is **List (agenda) | Calendar (week grid)**. The List is
   today's list extended with an Upcoming section.
2. **The v2 mockup** added easy access to past summaries:
   - a one-line summary on every recorded List row;
   - in the grid, a hover preview, a "This week's summaries" panel when nothing
     is selected, and click for full details.

   User: **"V2 looks right."**
3. **Backfill was ruled out.** I asked whether older recordings should be
   matched to the calendar by time and renamed. User:
   > "Don't worry about past meetings, let's focus on the new ones."

   Recordings made before this ships keep their names and get no participants.
   Past calendar events still show in the views (live calendar data, not
   backfill). The user was told this and did not object.
4. **Approach A** was chosen: read the calendars live for the dates on screen,
   with an in-memory cache. Background SQLite sync (B) was rejected as about
   double the work. The user asked "Will A hurt performance?" and was told:
   - each read is 2 HTTP calls of about 0.3–1 s, made from Rust;
   - reads happen only while the page is open, never in the background;
   - the real risk is one-line summaries loaded one query per row, and they
     must use one batched query.

   The user then said **yes**, and asked for this handoff and a PR with the
   design doc.

## Key findings from the code (details and paths are in the spec)

- **Upcoming meetings need a new read.** Today the calendar is read only ±15 min
  around now, at recording start, to match the current meeting. The Rust calls
  already take a start and end, but cap at 50 events with no paging.
- **Only Google recordings store calendar data.** `useGoogleMeetingCapture`
  saves a `CalendarSnapshot` (name, participants, times) for Google, and only
  when exactly one event matched. Outlook is read at that moment only for the
  Notion auto-tick and is never saved. Outlook recordings have no participants
  today.
- **Titles have a provenance column, `title_source`.** It is free TEXT, with
  every automatic writer guarded by `= 'auto'`. A new `'calendar'` value slots
  in between `'manual'` and `'auto'` with no migration.
- **Notion already prefers the event name and lists snapshot attendees**
  (`src/lib/notion/send.ts:303`). Saving Outlook snapshots improves Outlook
  meetings' Notion pages too, which is intended.
- **The Meetings List is unpaged and wrapped in `React.memo` boundaries.** These
  must not be broken. See the comments in `ConversationList.tsx`,
  `ConversationRow.tsx` and `src/pages/meetings/index.tsx`, including the
  leaf-path import rule the page's tests depend on.

## Calls made without asking the user

The spec lists 16 of these at its end ("Calls made without asking the user").
Calls 11–16 came from a pre-plan review: a fresh reader checked the spec against
the code and raised four gaps.
- **Unlinked recordings vs "Not recorded" twins:** an unlinked recording that
  overlaps a calendar event made the page show the event as "Not recorded".
- **Outlook declined/tentative:** Outlook had no declined or tentative data.
- **Reconnect re-read:** the Google reconnect re-read could delete an Outlook
  snapshot.
- **The "AI suggested" line:** the mockup's line was missing from the spec.

All four were settled in the spec without changing what the user approved.

The user has not reviewed that list of 16 item by item. They approved the
direction, the mockup and approach A. If one of those calls turns out to matter
during planning, ask rather than assume.

## Not in scope

These are listed in the spec's Non-goals:
- backfilling old recordings;
- month or day views;
- editing calendar events;
- shared or secondary calendars;
- Odoo note titles;
- the meeting card, auto-select and the Odoo calendar proposal;
- offline or background sync.
