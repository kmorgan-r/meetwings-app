# Overlay Capsule Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the overlay's row of unlabelled icon buttons with a 320 px status capsule ("Record" / clock + "Stop" / "›") that opens on click into the full 500 px toolbar.

**Architecture:** Restyle in place (spec approach 1). A new module store holds the toolbar `open` flag, the manual recording start time, the mic health and the file-dialog flag. `resizeWindow` reads the flag at call time and sends a width as well as a height to a renamed Rust command. `Completion` and the page arrange the existing pieces into capsule slots and hide toolbar-only pieces with CSS. `AutoSpeechVAD` becomes headless. The `system_audio` shortcut is removed at every layer.

**Tech Stack:** Tauri 2 (Rust), React 19, TypeScript, Tailwind 4, Radix popovers, Vitest + Testing Library (`src/tests`), `cargo test` in `src-tauri`.

**Spec:** `docs/superpowers/specs/2026-12-14-overlay-capsule-design.md`. Read it before any task: every "spec §" reference below points there.

## Global Constraints

- Capsule width `CAPSULE_WIDTH = 320` (logical px); open toolbar width `BAR_WIDTH = 500`; `BAR_HEIGHT = 54`, `CARD_GAP = 8` unchanged.
- While the toolbar is closed the window is always `CAPSULE_WIDTH` × (`BAR_HEIGHT + CARD_GAP + cardHeight(card, true)` with a card, else `BAR_HEIGHT`), whatever else is set.
- Clock format: `m:ss` under an hour, `h:mm:ss` from one hour; a start time in the future shows `0:00`.
- Record button: word "Record", `aria-label="Start recording"`, title `Start recording · <bound key>`. Stop button: word "Stop", `aria-label="Stop recording"`. No mic icon anywhere in the overlay.
- Record and Stop both call `toggleRecording` from `useCompletion`. Never call AutoSpeechVAD's `vad.start/pause` or `stopActiveRecording()` from a button.
- `toggleRecording` keeps its render-time read of `enableVAD` (the comment at `useCompletion.ts:2461-2470` is load-bearing).
- Shortcut `audio_recording`: name "Record meeting", description "Start or stop recording the meeting". Key unchanged.
- Nothing in the overlay can start `systemAudio` capture. Do not delete `useSystemAudio` or `speech/*` (spec non-goal).
- `Audio` stays mounted at one tree position in every state. Toolbar-only pieces are hidden with the `hidden` class, never unmounted for being closed.
- Existing tests that assert the old structure are updated, not skipped (spec "Required tests").
- Use theme tokens and existing Tailwind colours only; dark theme must keep working.
- Commit messages carry no model names. End each with the session's `Co-Authored-By` and `Claude-Session` trailers.
- `set_window_size` stays a synchronous `#[tauri::command] pub fn`, as `set_window_height` is today (`window.rs:241`). Sync commands run on the main thread one at a time, in invoke order, so the anchor's read-resize-read is never interleaved. `resizeWindow` keeps the `invoke` as its first `await`: the payload is computed from the flag at call time and invokes leave in call order. Do not make the command `async` and do not add an `await` before the invoke.
- Test commands: `npx vitest run <file>` and `cd src-tauri && cargo test window::`. `npm run lint` and `npm run check:types` exist only if `npm pkg get scripts.lint` / `scripts.check:types` are not `{}`; otherwise use `npx tsc --noEmit`.

## Review Focus

1. **Ctrl+Shift+I while minimised.** The user expects the pill to stay a pill, and the restored overlay to come back as a closed capsule. Test in Task 8 (`focus-text-input` while minimised changes neither the open flag nor `askExpanded`).
2. **"›" clicked twice fast, or opened while already open.** The user expects the final window to match the final state, with no second open-edge reset. Test in Task 3 (`openToolbar(); openToolbar(); closeToolbar()` ends with one capsule-width invoke last and one listener call per real change).
3. **A rebound or cleared `audio_recording` key.** The user expects the hover text to name their key, or no key when they cleared it. Test in Task 7.
4. **A manual recording that auto-record later adopts, and a quiet restart of a dropped call.** The user expects the clock to keep the original start time. `getRecordingStartedAt()` is the earlier of the non-null auto and manual start times, which covers both. Test in Task 2.
5. **A second monitor with a negative origin, capsule near its right edge.** The user expects open to stay on screen and close to return to the same x. Test in Task 1.

---

### Task 1: Rust window takes a width; capsule launch size; remembered x

**Files:**
- Modify: `src-tauri/src/window.rs`
- Modify: `src-tauri/src/lib.rs` (command registration, lines 276-282; manage the new state)
- Modify: `src-tauri/tauri.conf.json` (main window `"width": 500` → `320`)
- Test: `src-tauri/src/window.rs` (`mod tests`)

**Interfaces:**
- Produces: Tauri command `set_window_size(app, window, width: f64, height: u32) -> Result<(), String>`, replacing `set_window_height`. The frontend invokes it as `invoke("set_window_size", { window, width, height })`.
- Produces: `const CAPSULE_WIDTH: f64 = 320.0;` and `const BAR_WIDTH: f64 = 500.0;` (BAR_WIDTH keeps its value; its comment now says "open toolbar width").
- Produces: `pub struct OverlayAnchorState { pub remembered: Mutex<Option<RememberedAnchor>> }` with `Default`, and `#[derive(Clone, Copy, Debug, PartialEq)] struct RememberedAnchor { x_before: i32, pos_after: (i32, i32) }`.
- Produces: pure helpers `fn remember_anchor(grew: bool, before: (i32, i32), after: (i32, i32)) -> Option<RememberedAnchor>` (Some only when `grew` and `after != before`) and `fn anchor_x_to_restore(remembered: Option<RememberedAnchor>, current: (i32, i32)) -> Option<i32>` (Some(x_before) only when `current == pos_after`).
- Produces: `#[derive(Clone, Copy, Debug, PartialEq)] enum ResizeStep { Skip, Grow, Shrink, SameWidth }` and pure `fn resize_step(minimized: bool, current_width: f64, new_width: f64) -> ResizeStep`. Widths are logical px. `Skip` whenever `minimized`, whatever the widths (this is the minimised gate, moved out of the command so it is testable). Otherwise `SameWidth` when `(new_width - current_width).abs() < 1.0`, else `Grow` or `Shrink`.
- Produces: pure `fn top_center_x(monitor_width: u32, window_width: u32) -> i32`, extracted from `position_window_top_center` (`window.rs:108-126`), which now calls it.

- [ ] **Step 1: Update the three pinned tests and write the failing new ones**

In `mod tests`: `fallback_rect_scale_one` and `fallback_rect_fractional_scale` now expect the width `(320.0 * scale).round()` and the x that centres 320 px. `same_size_absorbs_scale_rounding_only` stays and gains one assertion that the width argument matters:

```rust
#[test]
fn same_height_different_width_is_not_same_size() {
    let current = PhysicalSize::new(500, 54);
    assert!(!is_same_size(current, CAPSULE_WIDTH, 54.0, 1.0));
    assert!(is_same_size(PhysicalSize::new(320, 54), CAPSULE_WIDTH, 54.0, 1.0));
}

#[test]
fn launch_width_is_the_capsule_width() {
    let conf: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    // The main window entry has no "label" key; Tauri defaults it to "main".
    let main = &conf["app"]["windows"][0];
    assert_eq!(main["width"].as_f64().unwrap(), CAPSULE_WIDTH);
}

#[test]
fn first_launch_centres_the_capsule() {
    // 320 px window on a 1920 px primary monitor (scale 1).
    assert_eq!(top_center_x(1920, 320), 800);
}

#[test]
fn minimised_gate_skips_any_width_change() {
    assert_eq!(resize_step(true, CAPSULE_WIDTH, BAR_WIDTH), ResizeStep::Skip);
    assert_eq!(resize_step(true, BAR_WIDTH, CAPSULE_WIDTH), ResizeStep::Skip);
}

#[test]
fn resize_step_follows_the_width() {
    assert_eq!(resize_step(false, CAPSULE_WIDTH, BAR_WIDTH), ResizeStep::Grow);
    assert_eq!(resize_step(false, BAR_WIDTH, CAPSULE_WIDTH), ResizeStep::Shrink);
    assert_eq!(resize_step(false, BAR_WIDTH, BAR_WIDTH), ResizeStep::SameWidth);
}

#[test]
fn open_near_right_edge_then_close_restores_x() {
    // Negative-origin second monitor (Review Focus 5).
    let area = rect(-1920, 0, 1920, 1040);
    let before = (-340, 54); // capsule's right edge 20 px from the edge
    let after = clamp_into_work_area(&area, before.0, before.1, 500, 54);
    assert_eq!(after, (-500, 54));
    let anchor = remember_anchor(true, before, after);
    assert_eq!(anchor_x_to_restore(anchor, after), Some(-340));
    // The restored x is itself on screen at capsule width.
    assert_eq!(clamp_into_work_area(&area, -340, 54, 320, 54), (-340, 54));
}

#[test]
fn a_moved_window_forgets_the_anchor() {
    let anchor = remember_anchor(true, (100, 54), (60, 54));
    assert_eq!(anchor_x_to_restore(anchor, (60, 90)), None); // dragged down
    assert_eq!(anchor_x_to_restore(anchor, (10, 54)), None); // moved left
}

#[test]
fn no_anchor_when_the_clamp_did_not_move_or_the_window_shrank() {
    assert_eq!(remember_anchor(true, (100, 54), (100, 54)), None);
    assert_eq!(remember_anchor(false, (100, 54), (60, 54)), None);
}
```

