# Ship handoff: new-meeting-prompt-design

- **Topic:** "New meeting?" prompt. When a call starts within 60 s of the last meeting line and the same-call check cannot decide, the app splits to a new conversation at once and shows a 30 s card. "Same meeting" merges the new conversation back into the earlier one.
- **Spec:** `docs/superpowers/specs/2026-12-21-new-meeting-prompt-design.md`
- **Plan:** `docs/superpowers/plans/2026-12-21-new-meeting-prompt.md`
- **Branch:** `claude/dreamy-johnson-b5mlm7` (the session allowed pushes to this branch only, so it replaces `feat/<slug>`)
- **PR:** https://github.com/kmorgan-r/meetwings-app/pull/145
- **Status:** awaiting a human merge. The conductor never merges.

## Final review status

- The whole-PR review bot ran on 0dcec47 and found no Critical or High items. CI passed.
- The review raised one Medium, which was not fixed (see Leftovers).
- The final whole-branch review during implementation returned "With fixes". One fix wave (a72eb82..0dcec47) addressed it, and a scoped re-review found nothing left.
- Checks on 0dcec47:
  - `npx tsc --noEmit` is clean.
  - `npm run lint` gives 0 errors and 65 warnings, the same as the baseline.
  - The full `npx vitest run` passed 4198 tests, with 2 skipped.

## DB gate (P6.5)

There are no DB artifacts. The branch changes nothing under `supabase/`, and the app's SQLite schema did not change. No migration was applied ahead of merge, so there is no rollback obligation.

## Manual check before merge

Check that the 88px card fits in the full bar and in the 300px pill. The container has no live Tauri window, so only class arithmetic checked this.

## Leftovers

### From the PR review bot (Medium, not fixed)

- `src/lib/database/chat-history.action.ts:405`: `moveConversationRows` runs its UPDATE and DELETE statements without a transaction.
  - If a DB error hits between statements, B's messages can already be in A when the merge stops as partial.
  - B's row is then never deleted. The chat list shows an empty B, and B's cost rows stay orphaned under it.
  - No messages are lost.
  - Fix: wrap the moves and deletes in one transaction, or delete B whenever its re-counted row total is 0.

### Deferred in the PR body

Follow-up to consider first:
- **`TargetsSnapshot` stores no Odoo instance.** Switching Odoo instance during the 30 s card would make the restore write A's ids under the new instance. Fix: snapshot `instanceRef` and skip the restore when it no longer matches.

Minor:
- A hand pick made during the restore's DB loop can leave A's DB target list partial. Memory stays correct. The window is milliseconds.
- A hand pick still in flight across the restore lands in A's list. `handleNewChat` has the same gap today.
- The restore stops at the first `ok:false`. The remaining targets are restored in memory but not written to the DB.
- The new bare `{ok:false}` returns show no toast.
- Missing test: the `restoredRef` keep branch.
- An amber card that is waiting loses its `error` text, and `setAmberError` does nothing while it waits.
- If a calendar read for A fails, the title of a redirected save falls back to B's title.
- A detached `createConversation` can recreate a conversation that was just deleted. This predates the branch and now affects less.
- An in-grace new call makes a second calendar read whose result is always thrown away.
- A hand recording that closes after an auto call clears `endedProcess`. The result errs toward showing the card.
- Refactors:
  - the gap block in `handleDetected` (about 60 lines) could move to a `splitForGap()` helper;
  - some lifecycle test harness options are unused.
- Test gaps:
  - a rollover negative case;
  - a quick-action variant of the detached save;
  - a check that a `requireSaved` failure skips the summary.
- `MeetingCard.tsx:160` repeats a `relative` class.
- Merge step 6 can lose at most one cost row to an `api_usage` insert that races the count. A code comment now notes this.
- These predate the branch:
  - `handleConversationSelected` and `handleStorageChange` read the row outside the write queue;
  - an answer's full save writes the message list it captured before its awaits, so lines that arrive meanwhile can be overwritten.

## Rulings made during the run

- The mandated commit trailer was kept.
- The 88px card fit is left as a manual check.
- The `UseCompletionReturn.startNewConversation` type was widened in `completion.hook.ts`.
- A redirected pair's ids are added to the persisted set only when the destination is the live conversation.
- The `updated_at` trigger needed no change.
- `onTargetsRestored` is a stable `useCallback`.
- The settings test that pins the option keys was updated for the new options.
- A deleted A still shows toast 1. This is a documented deviation.
- In a merge, in-memory copies win over the DB copies.
- The Odoo instance guard on the restore was deferred to a follow-up.

