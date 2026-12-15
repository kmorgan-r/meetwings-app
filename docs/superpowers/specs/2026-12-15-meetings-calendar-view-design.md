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
  - **Response values are passed through raw, and read in one TS place.** Rust
    forwards the provider's own string. Google sends `accepted`, `declined`,
    `tentative`, `needsAction`; Graph sends `accepted`, `declined`,
    `tentativelyAccepted`, `notResponded`, `none`, `organizer`. A missing
    `status` stays `None`. A single TS helper (for example `isTentative` next to
    `groupAttendees`) is true for both `tentative` and `tentativelyAccepted`.
    Declined is `declined` on both, so `buildSnapshot`'s existing filter
    (`calendar-snapshot.ts:66`) covers Outlook unchanged. Nothing else compares
    response strings directly.
  - **Outlook "You" is best effort.** Graph `ownAddress` is a UPN claim that may
    not equal the SMTP address in `attendees[]` (`src/types/calendar.ts:105-111`).
    When it matches no participant, "You" is not pinned first and Team is
    grouped by the `ownAddress` domain. This is an accepted limit; do not add a
    Graph `/me` call for it.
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
  builder decides how. Outlook gets the same treatment for the all-day row
  only: add `showAs` to the Graph `$select`
  (`src-tauri/src/graph/calendar.rs:253`) and hide **all-day** events whose
  `showAs` is `oof` or `workingElsewhere`. Graph `showAs` is a free/busy flag
  that a real timed meeting can carry, so timed events are never hidden by it
  (timed solo entries are already hidden by the 2-participant rule).
- **No calendar connected:** both views show recordings only. The List looks like
  today's list plus the one-line summaries. The grid places recordings at their
  recorded times.
- **Empty state.** Today the page replaces the whole list area, search
  included, with `<Empty "No conversations found">` when there are no
  conversations (`src/pages/meetings/index.tsx:359-366`). Show that Empty state
  only when there are no conversations **and** no calendar items. Otherwise
  render the toggle, search and both views, so a new user with a connected
  calendar and no recordings still sees Upcoming and the grid.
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
  Existing assertions in `src/tests/google-meeting-capture.test.tsx` that
  "several" deletes the snapshot change with this; update them, do not delete
  them.
- **Ordering and guards in `read`** (`src/hooks/useGoogleMeetingCapture.ts`):
  - When Google has a usable pick, its snapshot is set in `pending` and flushed
    before the Outlook await, as today.
  - When Google has no usable pick, nothing is written yet: the save-or-delete
    decision waits for Outlook. There is no interim `delete`.
  - After the Outlook await, the snapshot path re-checks `seq === readSeq` and
    `gen === convGen` (the `gen` captured before the first await) before it
    sets `pending`. It must **not** check `tickGen`: `odooTargetsCleared` bumps
    only `tickGen` and "drops a late tick but never the snapshot"
    (`useGoogleMeetingCapture.ts:97`). The Notion tick keeps its own
    `seq`/`tickGen` guard (`:199`).
  - A `conversationLoaded` or `newConversationStarted` during the Outlook wait
    bumps `convGen`, so the late Outlook result writes nothing and renames
    nothing.
  - **A Google connect during the wait.** The connection listener bumps
    `readSeq` and re-reads only when `arm` is set (`:114-117`). For an
    Outlook-only user `arm` is null, so the in-flight read would be dropped with
    no re-read and no snapshot. Keep the in-flight capture's `{ at, rec, gen }`
    in a ref until its read finishes. The connection listener re-reads **once**:
    for the in-flight capture when there is one, otherwise for `arm`. Every
    read does `++readSeq` at its start (`useGoogleMeetingCapture.ts:151`), so
    two re-reads would drop each other, and an `arm` from an older capture must
    never decide the current conversation's snapshot.
- **Outlook capture failures are not retried.** An Outlook `error` or
  `timeout` at capture logs through `detectionLog`. When Google also has no
  usable pick, the capture read writes `delete`, as today (step 3 above). Only
  the reconnect re-read writes nothing on an Outlook failure. There is no amber
  warning and no `arm` re-read for Outlook. G4 is therefore best effort on a
  transient Graph failure; this is an accepted limit.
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
  - writes `delete` only when Google is `ok` with no usable pick **and** Outlook
    is `ok` with no usable pick or `absent`. When the Outlook re-read is `error`
    or `timeout`, it writes nothing, so a transient Graph failure cannot delete
    the Outlook snapshot saved at capture (the capture moment has passed and it
    could never be rebuilt);
  - may replace an Outlook snapshot with a Google pick, because Google wins.
    The title follows; see section 2.
