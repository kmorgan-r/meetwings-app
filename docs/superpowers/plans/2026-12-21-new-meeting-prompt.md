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
- When the slot becomes `null` and `waitingAmber` is set, `setCard` shows that amber, unless it is snoozed, and
  nulls `waitingAmber` in the same step. A shown amber has no TTL and can be replaced later; it must not come back
  a second time.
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
  - An amber that surfaced from the waiting slot, then was replaced by a Recording card, does not come back when
    that card's TTL ends.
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

**Tables, checked against `src-tauri/src/db/migrations/*.sql`.** A mocked DB passes any table name, so these names
come from the migrations:

| Table | `conversation_id` column | Source | Action |
|---|---|---|---|
| `messages` | NOT NULL, FK cascade; `id` is the global PRIMARY KEY | `chat-history.sql:12` | move |
| `api_usage` | NOT NULL | `api-usage-v3.sql:7` | move |
| `meeting_log_queue` | nullable | `meeting-log-queue.sql:25` | move |
| `notion_sends` | nullable | `notion-sends.sql:16` | move |
| `calendar_snapshots` | PRIMARY KEY | `calendar-snapshots.sql:2` | delete B's |
| `meeting_summaries` | UNIQUE | `meeting-context.sql:8` | delete B's |
| `odoo_selected_targets` | nullable, always written `null` | `odoo-multi-target.sql:16` | not touched |

- The knowledge tables (`entity_mentions` and the others) key on the summary, not the conversation. Deleting B's
  summary cascades to them.
- Within 30 s, B can realistically have rows only in `messages`, `api_usage` and `calendar_snapshots`. The others
  are moved anyway, because the statements are idempotent and cheap.
- Before Step 1, re-run `grep -n conversation_id src-tauri/src/db/migrations/*.sql`. Stop and update this table if
  a new migration added a table.

**A full rewrite must survive a row that is still under another conversation.** `updateConversation` deletes the
conversation's own messages, then re-inserts every history message with a plain `INSERT`
(`chat-history.action.ts:430-468`). After a merge whose row move failed, A's history holds ids still stored under B.
`messages.id` is the primary key, so every later full save of A would fail. Change only that forward insert
(`chat-history.action.ts:458`) to `INSERT OR REPLACE`. A conflicting row then moves to the conversation being saved.
Leave the rollback re-insert (`:479`) and `createConversation` (`:176`) as they are, and keep the comment beside
the change.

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
  - `updateConversation`'s message insert is `INSERT OR REPLACE INTO messages …`. Its rollback re-insert is still a
    plain `INSERT`.

- [ ] **Step 2: Run the tests and see them fail.** Run `npx vitest run src/tests/chat-history.move-rows.test.ts`.
  Expected: FAIL.

- [ ] **Step 3: Implement the two helpers and the `INSERT OR REPLACE` change.**

- [ ] **Step 4: Run the tests and see them pass.** Run the command from Step 2, then
  `npx vitest run src/tests/chat-history.create-rollback.test.ts src/tests/chat-history.list-conversations.test.ts`.
  Those two match on the messages `INSERT` text. Expected: PASS. If one of them pins the update path's SQL string,
  update that assertion and say so in the commit.

- [ ] **Step 5: Commit.**
  ```bash
  git add src/lib/database/chat-history.action.ts src/tests/chat-history.move-rows.test.ts
  git commit -m "feat: move a conversation's rows to another"
  ```

---

### Task 6: useCompletion split snapshot, gap check and stale-save guard

**Files:**
- Modify:
  - `src/types/completion.ts` (Shared types above)
  - `src/hooks/useCompletion.ts`
  - `src/hooks/useMeetingAutoRecord.ts`: widen only the `startNewConversation` option type here, so this commit
    type-checks.
  - `src/lib/database/chat-history.action.ts`: export the existing `conversationExists` (`:381`).
- Test: `src/tests/useCompletion.meeting-assist.test.tsx` (new `describe("split and stale saves")`)

**Interfaces:**
- Consumes:
  - Task 2: `meetingGapEndedAt`.
  - Existing: `conversationExists` (exported here; it throws on a failed read), `createConversation`,
    `appendMessagesToConversation`.