## Phase log

- `init`: {"result": "used session-mandated branch claude/dreamy-johnson-b5mlm7 instead of feat/<slug> (environment allows pushing only there); merged origin/main (4f2ab09, PR 144 auto-select cold-start) in; state files already gitignored"}
- `spec-review`: {"pass": 1, "REVIEWERS": "REVIEWERS: 3/3 succeeded [general-quality=opus test-quality=sonnet react-patterns=sonnet]", "FINDINGS": "FINDINGS: reported C=3 I=12 M=6 | applied C=3 I=12 M=5 | withheld_minor=1 | dropped_unevidenced=0 | downgraded_critical=0", "panel_size": 3, "claude_md_sections": ["Tech Stack", "Key Patterns & Conventions", "Testing"], "commit": "060efab", "decision_row": "e", "rereview": "diff", "withheld": "test-quality MINOR: card-store edge tests (New/timeout drop snapshot, second detection, failed B start, cardHeight) - mostly covered by applied IMPORTANT/MINOR test edits"}
- `spec-review`: {"pass": 2, "REVIEWERS": "REVIEWERS: 1/1 succeeded [general-quality=opus]", "FINDINGS": "FINDINGS: reported C=0 I=4 M=5 | applied C=0 I=4 M=5 | withheld_minor=0 | dropped_unevidenced=0 | downgraded_critical=0", "panel_size": 1, "commit": "f204c3c", "result": "no unresolved CRITICAL; advance"}
- `writing-plans`: {"result": "plan written, 9 tasks", "commit": "09cc6b9"}
- `plan-review`: {"pass": 1, "REVIEWERS": "REVIEWERS: 5/5 succeeded [general-quality=opus test-quality=sonnet react-patterns=sonnet codebase-alignment=sonnet error-handling=sonnet]", "FINDINGS": "FINDINGS: reported C=2 I=15 M=10 | applied C=2 I=15 M=7 | withheld_minor=3 | dropped_unevidenced=0 | downgraded_critical=0", "panel_size": 5, "claude_md_sections": ["Key Patterns & Conventions", "Code Style", "Testing"], "commit": "e7650c9", "decision_row": "e", "rereview": "diff", "withheld": "sonnet MINOR: error-handling title fallback (covered incidentally by Task 6 title fallback); test-quality amber-waiting paths (show->waiting, TTL/stop surfacing); test-quality countConversationRows SQL-string assertions"}
- `plan-review`: {"pass": 2, "mode": "diff", "REVIEWERS": "REVIEWERS: 1/1 succeeded [general-quality=opus]", "FINDINGS": "FINDINGS: reported C=1 I=3 M=3 | applied C=1 I=3 M=3 | withheld_minor=0 | dropped_unevidenced=0 | downgraded_critical=0", "panel_size": 1, "commit": "8e12698", "unresolved_critical": 0, "note": "reviewer's 8th item (ok:false shape in addTarget) said no action needed; not counted as a finding"}
- `plan-review`: {"result": "advance to implementation"}
- `implementation`: {"result": "npm ci done; baseline tsc clean, 199/199 in 4 target files; SDD ledger at .superpowers/sdd/2026-12-21-new-meeting-prompt/progress.md; Task 1 dispatched"}
- `implementation`: {"result": "9 tasks complete via SDD (each task review clean after fix loops on T7, T8); final whole-branch review (opus) With fixes -> one fix wave 809541e..0dcec47 (same-id load gen bump, merge union precedence, recording re-check, auto-record-off calendar gate, small tests); scoped re-review clean; SDD workspace deleted (ledger copy in scratchpad)"}
- `implementation`: {"gate": "exit gate", "lint": "pass (0 errors, 65 warnings = baseline)", "check:types": "skipped (script absent)", "vitest": "13 files, 581 passed", "note": "local main fast-forwarded to origin/main 4f2ab09 for merge-base; full suite 4198 passed in fix wave"}
- `pr-create`: {"result": "full suite 4198 passed + tsc clean on 0dcec47; pushed; PR 145 opened via gh api REST (no PR template in repo)"}
- `fix-pr-reviews`: {"result": "Loop Complete - No Urgent Issues: whole-PR review on 0dcec47 had 0 Critical/High, 1 Medium (moveConversationRows non-atomic -> empty B on mid-move DB error); CI green"}
- `db-gates`: {"result": "P6.5 no DB artifacts"}
