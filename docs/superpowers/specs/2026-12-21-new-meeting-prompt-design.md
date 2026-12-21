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
- **In the gap (place 3).** A detection with no grace running, where the current conversation would be
  appended to. "Would be appended to" must be the **same test** the capture-edge rollover in `useCompletion`
  uses: a meeting line (an entry with `audioSource`) within `NEW_CONVERSATION_GAP_MS` of now. Extract that test
  into one helper that both use, and pass it to the hook as an option (as `startNewConversation` is passed today),
  so the two can never disagree. The ended call to compare against is the current conversation itself:
  `endedAt` is its last meeting line (the same helper gives it), and `endedProcess` is the process of the
  detected call whose recording last ended, however it ended (the grace, the pill's Stop, a hand close during
  the grace). When the conversation was recorded only by hand, `endedProcess` is unknown and the decision rests
  on the calendar. This closes the hand-stop hole: a user who presses Stop on the pill right after hanging up
  leaves no grace running, and B must still not inherit A's contact.
  On `new` or `unknown`, call `startNewConversation()` before the mic opens. The rollover effect then finds an
  empty conversation and does not append to it. It still fires `meetingCaptureStarted`, so calendar
  auto-select and the Google snapshot read run for B. That is right for a new meeting, and the merge in 5.4 has
  to override it.