- Produces, on `useCompletion`'s return:
  - `startNewConversation: (opts?: { requireSaved?: boolean }) => Promise<SplitSnapshot>`.
    - It flushes first, as today.
    - **With `requireSaved`:** before the flush, let
      `needed = hasUnsavedMeetingTranscript() ? meetingTranscriptLengthRef.current : null`. After the flush, if
      `needed !== null && lastAutoSavedTranscriptCountRef.current < needed`, it throws
      `new Error("Meeting transcript flush failed")` before the summarize and every reset, so A stays current. The
      autosave catches its own DB errors and resolves (`useCompletion.ts:537-548`), so this check is the only way a
      failed flush can reach the caller.
    - The check compares against the length taken before the flush. Re-running `hasUnsavedMeetingTranscript()`
      after it would also count a line that lands during a flush that worked (`:445`, `:516`), and fail the split.
    - Without `requireSaved` it behaves as today. A button's `onClick` that passes an event as `opts` reads
      `requireSaved` as `undefined`.
    - After the summarize, and before the resets, it captures A's id, `conversationHistoryRef.current`, a copy of
      `persistedMessageIdsRef` and `conversationTranscriptStartRef.current`. It bumps the generation and returns
      these with the new generation. Existing callers that ignore the value are unchanged.
  - `getMeetingGap: () => { endedAt: number } | null`. A stable `useCallback`. It is
    `meetingGapEndedAt(conversationHistoryRef.current, Date.now())`, wrapped as `{ endedAt }`.
  - In `src/hooks/useMeetingAutoRecord.ts`, `MeetingAutoRecordOptions.startNewConversation` becomes
    `(opts?: { requireSaved?: boolean }) => Promise<SplitSnapshot | void>`. Run `npx tsc --noEmit` in Step 4.
- Internal:
  - `conversationGenRef = useRef(0)`. It is bumped by:
    - `startNewConversation`;
    - `loadConversation`, beside its id write;
    - `clearMeetingTranscript`, beside its id reset (`useCompletion.ts:888`);
    - Task 7's merge.
  - `mergedIntoRef = useRef(new Map<string, string>())`, which maps B to A. Task 7 writes it.

**Stale-save guard.** The AI-answer save (`saveCurrentConversation`, about line 1826) and the quick-action save
(about line 1392) share one helper. Each caller passes its turn's own id, `turnId`. For the AI answer that is the
id `ensureConversationId` gave at request start (`useCompletion.ts:1031`). The guard handles two cases:
- The turn's conversation was **merged away** (B into A).
- The turn's conversation was **left**: split away (A, while B records), cleared, or switched with
  `loadConversation`. An A answer still streaming after hang-up hits this. Today it reads the live history, which
  is B's by then, and full-rewrites A with it (`:1791`, `:1826`). That deletes A's lines and switches the app back
  to A.

Each caller also captures `gen = conversationGenRef.current` in the same synchronous block as its history snapshot
(`currentHistory` at `:1791`, and at `:1361` for the quick action).

`saveExchange(conversation: ChatConversation, pair: [ChatMessage, ChatMessage], gen: number): Promise<"saved" | "redirected" | "detached">`

It runs inside `queueConversationWrite` and decides there, from the live refs:
1. Let `target = mergedIntoRef.current.get(conversation.id)`.
   - If `target` is set, call `appendMessagesToConversation(target, title, Date.now(), pair)` and return
     `"redirected"`. The title is A's: `conversationMetaCacheRef` when its id is the target, else
     `(await getConversationById(target))?.title`.
2. Else, if `currentConversationIdRef.current !== conversation.id` or `conversationGenRef.current !== gen`, the
   conversation was left, or left and come back to (split, then merged back). The captured history may be another
   conversation's. Save only the pair under `conversation.id` and return `"detached"`.
   - Route on `await conversationExists(conversation.id)`, not on `getConversationById`, which returns `null` for a
     failed read (`chat-history.action.ts:368-370`).
     - `true`: call `appendMessagesToConversation(conversation.id, conversation.title, Date.now(), pair)`.
     - `false`: call `createConversation({ ...conversation, messages: pair })`.
   - Never pass a list holding only the pair to `saveConversation`. For an existing conversation it deletes every
     row first (`chat-history.action.ts:430`).
   - A throw from `conversationExists` or either write reaches the caller's existing error path.
3. Else, call `saveConversation(conversation)` and return `"saved"`.

In each append branch, a missing title falls back to `conversation.title`, which the caller already computed.

**Inside the job**, right after a `"redirected"` or `"detached"` write succeeds:
- Let `dest` be the conversation written to: `target`, or `conversation.id`.
- If `currentConversationIdRef.current === dest`, push the pair into `conversationHistoryRef.current` (only ids not
  already there). Add the pair's ids to `persistedMessageIdsRef`.
- This runs in the job, not after the caller's await, so a merge job queued next sees the pair. It covers a pair
  redirected into the live A. It also covers an A answer queued behind the merge that brought A back.

