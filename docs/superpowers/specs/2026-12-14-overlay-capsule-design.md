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
  separate cleanup.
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
  snapshot and restore a full rect, so width already round-trips there.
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

Record button: dark fill, red dot, word "Record"; `aria-label="Start recording"`,
hover text "Start recording · Ctrl+Shift+A" (Cmd on Mac). Stop button: red fill,
white square, word "Stop"; `aria-label="Stop recording"`. Clock: `m:ss` under an
hour, `h:mm:ss` after, from the moment the meeting capture started (manual or
auto). When auto-record resumes a dropped call, the clock continues from the
original start, as the card store's `startedAt` already does. The VAD "user speaking / transcribing" spinners leave the record button;
showing them elsewhere is not required.

### Opening and closing

- Opens on: the "›" button; Ctrl+Shift+I (opens and focuses Ask); opening any
  popover from the closed capsule (contact chip). Once open, it stays open after that
  popover closes, until one of the closing actions below.
- Ctrl+\ (toggle window) shows or hides the overlay only; today it emits the same
  `focus-text-input` event as Ctrl+Shift+I, so the two must be told apart.
- Closes on: "›" again; Esc inside the overlay (Esc closes Ask first if it is open,
  then the toolbar); the overlay window losing focus. On macOS the overlay's panel
  may not deliver focus-change events; if so, "›" and Esc are enough there (finding
  another signal is the builder's call).
- Never closes on focus loss while Ask has text, an answer is streaming, or a popover
  the user opened (contact picker, files) is open. The live transcript panel alone
  does not hold the toolbar open. Closing keeps component state (nothing unmounts
  that holds user input).

### Live transcript (decided by the user)

- The transcript panel shows **only while the toolbar is open**. During a recording
  the closed capsule stays 320 × 54 (plus any card): clock, contact, Stop, "›".
- Today it opens by itself from the first transcribed line: `hasMeetingTranscript`
  is part of `isPopoverOpen` in `useCompletion.ts`, which makes the window 600 px
  tall for the whole call. That term must count only while the toolbar is open.
- Opening the toolbar during a recording ("›" or Ctrl+Shift+I) shows the transcript
  below it as today, including the existing hide control. It anchors under the open
  toolbar, never over the closed capsule.
- Transcript lines keep arriving and are kept while the capsule is closed; nothing
  about capture or storage changes.
- Minimise from the open toolbar minimises as today; restore returns to the closed
  capsule.

### Window

- Replace the fixed width in `set_window_height` with a width the frontend passes
  (one command taking width and height, or a width argument; builder's call). The
  Rust minimised gate and the same-size short-circuit must cover width too.
- `resizeWindow` picks the width from the open/popover state above; every existing
  caller keeps working.
- First launch must centre the capsule at the top, not the 500 px bar: launch size
  and `position_window_top_center` must agree on 320 px. The restore fallback
  (`fallback_restore_rect`) uses the capsule width.
- Opening grows to the right from the capsule's left edge; closing shrinks back to
  it. The capsule does not re-centre after opening or closing.

### Cards above the bar

- While the capsule is closed, cards render in their compact variant at capsule width
  (the variant already used above the pill, `PILL_CARD_WIDTH`, `cardHeight(c, true)`).
  While open, the full variant as today.
- The recording card loses its Stop button (`MeetingCard.tsx`): the capsule's Stop is
  the only one.

### Corner pill

- The record control shows words: idle `● Record`, recording `12:04 ■ Stop`.
  `PILL_DIMENSIONS` widths grow to fit; the three pill styles stay.
- The status dot follows the meeting recording (red while recording, grey idle). Today
  it follows the headphones capture, which can no longer run.

### Removed

- The headphones button (`SystemAudio` in `src/pages/app/index.tsx`) and the
  visualizer/status branch that showed only while it captured.
- The `system_audio` shortcut (Ctrl+Shift+M). It must not register even for users who
  saved a custom binding for it, because `useSystemAudio` stays mounted and would
  start live answers with no visible sign.
- The disabled guest-audio "people" button (`Audio.tsx`). Not replaced (builder's
  call recorded: the live transcript already shows the other side's lines).
- The wing logo as the settings button.

### Renamed

- Shortcut `audio_recording`: name "Record meeting", description "Start or stop
  recording the meeting". Key unchanged.

## Left to the builder

- Component boundaries, file names, and where the `open` flag and the recording
  start time live (a module store like `overlay-minimize.store.ts` or state in
  `useCompletion`), as long as the pill and the capsule read the same value.
- The exact Rust command shape for width + height.
- Icon choices beyond those named, spacing, and transition polish (a short width
  transition is fine; no animation is required).
- Which existing tests change, and the new tests: at minimum the open/close rules,
  the width choice, the clock format, and that `system_audio` never registers.
