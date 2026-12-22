import { describe, expect, it } from "vitest";
import {
  decideOnDetected,
  decideOnEnded,
  decideOnWatcherStopped,
  type StartedMode,
} from "@/lib/functions/meeting-auto-record";

// The all-clear input. Every case below flips exactly one field from this, so no
// branch can be deleted without a failure.
const ALL_CLEAR = {
  enabled: true,
  capturing: false,
  globalCaptureHeld: false,
  meetingMode: false,
  vadOpen: false,
  vadEnabled: true,
};

describe("decideOnDetected", () => {
  it("starts when everything is clear", () => {
    expect(decideOnDetected(ALL_CLEAR)).toBe("start");
  });

  it("ignores when the switch is off", () => {
    expect(decideOnDetected({ ...ALL_CLEAR, enabled: false })).toBe("ignore-off");
  });

  it("ignores when a session is already open", () => {
    expect(decideOnDetected({ ...ALL_CLEAR, capturing: true })).toBe("ignore-busy");
  });

  it("ignores when Rust reports the global capture is already held", () => {
    expect(
      decideOnDetected({ ...ALL_CLEAR, globalCaptureHeld: true })
    ).toBe("ignore-active");
  });

  it("explains when VAD is disabled", () => {
    expect(decideOnDetected({ ...ALL_CLEAR, vadEnabled: false })).toBe("tell-vad");
  });
});

// The ordering cases. These are where the real bugs live: two conditions are true
// at once and the earlier branch must win.
describe("decideOnDetected branch ordering", () => {
  it("prefers ignore-busy over tell-vad", () => {
    // A manual CONTINUOUS session is exactly this shape. Getting it backwards
    // toasts "enable voice detection" at a user who is already recording.
    expect(
      decideOnDetected({ ...ALL_CLEAR, capturing: true, vadEnabled: false })
    ).toBe("ignore-busy");
  });

  it("prefers ignore-busy over the meeting fork", () => {
    // capturing must still be tested before the meetingMode fork, or a busy
    // session would be silently reinterpreted as a meeting-mode start.
    expect(
      decideOnDetected({ ...ALL_CLEAR, meetingMode: true, capturing: true })
    ).toBe("ignore-busy");
  });

  it("prefers ignore-active over the meeting fork", () => {
    // globalCaptureHeld must still be tested before the meetingMode fork, or a
    // live meeting session already holding the capture would be reconsidered
    // as a fresh meeting-mode start instead of being left alone.
    expect(
      decideOnDetected({ ...ALL_CLEAR, meetingMode: true, globalCaptureHeld: true })
    ).toBe("ignore-active");
  });
});

describe("decideOnDetected meeting mode", () => {
  it("starts meeting mode when the pill is on", () => {
    expect(decideOnDetected({ ...ALL_CLEAR, meetingMode: true })).toBe(
      "start-meeting"
    );
  });

  it("declines to claim a mic that is already listening", () => {
    expect(
      decideOnDetected({ ...ALL_CLEAR, meetingMode: true, vadOpen: true })
    ).toBe("ignore-mic-open");
  });

  it("still starts the transcribing pipeline when the pill is off, even with vadOpen true", () => {
    // Mandatory: a mutant that tests vadOpen BEFORE the meetingMode fork would
    // survive every other case here and silently disable auto-record for every
    // transcribing user whose mic happens to be open.
    expect(decideOnDetected({ ...ALL_CLEAR, vadOpen: true })).toBe("start");
  });

  it("ignores the transcribing VAD setting on the meeting path", () => {
    // vadEnabled governs useSystemAudio's transcribing pipeline only;
    // useMeetingAudio hardcodes its own VAD config. Testing it before the fork
    // would wrongly refuse meeting starts over a setting that does not apply.
    expect(
      decideOnDetected({ ...ALL_CLEAR, meetingMode: true, vadEnabled: false })
    ).toBe("start-meeting");
  });
});