- **Graph event ids: decide in the plan, before any Outlook snapshot code.**
  Sending `Prefer: IdType="ImmutableId"` on the Graph calendarView read keeps an
  Outlook event's id stable after a recording is linked to it. The choice is a
  one-way door: once Outlook snapshots exist, their keys (and the Notion page
  keys stored from `snap?.key`, `src/lib/notion/send.ts:313`) stop linking if
  the id format changes. The default is to switch now. First check that nothing
  else stores a Graph event id; if something does, do not switch, and record in
  the code that the id format must never change.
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

  `applyCalendarTitle` runs in the **overlay** webview, where the capture hook
  (`src/pages/app/components/completion/index.tsx`) and the conversation INSERT
  live. Its window event reaches only the overlay. The localStorage write
  fires a `storage` event in the other webviews, but the dashboard's
  `useHistory` does not listen for it today (`src/hooks/useHistory.ts:83-104`
  listens only for the window event, and the page's own comment says the key is
  "for the overlay webview"). So **add a `storage` listener for
  `CONVERSATION_RENAMED_KEY` to `useHistory`** that patches the title exactly as
  its `conversation-title-updated` handler does. The dashboard's focus refresh
  (section 4) is the backstop.
- **Both announce payloads carry `titleSource`.** `applyCalendarTitle`
  announces `{ id, title, titleSource: 'calendar' }`, and `commitRename` (and
  the other manual rename path in `View.tsx`) announces `titleSource: 'manual'`.
  `useHistory`'s window-event and `storage` handlers patch `titleSource` along
  with `title` when it is present (today they copy only `title`,
  `src/hooks/useHistory.ts:84-92`). Without this, a manual rename of a
  calendar-named row keeps showing "Named from the calendar event" until the
  next full refresh (section 5).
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
  to ~6 weeks (43 days: the List's range with "Show more upcoming" used 3
  times):
  - Google: add `nextPageToken` to `fields` and follow it;
  - Graph: follow `@odata.nextLink`;
  - raise the page size where the API allows;
  - add a hard page cap, so a broken response cannot loop forever (e.g. ~10
    pages);
  - **no partial results.** Reaching the cap, or any page after the first
    failing, returns the provider's existing error code (`BAD_RESPONSE` for the
    cap, the usual network/HTTP code for a failed page), never a silently
    truncated list. The page shows its error line and recordings still show;
  - **Graph `@odata.nextLink`:** send the same `Prefer` headers on every page
    request (`PREFER_UTC`, plus `IdType="ImmutableId"` if chosen). `nextLink`
    keeps the query but not the headers, and without `PREFER_UTC` page 2 comes
    back in local time and `utc_millis` rejects it
    (`src-tauri/src/graph/calendar.rs:126-132`, `:258`). The URL comes from the
    response body and is sent with the bearer token, so require it to start
    with `https://graph.microsoft.com/`; otherwise return `BAD_RESPONSE`;
  - raising the page size breaks the existing assertion on `maxResults=50`
    (`src-tauri/src/google/calendar.rs:524`); update it;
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
  `{ events, ownAddress } | absent | { error, last? }`, where `last` holds the
  last good `{ events, ownAddress }` for that range, if any (see "A failed
  refresh keeps what was showing" below). It reads both providers in
  parallel. It caches per provider and range in a module-level map, so the
  hidden-but-mounted page and ‹ › back to a seen week are instant. It refreshes:
  - on mount;
  - on dashboard window focus (reuse the focus pattern in `useMeetingLogQueue`);
  - on a range change;
  - on `GOOGLE_CONNECTION_CHANGED_EVENT` and the Graph connection-change
    equivalent, if one exists.

  Only one read per provider and range may be in flight; a stale result must
  never overwrite a newer one.
- **Hook contract details:**
  - **No wrong-range render.** The return value is derived synchronously from
    the cache by the current range key (for example `useSyncExternalStore`, or
    state keyed by range), so after ‹ › the hook never returns the previous
    week's events for a render. A result whose key differs from the current key
    is stored in the cache but not returned.
  - **Listeners read the current range from a ref.** The focus and
    connection-change listeners register once (`[]`), so they must read the
    range from a ref, not close over the mount-time range
    (`src/hooks/useMeetingLogQueue.ts:517`, `:538-545` show the pattern).
  - **A failed refresh keeps what was showing.** Per provider, keep the last
    good `events` alongside the error, so an offline focus shows the error line
    without wiping Upcoming.
  - **Connection changes.** On `GOOGLE_CONNECTION_CHANGED_EVENT` (or the Graph
    equivalent), bump that provider's generation so in-flight results are
    discarded, clear that provider's cache entries, and re-read. The in-flight
    dedupe must not swallow this re-read.
  - **Bounded cache.** Keep at most ~20 range entries per provider (drop the
    oldest), so the module-level map cannot grow for the app's lifetime.
  - Export a cache-reset helper for tests.
- **Ranges:** bounds are snapped to local day starts and memoised, so the cache
  key is stable across renders, mounts and focus. They are recomputed only on a
  week change, "Show more upcoming", or a day change.
  - List: start of today − 14 days to start of tomorrow + 7 days. "Show more
    upcoming" extends the end by 7 days, at most 3 times (about 4 weeks ahead
    and 6 weeks, 43 days, in all).
  - Grid: the visible week, Monday 00:00 to Monday 00:00, local time.

