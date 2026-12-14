# Handoff: overlay-capsule-design

- **Topic:** overlay-capsule-design
- **Branch:** `claude/upbeat-brown-ddg4wt`
- **PR:** https://github.com/kmorgan-r/meetwings-app/pull/136 (open, awaiting a manual merge)
- **Spec:** `docs/superpowers/specs/2026-12-14-overlay-capsule-design.md`
- **Plan:** `docs/superpowers/plans/2026-12-14-overlay-capsule.md`
- **Implementation head:** a9b1aeb

## Final review status

- **Automated PR review** (run 49358003518 on a9b1aeb, whole PR): no Critical or High findings, so the fix loop made no changes.
- **One Medium finding, not fixed.** The loop fixes only Critical and High. Details:
  - **Where:** `src-tauri/src/window.rs:361-371`.
  - **What happens:** when the toolbar closes, the x position does not go back. This happens if the window's y changed while the toolbar was open. Opening the answer panel grows the window to 600 px, and that grow can clamp y upward.
  - **Effect:** fails safe. The window stays on screen, just shifted left.
  - **Suggested fix:** compare x alone in `anchor_x_to_restore`, or update `pos_after` on vertical clamps.
- **Final whole-branch review:** it found two Important bugs; both were fixed in 986e512 and a9b1aeb. The scoped re-review was clean.
- **Tests on a9b1aeb:**
  - full vitest: 219 files, 3786 passed, 2 skipped
  - `cargo test`: 266 passed
  - `npx tsc --noEmit`: clean
  - `npm run lint`: 0 errors (the 64 warnings were there before this branch)

## DB gate (P6.5)

No DB artifacts. The branch changes nothing under `supabase/`.

## Phase log

| Phase | Result |
|-------|--------|
| init | Uses the session branch `claude/upbeat-brown-ddg4wt` instead of `feat/<slug>`. Repair is off, because `ship-repair` is not installed. |
| spec-review | **Pass 1:** `REVIEWERS: 3/3`. `FINDINGS: reported C=3 I=17 M=8 \| applied C=3 I=17 M=6 \| withheld_minor=2`. **Pass 2 (`--diff`):** `REVIEWERS: 1/1`. `FINDINGS: reported C=0 I=3 M=9 \| applied C=0 I=3 M=9`. |
| writing-plans | 12-task plan, committed 1868a87. |
| plan-review | **Pass 1:** `REVIEWERS: 5/5`. `FINDINGS: reported C=0 I=18 M=14 \| applied C=0 I=18 M=3 \| withheld_minor=11`. **Pass 2 (`--diff`):** `REVIEWERS: 1/1`. `FINDINGS: reported C=0 I=5 M=7 \| applied C=0 I=5 M=7`. |
| implementation | 12 tasks done with subagent-driven development, then the final review and one fix wave. **Exit gate:** lint has 0 errors; `tsc` is clean (there is no `check:types` script); the branch's 30 test files pass, 394/394. |
| pr-create | PR #136 opened. Full vitest: 3786 passed, 2 skipped. |
| fix-pr-reviews | Loop Complete, No Urgent Issues. |
| db-gates | No DB artifacts. |

## Rulings

- **R1:** Task 9 kept a placeholder `status: "idle"` write. Task 11 deleted the field and the write together.
- **R2:** A test file edited to keep a task's run green goes into that task's commit.
- **R3:** The "one store, one string" test lives in `src/tests/minimized-pill.test.tsx`.
- **R4:** The repo has no `check:types` script. The type check is `npx tsc --noEmit`.
- **R5:** Task 2 ran before Task 1. The two do not depend on each other.
- **R6:** Task 9 adds `toggleRecording` to `useCompletion`'s return, because Task 9 is its first consumer.
- **R7:** Pressing Enter on an empty input does not open the toolbar.
- **R8:** The provider-missing errors and MAX_FILES get no extra `openToolbar()`. Every path to them already opened the toolbar.
- **R9:** The test for Review Focus 1 belongs to Task 9.
- **Task 12 got no task review.** It produced no diff, and the exit gate re-ran its checks.
- **Fix-wave scope:**
  - the two Important bugs
  - the stale-comment sweep
  - `ToolbarToggle` `title` and `aria-expanded`
  - `role="status"` on the record error text
  - the `handleMinimize` catch resizes the window back
- **Left as is:**
  - `transcriptError` clears on mic lines only
  - the capsule is empty during `setupLoading`
  - `recordTitle` is read on each render
  - the contact chip hides while an Ask is held

## Leftovers

- The deferred minor findings for each task are listed in the PR description, under "Deferred items".
- The Medium finding from the PR review is described above, under Final review status.

## Manual checks before merge

- [ ] On a second monitor, Grow and Shrink keep the overlay anchored.
- [ ] At 320 px, the contact chip truncates cleanly.
- [ ] The pill fits `1:02:04 ■ Stop` in 260 px, and the status-last-line text truncates.
- [ ] Let auto-record start, press the capsule's Stop, then check that the updater can still install.
- [ ] Hovering the disabled Record button shows its title.
- [ ] Check the contact chip while an Ask is held.