describe("decideOnEnded", () => {
  it("stops the meeting pipeline for a meeting-mode session", () => {
    expect(decideOnEnded({ startedMode: "meeting" })).toBe("stop-meeting");
  });

  it("stops the transcribing pipeline for a transcribing session", () => {
    expect(decideOnEnded({ startedMode: "transcribing" })).toBe(
      "stop-transcribing"
    );
  });

  it("ignores a session it did not start", () => {
    expect(decideOnEnded({ startedMode: null })).toBe("ignore");
  });
});

describe("decideOnWatcherStopped", () => {
  it("warns while auto-recording in meeting mode", () => {
    expect(decideOnWatcherStopped({ startedMode: "meeting" })).toBe("warn");
  });

  it("warns while auto-recording in transcribing mode", () => {
    expect(decideOnWatcherStopped({ startedMode: "transcribing" })).toBe("warn");
  });

  it("stays quiet when nothing is being auto-recorded", () => {
    expect(decideOnWatcherStopped({ startedMode: null })).toBe("ignore");
  });

  it("degrades a stale call-site shape to ignore rather than warn", () => {
    // Simulates a call site that was never migrated off the pre-#32 shape
    // (`{ autoStarted: true }`). decideOnWatcherStopped tests TRUTHINESS of
    // startedMode, so the missing field reads as undefined -> falsy -> "ignore".
    // A mutant written as `startedMode !== null` would instead see
    // `undefined !== null` as true and wrongly return "warn".
    const stale = { autoStarted: true } as unknown as { startedMode: StartedMode };
    expect(decideOnWatcherStopped(stale)).toBe("ignore");
  });
});

import { decideSameCall, isSameCall } from "@/lib/functions/meeting-auto-record";
import type { CalendarEvent } from "@/types";

const MIN = 60_000;
const T = Date.UTC(2026, 11, 1, 15); // 2026-12-01T15:00:00Z

function meetingEvent(over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: "e1",
    subject: "Call",
    startMs: T,
    endMs: T + 50 * MIN,
    isCancelled: false,
    isAllDay: false,
    ownResponse: "accepted",
    hasMeetLink: false,
    participants: [
      { address: "me@corp.test", name: null, type: "required", isOrganizer: true },
      { address: "a@acme.example", name: null, type: "required", isOrganizer: false },
    ],
    ...over,
  };
}

