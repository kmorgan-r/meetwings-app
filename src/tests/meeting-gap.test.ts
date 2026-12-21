import { describe, expect, it } from "vitest";
import { NEW_CONVERSATION_GAP_MS } from "@/config/constants";
import {
  lastMeetingLineAt,
  meetingGapEndedAt,
} from "@/lib/functions/meeting-gap.function";
import type { ChatMessage } from "@/types/completion";

const typed = (timestamp: number): ChatMessage => ({
  id: `t${timestamp}`,
  role: "user",
  content: "typed",
  timestamp,
});
const line = (timestamp: number): ChatMessage => ({
  ...typed(timestamp),
  id: `m${timestamp}`,
  audioSource: "microphone",
});

describe("lastMeetingLineAt", () => {
  it("is null for an empty history", () => {
    expect(lastMeetingLineAt([])).toBeNull();
  });

  it("is null for a chat with only typed messages", () => {
    expect(lastMeetingLineAt([typed(1), typed(2)])).toBeNull();
  });

  it("ignores a typed question newer than the meeting lines", () => {
    expect(lastMeetingLineAt([line(1), line(2), typed(3)])).toBe(2);
  });

  it("takes the max of a newest-first array, not the last element", () => {
    expect(lastMeetingLineAt([line(3), line(2), line(1)])).toBe(3);
  });
});

describe("meetingGapEndedAt", () => {
  const t = 1_000_000;

  it("returns the line's time up to and including the gap", () => {
    expect(meetingGapEndedAt([line(t)], t + NEW_CONVERSATION_GAP_MS)).toBe(t);
  });

  it("is null past the gap", () => {
    expect(meetingGapEndedAt([line(t)], t + NEW_CONVERSATION_GAP_MS + 1)).toBeNull();
  });

  it("is null without a meeting line", () => {
    expect(meetingGapEndedAt([typed(t)], t)).toBeNull();
  });
});