- **The calendar never holds the mic.** The gap path must not wait up to `SAME_CALL_READ_TIMEOUT_MS` for a
  calendar read before B's mic opens, or B's first seconds are lost. Read the calendar when A's recording ends
  (the read covers ±`QUERY_WINDOW_MS`, 15 min, so it covers B's start) for A's calendar source, and reuse it.
  If that read is not back, failed, or was for the other source, the decision treats the calendar as
  unreadable. (If the processes differ the result is `new` by process anyway.)
- **Only when the call will actually record.** Split in the gap only when `decideOnDetected` would open the mic
  (`start-meeting`). A detection that auto-record ignores (off, busy, mic already open) must not split anything.
  The split's own awaits (the flush inside `startNewConversation`) come between that decision and
  `setEnableVAD(true)`, so the decision is made again after them: `vadOpen` must be read after the last await
  (see the comment at its read in `handleDetected`), or the hook claims a mic the user opened meanwhile.
  The in-grace path already stops and resets before `handleDetected`; it keeps doing so.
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
- **Replaced** by any other card (an amber, B's stop notice): the undo snapshot is dropped and B stays new.
  A second ambiguous detection while the card is up replaces the snapshot with its own.
- A height in `cardHeight` for both full and compact (pill) layouts, like the offer.

### 5.4 "Same meeting"

At the split, take an undo snapshot of everything the split clears:

- A's conversation id (after the flush that `startNewConversation` does, so a conversation whose first lines
  were never saved still has an id);
- A's conversation transcript start (`conversationTranscriptStartRef`), so the overlay can show A's lines again;
- A's Odoo selected targets;
- A's Notion pick and its source (a person or the calendar). The split clears it through
  `newConversationStarted` → `handleNewChat` → `onTargetsCleared` → `notionPick.clear`
  (`useOdooTarget.ts`, `pages/app/components/completion/index.tsx`).

Hold it in the store or hook until the card resolves.

**B keeps recording during the merge.** Transcript autosaves run on `queueConversationWrite` and read
`currentConversationIdRef` when they run, `saveConversation` re-creates a conversation that no longer exists,
and a Meeting Assist answer in flight has already captured B's id and saves to it, then sets the current
conversation back to B (`useCompletion.ts`, around `handleSubmit`'s save). The auto-record chain orders capture
commands only and does not stop any of this. So the merge runs **on the conversation write queue**, and points
the conversation refs at A **before its first await**: every write queued after that lands in A. An AI answer
in flight for B saves to A instead, or is dropped, and must not switch the current conversation back to B.

On "Same meeting", as one job on that queue:

1. Check the snapshot is still current: B is still the active auto-recording and A still exists. Otherwise
   dismiss and do nothing.
2. Point the conversation refs at A, with A's transcript start, so the overlay shows A's and B's lines.
3. Save B's unsaved lines into A.
4. Move B's saved rows to A in the database: `messages`, and every other table keyed by `conversation_id` that
   B can have rows in by now (inventory below). Delete what has no meaning under A, such as B's calendar
   snapshot.
5. Delete B's conversation, without summarizing it.
6. Delete A's stored summary (`meeting_summaries`), so the next summary covers A and B. The split summarized A
   alone, and the first saved summary wins (`meeting-summarizer.ts`). A summary of A still running from the
   split must not save over the deletion. A title the user set by hand stays.
7. Restore A's Odoo targets and A's Notion pick with its source, overriding whatever calendar auto-select set
   for B. `useOdooTarget` has no restore today; add one on the same window-event bus it already uses for
   `newConversationStarted`.
8. Dismiss the card.

**Not `loadConversation`.** It moves the transcript start to the current length (the overlay would show none of
A's or B's lines), clears the chat input (wiping what the user is typing), and fires `conversationLoaded`. The
merge needs its own switch. Whether to drop a Google snapshot read still running for B, as
`conversationLoaded` does, is the builder's call; B's snapshot is deleted in step 4 either way.

On failure at any step, show a toast ("Couldn't merge into the previous meeting") and dismiss the card. If the
refs already point at A, finish moving what can be moved rather than leave B's lines split across two
conversations; the builder decides how to make the moves safe to retry.

**Notes stay per recording.** A's recording already stopped and queued its own Odoo/Notion row. B's row is cut
when B stops, keyed by the conversation current at that moment, which is A after a merge. The result is two notes
under one contact, which is what a reconnect after the grace gives today. The owner accepted this.

**Tables keyed by `conversation_id`** (from `src-tauri/src/db/migrations/`): `messages` (`chat-history.sql`),
`calendar_snapshots`, `api_usage`, `meeting_summaries` and the other meeting-context tables, the meeting-log
queue and `notion_sends`. The builder confirms which of these B can have rows in within 30 s, and moves or
deletes each.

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
- The copy in 5.3.
- On "Same meeting", the pill's clock keeps B's start rather than going back to A's.
- The gap check covers B whatever recorded A, including a pill Stop or a hand-opened mic (5.2).
- The calendar is read when A ends and reused, so it never delays B's mic (5.2).
- "Same meeting" restores the Notion pick with the Odoo targets (5.4).
- After a merge, A's summary is rebuilt to cover both calls (5.4).

## 7. Left to the builder

- Exactly where in `onDetected` / `handleDetected` the gap-path split sits, as long as it runs only for a
  `start-meeting` decision and before the mic opens, re-checks `mountedRef` after every await, and reads
  `vadOpen` after the last one.
- How the undo snapshot reaches the card's button (store field or a registered callback, as `stopFn` is).
- How `startNewConversation` hands back A's id after its flush (a return value is fine).
- The name and shape of the new card kind and the target-restore event.
- The DB helper for moving rows between conversations.

## 8. Tests

The suite is Vitest under `src/tests`.

- `meeting-auto-record.decisions.test.ts`: the decision table in 5.1, row by row.
- Card store: the new kind's TTL, hold, replacement, and that a replacement drops the snapshot.
- `useMeetingAutoRecord` hook tests:
  - in the gap, `unknown` splits and shows the card, `same` does neither, and `new` splits silently;
  - no split when the conversation would not be appended to;
  - in the grace, today's results hold, and no card ever shows;
  - no split and no card when `decideOnDetected` does not start;
  - "Same meeting" runs the merge steps in order, and a failure leaves B new with a toast;
  - a transcript autosave or an AI answer that lands during the merge ends up in A, and B is not re-created;
  - after the merge the overlay transcript shows A's and B's lines, and the chat input is untouched;
  - "Same meeting" restores the Notion pick and its source, and drops A's stored summary;
  - a pill Stop right after hanging up, then an auto-recorded B in the gap, still splits;
  - the gap path opens B's mic without waiting on a calendar read;
  - B's clock starts fresh after a gap-path split.
- `useOdooTarget`: the restore puts back a snapshot taken before a new chat cleared it.
- Existing tests that pin "in the grace with no calendar = same call" (`useMeetingAutoRecord.auto-stop`,
  `.lifecycle`, `meeting-auto-record.decisions`) stay green unchanged.
