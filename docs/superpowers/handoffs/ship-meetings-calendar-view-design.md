# Handoff: meetings-calendar-view-design

- **Topic:** meetings-calendar-view-design
- **Spec:** `docs/superpowers/specs/2026-12-15-meetings-calendar-view-design.md`
- **Plan:** `docs/superpowers/plans/2026-12-15-meetings-calendar-view.md`
- **Branch:** `claude/festive-carson-wiik22` (base `main`)
- **PR:** https://github.com/kmorgan-r/meetwings-app/pull/141
- **Status:** awaiting merge. The conductor does not merge.

## Final review status

- **Review bot** (run 49603070129, commit 84cab11, whole PR): 0 Critical, 0 High, 1 Medium. The loop made no fix rounds.
  - **The Medium:** when two meetings overlap at capture time, `usablePick` (`src/lib/calendar/current-meeting.ts`) picks one, and the recording takes that meeting's name.
  - **Why it stays:** the spec intends this. Lines 300–310 say "several" resolves to the meeting that contains now and started most recently, otherwise the earliest. Line 822 repeats it.
  - **Left as is:** no "never guess" comment exists in the capture code to update.
- **CI** (run 49603070355): success.
- **Local checks at 84cab11:**
  - `npx vitest run`: 234 files, 4025 passed, 2 skipped;
  - `npx tsc --noEmit`: clean;
  - `npm run lint`: 0 errors and 66 warnings (main has 64);
  - `cargo test`: 279 passed;
  - `cargo fmt --check`: clean;
  - `cargo clippy --all-targets --all-features -D warnings`: clean.

## Phase log

| Phase | Result |
|---|---|
| init | Used the harness branch `claude/festive-carson-wiik22`, fast-forwarded to the PR 140 head (3a93ecf) so the spec is on the branch. |
| spec-review | Pass 1: 3/3 reviewers, 22 Important and 9 Minor applied (cba3654). Pass 2 (`--diff`): 1 Important and 6 Minor applied (e3a880f). No unresolved Critical. |
| writing-plans | 14-task plan (2c0f70f). |
| plan-review | Pass 1: 5/5 reviewers, 22 Important and 9 Minor applied (6a34897). Pass 2 (`--diff`): 1 Important and 9 Minor applied (71fbfeb). No unresolved Critical. |
| implementation | 14 tasks built by subagents, each task reviewed (fbb6966..8320500). The final whole-branch review found 0 Critical and 3 Important; all 3 are fixed (e49bea7..84cab11), and the re-review was clean. The exit gate passed. |
| pr-create | PR 141 opened. Its body lists the rulings, the deferred items and the local test plan. |
| fix-pr-reviews | Loop Complete - No Urgent Issues. 0 rounds. |
| db-gates | P6.5: no DB artifacts. The repo has no `supabase/` directory. |

## DB gate

None. This PR adds no migrations, SQL tests, edge functions or Supabase config. App data stays in local SQLite through `@tauri-apps/plugin-sql`.

## Leftovers

### Needs a person, locally

These checks need the Tauri app and real calendar accounts, so they could not run in the cloud session:

1. Check light and dark rendering of the List and the week grid in the Tauri app, including the hatched background of calendar-only blocks.
2. With a real Google calendar:
   - upcoming meetings show with participants and response states;
   - a recording made during an event takes the event's title.
3. With a real Outlook calendar, make the same checks, and also check that Outlook snapshots are captured.
4. Disconnect a calendar on /integrations, then return to /meetings. That calendar's events should be gone, with no red "Could not read" line.
5. In a double-booked hour with one meeting recorded, the other meeting should still show as "Not recorded".

### Open items

- PR https://github.com/kmorgan-r/meetwings-app/pull/140 (docs only, the spec and the mockup) is still open. PR 141 contains its commit, so PR 140 can be closed once PR 141 lands, or merged first.
- The PR body also lists the deferred minors and the implementation rulings. Each ruling states its cost if wrong.

### Rulings worth a second look

- **Task 8.** The calendar connection listeners live for the app's lifetime. Before this, a connect or disconnect made while the Meetings page was unmounted was missed.
- **Final review I1/I2.** A recording hides an overlapping calendar event only when both of these hold:
  - the recording did not link to a live event;
  - the recording is drawn in the grid.

  *Cost if wrong:* a "Not recorded" twin can appear briefly.
- **Final review I3.** `GOOGLE_NOT_CONNECTED` and `GRAPH_NOT_CONNECTED` read as "no calendar", not as an error.
- **Task 6, deferred:** a Google disconnect during a capture's Outlook wait can replace a just-saved Google snapshot with Outlook and rename the recording. This follows the spec's decision table, but is worth a look.
