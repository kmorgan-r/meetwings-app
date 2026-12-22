import { NEW_CONVERSATION_GAP_MS } from "@/config";
import type { ChatMessage } from "@/types/completion";

/**
 * When the last meeting line was said, or null if the history has none.
 * Meeting lines are the messages with an audioSource. Role can't tell them
 * apart: a question typed to the AI after the meeting is role "user" too.
 */
export function lastMeetingLineAt(history: ChatMessage[]): number | null {
  const times = history.filter((m) => m.audioSource != null).map((m) => m.timestamp);
  // Max, not the last element: the history is sorted newest-first in place.
  return times.length > 0 ? Math.max(...times) : null;
}

/** The last meeting line's time, if it is still within the new-conversation gap. */
export function meetingGapEndedAt(history: ChatMessage[], now: number): number | null {
  const t = lastMeetingLineAt(history);
  return t !== null && now - t <= NEW_CONVERSATION_GAP_MS ? t : null;
}
