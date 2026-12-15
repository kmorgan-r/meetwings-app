# Meetings Calendar View Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the Meetings page into a List (agenda) | Calendar (week grid) toggle that shows past and upcoming Google and Outlook meetings with their participants and summaries. Also name new calendar-linked recordings after their event.

**Architecture:**
- **Rust.** The existing `google_current_meetings` and `graph_current_meetings` commands gain paging, so they return complete results for multi-week ranges. Graph also gains immutable ids, attendee responses and `showAs`. No new commands are added.
- **Capture.** The overlay's capture hook also saves Outlook snapshots, and names the conversation after the event (`title_source = 'calendar'`).
- **Dashboard.** The page reads three sources: calendar ranges through a cached `useCalendarRange` store, and two batched SQLite reads. A pure, unit-tested `mergeMeetings` function turns them into `MeetingItem`s. Both views render these items behind primitive-prop memo boundaries.

**Tech Stack:** Tauri 2 (Rust, reqwest, serde, tokio tests), React 19 + TypeScript, Tailwind, shadcn/Radix (`Popover`, `Tabs`), Vitest + Testing Library, sql.js for SQL tests, moment.

**Spec:** `docs/superpowers/specs/2026-12-15-meetings-calendar-view-design.md` (approved mockup: `docs/superpowers/specs/2026-12-15-meetings-calendar-view-mockup.html`). Read the spec section each task names. The spec says why; this plan says what and where.

## Global Constraints

- New hooks, lib modules and page components on the Meetings page are imported by **leaf path**, never through a barrel (`@/hooks`, `@/lib`, `@/lib/database`). shadcn UI primitives keep coming from `@/components`, as the page does today.
- Memo boundaries:
  - Row components (`ConversationRow`, `CalendarRow`, `RecordingActions`) are `React.memo` with **primitive props only**.
  - List and group components (`ConversationList`, `UpcomingSection`, `DateGroup`) take only the merged `MeetingItem` arrays plus the maps the page already passes today (`badges`, `notionBadges`, `whoNames`). They never take the snapshot or digest maps.
  - `DateGroup` is not memoised today (`DateGroup.tsx:30`). Leave it unmemoised; the rows below it are the boundary.
