# Overlay capsule: a small status capsule that opens into the toolbar

Date: 2026-12-14. Branch: `claude/upbeat-brown-ddg4wt`.
Mockups: the "Meetwings overlay bar redesign" design canvas, board
"Concept D · Ambient capsule" (https://claude.ai/artifact/CkK84xKRAuXyuuSK4hPnk9).

## Why

A colleague could not work out how to start a recording by hand. On today's
overlay bar (`src/pages/app/index.tsx`) every control is an unlabelled black
square of equal weight:

1. The first button, headphones, starts "live answers" (`useSystemAudio`), not a
   recording. Its hover text is "Start system audio capture". It cannot run
   alongside a meeting recording, and auto-record never uses it since meeting
   mode became always-on (`decideOnDetected` in
   `src/lib/functions/meeting-auto-record.ts` only returns `"start"` when
   `meetingMode` is false).
2. The mic button (`completion/Audio.tsx`, `AutoSpeechVad.tsx`) is what records
   the meeting (mic + call audio), but the icon says "my microphone" and the hover
   text still says "Toggle voice input".
3. While recording it turns red with a crossed-out mic, which reads as "muted".
4. A disabled "people" button appears while recording (guest-audio indicator).
5. The blue wing logo is the Settings button.

The user picked Concept D from four mockups: at rest the overlay is a small
capsule that shows only the state and the one next action; a click opens it into
the full toolbar.

## Goals

- **G1. Record is findable in about 3 seconds.** At rest the first slot is a word:
  "Record". Ctrl+Shift+A (Cmd+Shift+A) still toggles it.
- **G2. Recording is unmistakable and its control reads as an action.** While
  recording: red dot + running clock, and a red "Stop" button with the word. No
  mic icon anywhere.
- **G3. Small at rest.** The capsule window is about 320 × 54 px, so it stays clear
  of faces on a call.
- **G4. Everything else is one click away.** Clicking the "›" (More tools) button
  opens the full toolbar; it closes on click-away, Esc, or "›" again.
- **G5. One family.** Capsule, opened toolbar and corner pill share slot order,
  words and colours.
- **G6. The headphones button and its shortcut are gone,** and nothing can start
  live answers from the overlay any more.

## Non-goals

- Deleting the live-answers code (`useSystemAudio`, `src/pages/app/components/speech/*`,
  auto-record's transcribing branch). It becomes unreachable here; deleting it is a
  separate cleanup. Only its shortcut paths go now (see "Removed").
- Hover-to-open. The user chose click.
- Changing the contents of the Ask answer panel, the live transcript panel or the
  quick actions. Only when they show changes (see "Live transcript"), and where
  screenshot/attach sit.
- A countdown on the logging strip ("Summary sends in 5 s" in the mockup).
- New colours or a dark-theme redesign. Use the existing theme tokens; dark theme
  must keep working with them.
- The calendar-warning, first-run offer and "call ended" card designs beyond width
  and the Stop removal below.

## Anti-goals (a failure even if it technically works)

- Any state in which the user cannot see how to start or stop a recording.
- A recording control that reads as mute.
- Live answers capturing audio with no visible sign of it.
- Closing the toolbar throws away a half-typed question or an answer being streamed.
- The capsule window keeping an invisible area that blocks clicks on the app under it.
- Regressing the invariants already guarded in this code: auto-record ownership of
  the mic (`toggleRecording` in `useCompletion.ts`), the minimise gates
  (`getMinimized()` in `useWindow.ts`, `OverlayMinimizeState` in Rust), popover
  flags stranded open when their trigger unmounts (see the comments in
  `completion/index.tsx`).

## Constraints

- Tauri transparent, always-on-top window with no click-through. The window must be
  exactly as wide as what it shows, so its width must follow the state.
- The width is fixed today: `BAR_WIDTH = 500.0` in `src-tauri/src/window.rs`;
  `set_window_height` only takes a height. `minimize_overlay` / `restore_overlay`
  snapshot and restore a full rect, so width round-trips there: minimising from the
  open 500 px toolbar would restore a 500 px window unless the restore re-derives the
  width (see "Minimise and restore").
- The overlay window is created with `"focus": false` and `"acceptFirstMouse": true`
  (`src-tauri/tauri.conf.json`), so clicking it does not necessarily focus it.
- `tauri::Window::set_size` keeps the top-left corner, so growing the window grows it
  to the right and down. `keep_window_on_screen` already pulls it back on screen.
- `BAR_HEIGHT = 54` is used by cards, resize math and the Rust fallback. Keep it.
- Windows is the primary platform; macOS must keep working.
- The project has a Vitest suite (`src/tests`, `npm test`). Tests that assert the old
  structure must be updated, not skipped.

## Approaches considered

1. **Restyle in place (chosen).** Keep the overlay page, `Completion` and all hooks;
   rearrange the existing pieces into a capsule layout and an opened layout behind
   one `open` flag; teach the window to take a width. Keeps auto-record, minimise,
   logging and resize behaviour as they are.
2. **New capsule component tree.** Build fresh Capsule/Toolbar components and
   re-thread the hooks into them. Cleaner on paper, but re-wires ~30 contact-picker
   props and the popover/resize flags that past bugs came from. More risk for the
   same result.
3. **Fixed-width window, capsule drawn inside it.** Rejected: the transparent rest of
   the 500 px window would block clicks on the call window under it.

The user handed over the how; approach 1 is the builder's call, recorded here.

## Design

### Sizes

| State | Window width | Height |
|---|---|---|
| Capsule (closed) | 320 px (`CAPSULE_WIDTH`) | 54, plus card above, as today |
| Toolbar open | 500 px (`BAR_WIDTH`) | as today (`resizeWindow`) |
| Minimised pill | `PILL_DIMENSIONS`, widened for the words below | as today |

There is no "closed capsule inside a 500 px window" state: opening any popover or
panel from the closed capsule (the contact chip, Ask) opens the toolbar first, so the
window never carries an invisible strip. A popover that is hidden while its flag is
set (today `micOpen`'s hidden popover) must not widen or grow the window.

**While the toolbar is closed the window is always `CAPSULE_WIDTH` ×
`BAR_HEIGHT + CARD_GAP + cardHeight(card, true)` when a card shows (`BAR_HEIGHT`
alone otherwise), whatever else is set.** `resizeWindow` applies this closed rule
first, before its `isAnyPopoverOpen()` early return and regardless of `expanded`
(`useWindow.ts:37-39`), so a mounted popper wrapper can never hold a closed window
large. Every term of today's resize check (`isPopoverOpen` with `state.response`,
`state.error`, `keepEngaged`, `isLoading`, `hasMeetingTranscript`; and
`isContactPickerOpen`, `isFilesPopoverOpen`, `messageHistoryOpen` in the resize
effect, `useCompletion.ts:2210-2247`) counts only while the toolbar is open, and the
Ask answer popover's controlled `open` (`Input.tsx:144`) is ANDed with the open flag
too. `micOpen` is dropped from the resize terms entirely: `toggleRecording` sets it
(`useCompletion.ts:2472`) while its popover is hidden, so it never sizes the window.
A controlled `open` change does not fire `onOpenChange`, so closing does not call
`reset()` and the answer is kept for the next open.

### State ownership

- The `open` flag lives in a module store (like `overlay-minimize.store.ts`), read in
  React with `useSyncExternalStore`, exactly as `getMinimized()` is. It cannot be
  React state in `useCompletion`: `resizeWindow` is module-level and is called with no
  render scope (the MutationObserver, the mouseup handler, the pill's restore at
  `MinimizedPill.tsx:75`), and the page's own controls in `index.tsx` sit outside
  `Completion`. `resizeWindow` reads the flag at call time; the store is the only
  source of the window width. Every change of the flag calls `resizeWindow` (from
  the store setter, or with `open` in the resize effect's deps): opening by "›"
  changes no other resize term, and the CSS `hidden` toggles do not wake the
  MutationObserver, which filters on `data-state` (`useWindow.ts:95-100`).
- The recording start time is published through a store too, so the capsule, the
  card and the pill read one value (see "Clock").

### What each state shows (left to right)

Capsule, closed:

| State | Slots |
|---|---|
| Setup not complete | `[● Record]` disabled (hover text names what is missing, reusing today's "Configure & verify …" strings) · `[Open setup]` · `[›]` |
| Idle | `[● Record]` · contact chip ("Who are you meeting?" or the picked name, +N for more, truncates) · `[›]` |
| Recording | red dot + clock (`12:04`) · contact chip · `[■ Stop]` red · `[›]` |
| After a call (log hold, `HOLD_MS` = 30 s) | `[● Record]` (or the clock and Stop if a new recording starts) · "Logging to Anna Berg" · `[Undo]` · `[›]` |

The logging strip replaces only the contact chip, as `MeetingLogStrip` does today, so
Record or Stop stays visible through the 30 s hold (builder's call, from the first
anti-goal; the mockup's whole-capsule strip would hide them).

Toolbar, open: the capsule's slots, then `[Ask]` · screenshot · attach · settings
(lucide gear, replaces the wing logo) · updater button when it shows · drag handle ·
minimise. The "›" turns into a close chevron with `aria-expanded="true"`. In the
setup-not-complete state the open toolbar holds only the updater, drag handle and
minimise, as today's setup row does.

Ask open (from the toolbar or Ctrl+Shift+I): the record slot/clock and Stop stay;
the Ask field takes the contact chip's and tools' room; **screenshot and attach move
inside the Ask field, at its right end** (today they are hidden while Ask is
expanded; Ask still submits on Enter, no Send button is added); the answer, live
transcript and quick actions show below as today.

Ask collapse rules that follow from the in-field buttons:

- The 300 ms auto-collapse (`Input.tsx:85-111`) treats focus anywhere inside the Ask
  field's container (input, screenshot, attach) as focused, so clicking an in-field
  button does not fold Ask mid-click.
- `isScreenshotLoading` is added to the auto-collapse guards.
- Every path that collapses Ask (Esc, `collapseAsk`, closing the toolbar, minimise)
  clears `isContactPickerOpen` and `isFilesPopoverOpen` first, as `expandAsk` does
  today (`completion/index.tsx:281-288`); `collapseAsk` does not do this yet.
- Closing the toolbar collapses Ask when it is empty and idle; with text or a
  streaming answer it stays expanded (hidden with the toolbar) and comes back as it
  was on the next open.

Record button: dark fill, red dot, word "Record"; `aria-label="Start recording"`,
hover text "Start recording · <bound key>", where the key is read from the shortcut
config for `audio_recording` (users can rebind it), not hard-coded. Stop button: red
fill, white square, word "Stop"; `aria-label="Stop recording"`. The VAD "user
speaking / transcribing" spinners leave the record button; showing them elsewhere is
not required.

Wiring:

- Record and Stop are labelled from `recording` (`meetingCaptureActive`, the intent)
  and both call `toggleRecording` from `useCompletion`, the same path as
  Ctrl+Shift+A. Never reuse AutoSpeechVAD's button handler: it toggles on
  `vad.listening` (`AutoSpeechVad.tsx:224-231`), which is false while the mic is
  loading or has failed, so a "Stop" wired to it would start instead of stop.
- `toggleRecording` already stops auto-started meeting recordings: their registered
  stop is `setEnableVAD(false)` (`useMeetingAutoRecord.ts:458`). The card's
  `stopActiveRecording()` path goes away with the card's Stop button.
- While `recording` is true but the mic is not listening (MicVAD loading, or
  `vad.errored`), the capsule must not claim a healthy recording: the clock slot
  shows "Starting…" while loading and "Mic error" on failure, and Stop still stops.
  AutoSpeechVAD reports `listening` and `errored` upward for this.
- AutoSpeechVAD becomes headless capture (no button) at one fixed position in the
  tree (see "Mounting"). It keeps its conditional mount on `canUseVoice && enableVAD`
  (`Audio.tsx:149-160`): that unmount is what closes the mic, and with
  `startOnLoad: true` an always-mounted copy would open the mic at launch; Record and Stop are separate buttons, so the capsule,
  open toolbar and Ask layouts never remount the capture.

Clock: `m:ss` under an hour, `h:mm:ss` after. One shared formatter serves the
capsule, the pill and the recording card (the card's `useElapsed` today prints
`00:03` and `75:00`, `MeetingCard.tsx:46-54`). The start time is
`getActiveAutoRecording()?.startedAt`, read live on each tick, while an auto
recording owns the current session (so a resumed dropped call continues from the
original start); otherwise the manual start time from the store. Each clock is a
small leaf component that ticks on its own, so the 1 s tick does not re-render
`Completion`.

### Opening and closing

- Opens on: the "›" button; Ctrl+Shift+I (opens and focuses Ask); opening any
  popover from the closed capsule (contact chip). Once open, it stays open after that
  popover closes, until one of the closing actions below. The open happens
  synchronously in the same event handler that sets the popover flag, never in an
  effect that reacts to the flag: an effect would let the resize effect run first
  with `open` still false and size the window at capsule width with the popover
  mounted, then resize again.
- Also opens on: a new answer request the user made (an Ask submit, the
  Ctrl+Shift+S screenshot shortcut, which submits through `captureScreenshot`), and
  an error from that request. Today these open the panel; they open and focus the
  toolbar instead, so nothing is produced out of sight. The focus-loss hold below
  then applies while the answer streams.
- An error from the meeting capture itself (an STT failure in
  `AutoSpeechVad.tsx:189-195`, which can fire on every mic segment during a
  recording) does not open the toolbar: the capsule's clock slot shows
  "Transcript error" until the next successful line, and the error shows in the panel
  on the next open. This keeps the closed capsule at its size during a call, and
  avoids an auto-opened toolbar that never had focus and so never gets a blur.
- Ctrl+\ (toggle window) shows or hides the overlay only; today it emits the same
  `focus-text-input` event as Ctrl+Shift+I (`shortcuts.rs:212`, `:247` in
  `handle_toggle_window`; `:664` in `handle_focus_input`), so the two must be told
  apart, and only Ctrl+Shift+I opens the toolbar and expands Ask.
- Closes on: "›" again; Esc inside the overlay; the overlay window losing focus. On
  macOS the overlay's panel may not deliver focus-change events; if so, "›" and Esc
  are enough there (finding another signal is the builder's call).
- Esc closes one layer per press, in this order: an open Radix layer (contact picker,
  Files, message history, which handle Esc themselves), then Ask, then the toolbar.
  The toolbar's Esc handler ignores the key when the event is `defaultPrevented` or
  one of the named flags (`isContactPickerOpen`, `isFilesPopoverOpen`,
  `messageHistoryOpen`) is set, so one press never closes a popover and Ask or the
  toolbar together. It does not use `isAnyPopoverOpen()`, which also counts the
  answer/transcript panel.
- The answer/transcript panel is not a layer of its own. It is a controlled Radix
  popover whose dismiss resets nothing while it has content (`Input.tsx:144-160`), and
  Radix prevents the default on Esc, so left alone it would swallow every Esc while an
  answer or transcript shows. Its `onEscapeKeyDown` therefore runs the toolbar's Esc
  step itself (collapse Ask, else close the toolbar) and prevents the default, so the
  window-level handler does not run it a second time.
- Never closes on focus loss while Ask has text, an answer is streaming, a screenshot
  capture is in flight (`isScreenshotLoading`; the capture window takes focus,
  `capture.rs:151`), the attach file dialog is open, message history is open, or a
  popover the user opened (contact picker, files) is open. The live transcript panel
  alone does not hold the toolbar open.
- The focus-loss handler is a stable callback that reads these conditions from a ref
  holding the latest values; it must not re-subscribe `useWindowFocus` on every
  keystroke or token. Its subscribe/unsubscribe must not leak a listener when cleanup
  runs before `onFocusChanged` resolves (`useWindow.ts:138-151` assigns `unlisten`
  after the await today).
- Because the window is created unfocused, opening the toolbar (by "›" or a popover)
  focuses the overlay window (`setFocus`), so a later click-away produces a blur.
- Closing keeps component state (nothing unmounts that holds user input). Closing
  clears `messageHistoryOpen`.
- Near the right screen edge, opening makes `keep_window_on_screen` move the window
  left. The x before opening is remembered and restored on close, so the capsule does
  not drift left on every open, but only if the window has not moved since it opened:
  any drag (the drag handle is only in the open toolbar) or `move_window` forgets the
  remembered x, so a close never undoes a move. Minimise while open also forgets it;
  the pill snapshot keeps the current x.

### Mounting

- `Audio` (which hosts AutoSpeechVAD's `useMicVAD`, `useMeetingAudio` and the
  diarization buffer, `Audio.tsx:123-160`) stays mounted at one fixed tree position in
  every state. Unmounting it would stop the mic mid-call.
- The closed state hides the toolbar-only pieces with CSS (`hidden`, as the page
  already does for the minimised wrapper), not by unmounting. Anything that does
  unmount (for example `Files` moving into the Ask field) clears its popover flag
  first.

### Live transcript (decided by the user)

- The transcript panel shows **only while the toolbar is open**. During a recording
  the closed capsule stays 320 × 54 (plus any card): clock, contact, Stop, "›".
- Today it opens by itself from the first transcribed line: `hasMeetingTranscript`
  is part of `isPopoverOpen` in `useCompletion.ts`, which makes the window 600 px
  tall for the whole call. That term must count only while the toolbar is open.
- Opening the toolbar during a recording ("›" or Ctrl+Shift+I) shows the transcript
  below it as today, including the existing hide control. It anchors under the open
  toolbar, never over the closed capsule.
- Opening the toolbar resets `meetingPanelHidden` (set by the panel's X,
  `Input.tsx:281-285`), as the Ask button's click does today (`Input.tsx:189-193`),
  so a transcript hidden with its X comes back on the next open. It resets
  `meetingTranscriptHidden` (set when a recording stops, `useCompletion.ts:1656`) only
  while `recording` is true, so a finished meeting's transcript does not reappear on
  every open after the call; the Ask button keeps today's behaviour. Ctrl+Shift+I goes through the same open path, not
  straight to `expandAsk`.
- Transcript lines keep arriving and are kept while the capsule is closed; nothing
  about capture or storage changes.
- Minimise from the open toolbar minimises as today; restore returns to the closed
  capsule (see "Minimise and restore").

### Minimise and restore

- `handleMinimize` (in the page) clears the `open` flag at the same synchronous point
  as `setMinimized(true)`, before the gate stops `resizeWindow`. Collapsing an empty
  Ask and clearing the popover flags is `Completion`'s job, because `askExpanded`,
  `input` and the flags are its state: it registers a collapse callback in the store
  (as `usePillRecordAction` does with `setPillActions`) or collapses in a layout
  effect keyed on minimised.
- The restore sequence re-derives width as well as height from the store, so the
  snapshot's 500 px width from an open toolbar is replaced by `CAPSULE_WIDTH`.
- The page's rehydrate-on-mount path (`index.tsx:107-123`) is not a restore: its
  minimised branch keeps pill dimensions (`pillWindowSize`, `restyle: true`) as
  today. Its not-minimised branch calls `resizeWindow`, so a reload while the toolbar
  was open comes back closed at capsule size (the `open` flag starts false).

### Window

- Replace the fixed width in `set_window_height` with a width the frontend passes
  (one command taking width and height, or a width argument; builder's call). The
  Rust minimised gate and the same-size short-circuit must cover width too.
- `resizeWindow` picks the width from the `open` flag in its store, read at call time
  (see "State ownership"); every existing caller keeps working.
- First launch must centre the capsule at the top, not the 500 px bar: launch size
  and `position_window_top_center` must agree on 320 px. The restore fallback
  (`fallback_restore_rect`) uses the capsule width.
- Opening grows to the right from the capsule's left edge; closing shrinks back to
  it. The capsule does not re-centre after opening or closing.

### Cards above the bar

- While the capsule is closed, cards render in their compact variant at capsule width
  (the variant already used above the pill, `PILL_CARD_WIDTH`, `cardHeight(c, true)`).
  While open, the full variant as today.
- `resizeWindow` sizes the card term with `cardHeight(card, !open)`; today it always
  uses `cardHeight(card, false)` (`useWindow.ts:44-47`). The full and compact heights
  differ in both directions (recording 72/124 vs 48/64; offer 120 vs 136,
  `meeting-cards.store.ts:287-303`), so the wrong variant leaves a click-blocking
  strip or clips the card.
- The recording card loses its Stop button (`MeetingCard.tsx`): the capsule's Stop is
  the only one. `cardHeight`'s full recording heights drop the Stop row to match.

### Corner pill

- The record control shows words: idle `● Record`, recording `12:04 ■ Stop`.
  `PILL_DIMENSIONS` widths grow to fit; the three pill styles stay.
- Pill sizes are set once per style by `minimize_overlay`, but the content changes
  width (`● Record`, `12:04 ■ Stop`, `1:02:04 ■ Stop`). Each style is sized for its
  widest state (`h:mm:ss ■ Stop`), so the pill never resizes on a state change. The
  `icon-only` style keeps icons only (● / ■ with aria labels and hover text) and stays
  close to its 84 px (builder's call: words would defeat that style).
- The status dot follows the meeting recording (red while recording, grey idle). Today
  it follows the headphones capture, which can no longer run.

### Removed

- The headphones button (`SystemAudio` in `src/pages/app/index.tsx`) and the
  visualizer/status branch that showed only while it captured.
- The `system_audio` shortcut (Ctrl+Shift+M). It must not register even for users who
  saved a custom binding for it, because `useSystemAudio` stays mounted and would
  start live answers with no visible sign. Removed at every layer: the default in
  `src/config/shortcuts.ts`; the persisted-config loader, whose merge
  (`{ ...defaults.bindings, ...parsed.bindings }`, `shortcuts.storage.ts:57`) keeps a
  saved `system_audio` binding, so it drops that key before `update_shortcuts`
  registers anything (otherwise the key would still be grabbed and, with the arm
  gone, fall into the `custom_action` arm); the Rust dispatch arm and
  `handle_system_audio_shortcut` (`shortcuts.rs:111`, `:326-344`); and the frontend
  `toggle-system-audio` listener (`useGlobalShortcuts.ts:202-208`),
  `registerSystemAudioCallback` (`useGlobalShortcuts.ts:81-82`) and its caller.
  Nothing left in the overlay can start `systemAudio` capture.
- The disabled guest-audio "people" button (`Audio.tsx`). Not replaced (builder's
  call recorded: the live transcript already shows the other side's lines).
- The wing logo as the settings button.

### Renamed

- Shortcut `audio_recording`: name "Record meeting", description "Start or stop
  recording the meeting". Key unchanged.

## Left to the builder

- Component boundaries and file names. The `open` flag and the recording start time
  live in module stores (see "State ownership"); which store file is the builder's
  call.
- The exact Rust command shape for width + height.
- Icon choices beyond those named, spacing, and transition polish (a short width
  transition is fine; no animation is required).

## Required tests

Existing tests that assert the old structure are updated, not skipped. Expected to
change at least: `completion-ask-box.test.tsx` (screenshot/attach move into Ask),
`minimized-pill.test.tsx` and `usePillRecordAction.test.tsx` (pill words, widths and
status dot), `meeting-card.test.tsx` and `meeting-card-window.test.tsx` (card Stop
removed, compact sizing), `useWindow.minimize-gate.test.ts` (width argument),
`hidden-and-minimized.test.tsx` and the `overlay-minimize-*.test.tsx` files (restore
to the capsule), `shortcuts.window-owner.test.ts` (shortcut rename/removal),
`useCompletion.meeting-assist.test.tsx` (transcript no longer auto-opens), and the
Rust tests in `window.rs` that pin 500 px (`fallback_rect_scale_one`,
`fallback_rect_fractional_scale`, `same_size_absorbs_scale_rounding_only`).

New tests, at minimum:

- **Rust (`window.rs`).** Same height with a different width is not a no-op; the
  minimised gate rejects a width change; `fallback_restore_rect` uses 320 px;
  first-launch centring uses 320 px; opening near the right screen edge stays on
  screen and closing restores the remembered x.
- **Width and height choice.** Closed capsule is `CAPSULE_WIDTH` ×
  (`BAR_HEIGHT + CARD_GAP + cardHeight(card, true)`, or `BAR_HEIGHT` with no card)
  even with `response`, `error`, `keepEngaged`, transcript lines or a popover flag
  set; open is 500 px; a hidden popover (`micOpen`, `Audio.tsx:180`) neither widens
  nor grows the window; the MutationObserver's `resizeWindow(false)` does not shrink
  the width while open; the width reaches the `invoke` payload; the `getMinimized()`
  gate covers width and height.
- **Open/close rules.** Focus loss does not close while Ask has text, an answer
  streams, a screenshot is in flight, the file dialog, message history, contact
  picker or Files popover is open; focus loss with only the transcript showing does
  close; Esc closes one layer per press (popover, then Ask, then toolbar), including
  while an answer or transcript shows; a popover or Ask opened from the closed capsule
  opens the toolbar first; "›" opening resizes to 500 px with no popover involved;
  closing keeps the draft text and the streamed answer; closing or collapsing never
  leaves `isContactPickerOpen` or `isFilesPopoverOpen` true; closing after a manual
  recording set `micOpen` still returns to capsule size; a new user request opens and
  focuses the toolbar; a meeting STT error does not open it and shows "Transcript
  error"; the remembered x is restored on close only when the window did not move.
- **Reload and restore.** A reload while not minimised comes back closed at capsule
  size; a reload while minimised keeps pill dimensions.
- **Shortcuts.** Ctrl+\ (toggle window) neither opens the toolbar nor expands Ask;
  Ctrl+Shift+I does both. A persisted custom `system_audio` binding is not
  registered, and no event or callback path reaches `systemAudio` start;
  `audio_recording` still registers with the new name and description.
- **Live transcript.** Lines arriving while closed keep the capsule at its closed
  height and are kept; opening mid-recording shows them (600 px); closing returns to
  the capsule height; opening after an X-hide shows the transcript again.
- **Capsule states.** A render test per state (setup incomplete, idle, recording,
  log hold, log hold with a new recording, Ask open): Record disabled with the setup
  hover text; no mic icon while recording; the headphones, guest-audio and wing-logo
  settings buttons absent; Stop present only in the capsule (not on the card); the
  logging strip keeps Record or Stop visible; "Starting…" / "Mic error" while
  `recording` is true but the mic is not listening; Stop calls `toggleRecording` for a
  manual and an auto-started recording.
- **Clock.** Formatter boundaries (0:00, 59:59 to 1:00:00, a start time in the
  future clamps to 0:00); a resumed auto recording keeps the original start; the pill,
  card and capsule render the same string from one store.
- **Pill.** The status dot is red when `recording` and grey when idle, even with
  `systemAudio.capturing` true or an error set; `pillWindowSize` returns the new
  widths for all three styles; minimise from the open toolbar then restore leaves the
  capsule closed at 320 px.