`rect` is the existing test helper (window.rs:636). `clamp_into_work_area` takes `&PhysicalRect` (window.rs:158-164). If `tauri.conf.json`'s window list sits under another key, adjust the JSON path, not the assertion.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd src-tauri && cargo test window::`
Expected: FAIL — `CAPSULE_WIDTH`, `remember_anchor`, `anchor_x_to_restore`, `resize_step`, `ResizeStep` and `top_center_x` not found; the fallback tests fail on width.

- [ ] **Step 3: Implement**

- Rename `set_window_height` to `set_window_size` and add `width: f64`. Keep it a sync `pub fn` (Global Constraints). Read `minimized` first and return `Ok(())` when it is set, before any fallible window read, exactly where the inline minimised check returns today (`window.rs:254-261`). Only then read `current_logical_width` = `inner_size().width as f64 / scale_factor()` and compute `resize_step(minimized, current_logical_width, width)`; if either read fails, pass `current_width = width` (so the step is `SameWidth`), matching how today's same-size check tolerates a failed read (`:267`). The same-size short-circuit uses `width`. `set_size(LogicalSize::new(width, height))`.
- Around the resize: read `outer_position()` before, run `keep_window_on_screen`, read it after. `Grow` → store `remember_anchor(true, before, after)` in `OverlayAnchorState`. `Shrink` → take the stored anchor; if `anchor_x_to_restore(anchor, before)` is `Some(x)`, `set_position` to `(x, before.1)` and run `keep_window_on_screen` again; clear the anchor either way. `SameWidth` → leave the anchor alone.
- `position_window_top_center` computes its x with `top_center_x(monitor_size.width, window_size.width)`.
- `minimize_overlay` clears the anchor (spec: minimise forgets it).
- `fallback_restore_rect` uses `CAPSULE_WIDTH`. Update its doc comment and the `OverlayMinimizeState` comment ("falls back to the CAPSULE_WIDTH x 54 capsule").
- `tauri.conf.json` main window width → 320, so `position_window_top_center` (which reads `outer_size`) centres 320 px at launch.
- `lib.rs`: register `window::set_window_size` in place of `set_window_height`; `.manage(window::OverlayAnchorState::default())` beside `OverlayMinimizeState`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd src-tauri && cargo test window::`
Expected: PASS, all window tests.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/window.rs src-tauri/src/lib.rs src-tauri/tauri.conf.json
git commit -m "feat(window): size the overlay by width and height; capsule launch width"
```

---

### Task 2: Capsule store, elapsed formatter and the shared clock

**Files:**
- Create: `src/lib/overlay-capsule.store.ts`
- Create: `src/lib/format-elapsed.ts`
- Create: `src/pages/app/components/RecordingClock.tsx`
- Modify: `src/pages/app/components/index.ts` (export `RecordingClock`)
- Modify: `src/lib/meeting-cards.store.ts` (two `notify()` calls, see Interfaces)
- Test: `src/tests/overlay-capsule.store.test.ts`, `src/tests/format-elapsed.test.ts`, `src/tests/recording-clock.test.tsx`

**Interfaces:**
- Produces, in `overlay-capsule.store.ts` (module-level state with get/set/subscribe, like `overlay-minimize.store.ts`; setters are no-ops when the value is unchanged and notify listeners otherwise):
  - `export const CAPSULE_WIDTH = 320; export const BAR_WIDTH = 500;`
  - `getToolbarOpen(): boolean`, `setToolbarOpenFlag(v: boolean): void`, `subscribeToToolbarOpen(l: () => void): () => void`. Task 3's `openToolbar`/`closeToolbar` are the only callers of the setter outside tests.
  - `setToolbarCloseHandler(fn: (() => void) | null): void`, `runToolbarCloseHandler(): void` (calls the registered handler if any).
  - `getManualStartedAt(): number | null`, `setManualStartedAt(ms: number | null): void`.
  - `getRecordingStartedAt(): number | null` — the earlier of the non-null values of `getActiveAutoRecording()?.startedAt` and `getManualStartedAt()`, read live; `null` when both are null. The earlier value keeps a manual start that auto-record later adopts, and keeps the original auto start across a quiet restart (Review Focus 4).
  - `subscribeToRecordingStart(l: () => void): () => void` — notifies on every `setManualStartedAt` change and on every `subscribeToMeetingCard` notification. Returns one unsubscribe that removes both. Today `meeting-cards.store` notifies only through `setCard`/`clearCard` (`meeting-cards.store.ts:103-110`), so the quiet-restart path of `autoRecordingStarted` (:138-143) and an `autoRecordingStopped` whose recording card has already timed out (:163-169) change `active` silently. Add `notify()` at the end of the quiet branch, and at the end of `autoRecordingStopped` when it did not call `clearCard()`. Extra notifies are harmless: `getMeetingCard` returns the same reference.
  - `subscribeToClockTick(l: () => void): () => void` and `getClockTick(): number` — one shared module-level `setInterval(1000)` that increments the tick and notifies. It starts with the first subscriber and is cleared when the last one leaves, so every clock on screen changes on the same tick.
  - `interface MicHealth { listening: boolean; errored: boolean; transcriptError: boolean }`, `getMicHealth(): MicHealth` (returns the stored reference), `setMicHealth(patch: Partial<MicHealth>): void` (stores a new object only when a field changes), `subscribeToMicHealth(l): () => void`.
  - `getFileDialogOpen(): boolean`, `setFileDialogOpen(v: boolean): void`, `subscribeToFileDialogOpen(l): () => void`.
  - `resetOverlayCapsuleForTests(): void`.
- Produces, in `format-elapsed.ts`: `export function formatElapsed(startedAt: number, now: number): string`.
- Produces, in `RecordingClock.tsx`: `export function RecordingClock({ className }: { className?: string }): JSX.Element | null` — reads the start with `useSyncExternalStore(subscribeToRecordingStart, getRecordingStartedAt)` and re-renders on `useSyncExternalStore(subscribeToClockTick, getClockTick)`. It renders `formatElapsed(start, Date.now())` in a `tabular-nums` span with `data-testid="recording-clock"`, and `null` when there is no start time. A start time set after mount shows at once, with no wait for a tick. The clock is still a leaf: the tick re-renders only the clock, never `Completion`.

- [ ] **Step 1: Write the failing tests**

`format-elapsed.test.ts`:

```ts
const T = 1_000_000;
expect(formatElapsed(T, T)).toBe("0:00");
expect(formatElapsed(T, T + 3_000)).toBe("0:03");
expect(formatElapsed(T, T + 59 * 60_000 + 59_000)).toBe("59:59");
expect(formatElapsed(T, T + 3_600_000)).toBe("1:00:00");
expect(formatElapsed(T, T + 3_600_000 + 2 * 60_000 + 4_000)).toBe("1:02:04");
expect(formatElapsed(T + 5_000, T)).toBe("0:00"); // future start clamps
```

`overlay-capsule.store.test.ts`:
- `setToolbarOpenFlag(true)` twice notifies a subscriber once; `getToolbarOpen()` is true.
- `setMicHealth({ listening: true })` returns a new snapshot; repeating it keeps the same reference (`Object.is`).
- `runToolbarCloseHandler()` calls the registered handler; after `setToolbarCloseHandler(null)` it calls nothing.
- `getRecordingStartedAt()`: with only `setManualStartedAt(1000)` it is 1000. After `autoRecordingStarted(...)` from `meeting-cards.store` at a later time it is still 1000 (adoption keeps the manual start). With only an auto recording it is the auto start. After a quiet restart (`autoRecordingStopped` then `autoRecordingStarted` inside the reuse window, as `meeting-cards.store.test.ts` does it) and a later `setManualStartedAt(...)` from the restarted capture, it is still the original auto start (Review Focus 4). Both null → `null`.
- `subscribeToRecordingStart`: a listener fires on `setManualStartedAt(5)` and on `autoRecordingStarted(...)`; after unsubscribe it fires on neither. It also fires on a quiet restart's `autoRecordingStarted` and on an `autoRecordingStopped` called after the recording card's 6 s timeout (advance fake timers past `RECORDING_CARD_MS` first).
- `subscribeToClockTick` (fake timers): two subscribers share one interval (`vi.getTimerCount()` is 1); after both unsubscribe it is 0.

