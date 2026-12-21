# "New meeting?" prompt: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When an auto-recorded call starts within 60 s of the previous meeting's last line, and the app and the
calendar cannot tell the two calls apart, file it as a new meeting at once. Show a 30-second "New meeting?" card
whose "Same meeting" button merges it back.

**Architecture:** A pure three-valued `decideSameCall` replaces the boolean core of `isSameCall`.
`useMeetingAutoRecord` runs it on the gap path (no grace running, `start-meeting` only). It reuses a calendar read
taken when the previous recording's mic closed. On `new`/`unknown` it splits through `startNewConversation`, which
now returns an undo snapshot. On `unknown` it parks a merge callback on a new card kind in the meeting-card store.
`useCompletion.mergeIntoConversation` runs the merge as one job on the conversation write queue. A window event
restores A's Odoo targets and Notion pick in `useOdooTarget`.

**Tech Stack:** React 19, TypeScript 5.8, Tauri 2, `@tauri-apps/plugin-sql` (SQLite), Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-21-new-meeting-prompt-design.md` (sections cited as §5.1 and so on).

## Global Constraints

- Card copy is exact: title `New meeting?`, body `Recording this as a new meeting.`, buttons `Same meeting`
  (outline) and `New meeting` (primary).
- Toast copy is exact:
  - `Couldn't merge into the previous meeting` when the merge fails before the switch.
  - `Some of this call's lines stayed in a separate meeting` when the merge fails after it.
- `NEW_MEETING_CARD_MS = 30_000`, exported from `src/lib/meeting-cards.store.ts`.
- Do not change these constants: `CALL_END_GRACE_MS`, `NEW_CONVERSATION_GAP_MS`, `RESTART_QUIET_MS`,
  `SAME_CALL_READ_TIMEOUT_MS`.
- The in-grace path (`onDetected` with `graceRef.current` set) keeps today's results and never shows the card (§3).
- Database writes never use `BEGIN`/`COMMIT` (`meeting-log.action.ts:24-40`).
- Each row move is one idempotent `UPDATE … SET conversation_id = ? WHERE conversation_id = ?`.
- The merge job runs on `queueConversationWrite`. Inside it, never await `autoSaveMeetingTranscript`,
  `flushUnsavedMeetingTranscript` or anything else that enqueues on that queue. That deadlocks every later write
  (`useCompletion.ts:406-412`).
- The card never takes keyboard focus. It reveals a hidden overlay through `reveal_overlay`, as the offer card
  does.
- Imports use `@/`.
  - `useCompletion` takes database functions from the `@/lib` barrel, which
    `src/tests/useCompletion.meeting-assist.test.tsx` mocks with a factory. Every new DB export it uses must be
    added to that factory.
  - Pure helpers are imported by their direct path, not through the barrel.
- Tests are Vitest under `src/tests`. Run one file with `npx vitest run src/tests/<file>`.
- File names are kebab-case, hooks are `useX`, and constants are SCREAMING_SNAKE_CASE (CLAUDE.md).
- Commit messages end with:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01E9aXFcZ39cqt8KMXBB8xgK
  ```

## Review Focus

1. **Double click on "Same meeting".** The merge must run once. The test is in Task 3:
   `chooseSameMeeting` twice calls `onSame` once.
2. **"Same meeting" before B has any line.** B has no conversation id yet. The merge switches to A and calls no
   DB move or delete. The test is in Task 7.
3. **The user starts a new chat by hand while the card is up.** The generation moves on, so "Same meeting" does
   nothing. The test is in Task 7.
4. **Snooze an amber that is waiting behind the card.** The waiting amber is dropped and does not come back when
   the card leaves. The test is in Task 3.
5. **The overlay unmounts while the card is up** (window reload). The card is dismissed and no merge can run
   against a dead tree. The test is in Task 9.

---

## Shared types (defined in Task 6, used by Tasks 7–9)

Add to `src/types/completion.ts`:

```ts
/** A's state, handed back by startNewConversation after its flush (spec §5.4). */
export interface SplitSnapshot {
  conversationId: string | null;
  messages: ChatMessage[];
  persistedIds: Set<string>;
  transcriptStart: number;
  /** The conversation generation right after the split: B's. */
  generation: number;
}
/** A's Odoo targets and Notion pick, taken synchronously before the split's first await. */
export interface TargetsSnapshot {
  targets: SelectedTargets;
  notion: { picked: boolean; source: "auto" | "hand" };
}
export interface MergeUndo extends SplitSnapshot {
  targets: TargetsSnapshot | null;
  recordingId: number;
}
```

`SelectedTargets` comes from `@/types/odoo`. Window event name for the restore: `"conversationTargetsRestored"`,
`detail: TargetsSnapshot`.

---

### Task 1: Three-valued same-call decision

**Files:**
- Modify: `src/lib/functions/meeting-auto-record.ts`
- Test: `src/tests/meeting-auto-record.decisions.test.ts`

**Interfaces:**
- Produces:
  - `export type SameCallVerdict = "same" | "new" | "unknown"`
  - `export function decideSameCall(s: { endedProcess?: string; process?: string; events: CalendarEvent[] | null; endedAt: number; now: number }): SameCallVerdict`
  - `isSameCall` keeps its signature and becomes `decideSameCall(s) !== "new"`.

- [ ] **Step 1: Write the failing tests.** Add `describe("decideSameCall")` with one `it` per row of §5.1. Reuse the
  file's existing event fixtures, or build events with `id`, `startMs`, `endMs`.

```ts
it("different apps are new", () =>
  expect(decideSameCall({ endedProcess: "ms-teams.exe", process: "chrome.exe", events: [ev1], endedAt: t, now: t + 20_000 })).toBe("new"));