describe("isSameCall", () => {
  const endedAt = T + 45 * MIN; // inside the one fixture event
  const now = T + 48 * MIN; // still inside the same event

  it("is true with the same process and the same slot", () => {
    expect(isSameCall({ endedProcess: "ms-teams.exe", process: "ms-teams.exe", events: [meetingEvent()], endedAt, now })).toBe(true);
  });

  it("is false when both processes are known and differ", () => {
    expect(
      isSameCall({
        endedProcess: "ms-teams.exe",
        process: "Zoom.exe",
        events: [meetingEvent()],
        endedAt,
        now,
      })
    ).toBe(false);
  });

  it("is true when only the case of the process differs", () => {
    expect(isSameCall({ endedProcess: "Teams.exe", process: "teams.exe", events: [meetingEvent()], endedAt, now })).toBe(true);
  });

  it("ignores an unknown ended process", () => {
    // With endedProcess unknown the process check can never fire; the slot
    // pair decides. Both moments land in the same slot, so true.
    expect(
      isSameCall({ process: "some-other-call.exe", events: [meetingEvent()], endedAt, now })
    ).toBe(true);
  });

  it("is true on an unreadable calendar with the same process", () => {
    expect(
      isSameCall({ endedProcess: "ms-teams.exe", process: "ms-teams.exe", events: null, endedAt, now })
    ).toBe(true);
  });

  // Branch order: a known mismatch must reject even when the calendar cannot
  // be read to confirm the slot pair.
  it("is false on an unreadable calendar with differing processes", () => {
    expect(
      isSameCall({ endedProcess: "ms-teams.exe", process: "Zoom.exe", events: null, endedAt, now })
    ).toBe(false);
  });

  it("is false when slot A covers the end and slot B covers now", () => {
    const a = meetingEvent({ id: "a", startMs: T, endMs: T + 50 * MIN });
    const b = meetingEvent({ id: "b", startMs: T + 55 * MIN, endMs: T + 70 * MIN });
    const laterNow = T + 61 * MIN; // inside b only
    expect(
      isSameCall({ endedProcess: "ms-teams.exe", process: "ms-teams.exe", events: [a, b], endedAt, now: laterNow })
    ).toBe(false);
  });

  it("is true when no event covers either moment", () => {
    expect(
      isSameCall({
        endedProcess: "ms-teams.exe",
        process: "ms-teams.exe",
        events: [meetingEvent({ startMs: T + 90 * MIN, endMs: T + 120 * MIN })],
        endedAt,
        now,
      })
    ).toBe(true);
  });

  it("is false on a slot at the end but nothing now", () => {
    expect(
      isSameCall({
        endedProcess: "ms-teams.exe",
        process: "ms-teams.exe",
        events: [meetingEvent({ id: "a", startMs: T, endMs: T + 50 * MIN })],
        endedAt,
        now: T + 61 * MIN,
      })
    ).toBe(false);
  });

  // A Mac app and its helper are the same call in both directions: the helper
  // rule matches a suffix the case-insensitive equality of step 1 cannot see.
  it.each([
    ["com.google.Chrome", "com.google.Chrome.helper"],
    ["com.google.Chrome.helper", "com.google.Chrome"],
  ])("treats a Mac sibling as the same call (%s then %s)", (a, b) => {
    expect(isSameCall({ endedProcess: a, process: b, events: null, endedAt, now })).toBe(true);
    expect(isSameCall({ endedProcess: a, process: b, events: [meetingEvent()], endedAt, now })).toBe(true);
  });

  it("is false when a sibling is no helper of the ended entry", () => {
    expect(
      isSameCall({
        endedProcess: "com.google.Chrome",
        process: "com.google.ChromeX",
        events: null,
        endedAt,
        now,
      })
    ).toBe(false);
  });
});

describe("decideSameCall", () => {
  const t = T + 20 * MIN;
  const now = t + 20_000;
  const evCovering = (startMs: number, endMs: number) =>
    meetingEvent({ id: `${startMs}`, startMs, endMs });

  it("different apps are new", () =>
    expect(decideSameCall({ endedProcess: "ms-teams.exe", process: "chrome.exe", events: [meetingEvent()], endedAt: t, now })).toBe("new"));
  it("an unreadable calendar is unknown", () =>
    expect(decideSameCall({ endedProcess: "ms-teams.exe", process: "ms-teams.exe", events: null, endedAt: t, now })).toBe("unknown"));
  it("no event at either moment is unknown", () =>
    expect(decideSameCall({ events: [], endedAt: t, now })).toBe("unknown"));
  it("the same event at both moments is same", () =>
    expect(decideSameCall({ events: [evCovering(t, t + MIN)], endedAt: t, now })).toBe("same"));
  it("an event at only one moment is new", () =>
    expect(decideSameCall({ events: [evCovering(t + 10_000, t + 60_000)], endedAt: t, now })).toBe("new"));
  it("an event at endedAt only, with nothing at now, is new", () =>
    expect(decideSameCall({ events: [evCovering(t - MIN, t + 10_000)], endedAt: t, now })).toBe("new"));
  it("different events are new", () =>
    expect(decideSameCall({ events: [evCovering(t - 1, t + 1), evCovering(t + 10_000, t + 60_000)], endedAt: t, now })).toBe("new"));
  it("an unknown process on either side falls through to the calendar", () => {
    expect(decideSameCall({ process: "chrome.exe", events: null, endedAt: t, now })).toBe("unknown");
    expect(decideSameCall({ endedProcess: "chrome.exe", events: null, endedAt: t, now })).toBe("unknown");
  });
});
