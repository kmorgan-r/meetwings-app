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
- When a detected call starts inside places 2 or 3 above, and nothing tells the two calls apart, it becomes a
  **new meeting at once**, and a card asks "New meeting?" with a way to say it was the same meeting.
- With no answer, it stays a new meeting (owner's call).
- "Same meeting" puts the call back into the previous conversation, with the previous Odoo contact.
- When the app or the calendar already tells the calls apart, the app decides without asking.

**Non-goals**
- Place 1, gaps under about 6 s (Teams) or 10 s (Chrome). The owner's gaps are longer than 10 s. The detector
  is unchanged.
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
   case, runs only code that exists today. New code is limited to the undo: remember the previous conversation and
   contact at the split, and on "Same meeting" move the new call's lines back and restore the contact. Cost: the
   undo must move messages that may already be saved (the transcript autosaves every 4 lines,
   `MEETING_TRANSCRIPT_AUTOSAVE_INTERVAL`).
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

- `same`: today's behaviour. The call continues, with no card. In the grace, the grace is cancelled. In the
  gap, the conversation is appended to.
- `new`: split, no card. In the grace this is today's new-call path. In the gap it is new: the evidence now
  splits it there too.
- `unknown`: split, and show the card (5.3). In both places this replaces today's silent merge.

### 5.2 Where it runs

Both checks live in `useMeetingAutoRecord`, inside the single `meeting-detected` op (`onDetected`), so no
queued `meeting-ended` can slip between the split and the start.

- **In the grace (place 2).** As today, with the new decision. `new` and `unknown` both take the existing
  new-call path: `stopRecording({ reason: "call-ended", auto: false, capEndedAt: g.endedAt, widen: false })`,
  then `startNewConversation()`, then `handleDetected`.
- **In the gap (place 3).** A detection with no grace running, where the current conversation would be
  appended to. "Would be appended to" must be the **same test** the capture-edge rollover in `useCompletion`
  uses: a meeting line (an entry with `audioSource`) within `NEW_CONVERSATION_GAP_MS` of now. Extract that test
  into one helper that both use, and pass it to the hook as an option (as `startNewConversation` is passed today),
  so the two can never disagree. The ended call to compare against is the last call that the grace stopped:
  record `{ endedAt, endedProcess }` when `graceStop` runs. With no such record, keep today's behaviour.
  On `new` or `unknown`, call `startNewConversation()` before the mic opens. The rollover effect then finds an
  empty conversation and does nothing.
- **Only when the call will actually record.** Split in the gap only when `decideOnDetected` would open the mic
  (`start-meeting`). A detection that auto-record ignores (off, busy, mic already open) must not split anything.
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

At the split, take an undo snapshot: A's conversation id (after the flush that `startNewConversation` does, so a
conversation whose first lines were never saved still has an id) and A's Odoo selected targets. Hold it in the
store or hook until the card resolves.

On "Same meeting", in one op on the auto-record chain:

1. Check the snapshot is still current: B is still the active auto-recording and A still exists. Otherwise
   dismiss and do nothing.
2. Flush B's unsaved transcript lines.
3. Move B's rows to A in the database: `messages`, and every other table keyed by `conversation_id` that B can
   have rows in by now (inventory below). Delete what has no meaning under A, such as B's calendar snapshot.
4. Delete B's conversation.
5. Load A as the current conversation, with B's lines in it. Use the `loadConversation` switch, but do **not**
   summarize B on the way out: it is about to be deleted.
6. Restore A's Odoo targets. `useOdooTarget` has no restore today; add one on the same window-event bus it
   already uses for `newConversationStarted`.
7. Dismiss the card.

On failure at any step, show a toast ("Couldn't merge into the previous meeting"), leave B as a new meeting,
and dismiss the card.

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

**Mine, open to the owner's correction**
- The card appears only when nothing tells the calls apart; the app or the calendar decides silently otherwise.
- Same calendar event at both moments counts as the same call, with no card (a reconnect inside a booked
  meeting).
- No card for a mic the user opened by hand.
- 30 s before the card times out.
- The card reveals a hidden overlay, as the offer card does.
- The copy in 5.3.
- On "Same meeting", the pill's clock keeps B's start rather than going back to A's.

## 7. Left to the builder

- Exactly where in `onDetected` / `handleDetected` the gap-path split sits, as long as it runs only for a
  `start-meeting` decision and before the mic opens, and re-checks `mountedRef` after any await.
- How the undo snapshot reaches the card's button (store field or a registered callback, as `stopFn` is).
- How `startNewConversation` hands back A's id after its flush (a return value is fine).
- The name and shape of the new card kind and the target-restore event.
- The DB helper for moving rows between conversations.

## 8. Tests

The suite is Vitest under `src/tests`.

- `meeting-auto-record.decisions.test.ts`: the decision table in 5.1, row by row.
- Card store: the new kind's TTL, hold, replacement, and that a replacement drops the snapshot.
- `useMeetingAutoRecord` hook tests:
  - in the grace, `unknown` splits and shows the card, `same` does neither, and `new` splits silently;
  - in the gap, the same three, plus no split when the conversation would not be appended to;
  - no split and no card when `decideOnDetected` does not start;
  - "Same meeting" runs the merge steps in order, and a failure leaves B new with a toast;
  - B's clock starts fresh after a gap-path split.
- `useOdooTarget`: the restore puts back a snapshot taken before a new chat cleared it.
- Existing tests that pin "in the grace with no calendar = same call" (`useMeetingAutoRecord.auto-stop`,
  `.lifecycle`, `meeting-auto-record.decisions`) change to the new behaviour.
