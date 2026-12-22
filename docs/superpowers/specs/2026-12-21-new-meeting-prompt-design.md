# Ask "New meeting?" when one call follows another

Status: draft for owner review (2026-12-21).
Builds on: the call-end grace (`CALL_END_GRACE_MS`, owner's call 2026-11-15), the conversation gap
(`NEW_CONVERSATION_GAP_MS`, owner's call 2026-11-16) and the auto-record offer card
(`2026-11-28-auto-record-first-launch-prompt-design.md`).

## 1. Why

When one call ends and another starts soon after, on Teams or in Chrome, Meetwings files the second call
under the first. Both land in one conversation, with one title and one summary. Worse, the second call keeps
the first call's Odoo contact, so its note goes to the first customer. That cross-customer mis-post is the
failure the meeting-log code already treats as the serious one.

The owner wants a pop-up when a call starts soon after another, asking whether it is a new meeting. The owner
has seen this with gaps **longer than 10 seconds** between hanging up and the next call.

## 2. How calls are merged today

Four places treat a new call as the old one:

1. **The detector never sees the end.** The mic must be idle for about 6 s on Teams
   (`END_DEBOUNCE`, `src-tauri/src/meeting_detect/mod.rs`) or about 10 s in Chrome (`GATED_END_DEBOUNCE`,
   `gate.rs`) before a call counts as ended. A faster switch raises no event at all.
2. **The 5-second call-end grace.** A call detected within `CALL_END_GRACE_MS` of `meeting-ended` is judged
   by `isSameCall` (`src/lib/functions/meeting-auto-record.ts`). A different app, or a different calendar event at
   the two moments, splits it. An unreadable calendar, or no event at either moment, counts as the same call.
   Without a calendar, that means always the same call. (`onDetected` in `src/hooks/useMeetingAutoRecord.ts`.)
3. **The 60-second conversation gap.** Once the recording has stopped, a new capture that opens within
   `NEW_CONVERSATION_GAP_MS` of the conversation's last meeting line is appended to that conversation, and its
   Odoo targets carry over (the capture-edge rollover effect in `src/hooks/useCompletion.ts`). This rule checks
   neither the app nor the calendar. It is the likeliest cause of what the owner sees.
4. **The quiet restart.** Within `RESTART_QUIET_MS` (2 min) of an automatic stop, the same app restarting shows
   no Recording card and carries the old start time on the clock (`autoRecordingStarted`,
   `src/lib/meeting-cards.store.ts`). On screen it looks like one meeting.

## 3. Goals, non-goals, anti-goals

**Goals**
- When a detected call starts inside place 3 above (the 60-second gap), and nothing tells the two calls apart,
  it becomes a **new meeting at once**, and a card asks "New meeting?" with a way to say it was the same meeting.
- With no answer, it stays a new meeting (owner's call).
- "Same meeting" puts the call back into the previous conversation, with the previous Odoo contact.
- When the app or the calendar already tells the calls apart, the app decides without asking.

**Non-goals**
- Place 1, gaps under about 6 s (Teams) or 10 s (Chrome). The owner's gaps are longer than 10 s. The detector
  is unchanged.
- Place 2, the 5-second grace (owner's call, 2026-12-21). A call detected inside it comes back within about 8 s
  (Teams) or 12 s (Chrome) of the mic going quiet: mostly mid-call detection dropouts, not the owner's
  back-to-back calls. It keeps today's rule, with no card. Accepted cost: a new call joined that fast still
  merges silently.
- Changing `CALL_END_GRACE_MS`, `NEW_CONVERSATION_GAP_MS` or `RESTART_QUIET_MS`.
- Merging two meetings later from the Meetings page.
- Joining the two calls' Odoo/Notion notes into one. Notes are per recording today, and stay so (see 5.4).
- Rebuilding the summary to cover both calls after "Same meeting" (see 5.4).

**Anti-goals**
- Losing transcript lines in the split or in the merge back.
- A new meeting that keeps the previous meeting's Odoo contact.
- A pop-up when the user reopens their own mic. A hand reopen within a minute is a pause.
- A card that takes keyboard focus while the user is typing.

## 4. Approaches considered

1. **Split at once; "Same meeting" undoes it. Picked by the owner.** At the call start, do what the app already
   does for a new call: a fresh conversation, contact cleared. The card stays up 30 s. Ignoring it, the common
   case, costs one decision and one `startNewConversation()` before the mic opens. Most of the new code is the
   undo: remember the previous conversation and contact at the split, and on "Same meeting" move the new call's
   lines back and restore the contact. Cost: the undo must move messages that may already be saved (the
   transcript autosaves every 4 lines, `MEETING_TRANSCRIPT_AUTOSAVE_INTERVAL`), while the new call keeps
   recording.
2. **Keep it in the old meeting; split when the timer runs out.** "Same meeting" costs nothing, but every
   unanswered card, the common case, needs a retroactive split: pull lines (maybe already saved) out of the old
   conversation, and in the grace case cut a recording that never stopped. Rejected: the hard work sits in the
   common path.
3. **Hold the new call's lines aside until answered.** A clean split either way, but Meeting Assist and the live
   transcript see nothing of the new call for up to 30 s, and the change reaches the whole transcript pipeline.
   Rejected.

## 5. Design

### 5.1 One three-valued decision

Replace the boolean `isSameCall` with a decision that returns `"same" | "new" | "unknown"`, for the ended call
(its process and end time) against the new call (its process, now):

| Evidence | Result |
|---|---|
| Both processes known and `sameCallId` separates them | `new` |
| Calendar unreadable (`null`: not ok, a throw, or the `SAME_CALL_READ_TIMEOUT_MS` timeout) | `unknown` |
| Neither moment falls in an event (`slotEventAt` is null at both) | `unknown` |
| Both moments fall in the same event | `same` |
| Otherwise (different events, or an event at only one moment) | `new` |

The calendar source stays as `readCalendarEvents` picks it today: Google for a gated (Chrome) call, Outlook
otherwise.

What each result does:

- `same`: today's behaviour. The conversation is appended to, with no card.
- `new`: split, no card. New in the gap: the app or the calendar now splits it there too.
- `unknown`: split, and show the card (5.3). This replaces today's silent merge.

In the grace the rule does not change: `new` takes today's new-call path, and `same` and `unknown` keep the call
going, as `isSameCall` does today. `isSameCall` can become `decision !== "new"` on top of the new decision, or
stay as it is.

### 5.2 Where it runs

The check lives in `useMeetingAutoRecord`, inside the single `meeting-detected` op (`onDetected`), so no
queued `meeting-ended` can slip between the split and the start.

- **In the grace (place 2): unchanged.** A detection with a grace running takes today's path, and never
  reaches the gap check below.
- **In the gap (place 3).** A detection with no grace running, where B would otherwise be appended to the
  current conversation because of a recent meeting line. Extract one helper, `lastMeetingLineAt(history)`:
  the newest timestamp among entries with an `audioSource` (the max, since the history is sorted
  newest-first), or `null` when there are none. The capture-edge rollover in `useCompletion` uses it for its
  meeting-line clock and keeps its own fallback to the last message of any kind for a chat with no meeting
  line (`useCompletion.ts:1644-1648`). The gap check runs only when the helper returns a time and
  `now − time ≤ NEW_CONVERSATION_GAP_MS`; the rollover splits on `>`, so this is exactly its "append" side.
  Pass the check to the hook as an **optional** option (as `startNewConversation` is passed today). Absent, it
  means "not appended": no gap split. A chat with no meeting line has no ended call, so no gap check runs and
  B appends to it as today.
  The ended call to compare against is the current conversation itself. `endedAt` is the helper's time.
  `endedProcess` is the process of the detected call whose recording last ended, however it ended (the grace,
  the pill's Stop, a hand close during the grace). It is a **new value**: set from the started process when that
  recording's mic closes, cleared when the conversation changes. It is not `lastProcessRef`
  (`useMeetingAutoRecord.ts:669`): B's own `meeting-detected` overwrites that (`:920`) before `onDetected`
  runs, so it would always equal B's process. When the conversation was recorded only by hand,
  `endedProcess` is unknown and the decision rests on the calendar. This closes the hand-stop hole: a user who
  presses Stop on the pill right after hanging up leaves no grace running, and B must still not inherit A's
  contact.
  On `new` or `unknown`, take the Odoo/Notion part of the undo snapshot (5.4) synchronously, then call
  `startNewConversation()` before the mic opens; it hands back the rest of the snapshot. The rollover effect then finds an empty conversation and does not append to it. It still fires
  `meetingCaptureStarted`, so calendar auto-select and the Google snapshot read run for B. That is right for a
  new meeting, and the merge in 5.4 has to override it.
- **The calendar never holds the mic.** The gap path must not wait up to `SAME_CALL_READ_TIMEOUT_MS` for a
  calendar read before B's mic opens, or B's first seconds are lost. Read the calendar when A's recording ends
  (the read covers ±`QUERY_WINDOW_MS`, 15 min, so it covers B's start) for A's calendar source, and reuse it.
  If that read is not back, failed, or was for the other source, the decision treats the calendar as
  unreadable. (If the processes differ the result is `new` by process anyway.) A recording closed by hand also
  triggers the read; with no process it uses the no-process source (Outlook), so a gated (Chrome) B after a
  hand-recorded A gets `unknown`.
- **Only when the call will actually record.** Split in the gap only when `decideOnDetected` would open the mic
  (`start-meeting`). A detection that auto-record ignores (off, busy, mic already open) must not split anything.
  The split's own awaits (the flush inside `startNewConversation`) come between that decision and
  `setEnableVAD(true)`, so the decision is made again after them: `vadOpen` must be read after the last await
  (see the comment at its read in `handleDetected`), and `mountedRef` re-checked after every await, or the hook
  claims a mic the user opened meanwhile. The in-grace path already stops and resets before `handleDetected`;
  it keeps doing so.
  - **The re-check says not to start** (the user opened the mic by hand, auto-record went off, or the hook
    unmounted during the flush): the split stands, the hook claims no mic, shows no card and drops the snapshot.
    Accepted cost: a same-meeting call split in that window, which lasts as long as the flush, has no undo.
  - **`startNewConversation()` rejects** (its flush failed): nothing was reset, and A's unsaved lines are still
    in memory. Open B's mic anyway; B appends to A as today. To keep A's contact off B's note, clear the Odoo
    targets and the Notion pick, and show no card. Log the error as the in-grace path does
    (`useMeetingAutoRecord.ts:844-849`).
- **Hand-opened mics are untouched.** The capture-edge rollover keeps its 60-second rule for any capture this
  hook did not start, with no card.

On every split, B's clock starts fresh: the quiet restart (place 4) must not carry A's start time over. The
in-grace path already does this (`auto: false` clears `lastStops`). The gap path must clear `lastStops` for the
app too, or start the recording with a flag that skips the quiet restart.

### 5.3 The card

A new kind in the card slot, next to `offer`:

```
New meeting?
Recording this as a new meeting.
[ Same meeting ]   [ New meeting ]
```

- Shown for `unknown` only, after the new call's recording has started. It takes the slot where the Recording
  card would go.
- TTL `NEW_MEETING_CARD_MS = 30_000` through the existing `setCard` timer, so hover-hold (`holdCard`) works
  as for every timed card.
- Reveals a hidden overlay as the offer does (`revealKey` in `useMeetingCardHost`), since it asks a question.
  Never takes keyboard focus.
- **New meeting**: dismiss, drop the undo snapshot.
- **Timeout**: same as New meeting.
- **B's recording stops**, however it stops (the pill's Stop, a hand close, the grace): dismiss the card and drop
  the snapshot. `autoRecordingStopped` clears only a `recording` card today (`meeting-cards.store.ts:171`), so it
  must clear this kind too. Otherwise "Same meeting" would fail its check in 5.4 and do nothing.
- **Replaced** by B's stop notice or any other card except amber: the undo snapshot is dropped and B stays new.
  A second ambiguous detection while the card is up replaces the snapshot with its own.
- **Amber waits.** `unknown` mostly means the calendar was unreadable, so B's own capture-start read is likely
  to fail too and raise an amber, which replaces any card (`showAmber` → `setCard`,
  `meeting-cards.store.ts:208-220`). That would take "Same meeting" away within seconds, exactly when it is
  needed. While the "New meeting?" card is up, the store holds the latest amber and shows it when the card
  resolves, unless it was dismissed meanwhile.
- A height in `cardHeight` for both full and compact (pill) layouts, like the offer.

### 5.4 "Same meeting"

**The undo snapshot** has two parts, taken at two moments.

- **Before the split's first await** (the flush in `startNewConversation`), synchronously: A's Odoo selected
  targets, and A's Notion pick with its source (a person or the calendar). The split's `newConversationStarted`
  clears them synchronously (`newConversationStarted` → `handleNewChat` → `onTargetsCleared` →
  `notionPick.clear`, `useOdooTarget.ts:839-861`, `pages/app/components/completion/index.tsx`), and the
  `meetingOver` check can fire during the flush and clear them first (`useOdooTarget.ts:865-869`), so a copy
  taken any later finds nothing. `useMeetingAutoRecord` mounts before `useNotionPick` and `useOdooTarget`
  (`completion/index.tsx:44` vs `:62`, `:71`), so it cannot read them through its options:
  `completion/index.tsx` fills a getter after they mount, and the hook calls it at snapshot time. (A "last
  cleared" copy kept inside `handleNewChat` would not do: when `meetingOver` clears first, the split's clear
  then records an empty list.)
- **After the flush**, where `startNewConversation` resets the refs, handed back with A's id (a return value is
  fine): A's conversation id (a conversation whose lines were never saved gets it inside the flush, from
  `ensureConversationId`); A's messages (`conversationHistoryRef`) and persisted ids
  (`persistedMessageIdsRef`); A's conversation transcript start (`conversationTranscriptStartRef`), so the
  overlay can show A's lines again. Taken here, not before the flush: the flush reads the live ref when it runs
  (`useCompletion.ts:437`), so a late line or a Meeting Assist pair that lands during it is saved under A, and a
  copy taken earlier would miss it. A later full rewrite of A would then delete that row.
- B's identity: a **conversation generation** that `startNewConversation`, `loadConversation` and the merge each
  bump, read right after the split. B has no id at the split (`startNewConversation` sets it to `null`,
  `useCompletion.ts:1587`; the id is created at B's first write, `:448`), so "still B" cannot be checked by id.

Hold it in the store or hook until the card resolves.

**B keeps recording during the merge.** Transcript autosaves run on `queueConversationWrite` and read
`currentConversationIdRef` when they run. `saveConversation` re-creates a conversation that no longer exists,
and it deletes and re-inserts all of a conversation's messages (`chat-history.action.ts:430`). A Meeting Assist
answer or a quick action in flight has already captured B's id and B's history; it saves that list, then sets
the current conversation back to B (`useCompletion.ts:1791-1792`, `:1826-1837`, `:1383-1400`). The auto-record
chain orders capture commands only and does not stop any of this. So:

- The merge runs as one job **on the conversation write queue**, and switches every per-conversation value to A
  in one synchronous block (step 2), before any write it waits on. Every write queued after the job runs
  against A, with A's and B's messages.
- Inside the job, call the database functions directly. Never await `autoSaveMeetingTranscript`,
  `flushUnsavedMeetingTranscript` or anything else that enqueues on `queueConversationWrite`: the job would wait
  on a write queued behind itself, and every later conversation write would hang (`useCompletion.ts:406-412`).
- An answer or quick-action save in flight for B must not send its captured list. When its queued write runs
  and the current conversation is no longer the one it captured (it was merged away), it appends only its
  user/assistant pair to the current conversation through the append path, or rebuilds its list from the live
  ref. It never does a full rewrite with the stale list (that would delete A's lines), never re-creates B, and
  never switches the current conversation back to B. The same goes for what that code writes after the save
  (`useCompletion.ts:1829`, `:1832`, `:1843`; the quick action at `:1394`, `:1406`): in the stale branch it does
  not set `conversationHistoryRef`, `persistedMessageIdsRef`, `state.conversationHistory` or
  `setActiveConversationId` from its captured list; it appends its pair to the live ref and ids instead.

On "Same meeting", as one job on that queue:

1. Check the snapshot is still current: the conversation generation is still the one read after the split
   (still B), B is still the active auto-recording, and A still exists. Otherwise dismiss the card silently and
   do nothing.
2. Switch to A in one synchronous block. First drop B's Google snapshot read still in flight: it writes to
   whichever conversation is current when it lands, and the write is an upsert, so B's event would overwrite
   A's snapshot (`useCompletion.ts:1553-1556`, `calendar-snapshot.action.ts:12-14`). Dispatching
   `conversationLoaded`, which only `useGoogleMeetingCapture` listens to, does this. Then set every
   per-conversation value `loadConversation` sets (`useCompletion.ts:1538-1552`), except the input clear:
   - `currentConversationIdRef` and `state.currentConversationId` (`useMeetingLog` keys B's row from the state
     value, `completion/index.tsx:196`);
   - `conversationHistoryRef` and `state.conversationHistory`: A's messages from the snapshot plus the live
     history (B's lines, including any that arrived during the job), in the history's own order;
   - `persistedMessageIdsRef`: A's ids plus B's persisted ids;
   - the meta cache (`conversationMetaCacheRef`) for A. The autosave watermark stays B's: step 4 moves it
     forward only when its append succeeds. (`loadConversation` sets it to the transcript length,
     `useCompletion.ts:1548`; copied here, that would mark B's unsaved lines as saved, and the stop flush and
     the end-of-meeting check would skip them, `:598-613`);
   - the conversation generation (bumped);
   - `conversationTranscriptStartRef` and its state, to A's start, so the overlay shows A's and B's lines;
   - `setActiveConversationId(A)`, so the knowledge backfill does not summarize and freeze A while it grows;
   - `syncMeetingKey()`.
3. Restore A's Odoo targets and A's Notion pick with its source, before any database move, so a failure below
   never leaves A's contact unrestored. `useOdooTarget` has no restore today; add one on the same window-event
   bus it already uses for `newConversationStarted`. The restore:
   - bumps `selectionToken` and runs after `clearingRef` (the split's detached `clearTargets`,
     `useOdooTarget.ts:293-299`, `:847-861`), so that clear cannot wipe it;
   - replaces the whole selection: clears it, then writes A's targets to `odoo_selected_targets`. A contact B
     already got in its first seconds (auto-picked or picked by hand) is removed this way, not by a
     `conversation_id` lookup: that table is keyed by (instance, model, res_id), and both writers store `null`
     in its `conversation_id` (`odoo-multi-target.sql:11-18`, `useOdooTarget.ts:549`, `:1159`);
   - supersedes B's calendar auto-select still in flight, including its retry once contacts load
     (`useCalendarAutoSelect` bumps its generation on `newConversationStarted`; it must do so on the restore
     event too), so B's contact or Notion pick cannot land after it.
4. Save B's lines not yet saved into A (a direct append, as above), and move the autosave watermark forward only
   when that append succeeds.
5. Move B's saved rows to A, table by table (inventory below), and delete what has no meaning under A: B's
   calendar snapshot, and B's `meeting_summaries` row if it has one (`conversation_id` is UNIQUE there,
   `meeting-context.sql:8`, and A already has a row from the split, so a move would fail). No `BEGIN`/`COMMIT`: with
   plugin-sql they can land on different pool connections and leave every later write `SQLITE_BUSY` until
   restart (`meeting-log.action.ts:24-40`). Each move is one idempotent statement
   (`UPDATE … SET conversation_id = A WHERE conversation_id = B`), so repeating it is safe.
6. Delete B's conversation, without summarizing it, only after a re-check finds no rows left under B in the
   moved tables. `messages` and `api_usage` cascade on delete (`chat-history.sql:17`, `api-usage.sql:15`), so an
   early delete destroys whatever was not yet moved.
7. Dismiss the card.

**On failure:**
- Before the switch (a read in step 1 throws, or step 2 fails before its first value is set): B stays new.
  Show a toast ("Couldn't merge into the previous meeting") and dismiss the card. A check in step 1 that simply
  comes out negative shows no toast.
- From step 2 on: the merge stands. The app is on A and the contact is restored. A line that step 4 failed to
  save is still in memory and not in the persisted ids, so the next autosave appends it to A. A failed move in
  step 5 leaves the rest of B's rows under B, and step 6 then does not delete B. Show a toast ("Some of this
  call's lines stayed in a separate meeting") and dismiss the card. Whether to retry the moves later is the
  builder's call; each is safe to repeat.

**Not `loadConversation`.** It moves the transcript start to the current length (the overlay would show none of
A's or B's lines) and clears the chat input (wiping what the user is typing). The merge needs its own switch.

**The summary is not rebuilt.** The split summarized A alone, and a conversation's first saved summary slice wins
(`meeting-summarizer.ts:325-335`). A's held Odoo row, pushed `HOLD_MS` after A stopped, can save an A-only row
again, and the leave-time summary of A and B returns that cached row because their spans overlap (`:357-367`).
Deleting A's row would not give a summary of both without a rebuild flag in `ensureMeetingSummary`. So after a
merge, A's summary covers A, as for any conversation that holds two recordings today (a reconnect after the
grace).

**Notes stay per recording.** A's recording already stopped and queued its own Odoo/Notion row. B's row is cut
when B stops, keyed by the conversation current at that moment, which is A after a merge (step 2 sets the state
id that `useMeetingLog` reads). The result is two notes under one contact, which is what a reconnect after the
grace gives today. The owner accepted this.

**Tables keyed by `conversation_id`** (from `src-tauri/src/db/migrations/`): `messages` (`chat-history.sql`),
`calendar_snapshots`, `api_usage`, `meeting_summaries` and the other meeting-context tables, the meeting-log
queue and `notion_sends`. The builder confirms which of these B can have rows in within 30 s, and moves or
deletes each. `odoo_selected_targets` (`odoo-multi-target.sql`) has a `conversation_id` column, but its writers
leave it `null`; step 3's whole-selection restore handles it, not a move.

## 6. Decisions

**The owner's**
- A pop-up for calls that start soon after another (the request).
- No answer means a new meeting.
- Gaps under 10 s (place 1) are out of scope.
- Approach 1: split at once, undo on "Same meeting".
- The 5-second grace keeps today's rule, with no card (dropouts mid-call land there).

**Mine, open to the owner's correction**
- The card appears only when nothing tells the calls apart; the app or the calendar decides silently otherwise.
- Same calendar event at both moments counts as the same call, with no card (a reconnect inside a booked
  meeting).
- No card for a mic the user opened by hand.
- 30 s before the card times out.
- The card reveals a hidden overlay, as the offer card does.
- The copy in 5.3, and the two failure toasts in 5.4.
- On "Same meeting", the pill's clock keeps B's start rather than going back to A's.
- The gap check covers B whatever recorded A, including a pill Stop or a hand-opened mic (5.2).
- The calendar is read when A ends and reused, so it never delays B's mic (5.2).
- "Same meeting" restores the Notion pick with the Odoo targets (5.4).
- An amber card waits while the "New meeting?" card is up (5.3).
- If the split's flush fails, B records into A as today, with the contact cleared and no card (5.2).
- After a merge, the summary covers A only. The earlier draft rebuilt it to cover both calls; review showed that
  needs a rebuild flag in the summarizer, so it was dropped (5.4).

## 7. Left to the builder

- Exactly where in `onDetected` / `handleDetected` the gap-path split sits, as long as it runs only for a
  `start-meeting` decision and before the mic opens, re-checks `mountedRef` after every await, and reads
  `vadOpen` after the last one.
- How the undo snapshot reaches the card's button (store field or a registered callback, as `stopFn` is).
- How `startNewConversation` hands back A's id after its flush (a return value is fine).
- The shape of the getter that hands the hook A's targets and Notion pick (5.4).
- The name and shape of the new card kind and the target-restore event.
- The DB helper for moving rows between conversations (one idempotent statement per table, 5.4).

## 8. Tests

The suite is Vitest under `src/tests`.

- `meeting-auto-record.decisions.test.ts`: the decision table in 5.1, row by row.
- `lastMeetingLineAt` (unit): empty history; a chat with no meeting line (`null`); a typed question after older
  meeting lines (the meeting line's time, not the question's); newest-first order (the max, not the last
  element); exactly the gap (appended) and the gap plus 1 ms (not).
- Card store (`meeting-cards.store.test.ts`): the new kind's TTL and hold; "New meeting" and the timeout each drop
  the snapshot; B's stop notice replacing it drops the snapshot; B's recording stopping dismisses it; an amber
  raised while it is up waits and shows once it resolves; a second ambiguous detection replaces the snapshot;
  `cardHeight` for full and compact.
- Card host: the new kind changes `revealKey`; showing it leaves keyboard focus where it was.
- `useMeetingAutoRecord` hook tests. The `.auto-stop` and `.lifecycle` harnesses get the new option; absent, it
  means "not appended".
  - in the gap, `unknown` splits and shows the card, `same` does neither, and `new` splits silently;
  - no split when the option says the conversation would not be appended to;
  - in the grace, today's results hold, and no card ever shows;
  - no split and no card when `decideOnDetected` does not start;
  - the calendar: a read still pending, failed, or for the other source gives `unknown`; a finished read gives
    `same` or `new`; an Outlook-ended A and a Chrome-started B give `new` by process; a hand-recorded A rests on
    the calendar; B's mic opens without waiting on a read that never resolves;
  - `endedProcess` is A's process, not B's;
  - with `startNewConversation` deferred: the user opens the mic, auto-record goes off, or the hook unmounts
    before it resolves, and then no mic is claimed, no card shows and no snapshot is left; when it rejects, B's
    mic opens, the targets clear and no card shows;
  - a pill Stop right after hanging up, then an auto-recorded B in the gap, still splits;
  - B's clock starts fresh after a gap-path split;
  - the card's "Same meeting" button calls the merge, and a merge failure shows its toast.
- `useCompletion` tests for the merge (the real hook, with the `@/lib` database calls and the new move helper
  mocked; deferred promises land writes in the middle of the merge):
  - "Same meeting" runs the merge steps in order;
  - after the merge, an autosave and an AI answer keep A's earlier lines in the database (no full rewrite with
    B's messages only);
  - a transcript autosave, an AI answer and a quick action that land during the merge end up in A; B is not
    re-created, and the current conversation stays A;
  - a transcript line that arrives during the merge is kept;
  - an AI answer in flight for B leaves the merged A+B history and ids in memory, and A stays active;
  - a late line saved by the split's flush is kept after the merge and a later full rewrite;
  - "Same meeting" still merges after B's first autosave has given B an id;
  - a failed step 4 append leaves B's lines unsaved by the watermark, so B's stop flush saves them into A;
  - after the merge the overlay transcript shows A's and B's lines, and the chat input is untouched;
  - B's Google snapshot read in flight does not overwrite A's snapshot;
  - a stale snapshot (B stopped or superseded, A deleted) does nothing;
  - a failure before the switch leaves B new with the first toast; a failed move after it keeps the merge,
    leaves the rest of B's rows under B, does not delete B, and shows the second toast;
  - a hand-opened capture in the gap shows no card and appends, as today;
  - the rollover still uses its fallback for a chat with no meeting line.
- DB move helper: after it runs, no table keyed by `conversation_id` has rows under B; running it twice is
  harmless.
- `useOdooTarget`: the restore puts back a snapshot taken before a new chat cleared it; it survives the split's
  pending clear; an auto-select that resolves after the restore does not replace it; a contact B already got
  before the restore is gone after it; the targets are written back to the database; the Notion pick comes back
  with its source; a `meetingOver` clear during the split's flush still restores A's targets.
- Existing tests that pin "in the grace with no calendar = same call" (`useMeetingAutoRecord.auto-stop`,
  `.lifecycle`, `meeting-auto-record.decisions`) keep their assertions unchanged; only the harnesses gain the
  option.
