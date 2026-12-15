# Meetings page: List (agenda) and Week grid, with calendar names and participants

Date: 2026-12-15. Branch: `claude/charming-franklin-so64v9`.
Mockup (approved as "v2"): `docs/superpowers/specs/2026-12-15-meetings-calendar-view-mockup.html`.
Open it in a browser and switch between the two tabs at the top.

## Why

The Meetings page (`src/pages/meetings/index.tsx`) lists past conversations only.
It shows no upcoming meetings and does not say who a meeting was with, except
for the one Odoo contact in the Odoo badge. Its names usually come from the AI,
even when the calendar event had a perfectly good name.

The user wants to open Meetwings and see, in one place, past and upcoming
meetings, who each one is with, and the summaries of past ones. They want this
for Google and Outlook calendars alike.

## What the user sees

The Meetings page gets a two-way toggle: **List | Calendar**. Everything above
the list on today's page stays where it is: the Odoo queue strip, the Notion
section, the notices and the setup nudge.

### List (agenda)

Today's list, extended. See the mockup's "List (agenda)" tab.

- **Upcoming** section at the top: the rest of today plus the next 7 days, from
  the connected calendars, soonest first and grouped by day. Each row shows the
  time, the calendar name, a G (Google) or O (Outlook) icon, the participants and
  a pill: "In 1 h 40 min" for today, "Upcoming" for later days. All-day events
  show as a thin row at the top of their day. "Show more upcoming" adds 7 more
  days.
- **Past** section below: every conversation, exactly as listed today, plus
  calendar meetings from the last 14 days that were not recorded. Grouped by day,
  newest first.
  - **Recorded rows** keep everything a row has today: rename, the Odoo and
    Notion badges and send buttons, the message count, and "Show summary", which
    expands the summary in place. New on every row:
    - a participants line;
    - a **one-line summary** that needs no click (cut with an ellipsis);
    - a G/O icon when the recording is linked to a calendar event.
  - **Past calendar meetings that were not recorded** are dimmed and more
    compact, with a "Not recorded" pill. They have no badges and no buttons.
- Search covers titles, Odoo "who" names, and participant names and addresses,
  for recordings and calendar meetings alike.

### Calendar (week grid)

See the mockup's "Week grid" tab.

- A toolbar with ‹ / Today / › and the week's dates.
- One column per weekday, Mon–Fri. Saturday and Sunday get a column only in a
  week where an event falls on them.
- An all-day row above the hours. Hours run top to bottom; the view opens
  scrolled to 08:00, or to the earliest event if that is earlier.
- A red line marks now on today's column.
- Each meeting is a block at its time, coloured by state:
  - recorded (green);
  - recorded with no calendar event (violet, dashed);
  - past and not recorded (grey, hatched);
  - upcoming (blue).
  Blocks tall enough show the time and up to 3 participant avatars plus "+N".
  Meetings that overlap in time sit side by side in the column.
- **Hover** over a block to see a preview card: the name, time and participants.
  A recorded meeting's card also shows its summary paragraph and up to 3 action
  items.
- **The right-hand panel**:
  - With nothing selected, it lists **this week's summaries**: every recording
    in the visible week that has a summary, newest first, each with its day,
    time, avatars and a 2-line summary. Clicking one selects it.
  - Clicking a block, or a summary in the list, shows its full details: the
    participants grouped as Team / company / Guests, the Odoo and Notion badges
    and send buttons, and the full summary. A "← This week's summaries" button
    goes back.