### 4. Page data: one merged model, built from batched reads

- **New batched DB reads**, one query each, never one per row:
  - `listCalendarSnapshots()`: all `calendar_snapshots` rows, giving a
    conversation id → snapshot map. The table holds one small row per recorded
    conversation.
  - `listSummaryDigests()`: from `meeting_summaries`, select `conversation_id`,
    `summary`, `title`, `participants`, `action_items`, `meeting_started_at`,
    `meeting_ended_at`, giving a conversation id → digest map. `participants`
    and `action_items` are parsed with the same safe JSON parse the summary
    reader uses (`safeJsonParse`, `meeting-context.action.ts:48`). The hover
    card's "up to 3 action items" comes from here.
  - Both reads are **independent and never throw**: a failure logs and yields
    an empty map. They never share a `try`/`catch` or a `Promise.all` rejection
    path with `listConversations`, whose failure `useHistory` already turns into
    `[]` (`src/hooks/useHistory.ts:67-69`). A failed digest or snapshot read
    must never blank the recordings.
- **`listConversations` also returns `title_source`** (as `titleSource` on
  `ConversationListItem`), so the List knows which rows are calendar-named
  (section 5). It is one more column in the existing query
  (`chat-history.action.ts:262-273`), not a new query.
- **One coordinated refresh.** `useHistory` loads conversations only on mount
  (`src/hooks/useHistory.ts:76-78`). If snapshots and digests refreshed on focus
  and conversations did not, a meeting recorded while the dashboard was hidden
  would have a snapshot but no row, and the merge would call it "Not recorded".
  So the page refreshes all three together: on mount and on dashboard window
  focus it re-reads conversations and both batched reads, with one sequence
  token, so the merge never sees a snapshot newer than its conversation list. A
  stale refresh (an older token) is discarded.
  - Today's `refreshConversations` cannot serve this as is: it returns nothing
    the page can sequence, and on failure it sets `[]`
    (`src/hooks/useHistory.ts:62-73`), so calling it on every focus would let
    one failed re-read blank recordings that were showing.
  - So `useHistory` gains a refresh that returns a promise and **keeps the
    previous list when a re-read fails** (only a failed first load shows `[]`,
    as today). The page commits the new snapshot and digest maps only after
    that refresh settles, under the same token.