it("an unreadable calendar is unknown", () =>
  expect(decideSameCall({ endedProcess: "ms-teams.exe", process: "ms-teams.exe", events: null, endedAt: t, now: t + 20_000 })).toBe("unknown"));
it("no event at either moment is unknown", () =>
  expect(decideSameCall({ events: [], endedAt: t, now: t + 20_000 })).toBe("unknown"));
it("the same event at both moments is same", () =>
  expect(decideSameCall({ events: [evCovering(t, t + 20_000)], endedAt: t, now: t + 20_000 })).toBe("same"));
it("an event at only one moment is new", () =>
  expect(decideSameCall({ events: [evCovering(t + 10_000, t + 60_000)], endedAt: t, now: t + 20_000 })).toBe("new"));
it("different events are new", () =>
  expect(decideSameCall({ events: [evCovering(t - 1, t + 1), evCovering(t + 10_000, t + 60_000)], endedAt: t, now: t + 20_000 })).toBe("new"));
it("an unknown process on either side falls through to the calendar", () =>
  expect(decideSameCall({ process: "chrome.exe", events: null, endedAt: t, now: t + 20_000 })).toBe("unknown"));
```

- [ ] **Step 2: Run the tests and see them fail.** Run `npx vitest run src/tests/meeting-auto-record.decisions.test.ts`.
  Expected: FAIL, `decideSameCall` is not exported.

- [ ] **Step 3: Implement `decideSameCall`.** Use the order of the §5.1 table:
  1. `sameCallId` separating both known processes gives `new`.
  2. `events === null` gives `unknown`.
  3. Compute `slotEventAt` ids at `endedAt` and `now`. Both null gives `unknown`. Equal gives `same`. Anything else
     gives `new`.

  Rewrite `isSameCall` as the wrapper. Keep its doc comment, and add one line saying it treats `unknown` as same.

- [ ] **Step 4: Run the whole file and see it pass.** Run the command from Step 2. Expected: PASS. The existing
  `isSameCall` cases are unchanged.

- [ ] **Step 5: Commit.**
  ```bash
  git add src/lib/functions/meeting-auto-record.ts src/tests/meeting-auto-record.decisions.test.ts
  git commit -m "feat: three-valued same-call decision"
  ```

---

### Task 2: Meeting-line clock helper

**Files:**
- Create: `src/lib/functions/meeting-gap.function.ts`
- Modify: `src/hooks/useCompletion.ts` (capture-edge rollover, about lines 1636-1648)
- Test: `src/tests/meeting-gap.test.ts`, `src/tests/useCompletion.meeting-assist.test.tsx` (inside the existing
  `describe("a meeting capture that opens long after the last line")`)

**Interfaces:**
- Produces:
  - `export function lastMeetingLineAt(history: ChatMessage[]): number | null`. It returns the max `timestamp`
    among entries with `audioSource != null`, or `null` when there are none.
  - `export function meetingGapEndedAt(history: ChatMessage[], now: number): number | null`. It returns
    `lastMeetingLineAt(history)` when that is non-null and `now - t <= NEW_CONVERSATION_GAP_MS`, else `null`.
  - Not re-exported from `src/lib/functions/index.ts`. Import it by its direct path.

- [ ] **Step 1: Write the failing unit tests** in `meeting-gap.test.ts`.
  - An empty history gives `null`.
  - A chat with only typed messages gives `null`.
  - A typed question newer than older meeting lines gives the meeting line's time.
  - A newest-first array gives the max, not the last element.
  - `meetingGapEndedAt(h, t + NEW_CONVERSATION_GAP_MS)` gives `t`.
  - `meetingGapEndedAt(h, t + NEW_CONVERSATION_GAP_MS + 1)` gives `null`.

- [ ] **Step 2: Write the rollover regression test.** In the existing rollover describe, add: "a chat with no
  meeting line still splits on its last message's age".
  1. Seed one typed exchange at time `t`.
  2. Open capture at `t + NEW_CONVERSATION_GAP_MS + 1_000`.
  3. Expect `newConversationStarted` to be dispatched once.

- [ ] **Step 3: Run the tests and see the helper tests fail.** Run
  `npx vitest run src/tests/meeting-gap.test.ts src/tests/useCompletion.meeting-assist.test.tsx`.
  Expected: `meeting-gap.test.ts` FAILs because the module is missing. The rollover test passes already; it pins
  today's behaviour.

- [ ] **Step 4: Implement the helpers. Then change the rollover** to:
  ```ts
  const lastLineAt = lastMeetingLineAt(history) ?? Math.max(...history.map((m) => m.timestamp));
  ```
  Keep the comment explaining the fallback.

- [ ] **Step 5: Run both files and see them pass.** Run the command from Step 3. Expected: PASS.

- [ ] **Step 6: Commit.**
  ```bash
  git add src/lib/functions/meeting-gap.function.ts src/hooks/useCompletion.ts src/tests/meeting-gap.test.ts src/tests/useCompletion.meeting-assist.test.tsx
  git commit -m "refactor: extract the meeting-line clock"
  ```

---

### Task 3: "New meeting?" card in the store

**Files:**
- Modify: `src/lib/meeting-cards.store.ts`
- Test: `src/tests/meeting-cards.store.test.ts`

**Interfaces:**
- Produces:
  - `MeetingCardState` gains `| { kind: "new-meeting"; recordingId: number }`.
  - `export const NEW_MEETING_CARD_MS = 30_000`.
  - `export function showNewMeetingCard(recordingId: number, onSame: () => void, now?: number): void`.
    It sets the card with TTL `NEW_MEETING_CARD_MS` and stores `onSame`. A card already in the slot is replaced.
    A showing amber moves into the waiting slot.
  - `export function chooseSameMeeting(): void`. Only when the card is `new-meeting`:
    1. Take `onSame` and null it.
    2. Clear the card.
    3. Call `onSame` once.
  - `export function chooseNewMeeting(): void`. Only when the card is `new-meeting`: null `onSame` and clear the
    card.
  - `autoRecordingStarted` input gains `fresh?: boolean`. When it is true, delete `lastStops` for the app first,
    so no quiet restart can happen.
  - `autoRecordingStopped` also clears a `new-meeting` card whose `recordingId` is the stopping recording's id.
  - `cardHeight` handles `new-meeting`: 88 for both full and compact. The parts are padding 20, title 20, body 16,
    buttons 24, and gaps 8. The body fits one line at 300 px.

**Rules for the module-level state** (`newMeetingOnSame: (() => void) | null`,
`waitingAmber: { variant: AmberKind; episode: number } | null`):
- `setCard` is the single place the slot changes. When the outgoing card is `new-meeting`, it nulls
  `newMeetingOnSame`, whatever the reason: TTL, replacement, stop or choice.
- When the slot becomes `null` and `waitingAmber` is set, `setCard` shows that amber, unless it is snoozed.
- Both timer expiries, in `armCardTimer` and `holdCard`, go through `setCard(null, null, Date.now())`. They no
  longer write `card = null` directly.
- `showAmber` while the card is `new-meeting` stores the amber in `waitingAmber` and returns.
- `dismissAmber(episode?)` also drops a matching `waitingAmber`. `snoozeAmber` therefore drops it too.
- `resetMeetingCardsForTests` resets both new fields.

- [ ] **Step 1: Write the failing tests** in `meeting-cards.store.test.ts`, in a new
  `describe("new-meeting card")`. Use the file's fake timers and helpers.
  - It shows over B's recording card with kind `new-meeting`. It is gone after `NEW_MEETING_CARD_MS`, and `onSame`
    is never called.
  - Hover hold: with `holdCard(true)` at 10 s, it survives past 30 s. After `holdCard(false)` it leaves when the
    rest of the time runs out.
  - `chooseSameMeeting()` calls `onSame` once and clears the slot. Calling it a second time does not call `onSame`
    again (Review Focus 1).
  - `chooseNewMeeting()` clears the slot, and a later `chooseSameMeeting()` does nothing.
  - `showStopNotice("call-ended")` replaces it, and a later `chooseSameMeeting()` does nothing.
  - `autoRecordingStopped()` for B's recording clears it. A stop for a different recording id does not.
  - An amber raised while it is up waits: the slot stays `new-meeting`. After `chooseNewMeeting()` the slot is
    that amber.
  - An amber dismissed or snoozed while waiting does not come back (Review Focus 4).
  - A second `showNewMeetingCard(id2, onSame2)` replaces it. `chooseSameMeeting()` then calls `onSame2` only.
  - `autoRecordingStarted({ ..., fresh: true })` within `RESTART_QUIET_MS` of an auto stop of the same app shows
    the Recording card with `startedAt === now` (no quiet restart).
  - `cardHeight({ kind: "new-meeting", recordingId: 1 }, true)` and the same with `false` both give 88.

- [ ] **Step 2: Run the tests and see them fail.** Run `npx vitest run src/tests/meeting-cards.store.test.ts`.
  Expected: FAIL, the new exports are missing.

- [ ] **Step 3: Implement the rules above** in `meeting-cards.store.ts`.

- [ ] **Step 4: Run the tests and see them pass.** Run the command from Step 2. Expected: PASS, including every
  existing case.

- [ ] **Step 5: Commit.**
  ```bash
  git add src/lib/meeting-cards.store.ts src/tests/meeting-cards.store.test.ts
  git commit -m "feat: new-meeting card kind in the card store"
  ```

---

### Task 4: Card UI and reveal

**Files:**
- Modify: `src/pages/app/components/MeetingCard.tsx`, `src/hooks/useMeetingCardHost.ts`
- Test: `src/tests/meeting-card.test.tsx`

**Interfaces:**
- Consumes (Task 3): `chooseSameMeeting`, `chooseNewMeeting`, `holdCard`, `cardHeight`, the `new-meeting` kind.
- Produces:
  - `NewMeetingCard` in `MeetingCard.tsx`, rendered by the `MeetingCard` switch with key
    `new-meeting:${card.recordingId}`.
  - `revealKey` in `useMeetingCardHost` gives `new-meeting:${card.recordingId}` for this kind.

- [ ] **Step 1: Write the failing tests** in `meeting-card.test.tsx`.
  - `describe("MeetingCard: new meeting")`:
    - It renders `data-kind="new-meeting"`, `role="dialog"`, `aria-label="New meeting?"` and the exact body copy.
    - Clicking `Same meeting` calls the store's `onSame`. Show it with a `vi.fn()` through `showNewMeetingCard`.
    - Clicking `New meeting` clears the card without calling it.
    - Hovering calls `holdCard(true)`. Assert through the store: the card survives past `NEW_MEETING_CARD_MS`
      while hovered.
  - In `describe("useMeetingCardHost")`:
    - `showNewMeetingCard` invokes `reveal_overlay`.
    - `document.activeElement` is the same element before and after. Focus an `<input>` first.

- [ ] **Step 2: Run the tests and see them fail.** Run `npx vitest run src/tests/meeting-card.test.tsx`.
  Expected: FAIL.

- [ ] **Step 3: Implement `NewMeetingCard`.**
  - Use the OfferCard's shell, z-index (`z-[60]`) and button classes (`h-6 px-2.5 text-xs`).
  - Wire hover hold exactly as `RecordingCard` does: the `setHeld` and `pausedRef` pattern, and release on unmount.
  - The body is one line (`truncate`). There is no `autoFocus`.
  - Add the kind to `revealKey`.

- [ ] **Step 4: Run the tests and see them pass.** Run the command from Step 2. Expected: PASS.

- [ ] **Step 5: Commit.**
  ```bash
  git add src/pages/app/components/MeetingCard.tsx src/hooks/useMeetingCardHost.ts src/tests/meeting-card.test.tsx
  git commit -m "feat: New meeting? card UI"
  ```

---

### Task 5: DB helper that moves rows between conversations

**Files:**
- Modify: `src/lib/database/chat-history.action.ts`
- Test: `src/tests/chat-history.move-rows.test.ts` (new; mock `@/lib/database/config` as
  `chat-history.append-silent.test.ts` does)

**Interfaces:**
- Produces, both re-exported through `@/lib`:
  - `export async function moveConversationRows(fromId: string, toId: string): Promise<void>`. In this order:
    1. `UPDATE messages SET conversation_id = ? WHERE conversation_id = ?`.
    2. The same statement for `api_usage`, `meeting_log_queue` and `notion_sends`.
    3. `DELETE FROM calendar_snapshots WHERE conversation_id = ?` and
       `DELETE FROM meeting_summaries WHERE conversation_id = ?`, both with `fromId`.

    It throws on the first failing statement. There is no `BEGIN`/`COMMIT`.
  - `export async function countConversationRows(id: string): Promise<number>`. It returns the sum of
    `SELECT COUNT(*)` over `messages`, `api_usage`, `meeting_log_queue` and `notion_sends` for `id`.
- `odoo_selected_targets` is not touched: its writers store `null` there, and Task 8's restore handles it.

- [ ] **Step 1: Write the failing tests.**
  - The executed SQL list matches the order above, each with `[toId, fromId]` (the deletes with `[fromId]`), and
    none contains `BEGIN`.
  - A second identical call issues the same statements: they are idempotent by construction.
  - A failing `messages` update rejects, and no later statement runs.
  - `countConversationRows` sums four `select` results.

- [ ] **Step 2: Run the tests and see them fail.** Run `npx vitest run src/tests/chat-history.move-rows.test.ts`.
  Expected: FAIL.

- [ ] **Step 3: Implement the two helpers.**

- [ ] **Step 4: Run the tests and see them pass.** Run the command from Step 2. Expected: PASS.

- [ ] **Step 5: Commit.**
  ```bash
  git add src/lib/database/chat-history.action.ts src/tests/chat-history.move-rows.test.ts
  git commit -m "feat: move a conversation's rows to another"
  ```

---

### Task 6: useCompletion split snapshot, gap check and stale-save guard

**Files:**
- Modify: `src/types/completion.ts` (Shared types above), `src/hooks/useCompletion.ts`
- Test: `src/tests/useCompletion.meeting-assist.test.tsx` (new `describe("split and stale saves")`)

**Interfaces:**
- Consumes (Task 2): `meetingGapEndedAt`.
- Produces, on `useCompletion`'s return:
  - `startNewConversation: () => Promise<SplitSnapshot>`. After the flush and `summarizeCurrentConversation()`, and
    before the resets, it captures A's id, `conversationHistoryRef.current`, a copy of `persistedMessageIdsRef`,
    and `conversationTranscriptStartRef.current`. It bumps the generation and returns these with the new
    generation. Existing callers that ignore the value are unchanged.
  - `getMeetingGap: () => { endedAt: number } | null`. A stable `useCallback`. It is
    `meetingGapEndedAt(conversationHistoryRef.current, Date.now())`, wrapped as `{ endedAt }`.
- Internal:
  - `conversationGenRef = useRef(0)`. It is bumped by `startNewConversation`, by `loadConversation` (beside its id
    write) and by Task 7's merge.
  - `mergedIntoRef = useRef(new Map<string, string>())`, which maps B to A. Task 7 writes it.

**Stale-save guard.** The AI-answer save (`saveCurrentConversation`, about line 1826) and the quick-action save
(about line 1392) share one helper:

`saveExchange(conversation: ChatConversation, pair: [ChatMessage, ChatMessage]): Promise<"saved" | "redirected">`

It runs inside `queueConversationWrite`:
- With no `mergedIntoRef` entry for `conversation.id`, it calls `saveConversation(conversation)` and returns
  `"saved"`.
- With an entry, it calls `appendMessagesToConversation(target, title, Date.now(), pair)` and returns
  `"redirected"`. The `title` is A's: `conversationMetaCacheRef` when its id is the target, else
  `getConversationById(target)?.title`.

After the await, each caller checks `mergedIntoRef.current.has(conversationId)`. This covers a save that ran under
B just before the merge switched.
- **True:** push the pair into `conversationHistoryRef.current`, only for ids not already there and only when the
  current id is the target. Add the pair's ids to `persistedMessageIdsRef`. Set `state.conversationHistory` from the
  live ref. Skip the captured-list writes: `conversationHistoryRef = newMessages`, `persistedMessageIdsRef = new Set(...)`,
  the watermark, `setActiveConversationId`, `currentConversationId` and `requestAITitle`.
- **False:** today's code runs unchanged.

- [ ] **Step 1: Write the failing tests.**
  - `startNewConversation` resolves to A's id, messages, persisted ids, transcript start and a generation one
    higher than before.
  - A transcript line added while the flush's `appendMessagesToConversation` is deferred is in the returned
    `messages`.
  - With one meeting line 30 s ago, `getMeetingGap()` gives `{ endedAt }`. At 61 s it gives `null`. In a chat with
    only typed messages it gives `null`.
  - The stale guard needs Task 7's merge to set `mergedIntoRef`, so its behaviour tests live in Task 7. Here, pin
    the unchanged path: a normal AI answer still full-saves and sets the active id.

- [ ] **Step 2: Run the tests and see them fail.** Run `npx vitest run src/tests/useCompletion.meeting-assist.test.tsx`.
  Expected: the new cases FAIL.

- [ ] **Step 3: Implement the changes above.** In the test file, add `moveConversationRows` and
  `countConversationRows` to the `vi.mock("@/lib")` factory now, for Task 7.

- [ ] **Step 4: Run the tests and see them pass.** Run the command from Step 2. Expected: PASS.

- [ ] **Step 5: Commit.**
  ```bash
  git add src/types/completion.ts src/hooks/useCompletion.ts src/tests/useCompletion.meeting-assist.test.tsx
  git commit -m "feat: split snapshot and gap check in useCompletion"
  ```

---

### Task 7: The merge ("Same meeting")

**Files:**
- Modify: `src/hooks/useCompletion.ts`
- Test: `src/tests/useCompletion.meeting-assist.test.tsx` (new `describe("Same meeting")`)

**Interfaces:**
- Consumes:
  - Task 3: `getActiveAutoRecording`.
  - Task 5: `moveConversationRows`, `countConversationRows`.
  - Task 6: `conversationGenRef`, `mergedIntoRef`, `MergeUndo`.
  - Existing: `appendMessagesToConversation`, `getConversationById`, `deleteConversation`.
- Produces, on `useCompletion`'s return: `mergeIntoConversation: (undo: MergeUndo) => Promise<void>`, a stable
  `useCallback`. It enqueues one job with `queueConversationWrite` and never rejects; it reports through toasts.

**The job**, each step as in §5.4:

1. **Check.** Each of these, false, gives a silent return:
   - `conversationGenRef.current === undo.generation`;
   - `getActiveAutoRecording()?.id === undo.recordingId`;
   - `undo.conversationId` is set.

   Then `const a = await getConversationById(undo.conversationId)`. If it throws, show toast 1 and return. If it
   gives `null`, return silently. Re-check the generation after the await.
2. **Switch, all synchronous.** Let `bId = currentConversationIdRef.current`, which can be `null`.
   - Dispatch `conversationLoaded`.
   - Set `currentConversationIdRef` and `state.currentConversationId` to A.
   - Set history to `[...undo.messages, ...live]`, where `live` excludes ids already in `undo.messages`. Write it to
     the ref and to `state.conversationHistory`.
   - Set `persistedMessageIdsRef` to the union of `undo.persistedIds` and the live persisted ids.
   - Set `conversationMetaCacheRef` to `{ id: A, title: a.title, createdAt: a.createdAt }`.
   - Leave `lastAutoSavedTranscriptCountRef` alone.
   - Bump `conversationGenRef`.
   - Set `conversationTranscriptStartRef` and `setConversationTranscriptStart` to `undo.transcriptStart`.
   - Call `setActiveConversationId(A)` and `syncMeetingKey()`.
   - If `bId` is set, call `mergedIntoRef.current.set(bId, A)`.
   - Do not touch `input`.
3. **Restore.** If `undo.targets` is set, dispatch `conversationTargetsRestored` with `detail: undo.targets`
   (Task 8 listens).
4. **Append.** Let `unsaved` be the live history entries not in `persistedMessageIdsRef`. Capture
   `meetingTranscriptLengthRef.current`. Call `appendMessagesToConversation(A, a.title, Date.now(), unsaved)`.
   - On success, add the ids to the persisted set and set the watermark to the captured length.
   - On a throw, mark the merge partial.
5. **Move.** If `bId` is set and step 4 did not fail, call `moveConversationRows(bId, A)`. A throw marks the merge
   partial.
6. **Delete.** If `bId` is set, nothing is partial, and `await countConversationRows(bId) === 0`, call
   `deleteConversation(bId)`.
7. **Report.** If the merge is partial, show toast 2.

- [ ] **Step 1: Write the failing tests.** Use deferred promises for `appendMessagesToConversation`,
  `saveConversation` and `moveConversationRows` so that writes land mid-merge.
  - Steps run in order: `getConversationById(A)`, then the `conversationLoaded` dispatch, the
    `conversationTargetsRestored` dispatch, the append to A, `moveConversationRows(B, A)`, `countConversationRows(B)`
    and `deleteConversation(B)`.
  - After the merge, a transcript autosave appends to A (`appendMessagesToConversation` first argument A). No
    `saveConversation` is called with B's messages alone.
  - An AI answer and a quick action whose writes are queued during the merge append their pair to A. B is not
    re-created (no `saveConversation` with id B after the merge), and `currentConversationId` stays A.
  - A transcript line added during the merge is in the history and is saved by the next autosave.
  - An AI answer in flight for B, saved under B before the merge switched: afterwards the history holds A's and B's
    lines plus the pair, and `setActiveConversationId` was last called with A.
  - A late line saved by the split's flush is in `undo.messages` and survives a later full rewrite.
  - It still merges after B's first autosave gave B an id. `moveConversationRows` is called with B.
  - If the step 4 append rejects, the watermark is unchanged, and the recording-stop flush then appends B's lines
    to A.
  - After the merge, `conversationTranscriptStart` equals `undo.transcriptStart`, and `input` is untouched.
  - Stale snapshots do nothing, with no DB calls and no toast:
    - the generation has moved: `startNewConversation` was called by hand (Review Focus 3);
    - B is not the active auto-recording;
    - `getConversationById(A)` gives `null`.
  - If `getConversationById` throws, the state is unchanged and toast 1 shows.
  - If `moveConversationRows` throws, the state is on A, `deleteConversation` is not called, and toast 2 shows.
  - B with no id (no line yet): the state switches to A, and `moveConversationRows`, `countConversationRows` and
    `deleteConversation` are not called (Review Focus 2).

- [ ] **Step 2: Run the tests and see them fail.** Run `npx vitest run src/tests/useCompletion.meeting-assist.test.tsx`.
  Expected: the new cases FAIL.

- [ ] **Step 3: Implement `mergeIntoConversation`** as specified above.

- [ ] **Step 4: Run the tests and see them pass.** Run the command from Step 2. Expected: PASS, with no other case
  changed.

- [ ] **Step 5: Commit.**
  ```bash
  git add src/hooks/useCompletion.ts src/tests/useCompletion.meeting-assist.test.tsx
  git commit -m "feat: merge a split call back into the previous meeting"
  ```

---

### Task 8: Restore targets and Notion pick; wire the overlay

**Files:**
- Modify:
  - `src/hooks/useNotionPick.ts`
  - `src/hooks/useOdooTarget.ts`
  - `src/hooks/useCalendarAutoSelect.ts`
  - `src/pages/app/components/completion/index.tsx`
- Test:
  - `src/tests/useOdooTarget.test.tsx`
  - `src/tests/notion-pick.test.tsx`
  - `src/tests/useCalendarAutoSelect.test.tsx`

**Interfaces:**
- Consumes (Task 6): `TargetsSnapshot`, and the `conversationTargetsRestored` event.
- Produces:
  - `useNotionPick` returns `restore: (picked: boolean, source: NotionPickSource) => void`. It bumps
    `handTouchesRef`, so a late `autoTick` from B is superseded, then calls `set(picked, source)`.
  - `useOdooTarget` gains the option `onTargetsRestored?: (notion: TargetsSnapshot["notion"]) => void` and a
    listener for `conversationTargetsRestored`:
    1. Bump `selectionToken`.
    2. `setTarget(last ? fromSelectedTarget(last) : null)`.
    3. `applyTargets(detail.targets)` and `bumpEpoch()`.
    4. `onTargetsRestored?.(detail.notion)`.
    5. Set `clearingRef.current` to a new promise. It awaits the previous `clearingRef.current`, then
       `resolveInstance()` and `clearTargets(instance)`, then `addSelectedTarget(instance, t, null, Date.now())`
       for each target. It returns early after each await when the token moved on. Errors are reported like
       `handleNewChat`'s, with `isNotConfigured` ignored.
  - `useCalendarAutoSelect` also bumps its generation on `conversationTargetsRestored`.
  - `completion/index.tsx`:
    - Before `useMeetingAutoRecord`, a `targetsSnapshotRef = useRef<(() => TargetsSnapshot) | null>(null)`.
    - After `useOdooTarget`, a no-deps `useLayoutEffect` sets `targetsSnapshotRef.current` to:
      ```ts
      () => ({
        targets: [...odoo.targetsRef.current],
        notion: { picked: notionPick.pickedRef.current, source: notionPick.sourceRef.current },
      })
      ```
    - It passes `onTargetsRestored: (n) => notionPick.restore(n.picked, n.source)`.
    - It passes these to `useMeetingAutoRecord` (Task 9):
      - `getMeetingGap: completion.getMeetingGap`;
      - `getTargetsSnapshot`, a stable `useCallback` that returns `targetsSnapshotRef.current?.() ?? null`;
      - `mergeIntoConversation: completion.mergeIntoConversation`.

- [ ] **Step 1: Write the failing tests.**
  - `useOdooTarget.test.tsx`, `describe("conversationTargetsRestored")`:
    - The restore puts back a snapshot taken before `newConversationStarted` cleared it.
    - It survives the split's pending clear: hold `clearTargets` deferred, dispatch the restore, then resolve it.
      `targets` is A's.
    - A contact B added before the restore is gone after it.
    - `clearTargets`, then `addSelectedTarget` for each of A's targets, are called in that order.
    - A `meetingOver` before the snapshot was taken does not matter: the snapshot taken first is restored.
    - `onTargetsRestored` gets the Notion part.
  - `notion-pick.test.tsx`:
    - `restore(true, "auto")` sets `pickedRef` and `sourceRef`.
    - An `autoTick(touchesBefore)` captured before the restore is a no-op after it.
  - `useCalendarAutoSelect.test.tsx`: an auto-select whose read resolves after `conversationTargetsRestored` adds
    no target. This includes the retry once contacts load.

- [ ] **Step 2: Run the tests and see them fail.** Run
  `npx vitest run src/tests/useOdooTarget.test.tsx src/tests/notion-pick.test.tsx src/tests/useCalendarAutoSelect.test.tsx`.
  Expected: the new cases FAIL.

- [ ] **Step 3: Implement the changes above**, including the `completion/index.tsx` wiring. Task 9 adds the
  options, so its type check passes only after Task 9. Commit the wiring in Task 9 if the type check gates this
  commit.

- [ ] **Step 4: Run the tests and see them pass.** Run the command from Step 2. Expected: PASS.

- [ ] **Step 5: Commit.**
  ```bash
  git add src/hooks/useNotionPick.ts src/hooks/useOdooTarget.ts src/hooks/useCalendarAutoSelect.ts src/tests/useOdooTarget.test.tsx src/tests/notion-pick.test.tsx src/tests/useCalendarAutoSelect.test.tsx
  git commit -m "feat: restore a conversation's Odoo targets and Notion pick"
  ```

---

### Task 9: Gap-path split in useMeetingAutoRecord

**Files:**
- Modify: `src/hooks/useMeetingAutoRecord.ts`, `src/pages/app/components/completion/index.tsx` (the options from
  Task 8)
- Test:
  - `src/tests/useMeetingAutoRecord.auto-stop.test.tsx`: the harness gains the options; the new
    `describe("gap after a call")` goes here.
  - `src/tests/useMeetingAutoRecord.lifecycle.test.tsx`: the harness gains the options.

**Interfaces:**
- Consumes:
  - Task 1: `decideSameCall`.
  - Task 3: `showNewMeetingCard`, and the `fresh` flag on `autoRecordingStarted`.
  - Task 6: `SplitSnapshot`.
  - Tasks 7–8: the options below.
- Produces, in `MeetingAutoRecordOptions`:
  - `startNewConversation: () => Promise<SplitSnapshot | void>`, widened; `vi.fn(async () => {})` still fits.
  - `getMeetingGap?: () => { endedAt: number } | null`. Absent means "not appended".
  - `getTargetsSnapshot?: () => TargetsSnapshot | null`.
  - `mergeIntoConversation?: (undo: MergeUndo) => Promise<void>`.

  All are mirrored into refs in the existing layout effect.

**Behaviour:**
- **Recording the ended call.** Add `startedProcessRef`, set to `process` in the `start-meeting` branch. Add
  `endedCallRef: { process?: string; gated: boolean; events: CalendarEvent[] | null | "pending" } | null`.
  - **On the close edge, `prev && !enableVAD`,** in the existing enableVAD layout effect, before `cancelGrace()`,
    and only when `isOwner`:
    1. Set `endedCallRef` to `{ process: startedProcessRef.current, gated: isGatedProcess(that), events: "pending" }`.
    2. Clear `startedProcessRef`.
    3. Fire `readCalendarEvents(process)`. When it settles, write `events` only if `endedCallRef` still holds the
       same object.
  - **Clearing.** On the window events `newConversationStarted` and `conversationLoaded`, `endedCallRef` becomes
    `null`. Register these in a mount effect gated on `isOwner`.
- **The gap check.** `onDetected`'s no-grace path, and only that path, calls
  `handleDetected(process, { gapCheck: true })`. Every other call keeps `handleDetected(process)`.
- **Inside the `start-meeting` branch**, after the existing `mountedRef` check, when `gapCheck` is set and
  `getMeetingGap` gives a gap:
  1. Let `ended = endedCallRef.current`.
  2. Compute `verdict = decideSameCall({ endedProcess: ended?.process, process, events, endedAt: gap.endedAt, now: Date.now() })`,
     where `events` is `ended.events` when it is not `"pending"` and `ended.gated === isGatedProcess(process)`,
     else `null`. Log `gap detect ${process} verdict=${verdict}` with `detectionLog`.
  3. On `"same"`, continue as today.
  4. Otherwise:
     1. Take `targets = getTargetsSnapshot?.() ?? null` synchronously.
     2. `await startNewConversation()`.
        - On a rejection: `console.error("New-call conversation reset failed:", e)`, dispatch `meetingOver`
          (this clears A's targets and Notion pick), and do not make a card.
     3. `if (!mountedRef.current) return`.
     4. Re-run `decideOnDetected` with fresh `enabledRef && listenersOkRef`, `systemAudioRef.current.capturing`,
        `meetingAssistModeRef.current`, `enableVADRef.current` (read here, after the last await) and
        `vadConfig.enabled`. Reuse the earlier `globalCaptureHeld`. If the result is not `"start-meeting"`, return.
        No mic is claimed, there is no card, and the snapshot is dropped.
- **Starting.**
  - Call `autoRecordingStarted` with `fresh: true` when the split resolved, so B's clock starts fresh. Use its
    returned id.
  - Then `setEnableVAD(true)`.
  - Then, only when `verdict === "unknown"`, the split resolved to a snapshot object and `mergeIntoConversation` is
    given:
    ```ts
    showNewMeetingCard(id, () => void mergeIntoConversationRef.current?.({ ...split, targets, recordingId: id }))
    ```
- **Unmount** is unchanged. Its `autoRecordingStopped()` clears the card (Task 3).

- [ ] **Step 1: Extend both harnesses.**
  - `MountOptions` gains:
    - `gapEndedAt?: number | null`, which `getMeetingGap` returns as `{ endedAt }`;
    - `split?: () => Promise<SplitSnapshot | void>`, the `startNewConversation` implementation;
    - `targets?: TargetsSnapshot | null`.
  - `mergeIntoConversation` is a `vi.fn(async () => {})` exposed on the handle.
  - Leave `getMeetingGap` undefined when `gapEndedAt` is not given, so every existing case runs unchanged.

- [ ] **Step 2: Write the failing tests** in `describe("gap after a call")`. B's detection always comes in with no
  grace running: A's mic was closed first, by the pill Stop or a hand close.
  - With a pending calendar read, the verdict is `unknown`: it splits once before the mic opens, and the card's
    `recordingId` is B's id.
  - A finished read with the same event at both moments is `same`: no split and no card. Different events give
    `new`: a split and no card.
  - A Teams-ended A and a Chrome-started B are `new` by process: a split and no card.
  - A hand-recorded A (no auto start) rests on the calendar. Its `endedProcess` is `undefined`, and the read uses
    Outlook.
  - `endedProcess` is A's process even though B's `meeting-detected` set `lastProcessRef` to B's.
  - A read for the other source (Outlook-ended A, gated B) gives `unknown`.
  - B's mic opens without waiting for a read that never resolves.
  - With no gap (option absent, or `gapEndedAt: null`), nothing splits.
  - With a grace running, today's in-grace results hold and `showNewMeetingCard` is never called. Spy on it through
    `getMeetingCard`.
  - A `decideOnDetected` that is not `start-meeting` (auto-record off, or mic already open) gives no split and no
    card.
  - With `startNewConversation` deferred: if the user opens the mic, auto-record goes off, or the hook unmounts
    before it resolves, no mic is claimed, no card shows, and `mergeIntoConversation` can never be called.
  - When `startNewConversation` rejects: B's mic opens, `meetingOver` is dispatched, and no card shows.
  - The pill Stop right after hanging up, then an auto-recorded B in the gap, still splits.
  - B's clock starts fresh: `getActiveAutoRecording().startedAt === now` within `RESTART_QUIET_MS` of A's auto stop.
  - `chooseSameMeeting()` calls `mergeIntoConversation` with A's snapshot, the targets and B's recording id.
  - Unmounting with the card up clears it. `chooseSameMeeting()` afterwards calls nothing (Review Focus 5).

- [ ] **Step 3: Run the tests and see them fail.** Run
  `npx vitest run src/tests/useMeetingAutoRecord.auto-stop.test.tsx src/tests/useMeetingAutoRecord.lifecycle.test.tsx`.
  Expected: the new cases FAIL and the existing ones pass.

- [ ] **Step 4: Implement the behaviour above**, and finish the `completion/index.tsx` wiring from Task 8.

- [ ] **Step 5: Run the tests and see them pass.** Run the command from Step 3, then `npm run check:types` if that
  script exists, else `npx tsc --noEmit`. Expected: PASS, with no type errors.

- [ ] **Step 6: Commit.**
  ```bash
  git add src/hooks/useMeetingAutoRecord.ts src/pages/app/components/completion/index.tsx src/tests/useMeetingAutoRecord.auto-stop.test.tsx src/tests/useMeetingAutoRecord.lifecycle.test.tsx
  git commit -m "feat: ask New meeting? when a call starts in the conversation gap"
  ```

---

## Self-review notes

- **Spec coverage:**

  | Spec part | Task |
  |---|---|
  | §5.1 | Task 1 |
  | §5.2 helper and rollover | Task 2 |
  | §5.2 where it runs, calendar read, re-decide, reject, clock | Task 9 |
  | §5.3 | Tasks 3 and 4 |
  | §5.4 snapshot | Tasks 6 and 9 |
  | §5.4 stale saves | Task 6, tested in Task 7 |
  | §5.4 steps 1–7 and failure toasts | Task 7 |
  | §5.4 restore | Task 8 |
  | §5.4 table inventory | Task 5 |
  | §8 | The tests of each task |

- **Type names used across tasks:**
  - `SplitSnapshot`, `TargetsSnapshot`, `MergeUndo`, `decideSameCall`, `meetingGapEndedAt`;
  - `showNewMeetingCard`, `chooseSameMeeting`, `chooseNewMeeting`;
  - `moveConversationRows`, `countConversationRows`, `mergeIntoConversation`, `getMeetingGap`,
    `getTargetsSnapshot`, `onTargetsRestored`;
  - the `"conversationTargetsRestored"` event.