`recording-clock.test.tsx` (fake timers):
- With `setManualStartedAt(Date.now())`, the clock renders `0:00`, then `0:01` after `vi.advanceTimersByTime(1000)`. With no start time it renders nothing.
- Rendered with no start, then `act(() => setManualStartedAt(Date.now()))` → `0:00` shows with no timer advance.
- Two clocks mounted 400 ms apart show the same text after each `vi.advanceTimersByTime(1000)`.
- `setManualStartedAt(null)` mid-run → the clock disappears.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/tests/format-elapsed.test.ts src/tests/overlay-capsule.store.test.ts src/tests/recording-clock.test.tsx`
Expected: FAIL — modules not found.

- [ ] **Step 3: Implement** the three files per the Interfaces block. `getMicHealth` must return the stored reference (React 19's `useSyncExternalStore` loops on fresh objects, see the comment in `overlay-minimize.store.ts`).

- [ ] **Step 4: Run the tests to verify they pass**

Run: the Step 2 command. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/overlay-capsule.store.ts src/lib/format-elapsed.ts src/pages/app/components/RecordingClock.tsx src/pages/app/components/index.ts src/tests/overlay-capsule.store.test.ts src/tests/format-elapsed.test.ts src/tests/recording-clock.test.tsx
git commit -m "feat(overlay): capsule store, shared elapsed clock"
```

---

### Task 3: Width-aware `resizeWindow`, open/close actions, focus listener leak

**Files:**
- Modify: `src/hooks/useWindow.ts`
- Modify: `src/tests/useWindow.minimize-gate.test.ts`
- Test: `src/tests/useWindow.capsule-size.test.ts`

**Interfaces:**
- Consumes: Task 1's `set_window_size { window, width, height }`; Task 2's `getToolbarOpen`, `setToolbarOpenFlag`, `runToolbarCloseHandler`, `CAPSULE_WIDTH`, `BAR_WIDTH`.
- Produces: `resizeWindow(expanded: boolean): Promise<void>` (same signature, new width logic).
- Produces: `openToolbar(): void` — returns at once when `getMinimized()` or already open; otherwise `setToolbarOpenFlag(true)`, `void resizeWindow(false)`, then `try { void getCurrentWebviewWindow().setFocus().catch(() => {}); } catch {}`. The `try` matters: without a Tauri runtime (happy-dom) `getCurrentWebviewWindow()` throws synchronously (`useWindow.minimize-gate.test.ts:17-23`), and `.catch` only covers the rejection.
- Produces: `closeToolbar(): void` — returns at once when already closed; otherwise `runToolbarCloseHandler()`, `setToolbarOpenFlag(false)`, `void resizeWindow(false)`.
- Produces: `toggleToolbar(): void`.
- Produces: `useWindowFocus` with the same options type, no listener leak.

- [ ] **Step 1: Write the failing tests**

`useWindow.capsule-size.test.ts` (mock `@tauri-apps/api/core` `invoke` and `getCurrentWebviewWindow`, as `useWindow.minimize-gate.test.ts` does; reset both stores in `beforeEach`):
- Closed, no card, `resizeWindow(true)` → last invoke is `set_window_size` with `{ width: 320, height: 54 }`.
- Closed with a `[data-radix-popper-content-wrapper]` element in the DOM → still `{ width: 320, height: 54 }` for `resizeWindow(false)` and `resizeWindow(true)` (the closed rule runs before the popover early return).
- Closed with a recording card (no event) → `{ width: 320, height: 54 + 8 + cardHeight(card, true) }`.
- Open, `resizeWindow(true)` → `{ width: 500, height: 600 }`; open, no popover, `resizeWindow(false)` → `{ width: 500, height: 54 }`.
- Open with a popper wrapper in the DOM, `resizeWindow(false)` → no invoke (width never shrinks while open).
- Open with a card → height uses `cardHeight(card, false)`.
- `openToolbar()` with no popover → invoke `{ width: 500, height: 54 }` and `setFocus` called once. `openToolbar(); openToolbar(); closeToolbar()` → the last invoke is `{ width: 320, ... }` and a subscriber was notified exactly twice (Review Focus 2).
- `closeToolbar()` calls the registered close handler before the flag reads false (the handler records `getToolbarOpen()`; expect `true`).
- `openToolbar()` while `getMinimized()` → flag stays false, no invoke.

`useWindow.minimize-gate.test.ts`: change the expected command to `set_window_size` and assert the payload carries `width`; the gate test also covers `openToolbar()` while minimised (no invoke). The flag now defaults to closed, so:
- `beforeEach` calls `resetOverlayCapsuleForTests()`.
- The cases at `:43-47` (`resizeWindow(true)` → 600), `:98-110` (MutationObserver → `cardHeight(card, false)`) and `:114-119` (a popover still wins with 600) call `setToolbarOpenFlag(true)` first and expect `width: 500`.
- Each of those three gains a closed twin that expects `{ width: 320, height: 54 }`, or `54 + 8 + cardHeight(card, true)` with the card.

Focus leak test (in `useWindow.capsule-size.test.ts`): mock `onFocusChanged` to return a promise resolved after the hook unmounts; expect the resolved unlisten to be called once.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run src/tests/useWindow.capsule-size.test.ts src/tests/useWindow.minimize-gate.test.ts`
Expected: FAIL — `openToolbar` not exported; payload has no width.

- [ ] **Step 3: Implement**

`resizeWindow`, after the minimised gate:

```ts
const card = getMeetingCard();
if (!getToolbarOpen()) {
  const height = card ? BAR_HEIGHT + CARD_GAP + cardHeight(card, true) : BAR_HEIGHT;
  await invoke("set_window_size", { window, width: CAPSULE_WIDTH, height });
  return;
}
if (!expanded && isAnyPopoverOpen()) return;
// today's height rule, with cardHeight(card, false), and width BAR_WIDTH
```

`useWindowFocus`: use a `cancelled` flag as `completion/index.tsx:296-311` does, so an `unlisten` resolved after cleanup is called at once.

- [ ] **Step 4: Run to verify pass** — Step 2 command, PASS.

- [ ] **Step 5: Commit**

```bash
git add src/hooks/useWindow.ts src/tests/useWindow.capsule-size.test.ts src/tests/useWindow.minimize-gate.test.ts
git commit -m "feat(overlay): width follows the toolbar open flag"
```

---

### Task 4: Shortcuts — remove `system_audio`, rename `audio_recording`, Ctrl+\ only shows/hides

**Files:**
- Modify: `src/config/shortcuts.ts` (delete the `system_audio` entry at :45; rename `audio_recording`)
- Modify: `src/lib/storage/shortcuts.storage.ts` (`getShortcutsConfig`, :49-66)
- Modify: `src/hooks/useGlobalShortcuts.ts` (delete `systemAudioCallbackRef` :23, `registerSystemAudioCallback` :81-82 and its export :252, the `toggle-system-audio` listener :202-208 and its cleanup :124-126)
- Modify: `src/hooks/useShortcuts.ts` (drop `onSystemAudio` / `registerSystemAudioCallback`, :24-46)
- Modify: `src/hooks/useSystemAudio.ts` (delete the `registerSystemAudioCallback` effect at :747-755)
- Modify: `src-tauri/src/shortcuts.rs` (delete the `"system_audio"` arm :111 and `handle_system_audio_shortcut` :326-344; delete both `focus-text-input` emits in `handle_toggle_window` :212-214 and :247)
- Modify: `src/tests/shortcuts.window-owner.test.ts` if it asserts the old names
- Test: `src/tests/shortcuts.capsule.test.ts`

**Interfaces:**
- Produces: `getShortcutsConfig()` never returns a `system_audio` binding.
- Produces: the `focus-text-input` event is emitted only by `handle_focus_input` (Ctrl+Shift+I). Task 8 relies on this.

- [ ] **Step 1: Write the failing tests** in `shortcuts.capsule.test.ts`:
- With `localStorage[STORAGE_KEYS.SHORTCUTS]` holding `{ bindings: { system_audio: { key: "ctrl+shift+m", enabled: true } }, customActions: [] }`, `getShortcutsConfig().bindings` has no `system_audio` key.
- The default config has no `system_audio`; `audio_recording` has name "Record meeting", description "Start or stop recording the meeting" and keys `cmd+shift+a` / `ctrl+shift+a`.
- `useGlobalShortcuts` (mock `listen`) never subscribes to `toggle-system-audio`, and its return value has no `registerSystemAudioCallback`.
- Source pins (read with `fs.readFileSync` from `src-tauri/src/shortcuts.rs`): no `"system_audio"` string; the text of `fn handle_toggle_window` up to the next `fn ` contains no `focus-text-input`; `fn handle_focus_input` still contains it.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run src/tests/shortcuts.capsule.test.ts`
Expected: FAIL on each assertion.