- `title_source` values are `'auto' | 'manual' | 'calendar'`. A `'manual'` title is never overwritten by any automatic path.
- Response strings pass through raw from Rust. Only `isTentative` (true for `tentative` and `tentativelyAccepted`) and the existing `declined` filter read them.
- Calendar reads return **no partial results**. Reaching the page cap returns the provider's `BAD_RESPONSE` code. Any later page that fails returns that page's error.
- Graph `@odata.nextLink` is followed only when it starts with `https://graph.microsoft.com/`; otherwise the read returns `GRAPH_BAD_RESPONSE`.
- Every Graph page request sends `Prefer: outlook.timezone="UTC"` and `Prefer: IdType="ImmutableId"`.
- No calendar call runs while the Meetings page is unmounted, apart from the capture-time reads (Google and Outlook, Task 6) and the Google-reconnect re-read of an in-flight or armed capture.
- The merge never reads `Date.now()`; `now` is a parameter.
- Ranges: List = start of today − 14 days → start of tomorrow + 7 days, + 7 days per "Show more upcoming", **at most 3 times**. Grid = Monday 00:00 → next Monday 00:00, local time.
- Hidden calendar events: cancelled; declined by you; timed events with fewer than 2 participants; Google `eventType` `workingLocation` or `outOfOffice`; Outlook **all-day** events whose `showAs` is `oof` or `workingElsewhere`.
- Time-dependent tests use fake timers and an injected `now`. Tests that depend on local time set `process.env.TZ` in `beforeAll` and restore it in `afterAll` (restore by `delete process.env.TZ` when it was unset; `src/tests/odoo-pure-decisions.test.ts:21-28` shows the save-and-restore inside one test). A file that also needs a second zone puts those cases in a nested `describe` with its own `beforeAll`/`afterAll`.
- Gates for every task: `npx tsc --noEmit`, the task's vitest files, and `cargo test` (from `src-tauri`) for Rust tasks. At the end: full `npx vitest run`, `cargo test`, and `npm run lint` with no new errors.
- Every commit carries the two trailer lines the session requires, as a second `-m` (the trailers are the only allowed model reference). Put no model names in commit subjects, bodies or code. Stage by explicit paths (the task's Files list plus anything its steps touch), never `git commit -am` or `git add -A src`.

## Review Focus

These five inputs are implied by the spec but not pinned by its test list. Each one has a test in the task named.

1. **A recording in progress, not linked to its event (the capture read failed).** It must hide the event's **Upcoming "Now"** twin, not only a "Not recorded" twin. Rule 5 applies to calendar-only items of both kinds. All-day events are never suppressed by it, because every recording sits "inside" a 24-hour span. → Task 9.
2. **Two distinct events on the same provider with the same start, end and name.** They stay two items. Dedupe collapses only across providers. → Task 9.
3. **A snapshot whose conversation was deleted.** It is ignored, and its event shows as an ordinary calendar-only item. → Task 9.
4. **All-day events west of UTC, and multi-day all-day events.** Under `TZ=America/Los_Angeles`, an all-day event dated Dec 16 lands on Dec 16, not Dec 15. A 3-day all-day event fills the all-day cell of each day it covers in the grid. → Tasks 9 and 10.
5. **An event with a null or blank subject.** It renders as "(No title)", is still searchable by participant, and never shows an empty row or block. → Tasks 9 and 12.

---

## File map

| Path | Change | Task |
|------|--------|------|
| `src-tauri/src/graph/mod.rs` | `CalendarEvent.show_as`, `.event_type`; paged fetch in `graph_current_meetings` | 1, 2 |
| `src-tauri/src/graph/calendar.rs` | `collect_pages`, Graph paging, Prefer headers, `next_link`, `showAs`, attendee `status.response` | 1, 2 |
| `src-tauri/src/google/calendar.rs` | `nextPageToken`, `eventType`, `events_url(.., page_token)`, `next_page_token` | 1 |
| `src-tauri/src/google/mod.rs` | `fetch_with_refresh` generic over its return type; paged read | 1 |
| `src/types/calendar.ts` | `CalendarEvent.showAs?`, `.eventType?` | 3 |
| `src/lib/calendar/calendar-snapshot.ts` | `source`, participant `response`, `isTentative`, `groupParticipants` | 3 |
| `src/lib/calendar/current-meeting.ts` | `usablePick` | 3 |
| `src/lib/calendar/fetch-google-meetings.ts` | `fetchGoogleMeetingsBetween` | 3 |
| `src/lib/calendar/capture-decision.ts` (new) | `googleSnapshot`, `decideSnapshot` | 6 |
| `src/lib/conversation-title-announce.ts` (new) | `announceConversationTitle` | 4 |
| `src/types/completion.ts` | `TitleSource`, `ConversationListItem.titleSource?` | 4 |
| `src/lib/database/chat-history.action.ts` | `applyCalendarTitle`, adopt-on-INSERT, `title_source` in `listConversations` | 4 |
| `src/pages/meetings/index.tsx`, `src/pages/meetings/components/View.tsx` | manual renames announce `titleSource: 'manual'` | 4 |
| `src/hooks/useHistory.ts` | `storage` listener, `titleSource` patch, `reloadConversations` | 5 |
| `src/hooks/useGoogleMeetingCapture.ts` | Outlook snapshots, in-flight ref, reconnect decision, title apply | 6 |
| `src/lib/database/calendar-snapshot.action.ts` | `listCalendarSnapshots` | 7 |
| `src/lib/database/summary-digest.action.ts` (new) | `SummaryDigest`, `listSummaryDigests` | 7 |
| `src/lib/database/meeting-context.action.ts` | export `safeJsonParse` | 7 |
| `src/hooks/useCalendarRange.ts` (new) | range store + hook | 8 |
| `src/lib/calendar/outlook-errors.ts` (new) | `OUTLOOK_COPY` | 8 |
| `src/lib/meetings/ranges.ts` (new) | day maths, `listRange`, `weekRange` | 9 |
| `src/lib/meetings/participants.ts` (new) | `ParticipantView`, `participantGroups`, `participantLine` | 9 |
| `src/lib/meetings/merge-meetings.ts` (new) | `MeetingItem`, `isShownEvent`, `mergeMeetings`, `nextBoundary`, `splitList` | 9 |
| `src/lib/meetings/week-layout.ts` (new) | `daySegments`, `layoutLanes`, `visibleDays`, `initialScrollMinute` | 10 |
| `src/hooks/useNow.ts`, `src/hooks/useBoundaryClock.ts`, `src/hooks/useMeetingSources.ts` (new) | clocks, coordinated refresh | 11 |
| `src/pages/meetings/components/RecordingActions.tsx` (new), `ConversationRow.tsx`, `CalendarRow.tsx` (new), `DateGroup.tsx` (placeholder props); `src/tests/conversation-row.summary-expand.test.tsx`, `src/tests/meetings-page.notion.test.tsx` (new props) | rows | 12 |
| `src/config/constants.ts` | `STORAGE_KEYS.MEETINGS_VIEW` | 13 |
| `src/pages/meetings/index.tsx`, `ConversationList.tsx`, `DateGroup.tsx`, `UpcomingSection.tsx` (new), `CalendarErrorLine.tsx` (new) | List wiring | 13 |
| `src/tests/helpers/meetings-page-mocks.ts` (new) | shared page mocks | 13 |
| `src/pages/meetings/components/CalendarView.tsx`, `WeekGrid.tsx`, `WeekGridPanel.tsx`, `MeetingHoverCard.tsx` (new) | grid + toggle | 14 |

---

### Task 1: Rust — shared page loop, Google paging and `eventType`

Spec: §3 "Reading a date range" (Rust), Shared rules "Which calendar events show".

**Files:**
- Modify: `src-tauri/src/graph/mod.rs` (struct fields only), `src-tauri/src/graph/calendar.rs` (`collect_pages`, `MAX_CALENDAR_PAGES`, and the two new `CalendarEvent` fields in existing literals), `src-tauri/src/google/calendar.rs`, `src-tauri/src/google/mod.rs`
- Test: `#[cfg(test)] mod tests` in `src-tauri/src/graph/calendar.rs` and `src-tauri/src/google/calendar.rs`

**Interfaces:**
- Produces:
  - `CalendarEvent { …, #[serde(default)] show_as: Option<String>, #[serde(default)] event_type: Option<String> }`. These serialize as `showAs` / `eventType` through the struct's existing camelCase rename. Every existing struct literal (code and tests) gains `show_as: None, event_type: None`.
  - `pub(crate) const MAX_CALENDAR_PAGES: usize = 10;` in `graph/calendar.rs`.
  - `pub(crate) async fn collect_pages<F, Fut, N>(max_pages: usize, cap_error: &str, fetch_page: F, next_of: N) -> Result<Vec<String>, String>`, where `F: FnMut(Option<String>) -> Fut`, `Fut: Future<Output = Result<String, String>>` and `N: Fn(&str) -> Result<Option<String>, String>`. The first call gets `None`. Each later call gets the cursor `next_of` returned for the previous body. It returns every body in order once `next_of` yields `None`. It returns `Err(cap_error)` when `max_pages` bodies were fetched and the last still had a cursor. The first `Err` from `fetch_page` or `next_of` is returned as is.
  - Google: `EVENTS_PAGE_SIZE: u32 = 250`. `EVENT_FIELDS` gains a leading `nextPageToken,` and `eventType` inside `items(...)`.
  - `events_url(start_iso: &str, end_iso: &str, page_token: Option<&str>) -> String`. It adds `pageToken=<encoded>` when the token is `Some`.
  - `next_page_token(body: &str) -> Result<Option<String>, String>`. An absent or empty `nextPageToken` gives `None`; malformed JSON gives `GOOGLE_BAD_RESPONSE`.
  - `fetch_with_refresh` becomes generic over its success type: `-> Result<T, String>`, with `FeFut: Future<Output = Result<T, String>>`.
  - `google_current_meetings` fetches all pages and parses each body with `parse_events`. It concatenates the events, and takes `own_address` from the first `Some` across pages (session first, as today).

- [ ] **Step 1: Write the failing tests.**
  - In `graph/calendar.rs` tests (`#[tokio::test]`), use a fake `fetch_page` that serves canned bodies from a `Vec` by cursor, plus a `next_of` that reads a `"next"` field:
    - `collect_pages_merges_pages_in_order`: 3 bodies, cursors `a` then `b` then none → `Ok(vec![b0, b1, b2])`, and `fetch_page` saw `[None, Some("a"), Some("b")]`.
    - `collect_pages_single_page_without_cursor`: one body, no cursor → `Ok(vec![b0])`.
    - `collect_pages_cap_reached_is_an_error`: `next_of` always returns `Some("t")` (a cyclic token) with `max_pages = 10` → `Err("GOOGLE_BAD_RESPONSE")`, and `fetch_page` was called exactly 10 times.
    - `collect_pages_later_page_failure_returns_no_partial_list`: page 2 returns `Err("GOOGLE_NETWORK")` → `Err("GOOGLE_NETWORK")`.
  - In `google/calendar.rs` tests:
    - `events_url_pages_at_250_and_asks_for_next_token` replaces the `maxResults=50` assertion in `events_url_asks_for_single_events_and_never_the_description` (around line 524). Assert `maxResults=250`, `nextPageToken` and `eventType` in `fields`, and no `pageToken` when `None`.
    - `events_url_carries_the_page_token`: `Some("abc==")` → the URL contains `pageToken=abc%3D%3D`.
    - `next_page_token_reads_absent_empty_and_present`: `{}` → `None`, `{"nextPageToken":""}` → `None`, `{"nextPageToken":"x"}` → `Some("x")`, `not json` → `Err("GOOGLE_BAD_RESPONSE")`.
    - `parse_events_reads_event_type`: an item with `"eventType":"workingLocation"` → `event_type == Some("workingLocation")`; an item without it → `None`.

- [ ] **Step 2: Run the tests; they fail.**
  Run: `cd src-tauri && cargo test -- collect_pages events_url next_page_token parse_events_reads_event_type`
  Expected: compile errors (`collect_pages`, `next_page_token` not found; `events_url` arity).

- [ ] **Step 3: Implement the Interfaces above.**
  - `collect_pages` is a plain loop. It stays network-free so it is testable.
  - Google's `fetch_events` becomes `fetch_event_pages(access, start_iso, end_iso) -> Result<Vec<String>, String>`. It calls `collect_pages(MAX_CALENDAR_PAGES, GOOGLE_BAD_RESPONSE, |token| one_page(events_url(.., token.as_deref())), next_page_token)`. Each page keeps today's request: timeout, no redirects, `classify_events_status`.
  - `google_current_meetings` passes the paged fetch to `fetch_with_refresh`, so an auth refresh restarts from page 1.
  - Rewrite the `fetch_events` doc comment that says "No `nextPageToken` follow-up…". It must now say ranges span weeks, so every page is followed up to the cap, and a cap hit is an error rather than a truncated list.

- [ ] **Step 4: Run the whole Rust suite; it passes.**
  Run: `cd src-tauri && cargo test`
  Expected: PASS, including the existing `event_fields_ask_for_the_meet_link` and the credential-scan test (`graph/mod.rs`, around line 859).

- [ ] **Step 5: Commit.**
  `git add src-tauri/src && git commit -m "feat(calendar): page Google calendar reads and parse eventType"`

---

### Task 2: Rust — Graph paging, Prefer headers, immutable ids, `showAs`, attendee responses

Spec: §1 "Graph event ids" (decision below), §3 Rust bullets on `nextLink`, Shared rules "Participants".

**Decision recorded for §1:** nothing persists a Graph event id today. A grep of `src/lib/database`, `src/lib/odoo` and `src-tauri/src/db` for `eventId`, `event_id` and `calendarKey` finds nothing. `useCalendarProposal` holds `eventId` only in memory, and Notion `snap.key` holds only Google keys. So switch to `IdType="ImmutableId"` now. Put a doc comment on `PREFER_IMMUTABLE_ID` saying the id format must never change again: Outlook snapshot keys and Notion page keys depend on it.

**Files:**
- Modify: `src-tauri/src/graph/calendar.rs`, `src-tauri/src/graph/mod.rs`
- Test: `#[cfg(test)] mod tests` in `src-tauri/src/graph/calendar.rs`

**Interfaces:**
- Consumes: `collect_pages`, `MAX_CALENDAR_PAGES` (Task 1).
- Produces:
  - `pub(crate) const PREFER_IMMUTABLE_ID: &str = "IdType=\"ImmutableId\"";`
  - `CALENDAR_VIEW_PAGE_SIZE: u32 = 100`.
  - `$select` becomes `"id,subject,start,end,isCancelled,isAllDay,responseStatus,organizer,attendees,showAs"`.
  - `calendar_view_url(start_iso: &str, end_iso: &str) -> String`: the first page's full URL with `startDateTime`, `endDateTime`, `$select` and `$top=100`.
  - `calendar_view_request(client: &reqwest::Client, access: &str, url: &str) -> reqwest::RequestBuilder`: GET with bearer auth and **two** appended `Prefer` headers, `PREFER_UTC` and `PREFER_IMMUTABLE_ID`.
  - `next_link(body: &str) -> Result<Option<String>, String>`: reads `@odata.nextLink`. Absent gives `None`. A link that does not start with `https://graph.microsoft.com/`, or malformed JSON, gives `GRAPH_BAD_RESPONSE`.
  - `fetch_calendar_view(access, start_iso, end_iso) -> Result<Vec<String>, String>` (paged; today's status mapping applies per page).
  - `parse_events` sets `show_as` from `showAs`, and each attendee's `response` from `status.response` when it is a string. The organizer stays `None`.

- [ ] **Step 1: Write the failing tests.**
  - `every_page_request_sends_both_prefer_headers`: `calendar_view_request(&Client::new(), "tok", "https://graph.microsoft.com/v1.0/me/calendarView?x=1").build().unwrap()`. `headers().get_all("Prefer")` yields exactly `[PREFER_UTC, PREFER_IMMUTABLE_ID]`. Build it once with the first-page URL and once with a nextLink URL.
  - `calendar_view_url_selects_show_as_and_pages_at_100`: the URL contains `%24top=100` (or `$top=100`, whichever encoding the builder uses; assert on the decoded query) and `showAs` in `$select`.
  - `next_link_accepts_graph_and_rejects_other_hosts`: absent → `Ok(None)`. `https://graph.microsoft.com/v1.0/me/calendarView?$skiptoken=a` → `Ok(Some(..))`. `https://evil.example/x` → `Err("GRAPH_BAD_RESPONSE")`. `http://graph.microsoft.com/…` (not https) → `Err("GRAPH_BAD_RESPONSE")`. `not json` → `Err("GRAPH_BAD_RESPONSE")`.
  - `parse_events_reads_attendee_status_response`: one attendee per value `accepted`, `declined`, `tentativelyAccepted`, `notResponded`, `none` → `response == Some(<same string>)`. An attendee with no `status` → `None`. The organizer → `None`.
  - `parse_events_reads_show_as`: `"showAs":"oof"` → `show_as == Some("oof")`; missing → `None`.
  - Update the existing `PREFER_UTC` value test (around line 454) only if it asserts a single header count.

- [ ] **Step 2: Run the tests; they fail.**
  Run: `cd src-tauri && cargo test --lib graph::calendar`
  Expected: FAIL to compile (`calendar_view_request`, `next_link`, `PREFER_IMMUTABLE_ID` missing).

- [ ] **Step 3: Implement the Interfaces above.**
  - `fetch_calendar_view` calls `collect_pages(MAX_CALENDAR_PAGES, GRAPH_BAD_RESPONSE, |link| send(calendar_view_request(.., link.unwrap_or(first_url))), next_link)`.
  - In `graph_current_meetings` (`graph/mod.rs` around 770–830), the single refresh-and-retry on `GRAPH_AUTH_REJECTED` wraps the whole paged fetch. Each body is parsed with `parse_events`, and the event lists are concatenated before today's generation backstop.
  - Rewrite the "deliberate, not an oversight" doc comment on `fetch_calendar_view` to describe paging, the cap and the host check.
  - Update the `CalendarParticipant.response` doc comment in `graph/mod.rs` (lines 26-27, "Graph sets `None`"). Graph now fills it from `status.response` for attendees; the organizer stays `None`.

- [ ] **Step 4: Run the whole Rust suite; it passes.**
  Run: `cd src-tauri && cargo test`
  Expected: PASS.

- [ ] **Step 5: Commit.**
  `git add src-tauri/src && git commit -m "feat(calendar): page Graph reads with immutable ids, showAs and attendee responses"`

---

### Task 3: TS calendar model — snapshot `source` and `response`, `isTentative`, `usablePick`, range reads

Spec: Shared rules "Participants" (response, tentative), §1 "usable pick" and `source`, §3 TS.

**Files:**
- Modify: `src/types/calendar.ts`, `src/lib/calendar/calendar-snapshot.ts`, `src/lib/calendar/current-meeting.ts`, `src/lib/calendar/fetch-google-meetings.ts`, `src/hooks/useGoogleMeetingCapture.ts` (the `buildSnapshot` call site, line 193)
- Test: `src/tests/calendar-snapshot.test.ts`, `src/tests/current-meeting.test.ts`, `src/tests/fetch-google-meetings.test.ts`, `src/tests/calendar-snapshot.action.test.ts` (run only)

**Interfaces:**
- Produces:
  - `CalendarEvent.showAs?: string | null; CalendarEvent.eventType?: string | null;` These are optional, so existing fixtures still compile.
  - `export type SnapshotSource = "google" | "outlook";`
  - `SnapshotParticipant.response?: string | null`.
  - `CalendarSnapshot.source?: SnapshotSource | null`.
  - `parseSnapshot` always sets both fields: `source` is the value when it is one of the two strings, else `null`; `response` is the value when it is a string, else `null`.
  - `buildSnapshot(event: CalendarEvent, ownAddress: string | null, source: SnapshotSource): CalendarSnapshot`. It copies `response` per participant. The existing `declined` filter is unchanged.
  - `isTentative(response: string | null | undefined): boolean`: true for `tentative` and `tentativelyAccepted`, compared case-insensitively.
  - `groupParticipants<T>(snapshot: CalendarSnapshot, view: (p: SnapshotParticipant, isOwn: boolean) => T): { teamLabel: string; team: T[]; external: { domain: string; people: T[] }[]; otherGuests: T[]; omitted: number }`. This is `groupAttendees`' body made generic. `groupAttendees(snapshot)` becomes `groupParticipants(snapshot, (p) => displayText(displayOf(p)))`, and its output is unchanged.
  - `usablePick(events: CalendarEvent[], at: number): CalendarEvent | null`, in `current-meeting.ts`. `pickCurrentMeeting(events, at)`: `one` → its event; `several` → `slotEventAt(candidates, at) ?? candidates[0]`; `none` → `null`.
  - `fetchGoogleMeetingsBetween(startMs: number, endMs: number): Promise<FetchGoogleMeetingsResult>`. It never rejects. `fetchCurrentGoogleMeetings(now)` becomes `fetchGoogleMeetingsBetween(now - QUERY_WINDOW_MS, now + QUERY_WINDOW_MS)`.

- [ ] **Step 1: Write the failing tests.**
  - `calendar-snapshot.test.ts`:
    - `parseSnapshot reads source google and outlook`.
    - `parseSnapshot maps an unknown source to null` (`"source":"yahoo"` → `null`).
    - `parseSnapshot leaves a non-string response null` (`"response": 3` → `null`).
    - `parseSnapshot reads an old row lacking source and response` → `source === null`, every `response === null`.
    - `buildSnapshot → parseSnapshot round-trips source and response`: an Outlook event with a `tentativelyAccepted` guest → the parsed participant has `response: "tentativelyAccepted"` and `source: "outlook"`.
    - `buildSnapshot drops declined Outlook guests`.
    - `isTentative is true for tentative and tentativelyAccepted only` (also false for `accepted`, `declined`, `null`, `undefined`).
  - `current-meeting.test.ts`:
    - `usablePick returns the one candidate`.
    - `usablePick picks the latest-started candidate containing at`: candidates start 10:00–11:00 and 10:30–11:30, at 10:40 → the 10:30 event.
    - `usablePick falls back to the earliest candidate when none contains at`: both start after `at` but within `EARLY_JOIN_MS` → the earlier one.
    - `usablePick returns null for none`.
  - `fetch-google-meetings.test.ts`:
    - `fetchGoogleMeetingsBetween passes both bounds as ISO`: the invoke args are `startIso = new Date(s).toISOString()` and `endIso = new Date(e).toISOString()`.
    - `fetchGoogleMeetingsBetween never rejects`: invoke rejects → `{ kind: "error" }`.

- [ ] **Step 2: Run the tests; they fail.**
  Run: `npx vitest run src/tests/calendar-snapshot.test.ts src/tests/current-meeting.test.ts src/tests/fetch-google-meetings.test.ts`
  Expected: FAIL (`isTentative`, `usablePick`, `fetchGoogleMeetingsBetween` not exported; round trip loses fields).

- [ ] **Step 3: Implement the Interfaces above.** Update the `CalendarParticipant.response` doc comment in `src/types/calendar.ts` (line 57, "Graph leaves it null"): Graph now fills it for attendees. Fix every existing `buildSnapshot(e, own)` call site. Today the only one is `useGoogleMeetingCapture.ts:193`; pass `"google"` there until Task 6.

- [ ] **Step 4: Run the tests and the type check; both pass.**
  Run: `npx vitest run src/tests/calendar-snapshot.test.ts src/tests/current-meeting.test.ts src/tests/fetch-google-meetings.test.ts src/tests/calendar-snapshot.action.test.ts && npx tsc --noEmit`
  Expected: PASS.

- [ ] **Step 5: Commit.**
  commit the Files above by path: `git commit -m "feat(calendar): snapshot source and responses, usablePick, range Google read"` plus the trailers

---

### Task 4: Calendar name becomes the title

Spec: §2 in full; §4 "`listConversations` also returns `title_source`".

**Files:**
- Create: `src/lib/conversation-title-announce.ts`
- Modify: `src/types/completion.ts`, `src/lib/database/chat-history.action.ts`, `src/pages/meetings/index.tsx` (`commitRename`), `src/pages/meetings/components/View.tsx` (rename around line 176)
- Test: `src/tests/chat-history.calendar-title.test.ts` (new, sql.js, set up like `src/tests/chat-history.list-conversations.test.ts`), `src/tests/chat-history.list-conversations.test.ts`, `src/tests/conversation-title-announce.test.ts` (new)

**Interfaces:**
- Produces:
  - `export type TitleSource = "auto" | "manual" | "calendar";` and `ConversationListItem.titleSource?: TitleSource` in `src/types/completion.ts`.
  - `announceConversationTitle(payload: { id: string; title: string; titleSource: TitleSource }): void`. It dispatches `new CustomEvent("conversation-title-updated", { detail: payload })`. It then writes `safeLocalStorage.setItem(CONVERSATION_RENAMED_KEY, JSON.stringify({ ...payload, timestamp: Date.now() }))`. Import `safeLocalStorage` from `@/lib/storage/helper` and `CONVERSATION_RENAMED_KEY` from `@/lib/chat-constants`.
  - `applyCalendarTitle(conversationId: string, subject: string | null): Promise<boolean>`:
    - It trims the subject and caps it at `MAX_SUBJECT` (from `@/lib/calendar/calendar-snapshot`). A null or blank subject returns `false` with no query.
    - It runs `UPDATE conversations SET title = ?, title_source = 'calendar' WHERE id = ? AND title_source IN ('auto', 'calendar')`.
    - When `rowsAffected > 0`, it calls `announceConversationTitle({ id, title, titleSource: "calendar" })` and returns `true`.
    - It catches every error, logs it and returns `false`, like `applySummaryTitleToConversation`.
  - `createConversation`: the adopt step runs **after** the existing try/catch, outside the rollback scope, just before the final `return`. Today the try spans the INSERTs and the return, and its catch runs a compensating rollback (`chat-history.action.ts:135-189`). So move the return out of the try, and wrap the adopt step in its own try/catch that logs and continues: `getCalendarSnapshot(id)` (it can reject), then `applyCalendarTitle(id, snapshot.subject)` when there is a snapshot. A failure here never rolls back the inserted row and never rethrows.
  - `listConversations` selects `title_source` and maps it to `titleSource`.
  - `commitRename` (page) and `View.tsx` replace their hand-rolled two-channel dispatch with `announceConversationTitle({ id, title: trimmed, titleSource: "manual" })`.

- [ ] **Step 1: Write the failing tests.**
  - `chat-history.calendar-title.test.ts` (real SQL via sql.js and the real migrations):
    - `auto becomes calendar`: row `title_source='auto'` → `applyCalendarTitle(id, "Weekly sync")` returns `true`; the row reads `('Weekly sync','calendar')`.
    - `calendar is replaced by a newer calendar title`.
    - `manual is never touched`: returns `false`; the title is unchanged.
    - `blank subject does nothing`: `"   "` and `null` → `false`, and no UPDATE was issued.
    - `subject is trimmed and capped at MAX_SUBJECT`: 250 chars → the stored length is 200.
    - `a throwing database returns false`: `getDatabase` rejects → resolves `false`.
    - `snapshot first, then INSERT adopts the calendar title`: save a snapshot (`saveCalendarSnapshot`) for an id with no row (`applyCalendarTitle` returns `false`), then `createConversation(...)` → the row has the snapshot subject and `'calendar'`.
    - `INSERT first, then the snapshot save renames`.
    - `manual rename between snapshot save and INSERT wins`: snapshot saved, INSERT, `renameConversationManually`, then `applyCalendarTitle` again → stays manual. And INSERT, rename, then `applyCalendarTitle` → stays manual.
    - `announce fires only when a row changed`: spy on `window.dispatchEvent` and on the `safeLocalStorage.setItem` key. Changed → called once each, with `titleSource: "calendar"`. Manual → neither is called.
    - `adopt failure leaves the inserted row and resolves`: `getCalendarSnapshot` rejects during `createConversation` → it resolves, and the row and its messages exist with the original title.
    - `automatic title paths never touch a calendar row`: on a `'calendar'` row, `updateConversationTitle` and `applySummaryTitleToConversation` leave the title and `title_source` unchanged.
  - `chat-history.list-conversations.test.ts`: `returns titleSource` for `'auto'`, `'manual'` and `'calendar'` rows.
  - `conversation-title-announce.test.ts`: `fires both channels with a changing nonce`. Two calls with the same payload give two different `timestamp` values (advance fake time between them), and the window event's `detail` equals the payload.

- [ ] **Step 2: Run the tests; they fail.**
  Run: `npx vitest run src/tests/chat-history.calendar-title.test.ts src/tests/chat-history.list-conversations.test.ts src/tests/conversation-title-announce.test.ts`
  Expected: FAIL (missing exports).

- [ ] **Step 3: Implement the Interfaces above.**

- [ ] **Step 4: Run these tests plus the existing chat-history and page suites; all pass.**
  Run: `npx vitest run src/tests/chat-history. src/tests/conversation-title-announce.test.ts src/tests/meetings-page && npx tsc --noEmit`
  Expected: PASS. The existing rename assertions in the page suites see the same two channels. If one asserts the exact `detail` object, update it to include `titleSource: "manual"`.

- [ ] **Step 5: Commit.**
  `git add -A src && git commit -m "feat(meetings): name calendar-linked recordings after their event"`

---

### Task 5: `useHistory` — `storage` listener, `titleSource` patch, `reloadConversations`

Spec: §2 "When a row changes" and "Both announce payloads carry `titleSource`"; §4 "One coordinated refresh" (the `useHistory` part).

**Files:**
- Modify: `src/hooks/useHistory.ts`
- Test: `src/tests/useHistory.test.tsx` (new; mock `@/lib/database/chat-history.action` by leaf)

**Interfaces:**
- Consumes: `TitleSource` (Task 4).
- Produces:
  - `UseHistoryType` gains `reloadConversations: () => Promise<ConversationListItem[] | null>`. It re-reads `listConversations()`, sets the list and returns it. On failure it **keeps the previous list** and returns `null`. The existing mount load keeps today's behaviour: a failed first load shows `[]`.
  - `reloadConversations` is `useCallback(…, [])`, so its identity is stable across renders.
  - Latest wins. A monotonic `loadSeq` ref is shared by the mount load, `refreshConversations` and `reloadConversations`. Each load takes `token = ++loadSeq.current` and sets state only if `token === loadSeq.current` when it settles. A superseded `reloadConversations` call resolves `null` and sets nothing. A slow mount load can never overwrite a newer reload.
  - The mount effect keeps loading on mount. `useMeetingSources` (Task 11) also calls `reloadConversations` at mount (spec §4); `loadSeq` makes the two mount loads safe, because the later one wins.
  - The window `conversation-title-updated` handler, and a new `storage` handler for `CONVERSATION_RENAMED_KEY`, both patch `title` and also `titleSource` when the payload has it.
  - The `storage` handler parses `event.newValue` defensively: malformed JSON or a missing `id`/`title` is ignored. It is removed on unmount.

- [ ] **Step 1: Write the failing tests.**
  - `reloadConversations keeps the previous list when a re-read fails`: the first load returns `[a, b]`; the next call rejects → the list is still `[a, b]` and it resolved `null`.
  - `reloadConversations returns and sets the new list`.
  - `a slow mount load never overwrites a newer reload`: the mount read is deferred; a reload resolves `[c]`; then the mount read resolves `[a, b]` → the list stays `[c]`.
  - `of two overlapping reloads the later one wins`: the first resolves last → it resolves `null` and the list holds the second result.
  - `reloadConversations keeps its identity across renders`.
  - `a storage event patches title and titleSource`: dispatch `new StorageEvent("storage", { key: CONVERSATION_RENAMED_KEY, newValue: JSON.stringify({ id: "a", title: "X", titleSource: "calendar", timestamp: 1 }) })` → row `a` has `title "X"` and `titleSource "calendar"`.
  - `the window event patches titleSource` (`"manual"`).
  - `a malformed storage value is ignored` and `another key is ignored`.

- [ ] **Step 2: Run the tests; they fail.**
  Run: `npx vitest run src/tests/useHistory.test.tsx`
  Expected: FAIL.

- [ ] **Step 3: Implement the Interfaces above.**

- [ ] **Step 4: Run the tests and the page suites; they pass.**
  Run: `npx vitest run src/tests/useHistory.test.tsx src/tests/meetings-page && npx tsc --noEmit`
  Expected: PASS.

- [ ] **Step 5: Commit.**
  `git add -A src && git commit -m "feat(history): patch title source from both rename channels; non-destructive reload"`

---

### Task 6: Capture — save Outlook snapshots

Spec: §1 in full. Read `src/hooks/useGoogleMeetingCapture.ts` lines 60–215 before starting.

**Files:**
- Create: `src/lib/calendar/capture-decision.ts`
- Modify: `src/hooks/useGoogleMeetingCapture.ts`
- Test: `src/tests/capture-decision.test.ts` (new), `src/tests/google-meeting-capture.test.tsx`, `src/tests/completion-calendar-wiring.test.tsx` (run only)

**Interfaces:**
- Consumes: `usablePick`, `buildSnapshot(.., source)` (Task 3); `fetchMeetingsBetween`, `QUERY_WINDOW_MS` (existing, `src/lib/calendar/fetch-current-meetings.ts`); `applyCalendarTitle` (Task 4).
- Produces:
  - `type SnapshotDecision = { kind: "save"; snapshot: CalendarSnapshot } | { kind: "delete" } | null` (`null` = write nothing).
  - `googleSnapshot(google: FetchGoogleMeetingsResult, at: number): CalendarSnapshot | null`. It returns `buildSnapshot(pick, google.ownAddress, "google")` when Google is `ok` with a usable pick, else `null`.
  - `decideSnapshot(src: "capture" | "reconnect", google: FetchGoogleMeetingsResult, outlook: FetchCurrentMeetingsResult | "timeout", at: number): SnapshotDecision`. First matching rule wins:
    1. Google usable pick → save Google.
    2. Outlook `ok` with a usable pick → save `buildSnapshot(pick, outlook.ownAddress, "outlook")`.
    3. `src === "capture"` → delete.
    4. `src === "reconnect"`, Google `ok` (no pick), and Outlook `ok` (no pick) or `absent` → delete.
    5. Otherwise → `null`.

Hook changes (keep the diff small; the hook keeps its name):
- `read.current = async (src, ctx: { at: number; rec: …; gen: number })` replaces the reads of `arm.current!` inside `read`.
  - A capture builds `ctx = { at: Date.now(), rec: getActiveAutoRecording(), gen: convGen.current }`.
  - Each read, capture or reconnect, stores **its own copy** `const mine = { ...ctx }` in a new `inflight` ref for the whole read, and clears it in `finally` only if `inflight.current === mine`. A reconnect re-read gets the same `at`/`rec`/`gen` values but a new object, so the dropped read's `finally` never clears the re-read's entry.
- The Outlook read is **always** started, next to the Google one:
  - capture → `withTimeout(fetchCurrentMeetings(), OUTLOOK_CHECK_TIMEOUT_MS)`;
  - reconnect → `withTimeout(fetchMeetingsBetween(ctx.at - QUERY_WINDOW_MS, ctx.at + QUERY_WINDOW_MS), OUTLOOK_CHECK_TIMEOUT_MS)`.
  - `tickEnabled` stays `src === "capture" && latest.current.tickEnabled`, read at the start.
  - Update the `tickEnabled` doc comment on `GoogleMeetingCaptureInputs` (line 30, "false makes no Outlook read"). It now gates only the Notion tick; Outlook is always read for the snapshot.
- After `await g`: run today's `seq`/`gen` guard, logging, and the amber/`arm`/`setCardEvent` logic unchanged. Then:
  - `const early = googleSnapshot(result, ctx.at)`. If set: `pending = { kind: "save", snapshot: early }; flush()` before awaiting Outlook. This is today's position.
  - Then `const outlook = await o`, and `detectionLog` the Outlook outcome (`ok n`, `absent`, `error <code>`, `timeout`).
  - If `!early`: guard `seq === readSeq.current && ctx.gen === convGen.current` (never `tickGen`). Then `const d = decideSnapshot(src, result, outlook, ctx.at)`; if `d`, set `pending = d; flush()`.
  - The tick block stays as today: its own `seq`/`tickGen` guard, `decideCheckOne(result, outlook, now)`. It runs only when `tickEnabled`.
- The connection listener becomes: `readSeq.current += 1; pending.current = null; const ctx = inflight.current ?? arm.current; if (ctx) void read.current("reconnect", ctx).catch(() => {})`. That is exactly one re-read.
- `flush`: after `saveCalendarSnapshot(id, job.snapshot, now)` resolves, `await applyCalendarTitle(id, job.snapshot.subject)` inside the same chained `write`.

- [ ] **Step 1: Write the failing tests.**
  - `capture-decision.test.ts`, covering every row of `decideSnapshot` for both `src` values:
    - Google one → save google;
    - Google several → the `slotEventAt` pick;
    - Google none and Outlook one → save outlook, and `snapshot.source === "outlook"`;
    - neither → capture delete / reconnect delete;
    - Outlook-only (Google `absent`) with a pick → save outlook;
    - Google none with Outlook `error`, `timeout` or `absent`: capture → delete. Reconnect → `null` for `error`/`timeout`, delete for `absent`;
    - Google `error` with Outlook `ok` and no pick: reconnect → `null`.
  - `google-meeting-capture.test.tsx`. Add `fetchMeetingsBetween` and `QUERY_WINDOW_MS` to the `fetch-current-meetings` mock, and mock `@/lib/database/chat-history.action` with `applyCalendarTitle: vi.fn().mockResolvedValue(true)`.
    - **Update, do not delete:** "several and absent store nothing" (around line 352). `several` now saves the slot pick; `absent` still deletes.
    - **Update:** "tickEnabled false makes no Outlook read and never ticks" (around line 502) becomes "tickEnabled false still reads Outlook for the snapshot and never ticks".
    - **Update:** "drops an in-flight read when the Google connection changes" (around line 259). The in-flight read is dropped **and** re-read once for the same `at`.
    - **Keep:** "a Google error result deletes the stored snapshot" (around line 339). It still holds at capture when Outlook has no pick.
    - New: `Outlook-only capture saves an outlook snapshot and applies its title`.
    - New: `odooTargetsCleared during the Outlook wait still saves the snapshot` (resolve Outlook with deferred promises).
    - New: `conversationLoaded during the Outlook wait writes and renames nothing`.
    - New: `a Google connect during an Outlook-only read re-reads once` (`arm` is null).
    - New: `a Google connect with an in-flight capture and an older arm re-reads only the in-flight capture` (assert one reconnect read, with the in-flight `at`).
    - New: `the reconnect keeps the Outlook snapshot when Google re-reads with no pick and Outlook errors` (no write).
    - New: `a Google reconnect replaces an Outlook snapshot and the title follows` (save google, then `applyCalendarTitle` with the Google subject).
    - New: `Google none and a hung Outlook write nothing until the timeout, then delete` (fake timers; advance to `OUTLOOK_CHECK_TIMEOUT_MS - 1` → no write; to the timeout → delete).
    - New: `a newer capture during the Outlook wait drops the older snapshot decision` (the first capture's Outlook resolves after a second capture started → only the second capture writes).
    - New: `a second reconnect during a reconnect re-read keeps the in-flight entry` (two connection events while the first re-read is pending → each re-reads the in-flight `at`; the first's `finally` does not clear the second's entry).

- [ ] **Step 2: Run the tests; they fail.**
  Run: `npx vitest run src/tests/capture-decision.test.ts src/tests/google-meeting-capture.test.tsx`
  Expected: FAIL.

- [ ] **Step 3: Implement the Interfaces and hook changes above.**

- [ ] **Step 4: Run these tests plus `src/tests/completion-calendar-wiring.test.tsx`; all pass.**
  Run: `npx vitest run src/tests/capture-decision.test.ts src/tests/google-meeting-capture.test.tsx src/tests/completion-calendar-wiring.test.tsx && npx tsc --noEmit`
  Expected: PASS.

- [ ] **Step 5: Commit.**
  `git add -A src && git commit -m "feat(capture): save Outlook snapshots and name recordings after the event"`

---

### Task 7: Batched reads — snapshots and summary digests

Spec: §4 "New batched DB reads".

**Files:**
- Create: `src/lib/database/summary-digest.action.ts`
- Modify: `src/lib/database/calendar-snapshot.action.ts`, `src/lib/database/meeting-context.action.ts` (add `export` to `safeJsonParse`, line 27)
- Test: `src/tests/calendar-snapshot.action.test.ts`, `src/tests/summary-digest.action.test.ts` (new, sql.js)

**Interfaces:**
- Produces:
  - `listCalendarSnapshots(): Promise<Map<string, CalendarSnapshot> | null>`. It runs `SELECT conversation_id, snapshot_json FROM calendar_snapshots` (add it to `CALENDAR_SNAPSHOT_SQL` as `listAll`). Rows that `parseSnapshot` rejects are skipped.
  - `interface SummaryDigest { summary: string; title: string | null; participants: string[]; actionItems: string[]; meetingStartedAt: number | null; meetingEndedAt: number | null }`.
  - `listSummaryDigests(): Promise<Map<string, SummaryDigest> | null>`. It selects `conversation_id, summary, title, participants, action_items, meeting_started_at, meeting_ended_at FROM meeting_summaries`. `conversation_id` is `UNIQUE`. JSON columns go through `safeJsonParse<unknown>(…, [])`, then a shape check: a non-array becomes `[]`, and an array keeps only its string entries. `title` goes through `row.title || null`.
  - Both catch everything, log it and resolve to `null`. Neither ever rejects. `null` means "the read failed", so a caller can keep its previous map (Task 11); an empty table gives an empty `Map`.

- [ ] **Step 1: Write the failing tests.**
  - `listCalendarSnapshots returns one entry per row and skips unparseable json`.
  - `listCalendarSnapshots resolves null when the database throws`, and `an empty table gives an empty map`.
  - `listSummaryDigests maps every column` (participants and action items parsed; malformed JSON → `[]`).
  - `listSummaryDigests keeps only string entries of array columns`: `participants` stored as `{"a":1}` → `[]`; as `["Ann", 3, null]` → `["Ann"]`.
  - `listSummaryDigests resolves null when the database throws`.

- [ ] **Step 2: Run the tests; they fail.**
  Run: `npx vitest run src/tests/calendar-snapshot.action.test.ts src/tests/summary-digest.action.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement the Interfaces above.**

- [ ] **Step 4: Run the tests and the type check; they pass.** Same command, then `npx tsc --noEmit`. Expected: PASS.

- [ ] **Step 5: Commit.**
  `git add -A src && git commit -m "feat(meetings): batched snapshot and summary digest reads"`

---

### Task 8: `useCalendarRange` — cached range reads for both providers

Spec: §3 "New hook `useCalendarRange`" and "Hook contract details"; Shared rules "Calendar read fails".

**Files:**
- Create: `src/hooks/useCalendarRange.ts`, `src/lib/calendar/outlook-errors.ts`
- Test: `src/tests/useCalendarRange.test.tsx` (new)

**Interfaces:**
- Consumes: `fetchGoogleMeetingsBetween` (Task 3), `fetchMeetingsBetween` (existing), `GOOGLE_CONNECTION_CHANGED_EVENT` from `@/lib/storage/google-config.storage`.
- Produces:
  - `type RangeEvents = { events: CalendarEvent[]; ownAddress: string | null }`.
  - `type ProviderRange<C extends string> = { kind: "loading" } | ({ kind: "ok" } & RangeEvents) | { kind: "absent" } | { kind: "error"; code: C; last: RangeEvents | null }`.
  - `type CalendarRanges = { google: ProviderRange<GoogleErrorCode>; outlook: ProviderRange<GraphErrorCode> }`.
  - `useCalendarRange(startMs: number, endMs: number, opts?: { keepPrevious?: boolean }): CalendarRanges`.
    - Default (`keepPrevious` false, used by the grid): after a range change, a provider with no entry for the new key reads `loading`. It never shows another range's events.
    - `keepPrevious: true` (used by the List): per provider, while the new key's entry is `loading`, it returns the last non-`loading` value this hook instance returned. When the new key's entry is `error` with `last: null`, it returns that error with `last` set to the events it last showed. So "Show more upcoming" or a midnight key change never blanks Upcoming, and a failed read keeps the earlier rows next to the error line.
    - The held value is per provider and is **dropped when that provider's `gen` changes** (the store exposes each provider's `gen` alongside its snapshot). After a connection change the List never shows the previous account's events, even when the re-read fails.
    - Derived values are memoised, so the return value stays reference-stable when nothing changed.
  - `rangeEvents(r: ProviderRange<string>): RangeEvents | null`: `ok` → itself; `error` → `last`; otherwise `null`.
  - `MAX_RANGE_ENTRIES = 20`.
  - `resetCalendarRangeCache(): void` (for tests).
  - `OUTLOOK_COPY: Record<GraphErrorCode, string>` in `outlook-errors.ts`, static copy only:
    - `GRAPH_NOT_CONNECTED`: "Outlook is not connected."
    - `GRAPH_CONSENT_REQUIRED`: "Outlook needs permission again. Reconnect it in Settings."
    - `GRAPH_AUTH_CANCELLED`: "Outlook sign-in was cancelled."
    - `GRAPH_AUTH_EXPIRED`: "Outlook sign-in expired. Reconnect it in Settings."
    - `GRAPH_AUTH_REJECTED`: "Outlook rejected the stored sign-in. Reconnect it in Settings."
    - `GRAPH_BAD_RESPONSE`: "Outlook sent a response Meetwings could not read."
    - `GRAPH_THROTTLED`: "Outlook is limiting requests. Try again in a minute."
    - `GRAPH_NETWORK`: "Could not reach Outlook. Check your connection."
    - `GRAPH_NO_KEYCHAIN`: "The system keychain is unavailable, so Outlook cannot sign in."

Store design (module level; the hook is a thin `useSyncExternalStore` over it):
- `key = \`${startMs}-${endMs}\``.
- Per provider: `entries: Map<key, ProviderRange<C>>` (the provider's error code type). Map insertion order is the age order. A write is `entries.delete(key); entries.set(key, value)`, so it moves the entry to the end; then the first (oldest) key is dropped while `size > MAX_RANGE_ENTRIES`. Also per provider: `gen: number` and `inflight: Map<key, token>`, where `token` is a fresh object per read.
- `getSnapshot(key)` returns the **same object** until either provider's entry for that key changes, so the return value is reference-stable. A missing entry reads as a shared `LOADING` constant.
- `refresh(provider, key, start, end)`:
  - Skip if `inflight` has the key.
  - Create `token = {}`, set `inflight.set(key, token)`, capture `g = gen[provider]` and fetch.
  - On settle, delete the key from `inflight` **only if** `inflight.get(key) === token`. So a stale read settling after a connection change never removes the newer read's entry.
  - Drop the result if `gen[provider] !== g`.
  - `ok` / `absent` replace the entry. `error` stores `{ kind: "error", code, last }`, where `last` is the previous entry's events (from `ok`, or the previous `error`'s `last`).
  - Notify.
- The hook calls `refresh` for both providers on mount and whenever `[startMs, endMs]` changes.
- Listeners are **module-level**, one subscription per event, shared by every mounted hook:
  - A module `mounted: Set<{ current: { startMs: number; endMs: number } }>` holds each mounted hook's range ref. The hook adds its ref on mount and removes it on unmount.
  - The first add subscribes; the removal that empties the set unsubscribes. If the set empties before a `listen` promise resolves, the unlisten runs as soon as it resolves (the `useMeetingLogQueue.ts:514-550` cancelled-flag pattern).
  - Each subscription has **its own** cancel flag in a closure object, never one module-level flag. `main.tsx` wraps the app in `React.StrictMode`, so add → remove → add can happen before the first `listen` resolves: the first subscription is cancelled and unlistened when it resolves, and the second one stays live. Exactly one listener per event is live at any time.
  - `getCurrentWebviewWindow().onFocusChanged(({ payload }) => …)`: on `payload: true`, refresh both providers for every mounted range.
  - `listen(GOOGLE_CONNECTION_CHANGED_EVENT, …)`: **once** per event, `gen.google++` and clear Google's entries and `inflight`; then re-read Google for every mounted range. Two mounted hooks (List and grid) cause one bump and one clear, not two.
  - `listen("graph-connection-changed", …)` (dispatched at `src/hooks/useCalendarProposal.ts:195`): the same for Outlook.
- `resetCalendarRangeCache()` also clears `mounted` and unsubscribes.

- [ ] **Step 1: Write the failing tests** (deferred promises; mock the two fetch leaves, `@tauri-apps/api/event` and `@tauri-apps/api/webviewWindow`; call `resetCalendarRangeCache()` in `beforeEach`):
  - `out-of-order range changes: slow week A, fast week B, B wins`: A resolves after B → the hook returns B's events, and A's result is cached under A's key only.
  - `never returns the previous week's events after a range change`: on the first render after the change, both providers are `loading`, not week A's data.
  - `going back to a seen week is a cache hit`: the value is returned synchronously and a refresh is still issued.
  - `dedupes concurrent reads for one provider and range`: two hooks on the same range → one fetch per provider.
  - `refreshes on focus` (the focus handler with `payload: true` → a second fetch).
  - `a focus after a range change refreshes the new range`: render A, rerender with B, fire focus → the fetch args are B's bounds, not A's.
  - `a connection change is not swallowed by an in-flight read`, parametrised over both providers (`GOOGLE_CONNECTION_CHANGED_EVENT` and `"graph-connection-changed"`): that provider is in flight, the event fires → a second fetch for that provider starts, and the first result is discarded. The other provider's fetch count and entry are unchanged.
  - `a stale settle after a connection change keeps the new read deduped`: the old read settles while the new one is in flight; a focus then starts no third fetch.
  - `one connection change with two hooks mounted bumps once and re-reads each range`: hooks on ranges A and B, the Google event fires → exactly one new Google fetch per range, and both results are committed.
  - `unmount unlistens all three listeners`, and `a listen that resolves after unmount is unlistened at once` (defer the `listen` promise past unmount).
  - `mount, unmount, mount before listen resolves leaves exactly one live listener per event` (StrictMode shape): fire the Google event once → one `gen` bump, one re-read per mounted range.
  - `no fetch after unmount`: unmount, then fire focus and both connection events → no new fetch.
  - `keepPrevious keeps the previous range's events until the new range settles`: A is `ok`; rerender with B (deferred) → the hook still returns A's events; B resolves → B's events.
  - `keepPrevious keeps the earlier events when the new range fails`: A `ok`, B errors → `{ kind: "error", last: A's events }`.
  - `keepPrevious drops the held events on a connection change`: A `ok`, the Google connection event fires, the re-read errors → `{ kind: "error", last: null }` for Google; Outlook is unchanged.
  - `one provider failing while the other succeeds`.
  - `a failed refresh keeps the last good events`: `ok` then `error` → `{ kind: "error", last: { events: [...] } }`.
  - `cache keeps at most 20 ranges per provider`: after 21 ranges, the first key reads `loading` again.
  - `returns the same reference when nothing changed`: re-render → `Object.is(prev, next)`.

- [ ] **Step 2: Run the tests; they fail.** Run: `npx vitest run src/tests/useCalendarRange.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement the Interfaces and store above.**
- [ ] **Step 4: Run the tests and the type check; they pass.** Run: `npx vitest run src/tests/useCalendarRange.test.tsx && npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add -A src && git commit -m "feat(meetings): cached calendar range reads for Google and Outlook"`

---

### Task 9: The merge — ranges, participants, filters, `mergeMeetings`

Spec: §4 "A pure merge function", "List sort keys", "Keep the memo boundaries cheap", "Who owns the clock"; Shared rules; §3 "Ranges"; Edge cases "Times". Review Focus 1–5.

**Files:**
- Create: `src/lib/meetings/ranges.ts`, `src/lib/meetings/participants.ts`, `src/lib/meetings/merge-meetings.ts`
- Test: `src/tests/meetings-ranges.test.ts`, `src/tests/meetings-participants.test.ts`, `src/tests/merge-meetings.test.ts` (all new)

**Interfaces:**
- Consumes: `CalendarSnapshot`, `buildSnapshot`, `groupParticipants`, `isTentative` (Task 3); `RangeEvents` (Task 8); `SummaryDigest` (Task 7); `TitleSource` (Task 4); `participantsOf`, `isDeclined`, `insideEvent` (existing).
- Produces, in `ranges.ts` (all local time, built with `Date` setters, never by adding 24 h in ms):
  - `startOfLocalDay(ms: number): number`.
  - `addLocalDays(dayStartMs: number, n: number): number`.
  - `localDayKey(ms: number): string` (`YYYY-MM-DD`).
  - `allDayLocalSpan(startMs: number, endMs: number): { startMs: number; endMs: number }`. Both providers send all-day bounds as UTC midnight (Google: `src-tauri/src/google/calendar.rs:45-48`; Graph under `Prefer: outlook.timezone="UTC"`). It maps each bound to **local midnight of the same UTC calendar date**: `new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).getTime()`. Spec: "All-day events use their date, with no UTC shift".
  - `listRange(now: number, extraWeeks: number): { startMs: number; endMs: number }`: `extraWeeks` is clamped to 0..3. `start = addLocalDays(startOfLocalDay(now), -14)`, `end = addLocalDays(startOfLocalDay(now), 1 + 7 + 7 * extraWeeks)`.
  - `weekRange(anyMs: number): { startMs: number; endMs: number }`: Monday 00:00 of that week to the next Monday 00:00.
  - `MAX_EXTRA_WEEKS = 3`.
- Produces, in `participants.ts`:
  - `interface ParticipantView { label: string; you: boolean; tentative: boolean }`.
  - `type ParticipantGroups = ReturnType<typeof groupParticipants<ParticipantView>>`.
  - `participantGroups(snapshot: CalendarSnapshot): ParticipantGroups`:
    - the own participant is labelled "You" and moved to the front of `team`;
    - `tentative` comes from `isTentative(p.response)`;
    - with no `ownAddress` match, "You" is simply absent (Outlook best effort).
  - `flatPeople(groups: ParticipantGroups): ParticipantView[]`: team, then external A–Z, then other guests.
  - `participantLine(people: ParticipantView[]): string`: labels joined with ", ", with a `?` suffix on tentative people.
- Produces, in `merge-meetings.ts`:
  - `type MeetingKind = "recording" | "upcoming" | "notRecorded"`.
  - `interface MeetingItem` with these fields:
    - `key: string` — the conversation id, or `"g:<id>"`, `"o:<id>"`, or `"go:<googleId>"` for a collapsed pair;
    - `kind: MeetingKind`;
    - `conversationId: string | null`;
    - `title: string` — "(No title)" when the subject is null or blank;
    - `startMs: number; endMs: number; isAllDay: boolean`;
    - `dayKey: string` — recordings: `localDayKey(updatedAt)`; others (all-day included, whose span is already local): `localDayKey(startMs)`;
    - `sortMs: number` — recordings: `updatedAt`; others: `startMs`;
    - `sourceLabel: "" | "G" | "O" | "GO"`;
    - `people: readonly ParticipantView[]; groups: ParticipantGroups | null; participantsText: string; participantsFromTranscript: boolean`;
    - `summaryLine: string` — `digest.summary`, or `""`;
    - `aiSuggestedTitle: string | null` — `digest.title` when `titleSource === "calendar"` and it differs from `title` after trim and case-fold; otherwise `null`;
    - `actionItems: readonly string[]` — the first 3;
    - `messageCount: number; updatedAt: number; titleSource: TitleSource | null`;
    - `inGrid: boolean` — false only for an unlinked recording with no digest;
    - `searchText: string` — lowercase title + participant labels + participant addresses;
    - `sig: string` — `JSON.stringify` of every field above except `sig`.
  - `isShownEvent(event: CalendarEvent, provider: SnapshotSource): boolean` implements the Global Constraints' hidden-event list. An all-day event is shown regardless of participant count. Reuse, do not copy: a timed event is shown when `isMeetingEvent(event)` (`current-meeting.ts:37`: cancelled, declined, fewer than 2 participants) holds and the Google `eventType` rule passes; an all-day event checks `isCancelled`, `isDeclined(event)` (`current-meeting.ts:26`) and the provider rules.
  - `interface MergeInput { conversations: ConversationListItem[]; snapshots: Map<string, CalendarSnapshot>; digests: Map<string, SummaryDigest>; google: RangeEvents | null; outlook: RangeEvents | null; now: number }`.
  - `mergeMeetings(input: MergeInput, prev: readonly MeetingItem[]): MeetingItem[]`. When the same key in `prev` has the same `sig`, it returns that **prev object**.
  - `nextBoundary(input: MergeInput, now: number): number`: the smallest event `startMs` or `endMs` that is greater than `now`, or the next local midnight, whichever is earlier. All-day bounds go through `allDayLocalSpan` first.
  - `splitList(items: MeetingItem[], now: number, listEndMs: number): { upcoming: DayGroup[]; past: DayGroup[] }`, with `interface DayGroup { dayKey: string; items: MeetingItem[] }`:
    - **upcoming** holds `kind === "upcoming"` items starting before `listEndMs`, groups ascending, all-day items first within a day, then by `startMs`;
    - **past** holds recordings and `notRecorded` items, groups descending, items by `sortMs` descending (G5 order for recordings).

Merge algorithm, in this order (spec §4 rules 1–5):
1. Filter each provider's events with `isShownEvent`. Replace each all-day event's span with `allDayLocalSpan(start, end)`; every later step, `nextBoundary`, and the grid functions in Task 10 then see local midnights only. Collapse cross-provider pairs keyed by `startMs|endMs|subject.trim().toLowerCase()`. A Google event pairs with at most one Outlook event and never with another Google event.
2. Index the events by `"google:<id>"` and `"outlook:<id>"`; a collapsed pair is reachable through both. For each conversation with a snapshot, `provider = snapshot.source ?? "google"`; a match **links**:
   - the item is placed at the snapshot span;
   - participants come from `participantGroups(snapshot)`;
   - `sourceLabel` comes from the matched event (`"GO"` for a pair), else the snapshot source letter;
   - the event is consumed.
   A snapshot with no matching event still gives a linked recording at its span. A snapshot whose conversation is absent is ignored.
3. A conversation without a snapshot is placed at the digest's `meetingStartedAt`–`meetingEndedAt` when both are numbers. Otherwise it is placed at `createdAt`–`updatedAt`; when that gap is over 2 h, it is placed at `createdAt` to `createdAt + 2 h`. Its participants are `digest.participants`, with `participantsFromTranscript = true`, or none.
4. Each remaining event becomes `upcoming` if `endMs > now`, else `notRecorded`. Its participants come from `participantGroups(buildSnapshot(event, ownAddress, provider))`.
5. Drop every remaining **timed** calendar-only item (`upcoming` or `notRecorded`) for which some recording's span satisfies `insideEvent(span, event)`. All-day items are never dropped by this rule.

- [ ] **Step 1: Write the failing tests** (`TZ=Europe/Amsterdam` unless a test says otherwise; fixed `now`):
  - `meetings-ranges.test.ts`:
    - `listRange spans today-14d to tomorrow+7d and grows by 7 days up to 3 times` (`extraWeeks` 4 → same as 3).
    - `weekRange is Monday to Monday`, including a Sunday input.
    - `weekRange across the DST change week is Monday 00:00 to Monday 00:00 local` (2026-03-23 week in Amsterdam; the length is 167 h).
    - `allDayLocalSpan keeps the calendar date under America/Los_Angeles` (Review Focus 4): Dec 16 00:00 UTC → Dec 16 00:00 local, and a 3-day span ends at Dec 19 00:00 local.
  - `meetings-participants.test.ts`:
    - `You first in team`.
    - `tentative and tentativelyAccepted are marked`.
    - `no ownAddress match pins nobody`.
    - `participantLine joins with ? on tentative people`.
  - `merge-meetings.test.ts`:
    - `links a recording to its event and consumes the event`.
    - `a null source links as google`.
    - `the same id from different providers does not link`: an `outlook` snapshot key equal to a Google event id leaves that Google event unlinked.
    - `a linked recording still shows after its event moved or was deleted` (snapshot span used).
    - `collapses the same meeting on both calendars before linking: one item, GO, no twin`; and a near miss for each of: different name; same name differing only in case and padding (collapses); one differing end (does not collapse).
    - `two same-provider events with identical start, end and name stay two items` (Review Focus 2).
    - `a snapshot whose conversation was deleted is ignored and its event is calendar-only` (Review Focus 3).
    - `unlinked placement uses the digest span, then createdAt–updatedAt, then createdAt + 2h when the gap exceeds 2h`.
    - `an unlinked recording inside an event hides its Not recorded twin`, plus `exactly half overlap hides` and `an empty span hides nothing`.
    - `a stale-linked recording hides the event by its snapshot span`.
    - `an in-progress unlinked recording hides the Now Upcoming twin` (Review Focus 1).
    - `a recording never hides an all-day event` (Review Focus 1).
    - `upcoming while end is after now, Not recorded after it ends`, including an event in progress (`kind "upcoming"`).
    - `all-day events are kept on their calendar date`, also under `TZ=America/Los_Angeles`: a Dec 16 all-day event (UTC-midnight bounds) has `dayKey "2026-12-16"`, local-midnight `startMs`/`endMs`, and stays `upcoming` until local midnight ending Dec 16 (Review Focus 4).
    - `hides Google workingLocation and outOfOffice, all-day Outlook oof and workingElsewhere, but keeps a timed Outlook meeting with showAs oof`.
    - `hides cancelled, declined and solo timed events`.
    - `an unlinked conversation with no summary has inGrid false and stays in the list`.
    - `transcript participants are marked from transcript`.
    - `no calendar connected gives recordings only`.
    - `a calendar error's last events are used`: build `{ kind: "error", code: "GOOGLE_NETWORK", last: { events: [e], ownAddress } }`, pass `rangeEvents(thatRange)` (Task 8) as the Google input, and assert `e` becomes an item; `rangeEvents` of an error with no `last` gives no items.
    - `a null or blank subject renders as (No title) and is searchable by participant` (Review Focus 5).
    - `aiSuggestedTitle only for calendar-named rows whose summary title differs`.
    - `structural reuse keeps item identity when nothing changed`: a second call with **new but equal** maps and conversation objects → `toBe` the same item objects.
    - `nextBoundary is the next start or end, else local midnight`.
    - `splitList orders upcoming soonest first with all-day first and past newest first`, and recordings keep `updatedAt` order.

- [ ] **Step 2: Run the tests; they fail.** Run: `npx vitest run src/tests/meetings-ranges.test.ts src/tests/meetings-participants.test.ts src/tests/merge-meetings.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement the Interfaces and algorithm above.**
- [ ] **Step 4: Run the tests and the type check; they pass.** Same command, then `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add -A src && git commit -m "feat(meetings): pure merge of recordings, snapshots, digests and calendar events"`

---

### Task 10: Week layout pure functions

Spec: §6 "Layout"; mockup "Week grid" tab.

**Files:**
- Create: `src/lib/meetings/week-layout.ts`
- Test: `src/tests/week-layout.test.ts` (new; `TZ=Europe/Amsterdam`)

**Interfaces:**
- Consumes: `startOfLocalDay`, `addLocalDays` (Task 9). Items come from `mergeMeetings`, so all-day spans are already local midnights (Task 9 step 1); these functions never convert UTC dates.
- Produces:
  - `interface Segment { key: string; dayIndex: number; startMin: number; endMin: number }`.
  - `daySegments(item: { key: string; startMs: number; endMs: number; isAllDay: boolean }, dayStarts: number[]): Segment[]`:
    - minutes are wall-clock: `getHours() * 60 + getMinutes()` of the clipped start and end;
    - a continuing day starts at 0, and a day the item runs past ends at 1440;
    - `0 <= startMin <= endMin <= 1440`;
    - all-day items yield one segment per covered day with `startMin 0, endMin 1440`.
  - `layoutLanes(segments: Segment[]): Map<string, { lane: number; lanes: number }>`:
    - computed per `dayIndex`;
    - `end == start` does not overlap;
    - a cluster of transitively overlapping segments shares one `lanes` count;
    - each segment takes the lowest free lane.
  - `visibleDays(weekStartMs: number, items: { startMs: number; endMs: number }[]): number[]`: day starts for Mon–Fri, plus Saturday and/or Sunday only when an item overlaps that day.
  - `initialScrollMinute(timed: Segment[]): number`: `min(480, earliest startMin)`, or 480 when there are none.
  - `segmentKey(itemKey: string, dayIndex: number): string`: `` `${itemKey}@${dayIndex}` ``. Segments use it as `key`, so a multi-day item gets one unique key per day.

- [ ] **Step 1: Write the failing tests.**
  - `touching events do not overlap`.
  - `chained overlaps share a lane count`: A 9–10, B 9:30–10:30, C 10:15–11 → `lanes 2`, C reuses A's lane.
  - `three-way overlap uses three lanes`.
  - `an item crossing midnight is clipped per day`: 23:00–01:00 → `[{day0, 1380, 1440}, {day1, 0, 60}]`.
  - `a 3-day all-day event fills each covered day` (Review Focus 4).
  - `under America/Los_Angeles a merged all-day item lands on its own date`: build the item with `allDayLocalSpan` from UTC-midnight bounds. Wednesday 2026-12-16 → one segment on that Wednesday's `dayIndex`. An all-day item dated Monday 2026-12-21, laid out against the week of Monday 2026-12-14 → `visibleDays` adds no Sunday column. Unconverted, its raw UTC start is Sunday Dec 20 16:00 local, so this assertion catches a missing conversion.
  - `block minutes on the DST day are wall-clock`: a 09:00 meeting on 2026-03-29 → `startMin 540`.
  - `weekend columns only when an event falls there`.
  - `initial scroll is 08:00 or the earliest earlier event`.

- [ ] **Step 2: Run the tests; they fail.** Run: `npx vitest run src/tests/week-layout.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement the Interfaces above.**
- [ ] **Step 4: Run the tests and the type check; they pass.** Same command, then `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add -A src && git commit -m "feat(meetings): week grid layout functions"`

---

### Task 11: Clocks and the coordinated refresh

Spec: §4 "Who owns the clock", "One coordinated refresh"; Edge cases "The page is open across midnight".

**Files:**
- Create: `src/hooks/useNow.ts`, `src/hooks/useBoundaryClock.ts`, `src/hooks/useMeetingSources.ts`
- Test: `src/tests/meetings-clocks.test.tsx` (new), `src/tests/useMeetingSources.test.tsx` (new)

**Interfaces:**
- Consumes: `listCalendarSnapshots` (Task 7), `listSummaryDigests` (Task 7), `reloadConversations` (Task 5).
- Produces:
  - `useNow(intervalMs: number): number`: state initialised to `Date.now()`, with a `setInterval` that updates it. Leaf components only.
  - `useBoundaryClock(boundaryMs: number, onFire: (now: number) => void): void`. The page owns `now` (`useState(() => Date.now())`) and passes `setNow` as `onFire`; `setNow` is stable.
    - It arms a single `setTimeout` for `Math.max(0, boundaryMs - Date.now())` that calls `onFire(Math.max(Date.now(), boundaryMs))`. The clamp matters: a timer that fires a little early by wall clock would otherwise set `now` below the boundary, `nextBoundary` would return the same number, and the effect would never re-arm.
    - The effect depends on `[boundaryMs]` only, a number. It re-arms whenever the boundary moves, for example when calendar events arrive after mount and bring an end earlier than midnight. A re-render with the same number does not re-arm.
    - A boundary already in the past fires once after 0 ms. The page then computes a new boundary greater than the new `now`, so it never loops.
    - It also calls `onFire(Date.now())` on dashboard window focus (`onFocusChanged` `payload: true`), so a sleep that delayed the timer is corrected.
    - It clears the timer and unlistens on unmount.
  - `useMeetingSources(reloadConversations: () => Promise<ConversationListItem[] | null>): { snapshots: Map<string, CalendarSnapshot>; digests: Map<string, SummaryDigest> }`:
    - It reads `reloadConversations` through a ref, so its listener registers once.
    - A focus refresh that starts during the mount refresh supersedes it, because the slower mount commit carries the older token.
    - **On mount and on dashboard focus** (spec §4) it runs the same refresh: it takes `token = ++seq.current`, awaits `reloadConversations()` **first** inside try/catch, then the two maps. A `null` or thrown reload commits nothing, so the maps never run ahead of the list. No single `Promise.all` that could reject.
    - It commits both maps in one `setState` only if `token === seq.current` and the hook is still mounted.
    - A map read that resolved `null` (Task 7) keeps that map's previous value; the other map still updates. Initial state is two empty maps, so only a failed **first** read shows an empty map.

- [ ] **Step 1: Write the failing tests** (fake timers):
  - `useNow ticks every interval`.
  - `useBoundaryClock fires once at the boundary and not before` (advance to `boundary - 1` → `onFire` not called; to `boundary` → called once).
  - `useBoundaryClock crosses midnight`.
  - `useBoundaryClock resets on focus`.
  - `useBoundaryClock re-arms when the boundary moves earlier`: armed for midnight, rerender with a boundary 10 min ahead → fires at 10 min (the "events arrive after mount" case).
  - `useBoundaryClock does not re-arm on a re-render with the same boundary` (spy on `setTimeout`).
  - `useBoundaryClock fires a past boundary once after 0 ms and does not loop` (rerender with the same past number → no second call).
  - `useBoundaryClock never reports a now before the boundary`: mock `Date.now()` to return `boundary - 1` when the timer callback runs → `onFire` receives `boundary`.
  - `useBoundaryClock clears its timer on unmount` (advance past the boundary after unmount → no call).
  - `useMeetingSources reloads conversations then maps on mount`: the map reads start only after `reloadConversations` resolves; a mount reload that resolves `null` commits no maps.
  - `a focus during the mount read wins`: the mount map reads are deferred; focus fires and its reads resolve; then the mount reads resolve → the focus maps stay.
  - `useMeetingSources commits maps only after the conversation reload settles` (focus and mount).
  - `a stale refresh is discarded` (focus twice; the first resolves last).
  - `a failed conversation reload does not commit new maps`: reload resolves `null`, and separately rejects → the previous maps stay.
  - `a failed map read keeps that map's previous value and the other still updates`.
  - `a failed first map read gives an empty map`.
  - `unmount mid-flight commits nothing`.

- [ ] **Step 2: Run the tests; they fail.** Run: `npx vitest run src/tests/meetings-clocks.test.tsx src/tests/useMeetingSources.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement the Interfaces above.**
- [ ] **Step 4: Run the tests and the type check; they pass.** Same command, then `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add -A src && git commit -m "feat(meetings): boundary clock, minute clock and coordinated source refresh"`

---

### Task 12: Row components

Spec: §5; "What the user sees" → List (recorded and calendar-only rows); Shared rules "Integrations"; mockup "List (agenda)" tab.

**Files:**
- Create: `src/pages/meetings/components/RecordingActions.tsx`, `src/pages/meetings/components/CalendarRow.tsx`
- Modify: `src/pages/meetings/components/ConversationRow.tsx`; `src/pages/meetings/components/DateGroup.tsx` (its `<ConversationRow>` at lines 57-76 is the only type-checked caller, because `tsconfig.json:28` excludes `src/tests/**`; pass placeholders `participantsJson="[]"`, `participantsFromTranscript={false}`, `summaryLine=""`, `sourceLabel=""`, `aiSuggestedTitle={null}` until Task 13 rewires it); `src/tests/conversation-row.summary-expand.test.tsx` (its `baseProps()` at line 17 gains the 5 new props), `src/tests/meetings-page.notion.test.tsx` (the `ConversationRow` spy wrapper at line 99 forwards the new props)
- Test: `src/tests/meetings-rows.test.tsx` (new), `src/tests/meetings-conversation-list.test.tsx` and `src/tests/conversation-row.summary-expand.test.tsx` (keep green)

**Interfaces:**
- Consumes: `useNow` (Task 11).
- Produces:
  - `RecordingActions` (memo) moves out of `ConversationRow.tsx`, verbatim:
    - the send state `sending`, `sendError`, `sendingNotion`, `notionError` (lines 118-121);
    - the handlers `sendToOdoo` and `sendToNotion` (lines 171-193);
    - the badge and send-button block (lines 311-355);
    - the `sendError` and `notionError` lines (lines 294-309). They now render under the buttons inside `RecordingActions`, so the panel (Task 14) shows them too. `nameError` (lines 286-293) stays in `ConversationRow`.
  - It takes exactly the badge, notion and send props `ConversationRow` takes today, plus `id`. Behaviour is unchanged, including the hidden Notion send for `sysaudio_conv_` ids.
  - `ConversationRow` keeps its rename state, the messages/time badges and the summary toggle (line 356 on).
  - `ConversationRow` keeps its existing `@/lib/database` barrel import of `getMeetingSummaryByConversation` and `getEntitiesForSummary` (line 8), because `conversation-row.summary-expand.test.tsx:9` mocks that path.
  - `ConversationRow` gains these primitive props:
    - `participantsJson: string` — `JSON.stringify(item.people)` (a `ParticipantView[]`), a primitive the memo compares by value; the row parses it with `useMemo`;
    - `participantsFromTranscript: boolean`;
    - `summaryLine: string`;
    - `sourceLabel: "" | "G" | "O" | "GO"`;
    - `aiSuggestedTitle: string | null`.
  - It renders:
    - the participants line, rendered by a small leaf `ParticipantsLine({ json })` exported from `CalendarRow.tsx`: labels joined with ", ", tentative people in `<em>` with a `?` suffix (spec: "Tentative guests show in italics with \"?\""); suffix " · from transcript" when flagged; nothing when the list is empty;
    - the one-line summary with `truncate` (CSS ellipsis), hidden while the summary is expanded;
    - G/O source icons;
    - in the expanded summary, before `SummaryContent`, the muted line *Named from the calendar event. The AI suggested "{aiSuggestedTitle}".* when `aiSuggestedTitle` is non-null.
  - `SourceIcons({ label })` (exported from `CalendarRow.tsx`): small "G" / "O" glyph badges with `aria-label` "Google Calendar" / "Outlook".
  - `CalendarRow` (memo). Primitive props:
    - `itemKey: string; title: string; startMs: number; endMs: number; isAllDay: boolean`;
    - `kind: "upcoming" | "notRecorded"; sourceLabel; participantsJson: string` (as above).
  - `CalendarRow` renders:
    - time (or "All day");
    - title, source icons, participants;
    - a pill:
      - "Not recorded" for `notRecorded` (dimmed, compact row);
      - "Now" while `startMs <= now < endMs`;
      - "In 1 h 40 min" style for a later start today;
      - "Upcoming" for later days.
    - The pill is its own leaf `RelativePill` using `useNow(60_000)`.
    - No rename, badges or buttons.

- [ ] **Step 1: Write the failing tests.**
  - `ConversationRow shows participants, one-line summary and source icons`.
  - `a tentative participant renders in italics with ?` (an `<em>` holding "Ana?" or "Ana" then "?"; accepted people are not in `<em>`).
  - `the one-liner hides when the summary is expanded` (mock `@/lib/database` with the summary loaders, as `conversation-row.summary-expand.test.tsx:9` does).
  - `the Named from the calendar event line shows only when aiSuggestedTitle is set`.
  - `CalendarRow has no badges, send buttons or rename`.
  - `CalendarRow pill reads Now, In 1 h 40 min, Upcoming and Not recorded`: fake time at 10:20; event 12:00 today → "In 1 h 40 min"; advance 60 s → "In 1 h 39 min".
  - `CalendarRow shows (No title) for an untitled event` (Review Focus 5): build the item with `mergeMeetings` from an event with `subject: "  "`, flatten it as `DateGroup` will, render `CalendarRow`, and assert "(No title)" and the participants render.
  - `RecordingActions keeps the sysaudio_conv_ Notion rule`.
  - `RecordingActions shows the Odoo and Notion send errors`: `onSendToOdoo` and `onSendToNotion` resolve to an error string → each error line renders; a later `null` clears it.

- [ ] **Step 2: Run the tests; they fail.** Run: `npx vitest run src/tests/meetings-rows.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement the Interfaces above.**
- [ ] **Step 4: Run the tests and the existing row and list tests; they pass.** Run: `npx vitest run src/tests/meetings-rows.test.tsx src/tests/meetings-conversation-list.test.tsx src/tests/conversation-row.summary-expand.test.tsx src/tests/meetings-page.notion.test.tsx && npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add -A src && git commit -m "feat(meetings): calendar-aware conversation row and calendar-only row"`

---

### Task 13: Page wiring and the List (agenda) view

Spec: "What the user sees" → List; Shared rules "Empty state", "Calendar read fails", "No calendar connected"; §4; §5; Testing → Page tests.

**Files:**
- Create: `src/pages/meetings/components/UpcomingSection.tsx`, `src/pages/meetings/components/CalendarErrorLine.tsx`, `src/tests/helpers/meetings-page-mocks.ts`
- Modify:
  - `src/config/constants.ts`: `MEETINGS_VIEW: "meetings_view"` in `STORAGE_KEYS`;
  - `src/pages/meetings/index.tsx`, `src/pages/meetings/components/ConversationList.tsx`, `src/pages/meetings/components/DateGroup.tsx`;
  - `src/tests/meetings-page.test.tsx`, `src/tests/meetings-page.notion.test.tsx`, `src/tests/meetings-page.badges.test.ts`, `src/tests/meetings-conversation-list.test.tsx`.
- Test: `src/tests/meetings-page.list.test.tsx` (new)

**Interfaces:**
- Consumes: Tasks 5, 7, 8, 9, 11, 12.
- Produces:
  - `meetings-page-mocks.ts` exports module factories for `vi.mock(path, async () => (await import("./helpers/meetings-page-mocks")).<name>)`:
    - `calendarRangeModule`: `useCalendarRange` → both `{ kind: "absent" }`, real `rangeEvents`, `resetCalendarRangeCache` no-op;
    - `calendarSnapshotActionModule`: `listCalendarSnapshots` → `new Map()`, plus the existing exports as `vi.fn()`;
    - `summaryDigestModule`: `listSummaryDigests` → `new Map()`.
    - Each factory's functions are `vi.fn()`, so a suite can override them per test.
  - `ConversationList` props become:
    - `groups: DayGroup[]` — the page's `splitList(items, now, listR.endMs).past`, computed once in a `useMemo` (the page passes `.upcoming` to `UpcomingSection`);
    - `search, badges, whoNames, onOpen, renamingId, onStartRename, onCommitRename, onCancelRename, onSendToOdoo, notionBadges, onSendToNotion` — the same as today.
  - Its filter keeps a row when:
    - `item.searchText.includes(q)`;
    - or `item.conversationId !== null && whoNames.get(item.conversationId)?.toLowerCase().includes(q)` (`whoNames` is a `ReadonlyMap`, `ConversationList.tsx:13`);
    - or the row is being renamed.
  - It filters each group's items and drops groups left empty. `DateGroup` renders `ConversationRow` for recordings and `CalendarRow` for `notRecorded`, flattening item fields to primitives.
  - `UpcomingSection` (memo) props:
    - `groups: DayGroup[]`;
    - `search: string`;
    - `canShowMore: boolean`;
    - `onShowMore: () => void`.
  - It renders the day headings, the rows (all-day first, thin) and the "Show more upcoming" button while `canShowMore`.
  - It applies the same search filter as the past list: with a non-empty `search`, it keeps only items whose `searchText` includes the lowercased query, and drops day groups left empty.
  - `CalendarErrorLine({ google, outlook }: CalendarRanges)` (Task 8 type, so `google.code` is a `GoogleErrorCode` and `outlook.code` a `GraphErrorCode`). One line per errored provider:
    - Google: "Could not read your Google calendar: {GOOGLE_COPY[code]}";
    - Outlook: "Could not read your Outlook calendar: {OUTLOOK_COPY[code]}".
    - It renders nothing when neither has errored.
    - The page renders this List-range `CalendarErrorLine` inside the List branch only. In Calendar mode the only error line is the grid's (Task 14), so one failure never shows two lines.
  - Page data flow (`index.tsx`):
    - `extraWeeks` state, capped at `MAX_EXTRA_WEEKS`;
    - `const [now, setNow] = useState(() => Date.now())`;
    - `const dayStart = startOfLocalDay(now)`; `listR = useMemo(() => listRange(dayStart, extraWeeks), [dayStart, extraWeeks])` (`listRange` only needs the day start, so `react-hooks/exhaustive-deps` stays quiet);
    - `const cal = useCalendarRange(listR.startMs, listR.endMs, { keepPrevious: true })`;
    - `const { snapshots, digests } = useMeetingSources(reloadConversations)`;
    - `mergeInput = useMemo(() => ({ conversations, snapshots, digests, google: rangeEvents(cal.google), outlook: rangeEvents(cal.outlook), now }), [conversations, snapshots, digests, cal, now])`;
    - `items = useMemo(() => mergeMeetings(mergeInput, prevItemsRef.current), [mergeInput])`, with `prevItemsRef` updated after each merge;
    - `const boundaryMs = useMemo(() => nextBoundary(mergeInput, now), [mergeInput, now])`; then `useBoundaryClock(boundaryMs, setNow)` (Task 11). When events arrive after mount, `boundaryMs` changes and the timer re-arms.
    - The 30 s queue tick must not change any of these dependencies.
  - The Empty state shows only when `conversations.length === 0` **and** `items` has no calendar item.
  - The search `Input` stays where it is and is shared with Task 14.

- [ ] **Step 1: Write the failing tests.**
  - Wire the shared helper into the three existing page suites and `meetings-conversation-list.test.tsx`. Move that test's fixtures to `items` built with `mergeMeetings` from its existing conversations. Run them; they must still pass once the implementation lands.
  - `meetings-page.list.test.tsx`:
    - `shows recordings when both calendars are absent`.
    - `shows the error line naming Google and still shows recordings` (Google `error` `GOOGLE_NETWORK`).
    - `a calendar error with last events shows the error line and the Upcoming rows`: `useCalendarRange` mocked as `{ kind: "error", code: "GOOGLE_NETWORK", last: { events: [...] } }`.
    - `both providers errored show two lines`, the second with the Outlook copy (`GRAPH_NETWORK` → `OUTLOOK_COPY`).
    - `a Show more whose read fails keeps the earlier Upcoming rows and shows the error line` (real `useCalendarRange` store with mocked fetch leaves: the first range `ok`, the extended range errors). The shared helper mocks `@/hooks/useCalendarRange`, so this test restores the real hook with `vi.mocked(useCalendarRange).mockImplementation((await vi.importActual<typeof import("@/hooks/useCalendarRange")>("@/hooks/useCalendarRange")).useCalendarRange)`, mocks both fetch leaves (`@/lib/calendar/fetch-google-meetings`, `@/lib/calendar/fetch-current-meetings`) plus `@tauri-apps/api/event` and `@tauri-apps/api/webviewWindow` as Task 8's tests do, and calls the real `resetCalendarRangeCache()` in `beforeEach`. If that mixes badly with the helper's module mock, put this test in its own file, `src/tests/meetings-page.show-more.test.tsx`.
    - `shows the Upcoming section with In 1 h 40 min and Upcoming pills`.
    - `Show more upcoming extends the range by 7 days and stops after 3`: `useCalendarRange` was called with ends +7, +14 and +21 days, and the button is hidden after the third click.
    - `shows one-line summaries from digests` and `hides the one-liner when the summary is expanded`.
    - `the Named from the calendar event line and its omit conditions` (no summary title; equal to the name).
    - `calendar-only rows have no badges, send buttons or rename`.
    - `a declined, cancelled or solo event is not shown`.
    - `search still matches a queue who name` (`whoNames` entry for a recording whose title and participants do not contain the query).
    - `search matches participant names and addresses and calendar-only items`, in both the past list and Upcoming: a query matching no upcoming item hides Upcoming's rows and empty day headings.
    - `G5: rename on a calendar-titled row, Odoo send, Notion send, badges and expand summary still work`.
    - `a manual rename of a calendar-named row hides the Named line at once` (window event with `titleSource: "manual"`).
    - `Empty state only when there are no conversations and no calendar items`, and `a new user with a connected calendar and no recordings sees Upcoming`.
    - `the queue tick does not re-render ConversationList or ConversationRow`. Count renders with the existing `memo` spy pattern in `meetings-page.notion.test.tsx`, then advance 30 s.
    - `a focus refresh with unchanged data does not re-render unchanged rows`.
    - `an event moves from Upcoming to Not recorded at its end` (fake timers past `endMs`).
    - `an event that arrives after mount still flips at its end`: the calendar resolves after first render with an event ending before midnight → advancing past its `endMs` moves it to Not recorded.
    - `Today moves across midnight`.

- [ ] **Step 2: Run the tests; they fail.** Run: `npx vitest run src/tests/meetings-page.list.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement the Interfaces and data flow above.**
- [ ] **Step 4: Run the page suites and the type check; they pass.** Run: `npx vitest run src/tests/meetings-page src/tests/meetings-conversation-list.test.tsx src/tests/meetings-rows.test.tsx && npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add -A src && git commit -m "feat(meetings): agenda list with upcoming meetings, participants and one-line summaries"`

---

### Task 14: Toggle and the week grid

Spec: "What the user sees" → Calendar (week grid); §6; §7; mockup "Week grid" tab.

**Files:**
- Create: `src/pages/meetings/components/CalendarView.tsx`, `src/pages/meetings/components/WeekGrid.tsx`, `src/pages/meetings/components/WeekGridPanel.tsx`, `src/pages/meetings/components/MeetingHoverCard.tsx`
- Modify: `src/pages/meetings/index.tsx`
- Test: `src/tests/meetings-page.grid.test.tsx` (new)

**Interfaces:**
- Consumes: Tasks 8–13; `Tabs`, `TabsList`, `TabsTrigger`, `Popover`, `PopoverAnchor`, `PopoverContent` from `@/components`; `SummaryContent` from `@/pages/context-memory/components/SummaryContent`; `getMeetingSummaryByConversation` and `getEntitiesForSummary` imported by leaf from `@/lib/database/meeting-context.action` (exported at lines 176 and 568), following the leaf-import Global Constraint.
- Produces:
  - **Toggle.** A `Tabs` segmented control, "List" | "Calendar", rendered below the queue strip and the Notion section and above the search input. Its value is read and written with `safeLocalStorage` under `STORAGE_KEYS.MEETINGS_VIEW` (`"list"` default; any other stored value reads as `"list"`).
  - **`CalendarView`** owns everything grid-specific, so no hook is called conditionally. The page renders `<CalendarView … />` only in Calendar mode. It holds:
    - `weekStart` state, starting at `weekRange(now).startMs`;
    - its own `useCalendarRange(week.startMs, week.endMs)` (default, no `keepPrevious`: the grid never shows another week's events);
    - a second `mergeMeetings` over that range's events, with its own prev ref;
    - the selection state, reset to `null` when `weekStart` changes;
    - a `CalendarErrorLine` for the grid range, above the grid.
  - `CalendarView` props, exactly: `conversations`, `snapshots`, `digests`, `now`, `search`, `badges`, `whoNames`, `notionBadges`, `onSendToOdoo`, `onSendToNotion`. It is not a memo row, so the maps may pass here. `WeekGridPanel` flattens them for the selected item (`badges.get(id)`, `whoNames.get(id)`, `notionBadges.get(id)`), as `DateGroup.tsx:53-55` does per row.
  - `WeekGrid` (memo) props:
    - `items: MeetingItem[]; weekStartMs: number; search: string`;
    - `selectedKey: string | null; onSelect: (key: string) => void`;
    - `onPrev, onToday, onNext: () => void`.
  - `WeekGrid` renders:
    - the toolbar with the week's dates;
    - `visibleDays` columns;
    - the all-day row;
    - 24 hour rows, scrolled to `initialScrollMinute` on mount and on week change.
    - Blocks are positioned by `daySegments` and `layoutLanes`. Only items with `inGrid` are placed.
    - Block colours by state:
      - linked recording: green;
      - recording with no calendar event: violet, dashed;
      - `notRecorded`: grey, hatched;
      - `upcoming`: blue.
      - Use theme tokens and check dark mode.
    - Blocks of 30 min or more show the time and up to 3 avatars (initials of `people`) plus "+N".
    - Non-matching blocks get `opacity-30` when `search` is set.
    - The now-line is a leaf `NowLine` (`useNow(60_000)`) on today's column.
  - `MeetingHoverCard` wraps each block in a **controlled** `Popover` (`open` state set on pointer enter, cleared on pointer leave). It uses `PopoverAnchor` around the block, not `PopoverTrigger`: the trigger toggles on click (`src/components/ui/popover.tsx:17-29`), and a click on the block must select it instead. `PopoverContent` gets `onOpenAutoFocus={(e) => e.preventDefault()}`, so hovering never steals focus, and `onInteractOutside` closes it. It shows the title, time and participants. For recordings only it also shows `summaryLine` and up to 3 `actionItems`.
  - `WeekGridPanel` props:
    - `items: MeetingItem[]; selectedKey: string | null`;
    - `onSelect: (key: string | null) => void`;
    - the badge/send props `RecordingActions` needs.
  - `WeekGridPanel` has two states:
    - **Nothing selected:** "This week's summaries". These are the recordings in the week with a non-empty `summaryLine`, newest first, each with its day, time, avatars and a 2-line clamped summary. Clicking one selects it.
    - **Selected:** "← This week's summaries" back button; then the participants grouped as Team / company domain / Guests from `groups` (tentative in italics with "?"); then `RecordingActions` for recordings; then the full summary. The full summary loads on select with `getMeetingSummaryByConversation`, and entities load only for the selected meeting. It is rendered with `SummaryContent`, after the "Named from the calendar event" line when applicable.
- [ ] **Step 1: Write the failing tests** (`meetings-page.grid.test.tsx`; shared helper; mock `@/lib/database/meeting-context.action` for the panel's summary loaders; `TZ=Europe/Amsterdam`; fixed week):
  - `the toggle persists to localStorage and restores Calendar on remount`.
  - `the grid shows blocks for linked, unlinked-with-summary, not-recorded and upcoming items with their state class`, and an event with a blank subject shows a "(No title)" block (Review Focus 5).
  - `an unlinked conversation with no summary is not in the grid but is in the List`.
  - `the hover card shows summary and up to 3 action items for recordings only`.
  - `the panel lists this week's summaries newest first and selecting one shows details and back`.
  - `the selection clears when the week changes`.
  - `prev, Today and next change the week range passed to useCalendarRange`.
  - `the List view makes one range read and the Calendar view adds exactly one more`: count `useCalendarRange` calls by range; switching back to List unmounts the grid's hook.
  - `a grid-range read error shows the error line above the grid`.
  - `hovering a block opens its card without moving focus, and clicking it selects the meeting`.
  - `search dims non-matching blocks`.
  - `weekend columns appear only when an event falls there`.
  - `the now-line sits on today's column and moves with the minute clock`.

- [ ] **Step 2: Run the tests; they fail.** Run: `npx vitest run src/tests/meetings-page.grid.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement the Interfaces above.** Follow the mockup's layout. Use theme tokens for colour, not hex values from the mockup.
- [ ] **Step 4: Run the final gates; they pass.**
  Run: `npx tsc --noEmit && npx vitest run && npm run lint && (cd src-tauri && cargo test)`
  Expected: all pass, and lint shows no new errors compared with `main`.
- [ ] **Step 5: Commit.** `git add -A src && git commit -m "feat(meetings): List | Calendar toggle and week grid with summary panel"`
