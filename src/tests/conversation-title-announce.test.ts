import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONVERSATION_RENAMED_KEY } from "@/lib/chat-constants";
import { announceConversationTitle } from "@/lib/conversation-title-announce";
import { safeLocalStorage } from "@/lib/storage/helper";

describe("announceConversationTitle", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("fires both channels with a changing nonce", () => {
    const payload = { id: "c1", title: "Sync", titleSource: "manual" as const };
    const events: unknown[] = [];
    const listener = (e: Event) => events.push((e as CustomEvent).detail);
    window.addEventListener("conversation-title-updated", listener);
    const setItem = vi.spyOn(safeLocalStorage, "setItem").mockImplementation(() => {});

    announceConversationTitle(payload);
    vi.advanceTimersByTime(5);
    announceConversationTitle(payload);

    window.removeEventListener("conversation-title-updated", listener);
    expect(events).toEqual([payload, payload]);
    const stamps = setItem.mock.calls.map(([key, value]) => {
      expect(key).toBe(CONVERSATION_RENAMED_KEY);
      return JSON.parse(value as string).timestamp;
    });
    expect(stamps[0]).not.toBe(stamps[1]);
    setItem.mockRestore();
  });
});