- **A pure merge function** (unit-tested) builds `MeetingItem`s from:
  - conversations (`useHistory`);
  - snapshots;
  - digests;
  - calendar events (`useCalendarRange`);
  - `now`, passed in as a parameter (the merge never reads `Date.now()`), so
    every time boundary is testable.

  Rules, applied in this order:
  1. **Cross-provider duplicates collapse first** (see Shared rules). The
     collapsed event keeps both ids, one per provider.
  2. **Linked recording:** a conversation whose snapshot `key` equals an
     event's `id` for the snapshot's provider becomes one item. Because step 1
     ran first, a meeting on both calendars links through either id and leaves
     no "Not recorded" twin from the other provider. A snapshot with
     `source: null` was saved before this ships, and only Google was
     snapshotted then, so **`null` links as `"google"`**. The item is placed at
     the snapshot's `startMs`–`endMs`, its participants come from the snapshot,
     and the live event is dropped. The snapshot is the truth for what
     happened. It still shows if the event was later moved or deleted.
  3. **Unlinked conversation:** a conversation with no snapshot is placed at
     `meeting_started_at`–`meeting_ended_at` from its digest, otherwise at
     `createdAt`–`updatedAt`. The fallback span is bounded: when
     `updatedAt − createdAt` exceeds 2 hours (an old chat appended weeks later
     can span weeks), use `createdAt` to `createdAt + 2 h`. In the List it keeps
     today's `updatedAt` day grouping and order.
  4. **Calendar-only meeting:** an event with no linked recording is
     "Upcoming" while its **end** is after `now` (a meeting happening now and
     not being recorded is still Upcoming, with a "Now" pill), and "Not
     recorded" only after it has ended.
  5. **A recording that overlaps a calendar event hides that event's "Not
     recorded" twin.** This covers every recording made before ship with no
     snapshot, any new one whose capture reads all failed, and a linked
     recording whose event id no longer matches (judged by its snapshot span).
     The event is not shown as a separate "Not recorded" item when the
     recording's span lies inside it (`insideEvent`: at least half the
     recording overlaps the event). This is display-only:
    - nothing is saved;
    - the recording keeps its own name and gets no participants from the event,
      which keeps to "don't worry about past meetings";
    - it only stops the page from claiming a meeting you recorded was "Not
      recorded".

    This applies in both views and in any week the grid pages to.
- **List sort keys.** Recordings, linked or not, keep today's `updatedAt` day
  grouping and order (G5). "Not recorded" items are grouped by their start
  day and interleaved by start time.
- **Keep the memo boundaries cheap.** `ConversationRow` takes primitives. The new
  per-row data (participants, one-line summary, source, time span) must not hand
  every row a fresh array or object identity on each page render, **or on each
  refresh**. The snapshot and digest maps are rebuilt wholesale on every focus
  refresh, so "a memo keyed on the source maps" alone does not hold: it would
  hand every row new objects on every focus. Required instead:
  - row props stay primitive: a pre-joined participants display string (or a
    `participantsKey` string plus a lookup that returns a cached model), the
    one-liner as a string, the source as a string, the span as two numbers;
  - the merge reuses the previous item object when its content is
    structurally equal, so unchanged rows keep their identity across refreshes;
  - `ConversationList` never receives the snapshot or digest maps as props.
    The merge resolves them, and the list's dependency is the merged array;
  - `useCalendarRange` returns state-stable references when nothing changed.

  The 30-second queue tick must still not re-render the list.
- **Who owns the clock.** `now` decides Upcoming vs Not recorded, "Today", and
  the now-line, so it cannot be page state that ticks every minute (that would
  re-render and re-merge the whole page, which the memo boundaries exist to
  prevent).
  - The merge's `now` changes only at the next boundary: the next event start
    or end in range, or local midnight. A single timer at merge level, outside
    the memo boundary, fires there.
  - The minute-level clocks ("In 1 h 40 min", the now-line position) are leaf
    components with their own `useNow(60_000)`.
  - A day change also recomputes the range bounds (section 3).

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
  Here "X" is `meeting_summaries.title`. A recording is "calendar-named" when its
  `titleSource` is `'calendar'` (section 4). The line is left out when there is
  no summary title, or when it equals the calendar name. The digest read exposes
  `title` for this, and the grid panel shows the same line.

### 6. Week grid view

New components under `src/pages/meetings/components/`, for example
`WeekGrid.tsx`, `WeekGridPanel.tsx`, `MeetingHoverCard.tsx`.