After the await, each caller acts on the returned value:
- **`"saved"`:**
  - If `conversationGenRef.current === gen`, today's code runs unchanged.
  - If the generation moved while the full save was in flight, treat it as `"detached"`. A split with nothing
    unsaved does not wait for the queue (`useCompletion.ts:612`), so it can reset mid-save.
- **`"redirected"`** and **`"detached"`:**
  - Set `state.conversationHistory` from the live ref.
  - Skip the captured-list writes: `conversationHistoryRef = newMessages`, `persistedMessageIdsRef = new Set(...)`,
    the watermark, `setActiveConversationId`, `currentConversationId` and `requestAITitle`.
  - In the AI path, still clear `input` and attachments, as today's post-save `setState` does (`:1172`).

- [ ] **Step 1: Write the failing tests.**
  - `startNewConversation` resolves to A's id, messages, persisted ids, transcript start and a generation one
    higher than before.
  - A transcript line added while the flush's `appendMessagesToConversation` is deferred is in the returned
    `messages`.
  - `startNewConversation({ requireSaved: true })` with a rejecting `appendMessagesToConversation` rejects. The
    current id, history and transcript start are unchanged, and `newConversationStarted` is not dispatched.
  - `startNewConversation()` without the option, and the same rejecting append, resolves as today.
  - `startNewConversation({ requireSaved: true })` resolves when a line lands while a flush that succeeds is in
    flight.
  - With one meeting line 30 s ago, `getMeetingGap()` gives `{ endedAt }`. At 61 s it gives `null`. In a chat with
    only typed messages it gives `null`.
  - **Split while an A answer is streaming.** `conversationExists` resolves `true` for A.
    1. Hold the AI stream open.
    2. Call `startNewConversation()`.
    3. Add one B line, then finish the stream.
    4. Expect the pair to be appended to A (`appendMessagesToConversation` with A's id and the pair only).
       `saveConversation` is not called with A's id. The live history is B's line only. `currentConversationId` is
       not A.
  - The same, with the split landing while the save's `getConversationById` read is deferred.
  - The same, with `conversationExists` resolving `false` for A: `createConversation` is called with A's id and the
    pair only, and `saveConversation` is not called with A's id.
  - The same, with `conversationExists` rejecting: the save-failure path runs, and nothing is written for A.
  - **Split while A's full save is in flight.** An AI answer on A has decided `"saved"`, and its `saveConversation`
    is deferred. Call `startNewConversation()` with no unsaved lines, then resolve the save. Expect
    `currentConversationId` not to be A, an empty live history, and no `setActiveConversationId(A)` call after the
    split.
  - A quick action whose save is queued across a split behaves the same way.
  - The merged-away path needs Task 7's merge to set `mergedIntoRef`, so its tests live in Task 7. Here, pin the
    unchanged path: a normal AI answer still full-saves and sets the active id.

- [ ] **Step 2: Run the tests and see them fail.** Run `npx vitest run src/tests/useCompletion.meeting-assist.test.tsx`.
  Expected: the new cases FAIL.

- [ ] **Step 3: Implement the changes above.**
  - Export `conversationExists` from `chat-history.action.ts`. Import `conversationExists` and `createConversation`
    into `useCompletion` from `@/lib`.
  - Do not import `deleteConversation` here. `tsconfig.json` sets `noUnusedLocals`, so an import this task does not
    use fails `tsc` with TS6133. Task 7 imports it.
  - In the test file's `vi.mock("@/lib")` factory, add `moveConversationRows`, `countConversationRows`,
    `deleteConversation`, `conversationExists` and `createConversation` as `vi.fn()`.
  - In `beforeEach`, give defaults:
    - `moveConversationRows`, `deleteConversation` and `appendMessagesToConversation` resolve `undefined`;
    - `countConversationRows` resolves `0`;
    - `conversationExists` resolves `false`;
    - `createConversation` resolves its argument.

    `vi.clearAllMocks` keeps a previous test's override (`:174-176`).

- [ ] **Step 4: Run the tests and see them pass.** Run the command from Step 2, then `npx tsc --noEmit`.
  Expected: PASS, with no type errors.

- [ ] **Step 5: Commit.**
  ```bash
  git add src/types/completion.ts src/hooks/useCompletion.ts src/hooks/useMeetingAutoRecord.ts src/lib/database/chat-history.action.ts src/tests/useCompletion.meeting-assist.test.tsx
  git commit -m "feat: split snapshot, gap check and stale-save guard in useCompletion"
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
  `useCallback`. It enqueues one job with `queueConversationWrite` and never rejects; it reports through toasts and
  `console.error`.

**The job**, each step as in §5.4. The whole job body sits in one `try/catch`. A throw it did not expect logs
`console.error("Same-meeting merge failed:", e)` and shows toast 2 if step 2 ran, else toast 1.

1. **Check.** Each of these, false, gives a silent return:
   - `conversationGenRef.current === undo.generation`;
   - `getActiveAutoRecording()?.id === undo.recordingId`;
   - `undo.conversationId` is set.

   Then call `const a = await getConversationById(undo.conversationId)`. It returns `null` both for a missing
   conversation and for a failed read (`chat-history.action.ts:368-370`). So `null` gives toast 1 and a return.
   Then re-check the generation; a change gives a silent return.
2. **Switch, all synchronous.** Let `bId = currentConversationIdRef.current`, which can be `null`.
   - Dispatch `conversationLoaded`.
   - Set `currentConversationIdRef` and `state.currentConversationId` to A.
   - Set history to the union by id of `a.messages`, `undo.messages` and the live history, in that order. The first
     occurrence of an id wins. `a.messages` holds any pair a detached A answer appended after the split (Task 6),
     which is in neither of the other two. Write the history to the ref and to `state.conversationHistory`.
   - Set `persistedMessageIdsRef` to the union of the ids in `a.messages`, `undo.persistedIds` and the live
     persisted ids.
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
   - On a throw, `console.error` it and mark the merge partial.
5. **Move.** If `bId` is set, call `moveConversationRows(bId, A)` whether or not step 4 failed, because the two are
   independent. A throw is logged with `console.error` and marks the merge partial.
6. **Delete.** Only if `bId` is set and nothing is partial:
   - Let `left = await countConversationRows(bId)`.
   - If `left === 0`, call `deleteConversation(bId)`.
   - If `left > 0`, mark the merge partial. A late `api_usage` write can land under B outside the queue
     (`useCompletion.ts:2554-2582`).

   Step 6 sits in its own `try/catch`. A throw is logged and marks the merge partial.
7. **Report.** If the merge is partial, show toast 2.

If a move fails, A's in-memory history still holds B's rows. That stays safe, because Task 5's
`INSERT OR REPLACE` moves those rows on A's next full rewrite.

- [ ] **Step 1: Write the failing tests.**
  - **Setup helper `armMerge()`**, used by every case. It:
    1. calls `resetMeetingCardsForTests()`;
    2. starts B's auto-recording through `autoRecordingStarted` and takes its id;
    3. makes `getConversationById` resolve A for A's id only;
    4. runs a real `startNewConversation()` to obtain the snapshot.

    Each stale case changes exactly one of these from a merge that passes.
  - Use deferred promises for `appendMessagesToConversation`, `saveConversation` and `moveConversationRows`, so
    writes land mid-merge.
  - **Order.** Steps run in order: `getConversationById(A)`, then the `conversationLoaded` dispatch, the
    `conversationTargetsRestored` dispatch, the append to A, `moveConversationRows(B, A)`, `countConversationRows(B)`
    and `deleteConversation(B)`.
  - **Saves after and during the merge:**
    - After the merge, a transcript autosave appends to A (`appendMessagesToConversation` first argument A). No
      `saveConversation` is called with B's messages alone.
    - An AI answer and a quick action whose writes are queued during the merge append their pair to A. B is not
      re-created (no `saveConversation` with id B after the merge), and `currentConversationId` stays A.
    - A transcript line added during the merge is in the history and is saved by the next autosave.
    - An AI answer in flight for B, saved under B before the merge switched: afterwards the history holds A's and
      B's lines plus the pair, and `setActiveConversationId` was last called with A.
    - A late line saved by the split's flush is in `undo.messages` and survives a later full rewrite.
    - A detached A pair, appended to A after the split, so `getConversationById(A)` returns it: after the merge the
      history holds it, and the next AI answer's `saveConversation` for A includes it.
    - An A answer queued behind the merge job: its pair is appended to A and pushed into the live history, and the
      next full save of A includes it.
  - **B's state at merge time:**
    - It still merges after B's first autosave gave B an id. `moveConversationRows` is called with B.
    - B with no id (no line yet): the state switches to A, and `moveConversationRows`, `countConversationRows` and
      `deleteConversation` are not called (Review Focus 2).
  - **Step 4 and step 5 failures:**
    - If the step 4 append rejects: the watermark is unchanged; `moveConversationRows` is still called;
      `deleteConversation` is not called; toast 2 shows. The recording-stop flush then appends B's lines to A.
    - If `moveConversationRows` throws: the state is on A, `deleteConversation` is not called, and toast 2 shows. A
      following AI answer on A full-saves through `saveConversation` with the merged history and shows no error
      toast.
  - **Step 6 outcomes:**
    - `countConversationRows(B)` resolving `1`: `deleteConversation` is not called and toast 2 shows.
    - `countConversationRows` or `deleteConversation` rejecting: toast 2 shows, and `mergeIntoConversation`
      resolves.
  - **After the merge:** `conversationTranscriptStart` equals `undo.transcriptStart`, and `input` is untouched.
  - **Stale snapshots do nothing** (no DB call after the check, no toast):
    - the generation has moved because `startNewConversation` was called by hand (Review Focus 3);
    - the generation has moved because `clearMeetingTranscript` ran;
    - B is not the active auto-recording;
    - With no unsaved B lines, `getConversationById` is deferred, `loadConversation` switches to a third
      conversation, then the read resolves: no switch, no append and no move.
    - With unsaved B lines, `loadConversation`'s flush queues behind the merge job, so the merge completes first and
      the load then wins. Pin this as well.
  - **Failed read:** `getConversationById` resolving `null` leaves the state unchanged and shows toast 1.

- [ ] **Step 2: Run the tests and see them fail.** Run `npx vitest run src/tests/useCompletion.meeting-assist.test.tsx`.
  Expected: the new cases FAIL.

- [ ] **Step 3: Implement `mergeIntoConversation`** as specified above. Import `deleteConversation` into
  `useCompletion` from `@/lib` here, where it is first used.

- [ ] **Step 4: Run the tests and see them pass.** Run the command from Step 2. Expected: PASS, with no other case
  changed.

- [ ] **Step 5: Commit.**
  ```bash
  git add src/hooks/useCompletion.ts src/tests/useCompletion.meeting-assist.test.tsx
  git commit -m "feat: merge a split call back into the previous meeting"
  ```

---

### Task 8: Restore targets and Notion pick

**Files:**
- Modify: `src/hooks/useNotionPick.ts`, `src/hooks/useOdooTarget.ts`, `src/hooks/useCalendarAutoSelect.ts`
- Test:
  - `src/tests/useOdooTarget.test.tsx`
  - `src/tests/notion-pick.test.tsx`
  - `src/tests/useCalendarAutoSelect.test.tsx`

**Interfaces:**
- Consumes (Task 6): `TargetsSnapshot`, and the `conversationTargetsRestored` event.
- Produces:
  - `useNotionPick` returns `restore: (picked: boolean, source: NotionPickSource) => void`. It bumps
    `handTouchesRef`, so a late `autoTick` from B is superseded, then calls `set(picked, source)`.
  - `useOdooTarget` gains the option `onTargetsRestored?: (notion: TargetsSnapshot["notion"]) => void`.
  - It also gains `restoreEpochRef = useRef(0)`. This is its own counter, not `selectionToken`, which manual picks
    bump (`useOdooTarget.ts:309-320`).
  - `useOdooTarget` gains a listener for `conversationTargetsRestored`:
    1. Bump `selectionToken` and `restoreEpochRef`.
    2. `setTarget(last ? fromSelectedTarget(last) : null)`.
    3. `applyTargets(detail.targets)` and `bumpEpoch()`.
    4. `onTargetsRestored?.(detail.notion)`.
    5. Set `clearingRef.current` to a new promise that never rejects:
       1. Await the previous `clearingRef.current`.
       2. Call `resolveInstance()`.
       3. Call `clearTargets(instance)`.
       4. Call `addSelectedTarget(instance, t, null, Date.now())` for each target.

       After each await, return if `selectionToken` moved on. A result with `ok: false` is reported as `commit`
       reports it: `odooError("ODOO_INTERNAL", "Could not save the selected target", { reason })`
       (`useOdooTarget.ts:549-556`). A throw is reported as `handleNewChat`'s are, with `isNotConfigured` ignored.
  - `addTarget` captures `restoreEpochRef.current` when called. This is so an auto-select add from B, in flight
    across the restore, cannot write B's contact into A's list.
    - **After `await clearingRef.current` and `resolveInstance()`:** if the epoch moved, return `{ ok: false }`
      without writing.
    - **After `addSelectedTarget`:** if the epoch moved, call `removeSelectedTarget(instance, t.model, t.resId)`,
      skip `applyTargets` and return `{ ok: false }`. Do this only when `t` is not among the restored targets.
  - `useCalendarAutoSelect` also bumps its generation on `conversationTargetsRestored`.

- [ ] **Step 1: Write the failing tests.**
  - `useOdooTarget.test.tsx`, `describe("conversationTargetsRestored")`:
    - The restore puts back a snapshot taken before `newConversationStarted` cleared it.
    - It survives the split's pending clear: hold `clearTargets` deferred, dispatch the restore, then resolve it.
      `targets` is A's.
    - A contact B added before the restore is gone after it.
    - `clearTargets`, then `addSelectedTarget` for each of A's targets, are called in that order.
    - A `meetingOver` after the snapshot and before the restore still ends with A's targets.
    - `onTargetsRestored` gets the Notion part.
    - Supersession:
      1. Hold `clearTargets` deferred.
      2. Dispatch the restore, then `newConversationStarted`.
      3. Resolve.
      4. Expect no `addSelectedTarget` call, and `targets` empty.
    - An `addSelectedTarget` resolving `{ ok: false }` inside the restore shows the `ODOO_INTERNAL` error toast.
    - B's in-flight `addTarget`:
      1. Hold `addSelectedTarget` deferred for B's contact.
      2. Dispatch the restore.
      3. Resolve.
      4. Expect B's contact absent from `targets`, and `removeSelectedTarget` called for it.
  - `notion-pick.test.tsx`:
    - `restore(true, "auto")` sets `pickedRef` and `sourceRef`.
    - An `autoTick(touchesBefore)` captured before the restore is a no-op after it.
  - `useCalendarAutoSelect.test.tsx`: an auto-select whose read resolves after `conversationTargetsRestored` adds
    no target. This includes the retry once contacts load.

- [ ] **Step 2: Run the tests and see them fail.** Run
  `npx vitest run src/tests/useOdooTarget.test.tsx src/tests/notion-pick.test.tsx src/tests/useCalendarAutoSelect.test.tsx`.
  Expected: the new cases FAIL.

- [ ] **Step 3: Implement the changes above.** The overlay wiring is in Task 9, which adds the options it needs.

- [ ] **Step 4: Run the tests and see them pass.** Run the command from Step 2, then `npx tsc --noEmit`.
  Expected: PASS, with no type errors.

- [ ] **Step 5: Commit.**
  ```bash
  git add src/hooks/useNotionPick.ts src/hooks/useOdooTarget.ts src/hooks/useCalendarAutoSelect.ts src/tests/useOdooTarget.test.tsx src/tests/notion-pick.test.tsx src/tests/useCalendarAutoSelect.test.tsx
  git commit -m "feat: restore a conversation's Odoo targets and Notion pick"
  ```

---

### Task 9: Gap-path split in useMeetingAutoRecord, and the overlay wiring

**Files:**
- Modify: `src/hooks/useMeetingAutoRecord.ts`, `src/pages/app/components/completion/index.tsx`
- Test:
  - `src/tests/useMeetingAutoRecord.auto-stop.test.tsx`: the harness gains the options; the new
    `describe("gap after a call")` goes here.
  - `src/tests/useMeetingAutoRecord.lifecycle.test.tsx`: the harness gains the options.
  - `src/tests/completion-notion-picker.test.tsx`: it already renders `<Completion />` with mocked hooks. Add a
    wiring case here, or in a sibling file that copies its mocks.

**Interfaces:**
- Consumes:
  - Task 1: `decideSameCall`.
  - Task 3: `showNewMeetingCard`, and the `fresh` flag on `autoRecordingStarted`.
  - Task 6: `SplitSnapshot`, `startNewConversation({ requireSaved })`.
  - Tasks 7–8: `mergeIntoConversation`, `getMeetingGap`, `onTargetsRestored`, `notionPick.restore`.
- Produces, in `MeetingAutoRecordOptions` (`startNewConversation` was already widened in Task 6):
  - `getMeetingGap?: () => { endedAt: number } | null`. Absent means "not appended".
  - `getTargetsSnapshot?: () => TargetsSnapshot | null`.
  - `mergeIntoConversation?: (undo: MergeUndo) => Promise<void>`.

  All are mirrored into refs in the existing layout effect.
- `completion/index.tsx`:
  - Before `useMeetingAutoRecord`, a `targetsSnapshotRef = useRef<(() => TargetsSnapshot) | null>(null)`.
  - After `useOdooTarget`, a no-deps `useLayoutEffect` sets `targetsSnapshotRef.current` to:
    ```ts
    () => ({
      targets: [...odoo.targetsRef.current],
      notion: { picked: notionPick.pickedRef.current, source: notionPick.sourceRef.current },
    })
    ```
  - It passes `onTargetsRestored: (n) => notionPick.restore(n.picked, n.source)` to `useOdooTarget`.
  - It passes these to `useMeetingAutoRecord`:
    - `getMeetingGap: completion.getMeetingGap`;
    - `getTargetsSnapshot`, a stable `useCallback` that returns `targetsSnapshotRef.current?.() ?? null`;
    - `mergeIntoConversation: completion.mergeIntoConversation`.

**Behaviour:**
- **Recording the ended call.** Add `startedProcessRef`, set to `process` in the `start-meeting` branch. Add
  `endedCallRef: { process?: string; gated: boolean; events: CalendarEvent[] | null | "pending" } | null`.
  - **On the close edge, `prev && !enableVAD`,** in the existing enableVAD layout effect, before `cancelGrace()`.
    This runs only when `isOwner` and `getMeetingGapRef.current` are both set. Without the gap option nothing is
    recorded or read, so the existing exact-count calendar assertions (`auto-stop.test.tsx:1174`, `:1268`) are
    untouched.
    1. Set `endedCallRef` to `{ process: startedProcessRef.current, gated: isGatedProcess(that), events: "pending" }`.
    2. Clear `startedProcessRef`.
    3. Fire `readCalendarEvents(process)`. When it settles, write `events` only if `endedCallRef` still holds the
       same object.
  - **Clearing.** On the window events `newConversationStarted` and `conversationLoaded`, `endedCallRef` becomes
    `null`. Register these in a mount effect gated on `isOwner`.
- **The gap check.** `onDetected` passes `{ gapCheck: true }` to `handleDetected` only when the in-grace branch did
  not act and no grace is running now. Track `acted`, set to `true` inside `if (graceRef.current === g)`
  (`useMeetingAutoRecord.ts:821`). That covers two cases:
  - the no-grace path (`!g`);
  - the fall-through after a grace that was cancelled during the in-grace calendar read (`graceRef.current !== g`
    after the read), for example by a hand close.

  The in-grace new-call path (`acted`) never sets `gapCheck`, even when its reset rejected (`:844-849`) and A's
  history is still live. The Global Constraints say that path never shows the card. Every other caller keeps
  `handleDetected(process)`.
- **Inside the `start-meeting` branch**, after the existing `mountedRef` check, when `gapCheck` is set and
  `getMeetingGap` gives a gap:
  1. Let `ended = endedCallRef.current`.
  2. Compute `verdict = decideSameCall({ endedProcess: ended?.process, process, events, endedAt: gap.endedAt, now: Date.now() })`,
     where `events` is `ended.events` when it is not `"pending"` and `ended.gated === isGatedProcess(process)`,
     else `null`. Log `gap detect ${process} verdict=${verdict}` with `detectionLog`.
  3. On `"same"`, continue as today.
  4. Otherwise:
     1. Take `targets = getTargetsSnapshot?.() ?? null` synchronously, before any await.
     2. `await startNewConversation({ requireSaved: true })`.
        - On a rejection: `console.error("New-call conversation reset failed:", e)`, dispatch `meetingOver`
          (this clears A's targets and Notion pick), and do not make a card. A stays current and B appends to it.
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
  - `getTargetsSnapshot` reads a mutable `targetsBox.current` that the handle exposes. The default `split` empties
    `targetsBox.current` before it resolves, as the real split's `newConversationStarted` clear does.
  - `mergeIntoConversation` is a `vi.fn(async () => {})` exposed on the handle.
  - Leave `getMeetingGap` undefined when `gapEndedAt` is not given, so every existing case runs unchanged.

- [ ] **Step 2: Write the failing tests** in `describe("gap after a call")`. B's detection always comes in with no
  grace running: A's mic was closed first, by the pill Stop or a hand close.
  - **Verdicts:**
    - With a pending calendar read, the verdict is `unknown`: it splits once before the mic opens, and the card's
      `recordingId` is B's id.
    - A finished read with the same event at both moments is `same`: no split and no card.
    - A finished read with different events is `new`: a split and no card.
    - A Teams-ended A and a Chrome-started B are `new` by process: a split and no card.
    - A hand-recorded A (no auto start) rests on the calendar. Its `endedProcess` is `undefined`, and the read uses
      Outlook.
    - A hand-recorded A (no process) and a gated B give `unknown`, because the Outlook read is not B's source.
  - **What the decision reads:**
    - `endedProcess` is A's process even though B's `meeting-detected` set `lastProcessRef` to B's.
    - An ended call cleared by `conversationLoaded`:
      1. Record a Teams A and close it.
      2. Dispatch `conversationLoaded`.
      3. Detect a Chrome B in the gap.
      4. Expect the card (`unknown`), not a silent `new`.
    - B's mic opens without waiting for a read that never resolves.
  - **No gap check:**
    - With no gap (option absent, or `gapEndedAt: null`), nothing splits.
    - With a grace running, today's in-grace results hold and `showNewMeetingCard` is never called. Check through
      `getMeetingCard`.
    - A grace cancelled during its calendar read (a hand close while the read is deferred) falls through with the
      gap check: the split runs.
    - An in-grace new call whose `startNewConversation` rejects, with `gapEndedAt` set: no second split and no card.
    - A `decideOnDetected` that is not `start-meeting` (auto-record off, or mic already open) gives no split and no
      card.
    - A hand-opened capture in the gap (`setMicOpen(true)` with `gapEndedAt` set and no detection) gives no split
      and no card.
  - **A split still in progress:**
    - With `startNewConversation` deferred: if the user opens the mic, auto-record goes off, or the hook unmounts
      before it resolves, no mic is claimed, no card shows, and `mergeIntoConversation` can never be called.
    - When `startNewConversation` rejects: B's mic opens, `meetingOver` is dispatched, and no card shows.
    - `startNewConversation` is called with `{ requireSaved: true }`.
  - **After the split:**
    - The pill Stop right after hanging up, then an auto-recorded B in the gap, still splits.
    - B's clock starts fresh: `getActiveAutoRecording().startedAt === now` within `RESTART_QUIET_MS` of A's auto
      stop.
    - `chooseSameMeeting()` calls `mergeIntoConversation` with A's snapshot, B's recording id and the targets taken
      before the split. Because the harness split empties the getter, the targets are not the emptied value.
    - Unmounting with the card up clears it. `chooseSameMeeting()` afterwards calls nothing (Review Focus 5).
  - **Wiring**, in `completion-notion-picker.test.tsx` or its sibling:
    - `useMeetingAutoRecord` receives `getMeetingGap`, `getTargetsSnapshot` and `mergeIntoConversation` as
      functions.
    - `useOdooTarget` receives `onTargetsRestored`, and calling it with `{ picked: true, source: "hand" }` calls
      `notionPick.restore(true, "hand")`.

- [ ] **Step 3: Run the tests and see them fail.** Run
  `npx vitest run src/tests/useMeetingAutoRecord.auto-stop.test.tsx src/tests/useMeetingAutoRecord.lifecycle.test.tsx src/tests/completion-notion-picker.test.tsx`.
  Expected: the new cases FAIL and the existing ones pass.

- [ ] **Step 4: Implement the behaviour and the wiring above.**

- [ ] **Step 5: Run the tests and see them pass.** Run the command from Step 3, then `npx tsc --noEmit`.
  Expected: PASS, with no type errors.

- [ ] **Step 6: Commit.**
  ```bash
  git add src/hooks/useMeetingAutoRecord.ts src/pages/app/components/completion/index.tsx src/tests/useMeetingAutoRecord.auto-stop.test.tsx src/tests/useMeetingAutoRecord.lifecycle.test.tsx src/tests/completion-notion-picker.test.tsx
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
  | §5.4 stale saves, both directions (merged away and left) | Task 6; merged-away cases tested in Task 7 |
  | §5.4 steps 1–7 and failure toasts | Task 7 |
  | §5.4 restore | Task 8 |
  | §5.4 table inventory | Task 5 |
  | §8 | The tests of each task |

- **Type names used across tasks:**
  - `SplitSnapshot`, `TargetsSnapshot`, `MergeUndo`, `decideSameCall`, `meetingGapEndedAt`;
  - `showNewMeetingCard`, `chooseSameMeeting`, `chooseNewMeeting`;
  - `moveConversationRows`, `countConversationRows`, `mergeIntoConversation`, `getMeetingGap`,
    `getTargetsSnapshot`, `onTargetsRestored`, `saveExchange`, `restoreEpochRef`;
  - `startNewConversation(opts?: { requireSaved?: boolean })`;
  - the `"conversationTargetsRestored"` event.

- **Where the plan goes past or differs from the spec, from plan review:**
  - A `null` read of A in merge step 1 shows toast 1. `getConversationById` returns `null` for a failed read as
    well as for a deleted A, so the two cannot be told apart.
  - The stale-save guard also covers a save for a conversation that was split away, cleared or left. The spec named
    only the merged-away direction.
  - `updateConversation` re-inserts with `INSERT OR REPLACE`, so a merge whose row move failed cannot break A's
    later full saves.
  - The close-edge calendar read runs only when `getMeetingGap` is wired.
  - The stale-save guard routes a detached pair on `conversationExists`, which this plan exports, and also treats
    a moved generation as left. The merge unions A's stored rows into its history, so a detached pair survives.