- [ ] **Step 3: Implement** the deletions and rename listed under Files. In `getShortcutsConfig`, delete `system_audio` from the merged bindings before returning. Grep `src` and `src-tauri/src` for `system_audio`, `toggle-system-audio` and `registerSystemAudioCallback`; nothing outside tests may remain. The shortcuts settings page renders from the config list, so it loses the row with no further edit.

- [ ] **Step 4: Run to verify pass**

Run: `npx vitest run src/tests/shortcuts.capsule.test.ts src/tests/shortcuts.window-owner.test.ts && cd src-tauri && cargo check`
Expected: PASS; cargo check clean.

- [ ] **Step 5: Commit**

```bash
git add src/config/shortcuts.ts src/lib/storage/shortcuts.storage.ts src/hooks/useGlobalShortcuts.ts src/hooks/useShortcuts.ts src/hooks/useSystemAudio.ts src-tauri/src/shortcuts.rs src/tests/shortcuts.capsule.test.ts src/tests/shortcuts.window-owner.test.ts
git commit -m "feat(shortcuts): drop the system audio shortcut; rename Record meeting"
```

---

### Task 5: `useCompletion` — resize terms follow the open flag; user requests open the toolbar

**Files:**
- Modify: `src/hooks/useCompletion.ts`
- Modify: `src/tests/useCompletion.meeting-assist.test.tsx`
- Modify: every test file the whole-module-mock grep in Step 3 touches
- Test: `src/tests/useCompletion.capsule.test.tsx`

**Interfaces:**
- Consumes: Task 2 store (`getToolbarOpen`, `subscribeToToolbarOpen`, `setManualStartedAt`); Task 3 `openToolbar`.
- Produces: the returned `isPopoverOpen` is false whenever the toolbar is closed. `setIsContactPickerOpen(v)` and `setIsFilesPopoverOpen(v)` are stable wrappers: `true` calls `openToolbar()` first, in the same call. `micOpen` / `setMicOpen` stay in the return type (shared with `useChatCompletion`) but no longer size the window.

- [ ] **Step 1: Write the failing tests**

`useCompletion.capsule.test.tsx` renders the hook with `useCompletion.meeting-assist.test.tsx`'s non-window mocks, but does NOT mock `@/hooks/useWindow`: that file replaces the whole module with `{ useWindowResize }` (`useCompletion.meeting-assist.test.tsx:57-60`), which would leave `openToolbar` undefined and hide every `set_window_size` invoke. Mock only `invoke` (`@tauri-apps/api/core`) and `getCurrentWebviewWindow` (`@tauri-apps/api/webviewWindow`), and use the real `useWindow`. Tests:
- Toolbar closed, meeting mode, transcript lines arrive → `isPopoverOpen` false and the last `set_window_size` is `{ width: 320, height: 54 }`.
- Then `openToolbar()` → `isPopoverOpen` true and the last invoke is `{ width: 500, height: 600 }`; `closeToolbar()` → `{ width: 320, height: 54 }`.
- Closed with `state.error` set or `keepEngaged` true → still `{ width: 320, ... }`.
- Open with a streamed `response`, then `closeToolbar()` → `response` unchanged (no `reset()`); `openToolbar()` again → `isPopoverOpen` true.
- `toggleRecording()` (manual, provider configured) while closed: `micOpen` flips but the window stays `{ width: 320, height: 54 }`; after an open and a close it is still 320 × 54.
- `setIsContactPickerOpen(true)` while closed → `getToolbarOpen()` is true before the next render, and the resize after that render is `{ width: 500, height: 600 }`.
- `submit("hi")` while closed → `getToolbarOpen()` true and `setFocus` called. A rejected request while the user has closed the toolbar again → it reopens.
- The same "opens while closed" check for `captureScreenshot()`, `submitWithMeetingContext(...)`, and a `handleScreenshotSubmit` error (one test each), so every listed call site is pinned.
- No speech provider (`meetwingsApiEnabled` false, `selectedSttProvider.provider` empty): `toggleRecording()` while idle → `enableVAD` stays false, `getManualStartedAt()` stays null, `getToolbarOpen()` true and `state.error` is "Configure speech provider first". With a provider, the same call starts capture. Stopping is never blocked.
- Unmount while capturing → `getManualStartedAt()` is null.
- Capture edge: `setEnableVAD(true)` in meeting mode → `getManualStartedAt()` is a number; `setEnableVAD(false)` → `null`.