- **Layout:**
  - blocks are absolutely positioned by minutes from midnight, computed from the
    local wall clock (`getHours() * 60 + getMinutes()`), never by subtracting a
    midnight timestamp, so a DST-change day (23 or 25 hours) still places
    blocks at their clock time;
  - an item that crosses midnight, or spans several days, is clipped into one
    segment per day column it overlaps; a segment never has a negative or
    over-24-hour height;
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
- **The page is open across midnight:** "Today" moves when the merge's
  boundary timer fires at midnight, and the now-line on its own minute tick
  (section 4, "Who owns the clock").

## Testing

The repo uses Vitest in `src/tests/` and `cargo test` in `src-tauri`. Note that
`CLAUDE.md`'s "no automated tests" line is out of date.

Time-dependent tests drive the clock with fake timers and an injected `now`;
anything that depends on local time runs with a fixed `TZ`.

- **Unit tests:**
  - the capture snapshot decision: Google one; Outlook one; Google several →
    pick (contains-now and started latest; none contains now → earliest);
    neither → delete; Outlook-only; Outlook `error`, `absent` and `timeout`;
  - capture guards: `odooTargetsCleared` during the Outlook wait still saves
    the snapshot; `conversationLoaded` during the wait writes nothing; a Google
    connect during an Outlook-only read re-reads;
  - the reconnect re-read: Google fails at capture and the Outlook pick is
    kept; a Google reconnect replaces an Outlook snapshot and the title
    follows; delete only when both are `ok` with no pick; an Outlook `error`
    on the re-read writes nothing;
  - the Notion tick still works when Outlook is read unconditionally
    (`tickEnabled` off → no tick; on → unchanged behaviour);
  - `parseSnapshot`: with and without `source`; an unknown `source`; a
    participant `response` that is not a string; old rows lacking both; a
    `buildSnapshot` → `parseSnapshot` round trip that keeps `response` and
    `source`;
  - `isTentative` for `tentative` and `tentativelyAccepted`; `buildSnapshot`
    filters `declined` for Outlook participants;
  - `applyCalendarTitle`: auto → calendar; calendar → newer calendar; manual
    untouched; blank subject does nothing; a subject over `MAX_SUBJECT` is
    capped; a throwing database returns `false`;
  - the announce: both channels fire (window event, and the
    `CONVERSATION_RENAMED_KEY` write with a changing nonce) only when a row
    changed; `useHistory` patches a title and `titleSource` from the `storage`
    event; a manual rename of a calendar-named row hides the "Named from the
    calendar event" line at once;
  - `useHistory`'s new refresh keeps the previous list when a re-read fails;
  - the capture read with Google no-pick and Outlook `error`/`timeout` writes
    `delete`; the reconnect re-read in the same case writes nothing; a Google
    connect with both an in-flight capture and an older `arm` re-reads once,
    for the in-flight capture;
  - the title-race ordering, both orders, and a manual rename landing between
    snapshot save and first INSERT winning in both orders;
  - `useCalendarRange`, with deferred promises: out-of-order range changes
    (slow week A, fast week B; B wins); no previous-week render after ‹ ›;
    cache hit on going back to a seen week; dedupe of concurrent reads;
    refresh on focus and on `GOOGLE_CONNECTION_CHANGED_EVENT` (not swallowed
    by an in-flight read); one provider failing while the other succeeds; a
    failed refresh keeping the last good events; cache bound;
  - the batched reads: each returns an empty map on a database throw;
  - the merge function: linking; `source: null` linking as Google; the
    snapshot still showing after its event moved or was deleted; the same id
    from different providers not linking; cross-provider dedupe before linking
    (no twin from the other provider) and its near-misses (different name,
    case and trim, one differing end); unlinked placement and its fallback
    order (digest span, then the bounded `createdAt`/`updatedAt` span);
    `insideEvent` suppression for unlinked and stale-linked recordings,
    including empty spans and exactly-half overlap; Upcoming vs Not recorded
    by end time, including an event in progress; the 14-day and 7-day
    boundaries; all-day events; Google working-location / out-of-office and
    all-day Outlook `oof` / `workingElsewhere` hidden, while a timed Outlook
    meeting with `showAs` `oof` still shows; cancelled, declined and solo
    events hidden; an unlinked conversation with no summary excluded from the
    grid but kept in the List; "from transcript" participants; no calendar
    connected; a calendar read error; structural reuse keeping item identity
    when nothing changed;
  - the lane layout: touching events (end == start) do not overlap; chained
    and 3-way overlaps; an item crossing midnight is clipped per day; the week
    range and block positions on a DST-change week; weekend columns only when
    an event falls there; the initial scroll target.