- Search dims the blocks that don't match.
- A conversation that is not linked to a calendar event appears in the grid
  only if it has a meeting summary. This keeps quick AI chats ("What should I
  say?") out of the grid. They still appear in the List.

### Shared rules

- **Participants:**
  - They come from the calendar event: the organizer plus attendees, with rooms
    and declined guests removed (`participantsOf` and `buildSnapshot` in
    `src/lib/calendar/`).
  - They are grouped like `groupAttendees` (`src/lib/calendar/calendar-snapshot.ts`):
    Team (your domain), then companies by domain A–Z, then free-mail guests.
    "You" is always first.
  - Tentative guests show in italics with "?".
  - This must hold for Outlook as well as Google. Today the Graph parser sets
    `response: None` for everyone (`src-tauri/src/graph/calendar.rs`, around
    lines 187 and 209), so nothing is filtered or marked tentative for Outlook.
    Parse Graph `attendees[].status.response` into `response`, and add a cargo
    test. The organizer has no status, so leave it `None`.
  - A recorded meeting shows tentative too. `SnapshotParticipant` gains an
    optional `response: string | null`. `buildSnapshot` copies it, and
    `parseSnapshot` reads it when it is a string and leaves it `null` otherwise,
    so older snapshots and the copies stored with Notion sends still parse.
  - A recording with no calendar event shows the names from its summary's
    `participants`, marked "from transcript". With no summary either, it shows
    nothing.
- **Name priority:** your manual rename, then the calendar event's name, then
  the summary or AI name. See "Calendar name becomes the title" below.
- **Integrations** (Odoo and Notion badges and send buttons) appear on recordings
  only, never on calendar-only meetings.
- **Calendars read:** the primary Google calendar and the default Outlook
  calendar. These are the same ones read today (`calendars/primary/events` in
  `src-tauri/src/google/calendar.rs`, `/me/calendarView` in
  `src-tauri/src/graph/calendar.rs`).
- **Same meeting on both calendars:** if one event appears on both Google and
  Outlook with the same start, end and name (case-insensitive, trimmed), it shows
  once, with both icons.
- **Which calendar events show:** cancelled events and events you declined are
  hidden. All-day events show in the all-day row or line. Timed events with fewer
  than 2 participants (focus time, reminders) are hidden, the same as
  `isMeetingEvent` in `src/lib/calendar/current-meeting.ts`. Google
  working-location and out-of-office entries are hidden too, so they do not
  fill the all-day row. This may need `eventType` added to `EVENT_FIELDS`; the
  builder decides how.
- **No calendar connected:** both views show recordings only. The List looks like
  today's list plus the one-line summaries. The grid places recordings at their
  recorded times.
- **Calendar read fails:** recordings still show. A short line above the view
  names the calendar that could not be read and why, using the existing error
  codes (`GoogleErrorCode`, `GraphErrorCode` in `src/types/calendar.ts`).
- The toggle remembers the last view (a new key in `STORAGE_KEYS`).

## Goals

- **G1.** In both views you can see past and upcoming meetings, and who each one
  is with, for Google and Outlook.
- **G2.** Past summaries are one step away. In the List they are on every row,
  with the full summary one click away. In the grid they show on hover, in the
  panel's weekly list, and on click.
- **G3.** A new recording linked to a calendar event is named after the event,
  unless you rename it by hand.
- **G4.** New recordings from Outlook meetings get participants, the same as
  Google recordings do today.
- **G5.** Today's List features keep working unchanged: rename, Odoo and Notion
  badges and send buttons, search, the queue strip and the Notion section.

## Non-goals

- **Backfilling recordings made before this ships.** They keep their current
  names and get no participants. The user ruled this out explicitly ("Don't worry
  about past meetings, let's focus on the new ones").
- Month view, day view, or creating or editing calendar events.
- Shared or secondary calendars.
- Odoo note titles. `src/lib/odoo/meeting-log.ts:444` keeps using the summary
  title.
- Changing the meeting card (`setCardEvent`), auto-select, or the Odoo calendar
  proposal. All three keep reading `pickCurrentMeeting` as today.
- Background calendar sync, or working offline (see Approaches).

## Anti-goals

- Today's list must not get slower or janky as it grows. No query per row (see
  Performance).
- A calendar or network failure must never hide or blank recordings.
- A rename the user made by hand must never be overwritten.
- No calendar call may run while the Meetings page is not open, apart from the
  capture-time read that already happens.

## Approaches

**Where the views get calendar events from.**

- **A. Read live, keep a copy in memory (chosen).** The page reads both
  calendars for the dates on screen through the existing Rust commands, after
  paging is added. Results are cached in memory while the app runs and refreshed
  on page open, on window focus, and on ‹ ›. This is the smallest build: no new
  table, and no work at all while the page is closed. Offline, the calendar part
  shows an error line and recordings still show.
- **B. Background sync to SQLite.** A new table, synced every ~15 min. The page
  would open instantly and work offline, but it needs a migration, a scheduler,
  and handling for edited, moved and deleted events. That is roughly double the
  work, and it costs calls even when nobody looks. Rejected.

The user asked whether A hurts performance. The answer, confirmed with them:
- each read is 2 HTTP calls of about 0.3–1 s, made from Rust off the UI thread;
- reads happen only while the page is open;
- the token-refresh lock (`refresh_op` in `src-tauri/src/google/mod.rs`) is held
  only during a refresh, so a page read cannot stall the capture-time read;
- this is far below Google and Microsoft per-user quotas.

The real performance risk is the one-line summary on every row. See Performance.

**How the calendar name reaches the title.**

- **Write it as the conversation's real title with `title_source = 'calendar'`
  (chosen).** The overlay, the List, search and Notion all see one name.
- **Display-only overlay from the snapshot.** Rejected: the overlay and anything
  else that reads `conversations.title` would still show the AI name.

**Week grid.** Hand-built with Tailwind and absolutely positioned blocks
(chosen). A calendar library (FullCalendar, react-big-calendar) was rejected:
it adds a dependency for one week view, and its styling clashes with the
shadcn/Tailwind look.

## How it works today (facts the build relies on)

- **Snapshots.** `calendar_snapshots` (`src/lib/database/calendar-snapshot.action.ts`)
  holds one frozen `CalendarSnapshot` per conversation:
  - fields: `key` (the event id), `subject`, `startMs`, `endMs`, `ownAddress`,
    `participants`;
  - `parseSnapshot` never throws and tolerates missing optional fields.
- **Only Google is snapshotted.** `useGoogleMeetingCapture` (`src/hooks/useGoogleMeetingCapture.ts`)
  does this on `meetingCaptureStarted`:
  - it reads Google for ±15 min (`fetchCurrentGoogleMeetings`);
  - it saves a snapshot only when `pickCurrentMeeting` returns `kind: "one"`;
    otherwise it deletes the snapshot;
  - it reads Outlook (`fetchCurrentMeetings`) only when `tickEnabled`, and only
    for the Notion auto-tick (`decideCheckOne`). The Outlook result is never
    saved.
  - The snapshot write waits in `pending` until `currentConversationId` exists
    (`flush`).
- **Event ids.**
  - Google: `meeting_key(iCalUID, originalStartMs)` (`src-tauri/src/google/calendar.rs:129`),
    unique per instance of a recurring event.
  - Graph: the calendarView occurrence id, also unique per instance.
- **Calendar call limits.** Both Rust calls cap at 50 events and do not follow
  paging:
  - Google: `maxResults=50`, and `fields` lacks `nextPageToken`;
  - Graph: `$top=50` with no `@odata.nextLink`.
  - Their doc comments justify this by the narrow ±15 min window. That reason no
    longer holds for a week or 3-week range.
  - The TS side already has `fetchMeetingsBetween(start, end)` for Graph
    (`src/lib/calendar/fetch-current-meetings.ts`). Google has only the fixed
    window (`src/lib/calendar/fetch-google-meetings.ts`).
- **Title provenance.** `conversations.title_source` is plain `TEXT NOT NULL
  DEFAULT 'auto'` with no CHECK constraint (migration
  `src-tauri/src/db/migrations/conversation-title-source.sql`), so a new value
  needs no migration.
  - Every automatic title write is guarded by `AND title_source = 'auto'`: the
    AI titler (`src/lib/functions/conversation-title.ts`, via
    `updateConversationTitle`), the summary title
    (`applySummaryTitleToConversation`), and the autosave paths in
    `chat-history.action.ts`.
  - A manual rename sets `'manual'` (`renameConversationManually`).
- **Notion already prefers the event name and uses snapshot attendees.**
  `src/lib/notion/send.ts:303` uses `snap?.subject?.trim() || summary.title`, and
  the attendee section comes from the snapshot. Saving Outlook snapshots
  therefore also gives Outlook meetings an event-named, attendee-listing Notion
  page. That is intended.
- **The List.** `listConversations` (`chat-history.action.ts`) is unbounded and
  unpaged, on purpose: queue rows resolve titles from it.
  - `ConversationList` groups rows by `updatedAt` day, newest first.
  - `ConversationList` and `ConversationRow` are `React.memo` boundaries that
    take primitive props only. Read their doc comments: the page's 30-second
    queue tick must not re-render the list.
  - Summaries load one row at a time on click (`getMeetingSummaryByConversation`).
- **Page imports.** The page imports hooks and components by leaf path, never
  through barrels. Its test suites (`src/tests/meetings-page.notion.test.tsx`
  and others) mock leaves only. New code on this page must follow that rule.
- **Window lifetime.** The dashboard webview is hidden, not destroyed, so the
  page stays mounted. `useMeetingLogQueue` already listens for window focus to
  refresh.

## Design

### 1. Capture: save Outlook snapshots too

In `useGoogleMeetingCapture`. Renaming the hook is optional; keep the diff small.

- **Always read Outlook at capture.** Not only when `tickEnabled`. An
  unconfigured Outlook returns `absent` at once. Keep the existing
  `OUTLOOK_CHECK_TIMEOUT_MS` timeout.
- **Snapshot decision**, in order:
  1. Google `ok` with a usable pick: save Google. This is today's behaviour and
     wins whenever Google has a match.
  2. Otherwise, Outlook `ok` with a usable pick: save Outlook.
  3. Otherwise, delete the snapshot (today's behaviour).
- **A usable pick** is `pickCurrentMeeting(...).kind === "one"`, or
  `kind === "several"` resolved like this:
  1. the candidate that contains the capture time and started most recently
     (`slotEventAt`);
  2. otherwise, the earliest-starting candidate.

  This is a change from today, where "several" saves nothing. In conversation
  the user was told "biggest overlap", but at capture start the recording's end
  is unknown. "Started most recently and contains now" is the computable version.
- **Unchanged:**
  - the Google read still happens first;
  - the Google snapshot is still flushed before the Outlook await when Google has
    a pick;
  - the amber error warnings stay Google-only;
  - `setCardEvent` still uses Google `one` only;
  - the Notion tick logic (`decideCheckOne`, `tickEnabled` gating) is untouched.
- **The Google reconnect re-read runs the same decision as the capture read.**
  Today, when the capture-time Google read failed, a Google reconnect re-reads
  Google at the capture time (`arm`, `read("reconnect", at)`), and writes
  `delete` when Google has no match. Under the new order, that would delete a
  valid Outlook snapshot. Instead, the reconnect re-read:
  - also reads Outlook for the same capture time (`fetchMeetingsBetween` around
    `at`), and applies the same Google-then-Outlook decision;
  - writes `delete` only when neither provider has a usable pick;
  - may replace an Outlook snapshot with a Google pick, because Google wins.
    The title follows; see section 2.
- **Graph event ids.** Consider sending `Prefer: IdType="ImmutableId"` on the
  Graph calendarView read, so an Outlook event's id cannot change after a
  recording is linked to it. No Graph snapshot exists before this ships, so the
  switch is safe for snapshots. Check that nothing else stores a Graph event id
  first. The builder decides.
- **Add `source: "google" | "outlook"` to `CalendarSnapshot`.** `buildSnapshot`
  takes it as an argument. `parseSnapshot` reads it when it is one of the two
  values and leaves it `null` otherwise. Older rows therefore parse, and Notion
  send rows that store snapshot JSON (`snapshotJsonForSpan`) keep working.

### 2. Calendar name becomes the title

- **New `applyCalendarTitle(conversationId, subject)`** in
  `src/lib/database/chat-history.action.ts`:
  - it runs `UPDATE conversations SET title = ?, title_source = 'calendar'
    WHERE id = ? AND title_source IN ('auto', 'calendar')`. Including
    `'calendar'` lets the title follow when a reconnect replaces an Outlook
    snapshot with a Google one. `'manual'` is never touched;
  - the subject is trimmed and capped like `MAX_SUBJECT`;
  - a null or blank subject does nothing;
  - it returns whether a row changed and never throws, like
    `applySummaryTitleToConversation`.
- **When a row changes**, announce it on both channels the rename path uses:
  - the `conversation-title-updated` window event;
  - the `CONVERSATION_RENAMED_KEY` localStorage write with its timestamp nonce
    (see `commitRename` in `src/pages/meetings/index.tsx`).

  This way the overlay and the List repaint.
- **Race.** The snapshot can be saved before the conversation row exists. The
  title must land whichever of the two happens second:
  - after a snapshot save, call `applyCalendarTitle`;
  - after a conversation's first INSERT, apply the stored snapshot's subject the
    same way.

  How the second hook-in is wired is the builder's call: one guarded UPDATE
  using `json_extract` on `calendar_snapshots`, or a read and then
  `applyCalendarTitle`. Test both orders.
- Because every automatic titler is guarded by `= 'auto'`, a `'calendar'` title
  is never replaced by the AI titler or the summary title. A manual rename still
  wins, because it sets `'manual'` unconditionally.
- Recordings with no calendar event keep today's naming.

### 3. Reading a date range from both calendars

- **Rust.** Both calendar reads must return complete results for a range of up
  to ~3 weeks:
  - Google: add `nextPageToken` to `fields` and follow it;
  - Graph: follow `@odata.nextLink`;
  - raise the page size where the API allows;
  - add a hard page cap, so a broken response cannot loop forever (e.g. ~10
    pages);
  - update the two "deliberate, not an oversight" doc comments;
  - keep the pure parse functions pure, and add `cargo test` cases for the page
    follow-up.

  Whether to reuse `google_current_meetings` / `graph_current_meetings` or add
  `*_events_between` commands is the builder's call. If new commands are added,
  register them in `src-tauri/src/lib.rs` next to the existing ones. They must
  stay covered by the "no token field" cargo test.
- **TS.** Add `fetchGoogleMeetingsBetween(startMs, endMs)`, mirroring the Graph
  `fetchMeetingsBetween`. Neither may reject.
- **New hook `useCalendarRange(startMs, endMs)`.** It returns, per provider,
  `{ events, ownAddress } | absent | error`. It reads both providers in
  parallel. It caches per provider and range in a module-level map, so the
  hidden-but-mounted page and ‹ › back to a seen week are instant. It refreshes:
  - on mount;
  - on dashboard window focus (reuse the focus pattern in `useMeetingLogQueue`);
  - on a range change;
  - on `GOOGLE_CONNECTION_CHANGED_EVENT` and the Graph connection-change
    equivalent, if one exists.

  Only one read per provider and range may be in flight; a stale result must
  never overwrite a newer one.
- **Ranges:**
  - List: now − 14 days to end of today + 7 days. "Show more upcoming" extends
    the end by 7 days.
  - Grid: the visible week, Monday 00:00 to Monday 00:00, local time.

### 4. Page data: one merged model, built from batched reads

- **New batched DB reads**, one query each, never one per row:
  - `listCalendarSnapshots()`: all `calendar_snapshots` rows, giving a
    conversation id → snapshot map. The table holds one small row per recorded
    conversation.
  - `listSummaryDigests()`: from `meeting_summaries`, select `conversation_id`,
    `summary`, `title`, `participants`, `meeting_started_at`,
    `meeting_ended_at`, giving a conversation id → digest map.

  Reload both when `useHistory` reloads, on window focus, and when a summary is
  saved, if an event for that exists. Otherwise focus is enough.
- **A pure merge function** (unit-tested) builds `MeetingItem`s from:
  - conversations (`useHistory`);
  - snapshots;
  - digests;
  - calendar events (`useCalendarRange`).

  Rules:
  - **Linked recording:** a conversation whose snapshot `key` equals an event's
    `id` (same provider) becomes one item. It is placed at the snapshot's
    `startMs`–`endMs`, its participants come from the snapshot, and the live
    event is dropped. The snapshot is the truth for what happened. It still
    shows if the event was later moved or deleted.
  - **Unlinked conversation:** a conversation with no snapshot is placed at
    `meeting_started_at`–`meeting_ended_at` from its digest, otherwise at
    `createdAt`–`updatedAt`. In the List it keeps today's `updatedAt` day
    grouping and order.
  - **Calendar-only meeting:** an event with no linked recording is "Upcoming"
    if its start is after now, otherwise "Not recorded".
  - **Cross-provider duplicates** collapse as described in Shared rules.
  - **An unlinked recording that overlaps a calendar event.** This covers every
    recording made before ship, and any new one whose capture reads all failed.
    The event is not shown as a separate "Not recorded" item when the
    recording's span lies inside it (`insideEvent`: at least half the recording
    overlaps the event). This is display-only:
    - nothing is saved;
    - the recording keeps its own name and gets no participants from the event,
      which keeps to "don't worry about past meetings";
    - it only stops the page from claiming a meeting you recorded was "Not
      recorded".

    This applies in both views and in any week the grid pages to.
- **Keep the memo boundaries cheap.** `ConversationRow` takes primitives. The new
  per-row data (participants, one-line summary, source, time span) must not hand
  every row a fresh array or object identity on each page render. For example,
  build per-row objects inside a memo keyed on the source maps, or pass a stable
  pre-rendered participants model. The 30-second queue tick must still not
  re-render the list.

### 5. List (agenda) view

- **Built from today's `ConversationList` and `DateGroup`**, plus an Upcoming
  section above them. Calendar-only rows are a new, lighter row component (no
  rename, no badges).
- **Relative times** ("In 1 h 40 min") tick once a minute inside the upcoming
  rows only, not at page level.
- **The one-line summary** is the digest's `summary`, shown on one line with CSS
  ellipsis. When the full summary is expanded, the one-liner hides.
- **The expanded summary of a calendar-named recording** starts with the
  mockup's muted line: *Named from the calendar event. The AI suggested "X".*
  Here "X" is `meeting_summaries.title`. The line is left out when there is no
  summary title, or when it equals the calendar name. The digest read exposes
  `title` for this, and the grid panel shows the same line.

### 6. Week grid view

New components under `src/pages/meetings/components/`, for example
`WeekGrid.tsx`, `WeekGridPanel.tsx`, `MeetingHoverCard.tsx`.

- **Layout:**
  - blocks are absolutely positioned by minutes from midnight;
  - overlapping blocks share the column in lanes (a small pure layout function,
    unit-tested);
  - the hover card is built on the existing Radix `Popover` (no new dependency),
    or on a positioned div;
  - the panel's details reuse `SummaryContent`
    (`src/pages/context-memory/components/SummaryContent.tsx`) for the full
    summary, and reuse the row's badge and send logic.
- **Summaries in the panel:**
  - the full summary loads on select through `getMeetingSummaryByConversation`,
    as the row does today;
  - the weekly list and hover cards use digests only;
  - entities load only for the selected meeting.
- **The selection clears** when the week changes.

### 7. Toggle

- A segmented List | Calendar control at the top of the list area. It sits
  below the queue strip and the Notion section, which stay visible in both
  views.
- Persist the choice in localStorage under a new `STORAGE_KEYS` entry.
- Search is shared between views.

## Performance

- Calendar reads: 2 parallel HTTP calls per range, made only while the page is
  open, then served from the in-memory cache.
- **The one-line summaries are the real risk.** The List is unpaged and loads
  every conversation. They must come from `listSummaryDigests()`, one query,
  never from a query per row.
- The snapshots map: one query.
- Grid rendering: about 50–100 positioned divs a week. That is trivial.

## Edge cases

- **No calendar event name:** keep the AI or summary name.
- **The user renames during a recording before the snapshot lands:** the
  `'manual'` guard wins.
- **A recording that spans the end of one meeting and the start of the next:**
  the existing rollover splits it into conversations, and each gets its own
  capture read.
- **Only Outlook connected (no Google):** the Outlook snapshot is still saved.
  No amber warnings appear, as today.
- **Both connected, and the meeting appears in both:** the Google snapshot wins,
  and the views show one item with both icons.
- **Times:** shown in local time. All-day events use their date, with no UTC
  shift. Graph times already arrive as epoch ms from Rust (`startMs`/`endMs`).
- **The page is open across midnight:** "Today" and the now-line move on the
  next minute tick.

## Testing

The repo uses Vitest in `src/tests/` and `cargo test` in `src-tauri`. Note that
`CLAUDE.md`'s "no automated tests" line is out of date.

- **Unit tests:**
  - the capture snapshot decision (Google one, Outlook one, several → pick,
    neither → delete, Outlook-only);
  - `parseSnapshot` with and without `source`;
  - `applyCalendarTitle` guards (auto → calendar; manual and calendar
    untouched; blank subject does nothing);
  - the title-race ordering, both orders;
  - the merge function (linking, unlinked placement, cross-provider dedupe,
    filtering of cancelled, declined and solo events);
  - the lane layout.
- **Rust:** paging follow-up and the page cap, for both providers.
- **Page tests:**
  - the toggle persists;
  - the List shows the Upcoming section and one-line summaries;
  - the grid shows blocks, the panel's weekly summaries and the select/back
    flow;
  - existing `meetings-page.*` suites still pass with leaf-path mocks.
- **Gates:** `npx tsc --noEmit`, the full `vitest` run, `cargo test`, and
  `npm run lint` with no new errors.

## Left to the builder

- Reuse vs new Rust commands for range reads; page size and page cap.
- How the title race is wired (SQL `json_extract` vs read-then-update).
- Component file split and names; hover card on Popover vs a positioned div.
- Exact colours. Follow the mockup's intent with the app's theme tokens, and
  check dark mode.
- How per-row data is kept identity-stable across the memo boundaries.

## Calls made without asking the user (check these)

1. Saving the calendar name as the real title (`title_source = 'calendar'`), so
   the overlay and Notion use it too.
2. A recording with no calendar event shows names from its summary's
   `participants`, marked "from transcript".
3. Declined guests and rooms are hidden; tentative guests are shown in italics.
4. When several events overlap at recording start, the one that contains the
   start time and started most recently wins (not "biggest overlap", which is
   unknowable at start).
5. Google wins over Outlook when both match at capture.
6. Past calendar meetings that were not recorded show for the last 14 days
   only. The mockup's "Load older meetings" button is dropped.
7. Only conversations with a summary appear in the grid when they are not
   linked to a calendar event.
8. Timed calendar events with fewer than 2 participants are hidden.
9. Saturday and Sunday columns appear only in weeks that have weekend events.
10. Search dims non-matching blocks in the grid.

These came from the pre-plan review (a fresh reader checked this doc against
the code). They are also my calls:

11. An unlinked recording hides the calendar event it overlaps, instead of
    showing a false "Not recorded" twin. This is display-only, with no backfill.
12. Outlook gets the same declined and tentative handling as Google, by parsing
    the Graph attendee status in Rust. Snapshots store each guest's response,
    so recorded meetings can show tentative.
13. The Google reconnect re-read also reads Outlook and never deletes a valid
    Outlook snapshot. A Google match may replace it, and the title follows.
14. Calendar titles may be replaced by a newer calendar title, but never a
    manual one (`title_source IN ('auto', 'calendar')`).
15. The mockup's "The AI suggested 'X'" line is in scope.
16. Google working-location and out-of-office entries are hidden.