`useCompletion.meeting-assist.test.tsx`: change its `vi.mock("@/hooks/useWindow", ...)` to `async (importOriginal) => ({ ...(await importOriginal()), useWindowResize: () => ({ resizeWindow }) })`, so `openToolbar`/`closeToolbar` stay real, and add `vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "main", setFocus: vi.fn(async () => {}) }) }))` (the file mocks only `core` and `event` today, `:57-60`, `:107-110`). Tests that expect the panel to open on the first transcribed line now call `openToolbar()` first; add one test that it does not open while closed.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run src/tests/useCompletion.capsule.test.tsx src/tests/useCompletion.meeting-assist.test.tsx`
Expected: FAIL.

Step 4 also runs every test file the whole-module-mock grep (Step 3) touched.

- [ ] **Step 3: Implement**
- Read the flag in the hook: `const toolbarOpen = useSyncExternalStore(subscribeToToolbarOpen, getToolbarOpen)`.
- `isPopoverOpen` (:2210) becomes `toolbarOpen && (<today's expression>)`.
- The resize effect (:2236-2257) calls `resizeWindow(toolbarOpen && (isPopoverOpen || messageHistoryOpen || isFilesPopoverOpen || isContactPickerOpen))`; drop `micOpen` from the terms and the deps; add `toolbarOpen` to the deps. Keep the `targetCount` / `calendarBlockPresent` comments and deps.
- Wrap the two setters with `useCallback` so their identities stay stable (they are effect deps in `completion/index.tsx`).
- In the capture-edge effect (:1600-1644), set `setManualStartedAt(Date.now())` on the rising edge and `setManualStartedAt(null)` when capture stops. Do this before the async IIFE.
- Call `openToolbar()` synchronously at the start of `submit` (:982), `submitWithMeetingContext` (:1176) and `captureScreenshot` (:2332), and at each user-request error site that sets `state.error`: :1120 and :1158 (`submit`), :1390 (`submitWithMeetingContext`), :2099 (`handleScreenshotSubmit`).
- No-provider guard. The `audio_recording` shortcut reaches `toggleRecording` directly (`useCompletion.ts:2611`), past the disabled Record button, and the headless `Audio` no longer shows the "Speech Provider Configuration Required" popover (`Audio.tsx:147-206`). Take `meetwingsApiEnabled` and `selectedSttProvider` from `useApp()`, but evaluate the guard inside `toggleRecording`'s start branch with optional chaining, never at render. When `toggleRecording` would start capture and `!(meetwingsApiEnabled || selectedSttProvider?.provider)` (the expression `usePillRecordAction.ts:17` documents), it does not flip `enableVAD`; it calls `openToolbar()` and sets `state.error` to "Configure speech provider first". The stop direction is unchanged. Keep the render-time `enableVAD` read. Add `selectedSttProvider: { provider: "openai" }` and `meetwingsApiEnabled: false` to `APP_CONTEXT` in `useCompletion.meeting-assist.test.tsx` (:34-41), and to every other `@/contexts` mock of a test that renders `useCompletion` and starts capture, so their existing capture paths are not blocked by the guard.
- Clear the manual start on unmount with a separate `useEffect(() => () => setManualStartedAt(null), [])` in `useCompletion`. Not a cleanup on the capture-edge effect: its deps (`startNewConversation`, `syncMeetingKey`, `useCompletion.ts:1644`) can change mid-recording, its cleanup would then null the start, and the re-run returns early on `wasActive` (:1600-1603), leaving the clock blank.
- Whole-module mocks. Grep `src/tests` for `vi.mock("@/hooks/useWindow"` and `vi.mock("@/hooks",`. Today's hits include `useCompletion.responded-model`, `summarize-current-conversation.slice`, `odoo-target-new-chat-entry-points`, `useSystemAudio.clip-channel`, `useSystemAudio.new-conversation`, `AutoSpeechVad.errored`, `AutoSpeechVad.session-reuse` and `overlay-minimize-picker-dismiss`. In each factory whose subject now imports `openToolbar`/`closeToolbar`, switch to an `importOriginal` spread or add `openToolbar: vi.fn(), closeToolbar: vi.fn()`. A file switched to `importOriginal` also gets the `@tauri-apps/api/webviewWindow` mock above unless it already has one. Run each touched file.

- [ ] **Step 4: Run to verify pass** — Step 2 command, PASS.

- [ ] **Step 5: Commit**

```bash
git add src/hooks/useCompletion.ts src/tests/useCompletion.capsule.test.tsx src/tests/useCompletion.meeting-assist.test.tsx
git add -u src/tests   # the factories the whole-module-mock grep touched
git commit -m "feat(overlay): panels size the window only while the toolbar is open"
```

---

### Task 6: Headless meeting capture

**Files:**
- Modify: `src/pages/app/components/completion/AutoSpeechVad.tsx`
- Modify: `src/pages/app/components/completion/Audio.tsx`
- Modify: `src/tests/AutoSpeechVad.errored.test.tsx`, `src/tests/AutoSpeechVad.session-reuse.test.tsx` (if they query the button)
- Test: `src/tests/AutoSpeechVad.headless.test.tsx`

**Interfaces:**
- Consumes: Task 2 `setMicHealth`.
- Produces: `AutoSpeechVAD` renders `null` and publishes `{ listening: vad.listening, errored: Boolean(vad.errored) }` through `setMicHealth` in an effect. On mount it publishes `transcriptError: false`, and on unmount `{ listening: false, errored: false, transcriptError: false }`, so a failure from one recording never shows at the start of the next.
- Produces: in meeting mode `setMicHealth({ transcriptError: true })` on every failed segment:
  - the `onSpeechEnd` catch (`AutoSpeechVad.tsx:189-195`);
  - the no-provider and config-not-found early returns (`:112-134`), which already set `state.error`;
  - a resolved but unusable result: `fetchSTT` resolves most provider failures, such as an expired key, so this is the common failure. The existing branch at `:173-188` is the non-meeting one (it excludes meeting mode and calls `setState` at :187), so add a new meeting-mode branch after the `isUsableTranscription` block (:148): `else if (meetingAssistMode && addMeetingTranscript && transcription?.trim())`, which calls only `setMicHealth({ transcriptError: true })`. `state.setState` stays uncalled in meeting mode, as today. The `trim()` guard keeps a silent VAD segment (it resolves whitespace) from showing an error.
  A line that reaches `addMeetingTranscript` calls `setMicHealth({ transcriptError: false })`.
- Produces: `Audio` renders `AutoSpeechVAD` (same props, same `key`) only when `canUseVoice && enableVAD`, and nothing else: no mic `Popover`, no fallback mic `Button`, no guest-audio `Users` button. `useMeetingAudio` and `useSpeakerDiarization` stay as they are.

- [ ] **Step 1: Write the failing tests** in `AutoSpeechVad.headless.test.tsx` (mock `useMicVAD` as `AutoSpeechVad.errored.test.tsx` does):
- Renders no `button` element.
- `vad.listening: true` → `getMicHealth().listening` true; `vad.errored: "boom"` → `errored` true; unmount → both false.
- Meeting mode, the STT call throws → `transcriptError` true, `state.error` is set as today, and `getToolbarOpen()` stays false; the next successful line → `transcriptError` false.
- Meeting mode, `fetchSTT` resolves an unusable sentinel (e.g. `"Meetwings STT Error: 401"`) → `transcriptError` true, and `setState` is not called (keep the assertion at `AutoSpeechVad.errored.test.tsx:136-153`).
- Meeting mode, `fetchSTT` resolves `"   "` (silence, as `AutoSpeechVad.errored.test.tsx:179-192`) → `transcriptError` stays false.
- Transcript error, unmount, remount → `transcriptError` false.
- `Audio` with `enableVAD` false → the mocked `useMicVAD` is never mounted (it is `startOnLoad: true`, `AutoSpeechVad.tsx:100`, so a stray mount would open the mic); with `canUseVoice && enableVAD` it mounts once. Count mounts, not calls: a hook is called on every render. The mock runs `useEffect(() => { mounts += 1; return () => { unmounts += 1; }; }, [])`; assert `mounts === 0`, then `mounts === 1 && unmounts === 0`.
- `Audio` with `canUseVoice` true and `enableVAD` false renders no button; with `meetingAssistMode && enableVAD` it renders no element with title "Listening for guest audio".

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run src/tests/AutoSpeechVad.headless.test.tsx src/tests/AutoSpeechVad.errored.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement** per Interfaces. Keep the `vad.errored` toast effect. Remove imports the deletions leave unused (`Popover*`, `Button`, `MicIcon`, `Users`, `InfoIcon`, `LoaderCircleIcon`, `MicOffIcon`). `Audio` keeps destructuring only the props it still uses.

- [ ] **Step 4: Run to verify pass** — Step 2 command plus `src/tests/AutoSpeechVad.session-reuse.test.tsx`, PASS.

- [ ] **Step 5: Commit**

```bash
git add src/pages/app/components/completion/AutoSpeechVad.tsx src/pages/app/components/completion/Audio.tsx src/tests/AutoSpeechVad.*.test.tsx
git commit -m "feat(overlay): meeting capture runs headless and reports mic health"
```

---

### Task 7: Record, Stop and toggle controls

**Files:**
- Create: `src/pages/app/components/capsule/RecordControl.tsx`
- Create: `src/pages/app/components/capsule/ToolbarToggle.tsx`
- Create: `src/pages/app/components/capsule/index.ts`
- Modify: `src/pages/app/components/index.ts` (re-export `./capsule`)
- Test: `src/tests/capsule-controls.test.tsx`

**Interfaces:**
- Consumes: Task 2 `RecordingClock`, `getMicHealth`/`subscribeToMicHealth`, `getToolbarOpen`/`subscribeToToolbarOpen`; Task 3 `toggleToolbar`; `getShortcutsConfig`, `formatShortcutKeyForDisplay` from `src/lib/storage/shortcuts.storage.ts`.
- Produces: `RecordSlot({ recording, onToggle, disabledReason }: { recording: boolean; onToggle: () => void; disabledReason?: string })`.
  - Idle → Record button: dark fill, red dot, word "Record", `aria-label="Start recording"`, title `Start recording · <key>` where `<key>` is `formatShortcutKeyForDisplay(bindings.audio_recording.key)` read at render. Title is just `Start recording` when the binding is missing, disabled or empty. With `disabledReason` the button is `disabled` and the title is `disabledReason`.
  - Recording → a status slot: red dot + `<RecordingClock />`. It shows "Starting…" while `!listening && !errored`, "Mic error" while `errored`, and "Transcript error" while `transcriptError` (until the next line clears it). Error text uses the destructive colour.
- Produces: `StopButton({ onStop }: { onStop: () => void })` — red fill, white square, word "Stop", `aria-label="Stop recording"`.
- Produces: `ToolbarToggle()` — `aria-label="More tools"` and a `ChevronRight` icon while closed; `aria-label="Close tools"`, `aria-expanded="true"` and a `ChevronLeft` icon while open. `onClick={toggleToolbar}`.

- [ ] **Step 1: Write the failing tests** in `capsule-controls.test.tsx`:
- Idle: button named "Start recording" with text "Record"; title "Start recording · Ctrl+Shift+A" (whatever the formatter returns for `ctrl+shift+a`); clicking calls `onToggle`.
- Rebound key `ctrl+alt+r` in stored config → the title names it; key `""` → title "Start recording" (Review Focus 3).
- `disabledReason="Configure & verify Speech-to-Text"` → disabled with that title.
- Recording, health `{ listening: true }` → clock text `0:00`, no "Record" text. Health `{ listening: false, errored: false }` → "Starting…". `errored` → "Mic error". `transcriptError` → "Transcript error".
- No `svg` with the lucide mic class (`lucide-mic`, `lucide-mic-off`) in any state.
- `StopButton` named "Stop recording" with text "Stop" calls `onStop`.
- `ToolbarToggle`: closed → "More tools", no `aria-expanded="true"`; click → `getToolbarOpen()` true and the button is "Close tools" with `aria-expanded="true"`.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run src/tests/capsule-controls.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement** per Interfaces with the existing `Button` and lucide icons. The dot is a `span` with `bg-red-500` (Record) and `bg-white` square (Stop). Stop uses `variant="destructive"`.

- [ ] **Step 4: Run to verify pass** — Step 2 command, PASS.

- [ ] **Step 5: Commit**

```bash
git add src/pages/app/components/capsule src/pages/app/components/index.ts src/tests/capsule-controls.test.tsx
git commit -m "feat(overlay): Record, Stop and More tools controls"
```

---

### Task 8: Toolbar lifecycle — Esc layers, focus loss, close handler, open-edge resets

**Files:**
- Create: `src/hooks/useToolbarLifecycle.ts`
- Modify: `src/hooks/index.ts` (export it)
- Modify: `src/pages/app/components/completion/Files.tsx` (file-dialog flag)
- Test: `src/tests/useToolbarLifecycle.test.tsx`

**Interfaces:**
- Consumes: Task 2 store (`getToolbarOpen`, `subscribeToToolbarOpen`, `setToolbarCloseHandler`, `getFileDialogOpen`, `setFileDialogOpen`); Task 3 `openToolbar`, `closeToolbar`, `useWindowFocus`.
- Produces:

```ts
export interface ToolbarLifecycleInput {
  askExpanded: boolean;
  collapseAsk: () => void;          // clears picker/files flags itself (Task 9)
  input: string;
  isLoading: boolean;
  isScreenshotLoading: boolean;
  recording: boolean;
  messageHistoryOpen: boolean;
  setMessageHistoryOpen: (open: boolean) => void;
  isContactPickerOpen: boolean;
  isFilesPopoverOpen: boolean;
  setIsContactPickerOpen: (open: boolean) => void;
  setIsFilesPopoverOpen: (open: boolean) => void;
  setMeetingPanelHidden: (hidden: boolean) => void;
  setMeetingTranscriptHidden: (hidden: boolean) => void;
}
export function useToolbarLifecycle(i: ToolbarLifecycleInput): { escStep: () => void };
```

Behaviour:
- **Latest values in a ref.** Every handler below reads the latest input from a ref, so no listener re-subscribes on a keystroke or token.
- **Close handler.** Registered with `setToolbarCloseHandler` on mount, cleared on unmount. It sets the picker and files flags to false and `messageHistoryOpen` to false. It collapses Ask only when `askExpanded && input === "" && !isLoading`.
- **`escStep()`.** Returns at once when `!getToolbarOpen()`: a closed toolbar keeps a hidden expanded Ask as it was. Otherwise, when `askExpanded`, it calls `collapseAsk()`; else it calls `closeToolbar()`.
- **Window `keydown` Escape (bubble phase).** Ignore the event when the toolbar is closed, when `defaultPrevented`, or when `isContactPickerOpen`, `isFilesPopoverOpen` or `messageHistoryOpen` is set. Otherwise call `escStep()`.
- **`useWindowFocus.onFocusLost`.** A stable callback. It calls `closeToolbar()` only when the toolbar is open and none of these hold:
  - `input !== ""`;
  - `isLoading`;
  - `isScreenshotLoading`;
  - `getFileDialogOpen()`;
  - `messageHistoryOpen`;
  - `isContactPickerOpen`;
  - `isFilesPopoverOpen`.
- **`onFocusGained`.** Calls `setFileDialogOpen(false)`.
- **Open edge.** A `useLayoutEffect` keyed on the store flag runs on the false→true edge. It calls `setMeetingPanelHidden(false)`, and `setMeetingTranscriptHidden(false)` only when `recording`.
- **`Files.tsx`.** Calls `setFileDialogOpen(true)` right before each `fileInputRef.current?.click()` (both sites, `Files.tsx:24` and `:38`). It calls `setFileDialogOpen(false)` in the input's `change` handler and in a `cancel` listener on the input.
- **Setup incomplete.** `Completion` is not mounted then (`src/pages/app/index.tsx:204-230`), but "›" still opens the toolbar. Export `IDLE_LIFECYCLE_INPUT: ToolbarLifecycleInput` from `useToolbarLifecycle.ts`: `askExpanded` false, empty input, every flag false, every callback a no-op. Task 9 mounts it in the setup-incomplete branch, so Esc and click-away close the toolbar there too. Only one lifecycle is mounted at a time.

- [ ] **Step 1: Write the failing tests** in `useToolbarLifecycle.test.tsx` (render the hook with a mutable props object; mock `onFocusChanged` to capture the handler):

Esc:
- Esc with Ask expanded → `collapseAsk` called and the toolbar stays open.
- Esc again (Ask collapsed) → the toolbar closes.
- Esc with `isContactPickerOpen` true → nothing.
- Esc whose event was `preventDefault()`ed → nothing.
- Esc with `isFilesPopoverOpen` true → nothing; with `messageHistoryOpen` true → nothing.
- Toolbar closed with Ask expanded (a held draft): Esc and a direct `escStep()` → `collapseAsk` not called.
- `escStep()` called directly (the panel's path) → the same one-layer behaviour.

Focus loss:
- Blur with each hold set in turn → the toolbar stays open: input "draft", `isLoading`, `isScreenshotLoading`, `setFileDialogOpen(true)`, `messageHistoryOpen`, picker, files.
- Blur with only `recording` and transcript lines → it closes.
- Rerendering with new `input` values does not call `onFocusChanged` again (no re-subscribe).
- `setFileDialogOpen(true)`, then a focus-gained event → `getFileDialogOpen()` false.
- With `IDLE_LIFECYCLE_INPUT`: open, Esc → closed; open, blur → closed.

File dialog (`Files.tsx`, in the same test file): with no files, clicking Attach → `getFileDialogOpen()` true; a `change` on the hidden input → false; again true, then a `cancel` event → false. With files, "Add more" (`Files.tsx:24`) → true.

Close handler:
- `closeToolbar()` with picker, files and message history set → all three setters receive `false`.
- `closeToolbar()` with Ask expanded and empty → `collapseAsk` is called. With text, or while loading, it is not, and the input value is unchanged.

Open edge:
- `openToolbar()` → `setMeetingPanelHidden(false)`, and `setMeetingTranscriptHidden(false)` only when `recording`.
- `openToolbar()` while already open → no second call.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run src/tests/useToolbarLifecycle.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement** per Interfaces.

- [ ] **Step 4: Run to verify pass** — Step 2 command, PASS.

- [ ] **Step 5: Commit**

```bash
git add src/hooks/useToolbarLifecycle.ts src/hooks/index.ts src/pages/app/components/completion/Files.tsx src/tests/useToolbarLifecycle.test.tsx
git commit -m "feat(overlay): toolbar closes on Esc and click-away, one layer at a time"
```

---

### Task 9: Capsule layout — page and `Completion`; Ask tools inside the field

**Files:**
- Modify: `src/pages/app/index.tsx`
- Modify: `src/pages/app/components/completion/index.tsx`
- Modify: `src/pages/app/components/completion/Input.tsx`
- Modify: `src/hooks/useSystemAudio.ts` (drop `resizeWindow(shouldOpenPopover)` at :737)
- Modify: `src/tests/completion-ask-box.test.tsx`, `src/tests/hidden-and-minimized.test.tsx`, `src/tests/overlay-minimize-keeps-mounted.test.tsx`, `src/tests/overlay-minimize-picker-dismiss.test.tsx`, `src/tests/overlay-minimize-rehydrate.test.tsx`
- Test: `src/tests/overlay-capsule.test.tsx`

**Interfaces:**
- Consumes: Tasks 2, 3, 5, 6, 7 and 8.
- Produces: `Input` gains `askTools?: ReactNode`, rendered at the right end of the expanded Ask field. It sits inside a container that also holds the input, but outside `PopoverTrigger`, so a click on a tool never toggles the answer popover. `Input`'s `PopoverContent` gains `onEscapeKeyDown={(e) => { e.preventDefault(); onEscapeStep(); }}` via a new prop `onEscapeStep: () => void`. The `Popover`'s `open` stays the `isPopoverOpen` prop; Task 5 already ANDs it with the flag.

**Page (`index.tsx`):**
- **Read the flag.** `const toolbarOpen = useSyncExternalStore(subscribeToToolbarOpen, getToolbarOpen)`.
- **Remove.** `SystemAudio`, the `AudioVisualizer`/`StatusIndicator` branch (:235-254) and the WingIcon settings button (:269-276). Remove the now-unused imports.
- **`useSystemAudio` stays mounted without its UI.** Its popover effect still calls `resizeWindow(shouldOpenPopover)` (`useSystemAudio.ts:736-737`), which would grow an open toolbar to 600 px with nothing in it. Delete that call; keep `setIsPopoverOpen`. Remove `resizeWindow` from that effect's deps (`:744`), drop the `useWindowResize()` call, and drop the import if it becomes unused.
- **Settings button.** A lucide `Settings` icon button, `title="Open Settings"`, `aria-label="Open settings"`.
- **Setup incomplete.** Render `[RecordSlot disabled]` · `[Open setup]` · `[ToolbarToggle]`, plus `<SetupToolbarLifecycle />`, a component local to `index.tsx`: `function SetupToolbarLifecycle() { useToolbarLifecycle(IDLE_LIFECYCLE_INPUT); return null; }` (Task 8). It renders only in this branch, so it never runs beside `Completion`'s lifecycle.
  - `disabledReason` is today's "Configure & verify …" string, selected exactly as at :212-218.
  - The setup row's long text block goes. "Open Setup" stays a `size="sm"` outline button.
- **Setup complete.** `Completion` renders the capsule slots and the toolbar-only slots (below). The page then renders the settings button, `Updater`, `DragButton` and Minimize.
  - Each page-level toolbar-only element sits in a wrapper whose class is `hidden` while `!toolbarOpen`. With setup incomplete, the open toolbar holds only `Updater`, `DragButton` and Minimize.
- **`handleMinimize`.** Call `setMinimized(true)`, then `closeToolbar()`, synchronously and before the invoke. `resizeWindow` is gated, so this only clears the flag and runs the close handler.
- **Rehydrate effect (:107-123).** The not-minimised branch calls `void resizeWindow(false)`. The minimised branch is unchanged.
- **Card.** `<MeetingCard card={card} compact={!toolbarOpen} />`.

**`Completion` (`completion/index.tsx`):**
- **Close and collapse.** `collapseAsk` clears the picker and files flags first, then `setAskExpanded(false)`. Call `useToolbarLifecycle({...})` and pass `escStep` to `Input` as `onEscapeStep`. Its unmount (setup becoming incomplete while open) clears the close handler; the page's `SetupToolbarLifecycle` takes over in the same commit.
- **`focus-text-input` listener.**
  - Returns at once when `getMinimized()` (Review Focus 1).
  - Otherwise calls `openToolbar()` and then `expandAskRef.current()`.
  - The open-edge resets come from Task 8, so this listener does not call the hidden setters itself.
- **Pill data effect (:227-250).** Writes only `segmentCount`, `lastLine` and `recording`; drop `status` (Task 11 removes the field). Drop `systemAudio.error`/`capturing` from its deps.
- **Order.** `canRecord` is today's `Boolean(meetwingsApiEnabled || selectedSttProvider.provider)`. The slots render in this order:
  1. `RecordSlot` (`recording={completion.recording}`, `onToggle={completion.toggleRecording}`, `disabledReason` "Configure speech provider first" when `!canRecord`).
  2. `MeetingLogStrip` or `ContactPicker`, as today; the picker is still omitted when `hidePicker || askExpanded`.
  3. `StopButton` when `completion.recording` (`onStop={completion.toggleRecording}`).
  4. `ToolbarToggle`.
  5. `<Audio {...completion} />`. It renders nothing visible and stays at this fixed position in every state.
  6. The toolbar-only group: `Input` (with `askTools`), then `Screenshot` and `Files` while `!askExpanded`. The group's wrapper is `hidden` while `!toolbarOpen`.
- **Ask tools.** While `askExpanded`, `askTools` is `<><Screenshot {...completion} /><Files {...completion} /></>`. Each component appears once in the tree at a time.
- **Width.** The capsule's contact chip truncates (`min-w-0`) so the four capsule slots fit in 320 px. When Ask is expanded, the contact chip is gone and `Input` is `flex-1`.

- [ ] **Step 1: Write the failing tests** in `overlay-capsule.test.tsx`.

Mocks. `hidden-and-minimized.test.tsx` stubs `Completion` (`:50`), mocks `lucide-react` with two icons (`:58-61`) and mocks `@/pages/app/components` (`:48-54`) and `@/hooks` (`:65-77`), so none of the capsule renders there. This test instead:
- renders the real page and the real `Completion`, `Input`, `Audio` and capsule controls;
- uses the real `lucide-react`;
- mocks `useCompletion` and `useApp` with return objects built from the fields `Completion` and the page read;
- mocks `useSetupStatus` and `useMeetingLog`, whose return values each state test sets ("Setup incomplete" and the "Log hold" states need them, `src/pages/app/index.tsx:10-17,36-41,107-123`);
- mocks Tauri (`invoke`, `listen`, `getCurrentWebviewWindow`, `onFocusChanged`), `useMicVAD`, and the heavy leaves `hidden-and-minimized` also stubs (`Updater`, the meeting-card hosts).

The existing page tests (`hidden-and-minimized`, `overlay-minimize-*`) keep their stubs but their factories gain what the new page imports: `RecordSlot`, `StopButton`, `ToolbarToggle` and `RecordingClock` in the components mock, `Settings` in the `lucide-react` mock, and `closeToolbar`, `resizeWindow: vi.fn()` (the page's rehydrate effect calls it; the existing `.catch` would hide the throw), `useToolbarLifecycle` and `IDLE_LIFECYCLE_INPUT` in the `@/hooks` mock. Prefer an `importOriginal` spread where the factory allows it.

One test per state:

Per-state tests:
- **Setup incomplete.** Record is disabled with the setup title, and "Open setup" is visible.
- **Idle.** Record, the contact chip and "More tools" are visible. The Ask, screenshot, attach, settings, drag and minimise controls are inside an element with class `hidden`.
- **Recording.** The clock and "Stop recording" are visible; "Start recording" is absent; no mic icon.
- **Log hold.** The strip and Record are both visible.
- **Log hold with a new recording.** The strip, clock and Stop are all visible.
- **Ask open via `focus-text-input`.** `getToolbarOpen()` is true, the input is focused, and the screenshot and attach buttons are descendants of the Ask field's container.
- **Setup incomplete, opened.** "More tools" → open; Esc → closed. Open again; a focus-lost event → closed.

Global absences, in every state:
- No element with title "Start system audio capture".
- No guest-audio button.
- No WingIcon settings button.
- Exactly one attach button and one screenshot button in the document.

Mounting (mount and unmount counters on the mocked `useMicVAD`, which runs `useEffect(() => { mounts += 1; return () => { unmounts += 1; }; }, [])`; a call counter would count renders):
- `enableVAD` false → `mounts === 0` in every state.
- `enableVAD` true, then idle → open → Ask expanded → closed → open again → `mounts === 1 && unmounts === 0` across the whole run.

Esc through the answer:
- Toolbar open, Ask expanded, a response showing in the answer popover. One Esc → Ask collapses and the toolbar stays open. A second Esc → the toolbar closes.

Stop wiring:
- Stop calls `toggleRecording` for a manual recording.
- Stop also calls it for one started via `useMeetingAutoRecord`'s path (`setEnableVAD(true)` with an active auto recording). Assert `setEnableVAD(false)` results.

Toolbar open/close:
- "More tools" → the last `set_window_size` is `{ width: 500, height: 54 }` and the toolbar-only wrapper loses `hidden`.
- Typing a draft, then Esc twice, then "More tools" again → the draft is still in the input.
- `focus-text-input` while `getMinimized()` → `getToolbarOpen()` false and Ask not expanded.

Minimise and reload:
- Minimise while open, then restore through `MinimizedPill`'s path → `getToolbarOpen()` false and the last `set_window_size` has `width: 320`.
- Rehydrate with `is_overlay_minimized` false → a `set_window_size` with `width: 320`.
- Rehydrate with it true → `minimize_overlay` with pill dims and no `set_window_size`.

`completion-ask-box.test.tsx`:
- Screenshot and attach now render inside the expanded field.
- A click on either does not fold Ask (focus-within).
- Ask does not fold while `isScreenshotLoading`.
- `collapseAsk` leaves both popover flags false.
- Attach from inside the field with no files: blur the window and advance 300 ms while `getFileDialogOpen()` is true → Ask stays expanded and the hidden file input is the same element as before.

The `hidden-and-minimized` / `overlay-minimize-*` tests: update selectors that found the WingIcon, the mic or headphones button, or expected 500 px after a restore.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run src/tests/overlay-capsule.test.tsx src/tests/completion-ask-box.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement** per the bullets above.

In `Input.tsx`, the auto-collapse effect (:85-111):
- Add `isScreenshotLoading` to the guards and deps.
- Add `fileDialogOpen = useSyncExternalStore(subscribeToFileDialogOpen, getFileDialogOpen)` to the guards and deps. The file dialog blurs the window; without this guard the empty Ask folds after 300 ms, `Files` moves from `askTools` to the toolbar group and remounts, and its detached `<input type=file>` never fires `onChange`.
- Replace the input's `onFocus`/`onBlur` with handlers on the field container. `onBlur` sets `focused` false only when `relatedTarget` is outside the container.
- The fire-time check becomes `!containerRef.current?.contains(document.activeElement)`.

- [ ] **Step 4: Run to verify pass**

Run: `npx vitest run src/tests/overlay-capsule.test.tsx src/tests/completion-ask-box.test.tsx src/tests/hidden-and-minimized.test.tsx src/tests/overlay-minimize-keeps-mounted.test.tsx src/tests/overlay-minimize-picker-dismiss.test.tsx src/tests/overlay-minimize-rehydrate.test.tsx src/tests/overlay-meeting-targets-survive.test.tsx src/tests/completion-calendar-wiring.test.tsx src/tests/completion-notion-picker.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/pages/app/index.tsx src/pages/app/components/completion/index.tsx src/pages/app/components/completion/Input.tsx src/hooks/useSystemAudio.ts src/tests/overlay-capsule.test.tsx src/tests/completion-ask-box.test.tsx src/tests/hidden-and-minimized.test.tsx src/tests/overlay-minimize-*.test.tsx
git commit -m "feat(overlay): capsule layout that opens into the toolbar"
```

---

### Task 10: Cards — no Stop, compact while closed, shared clock

**Files:**
- Modify: `src/pages/app/components/MeetingCard.tsx`
- Modify: `src/lib/meeting-cards.store.ts` (`cardHeight`, :282-303)
- Modify: `src/tests/meeting-card.test.tsx`, `src/tests/meeting-card-window.test.tsx`, `src/tests/meeting-cards.store.test.ts`, `src/tests/overlay-capsule.test.tsx`

**Interfaces:**
- Consumes: Task 2 `RecordingClock`.
- Produces: `cardHeight(recording, false)` returns `c.event ? 100 : 48`. The old values were 124 and 72; the 24 px `h-6` Stop row is gone. Compact heights are unchanged.

- [ ] **Step 1: Update the tests first**
- `meeting-card.test.tsx`: the recording card (compact and full) has no button named "Stop". The timer (`data-testid="meeting-card-timer"`) shows `formatElapsed` output: `0:03` after 3 s, not `00:03`.
- `meeting-cards.store.test.ts`: `cardHeight` of the full recording card is 48 without an event and 100 with one.
- `meeting-card-window.test.tsx`: no longer imports or clicks the card's Stop. Window sizing expectations use the closed rule (`width: 320`, compact height) unless the test opens the toolbar.
- `stopActiveRecording` keeps its own store test. Only the button goes.
- `overlay-capsule.test.tsx` (Task 9's file) gains: exactly one element named `/Stop/` in the document while a recording card shows. In this test the mocked `useMeetingCardHost` returns `{ kind: "recording", recordingId: 1, app: "google-meet", startedAt: Date.now(), event: null }` and the real `MeetingCard` renders; otherwise no card shows (Task 9 stubs the host to `null`, as `hidden-and-minimized.test.tsx:75` does) and the assertion is vacuous. It lives here, not in Task 9, because the card's Stop exists until this task.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run src/tests/meeting-card.test.tsx src/tests/meeting-cards.store.test.ts src/tests/meeting-card-window.test.tsx src/tests/overlay-capsule.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**
- Delete the `stop` element and both of its uses (:89-99, :137, :153).
- Delete `useElapsed` and render `<RecordingClock />` inside the timer span. Keep the `data-testid`.
- Drop the unused `stopActiveRecording` import.
- Update `cardHeight` and its comment.

- [ ] **Step 4: Run to verify pass** — Step 2 command, PASS.

- [ ] **Step 5: Commit**

```bash
git add src/pages/app/components/MeetingCard.tsx src/lib/meeting-cards.store.ts src/tests/meeting-card*.test.ts* src/tests/overlay-capsule.test.tsx
git commit -m "feat(overlay): the capsule's Stop is the only Stop"
```

---

### Task 11: Corner pill — words, widths, recording dot

**Files:**
- Modify: `src/lib/overlay-minimize.store.ts` (`PILL_DIMENSIONS`, `OverlayPillData`)
- Modify: `src/pages/app/components/MinimizedPill.tsx`
- Modify: `src/tests/minimized-pill.test.tsx`, `src/tests/usePillRecordAction.test.tsx`, `src/tests/overlay-minimize.store.test.ts`, `src/tests/settings-page.overlay-pill.test.tsx` (if it pins widths)

**Interfaces:**
- Consumes: Task 2 `RecordingClock`.
- Produces: `PILL_DIMENSIONS` = `status-count` 260×40, `icon-only` 84×52, `status-last-line` 432×48. Each width holds the widest state, `1:02:04 ■ Stop`.
- Produces: `OverlayPillData` = `{ segmentCount: number; lastLine: string; recording: boolean }`; the `status` field is deleted.

- [ ] **Step 1: Update the tests first**

`minimized-pill.test.tsx`:
- The status dot has `bg-red-500` when `recording` and `bg-gray-400` when idle.
- The dot stays grey while idle even with the app's `systemAudio.capturing` true or an error set.
- `status-count` and `status-last-line` show `● Record` idle and the clock + `■ Stop` while recording.
- `icon-only` shows icons only, with `aria-label` "Start recording" / "Stop recording".

Other test files:
- `overlay-minimize.store.test.ts`: assert the new `PILL_DIMENSIONS`. `pillWindowSize` returns those widths for all three styles; with a card, width is `max(pill, 300)`.
- `usePillRecordAction.test.tsx`: update only for the removed `status` field.
- One store, one string: with a recording card showing and the pill rendered, the pill's clock, the card's timer and the capsule's `RecordingClock` show the same text after `vi.advanceTimersByTime(65_000)` (`1:05`).

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run src/tests/minimized-pill.test.tsx src/tests/overlay-minimize.store.test.ts src/tests/usePillRecordAction.test.tsx src/tests/settings-page.overlay-pill.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement.**
- The dot class follows `pillData.recording`; delete `STATUS_DOT_COLORS`.
- The record button renders words for the two text styles: `● Record`, or `<RecordingClock /> ■ Stop`. It renders icons for `icon-only`.
- `aria-label` is "Start recording" / "Stop recording". Title is "Start recording" / "Stop recording".
- Delete every remaining `status` write. Task 9 already changed `Completion`; grep for `status:` writers.

- [ ] **Step 4: Run to verify pass** — Step 2 command, PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/overlay-minimize.store.ts src/pages/app/components/MinimizedPill.tsx src/tests/minimized-pill.test.tsx src/tests/overlay-minimize.store.test.ts src/tests/usePillRecordAction.test.tsx src/tests/settings-page.overlay-pill.test.tsx
git commit -m "feat(overlay): pill says Record and Stop; dot follows the recording"
```

---

### Task 12: Whole-branch check

**Files:** none new.

- [ ] **Step 1:** Run `npx tsc --noEmit`, and `npm run lint` if it exists. Expected: clean.
- [ ] **Step 2:** Run every test file this branch added or changed:

```bash
git diff --name-only --diff-filter=d origin/main...HEAD -- '*.test.*'
```

Pass that list to `npx vitest run`. Then run `cd src-tauri && cargo test`. Expected: PASS.
- [ ] **Step 2b: Full suite.** Unchanged tests can break too: the command rename, the new `openToolbar` import under whole-module mocks, the removed `registerSystemAudioCallback`, the pill labels. Run `npx vitest run` and list the failing files. For each, run the same file on `main` (`git worktree add ../mw-main origin/main`, symlink `node_modules` into it, `npx vitest run <file>` there). Fix every failure `main` does not also have. A failure `main` shares is pre-existing: note it in the PR, do not fix it here.

- [ ] **Step 3:** Grep for each leftover. Expected: no hits outside tests, docs and the untouched `speech/*` / `useSystemAudio` internals.
  - `set_window_height`
  - `system_audio`
  - `toggle-system-audio`
  - `registerSystemAudioCallback`
  - `Toggle voice input`
  - `WingIcon` (in `src/pages/app/index.tsx`)
  - `micOpen ||`
  - `STATUS_DOT_COLORS`
  - `resizeWindow(shouldOpenPopover)` — no hits anywhere, `useSystemAudio.ts` included
- [ ] **Step 4:** Commit any fix-ups with `git commit -m "chore(overlay): tidy capsule leftovers"`. Skip this step if nothing changed.