- **Rust:**
  - paging, for both providers: multi-page merge; absent next token; page cap
    reached → error; a later page failing → error (no partial list); a
    repeated or cyclic token / link stopping at the cap;
  - Graph: the `Prefer` headers on every page request; a `nextLink` outside
    `https://graph.microsoft.com/` rejected;
  - Graph `status.response` for each value (`accepted`, `declined`,
    `tentativelyAccepted`, `notResponded`, `none`) and a missing `status`; the
    organizer staying `None`; `showAs` parsed;
  - Google `eventType` parsed (if added); the `maxResults` assertion updated;
  - any new `*_events_between` command covered by the "no token field" test.
- **Page tests:**
  - **Shared mock defaults first.** The existing page suites mock fixed export
    lists per module (`src/tests/meetings-page.notion.test.tsx:21-27` exposes
    four `chat-history.action` functions), so every new leaf the page imports
    is `undefined` there, and every new unmocked module would reach the real
    `getDatabase`, `invoke` or `listen`. Add one shared helper in
    `src/tests/helpers/` that stubs the new leaves with a "no calendar, no
    snapshots, no digests" default (`useCalendarRange` → both `absent`;
    `listCalendarSnapshots` / `listSummaryDigests` → empty maps; the new
    `STORAGE_KEYS` entry), and use it in `meetings-page.test.tsx`,
    `meetings-page.notion.test.tsx` and `meetings-page.badges.test.ts`;
  - the page renders and shows recordings when every calendar read returns
    `absent`, and when one returns `error` (the error line names the calendar
    and the recordings still show);
  - the toggle persists;
  - the List shows the Upcoming section, "Show more upcoming" (and its limit),
    and one-line summaries; the one-liner hides when the summary is expanded;
    the "Named from the calendar event" line and its omit conditions;
  - calendar-only rows have no badges, send buttons or rename;
  - a declined, cancelled or solo event is not shown;
  - search matches participant names and addresses and calendar-only items in
    the List, and dims non-matching blocks in the grid;
  - G5 regressions in the new List: rename on a calendar-titled row, Odoo and
    Notion send, badges, expand summary;
  - the grid shows blocks, hover cards (summary and up to 3 action items for
    recorded meetings only), the panel's weekly summaries and the select/back
    flow; the selection clears on a week change;
  - the Empty state shows only when there are no conversations and no calendar
    items;
  - **memo boundaries:** advancing the queue tick leaves the
    `ConversationList` and `ConversationRow` render counts unchanged, and a
    focus refresh with unchanged data does not re-render unchanged rows;
  - the clock: fake timers move "In 1 h 40 min", the now-line, an event from
    Upcoming to Not recorded at its end, and "Today" across midnight;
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

These came from the spec review (three reviewers checked this doc against the
code). They are also my calls:

17. Outlook all-day out-of-office and working-elsewhere entries are hidden too,
    the same as Google's. Timed Outlook meetings are never hidden by their
    free/busy status.
18. A calendar read that hits the page cap or fails on a later page shows the
    error line instead of a partial list.
19. "Show more upcoming" works at most 3 times (about 4 weeks ahead in all).
20. A meeting happening now that is not being recorded stays in Upcoming with
    a "Now" pill; it becomes "Not recorded" only after it ends.
21. An Outlook read that fails or times out at capture saves nothing and is not
    retried; Outlook gets no amber warning. Google keeps both.
22. Outlook "You" is best effort: when Graph's sign-in name does not match an
    attendee address, "You" is not pinned first.
23. Graph event ids switch to immutable ids now (unless something already stores
    a Graph id), because the choice cannot be changed later.
24. A conversation with no summary span and a long `createdAt`–`updatedAt` gap
    is drawn as 2 hours from `createdAt` in the grid.
25. An empty Meetings page with a connected calendar shows Upcoming and the
    grid instead of "No conversations found".
