import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import type { ConversationListItem } from "@/types/completion";
import { CONVERSATION_RENAMED_KEY } from "@/lib/chat-constants";

const listConversations = vi.fn();
vi.mock("@/lib/database/chat-history.action", () => ({
  listConversations: (...a: unknown[]) => listConversations(...a),
  deleteConversation: vi.fn(),
}));

import { useHistory } from "@/hooks/useHistory";

const row = (id: string, extra: Partial<ConversationListItem> = {}) =>
  ({ id, title: `T-${id}`, ...extra }) as ConversationListItem;

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

beforeEach(() => {
  listConversations.mockReset();
});

describe("useHistory reload", () => {
  it("keeps the previous list when a re-read fails", async () => {
    const a = row("a");
    const b = row("b");
    listConversations.mockResolvedValueOnce([a, b]);
    const { result } = renderHook(() => useHistory());
    await waitFor(() => expect(result.current.conversations).toEqual([a, b]));
    listConversations.mockRejectedValueOnce(new Error("db"));
    let out: unknown;
    await act(async () => {
      out = await result.current.reloadConversations();
    });
    expect(out).toBeNull();
    expect(result.current.conversations).toEqual([a, b]);
  });

  it("returns and sets the new list", async () => {
    listConversations.mockResolvedValueOnce([row("a")]);
    const { result } = renderHook(() => useHistory());
    await waitFor(() => expect(result.current.conversations).toHaveLength(1));
    const c = row("c");
    listConversations.mockResolvedValueOnce([c]);
    let out: unknown;
    await act(async () => {
      out = await result.current.reloadConversations();
    });
    expect(out).toEqual([c]);
    expect(result.current.conversations).toEqual([c]);
  });

  it("a slow mount load never overwrites a newer reload", async () => {
    const mount = deferred<ConversationListItem[]>();
    listConversations.mockReturnValueOnce(mount.promise);
    const { result } = renderHook(() => useHistory());
    const c = row("c");
    listConversations.mockResolvedValueOnce([c]);
    await act(async () => {
      await result.current.reloadConversations();
    });
    await act(async () => {
      mount.resolve([row("a"), row("b")]);
      await mount.promise;
    });
    expect(result.current.conversations).toEqual([c]);
  });

  it("a reload that supersedes the mount load clears isLoading", async () => {
    const mount = deferred<ConversationListItem[]>();
    listConversations.mockReturnValueOnce(mount.promise);
    const { result } = renderHook(() => useHistory());
    expect(result.current.isLoading).toBe(true);
    const c = row("c");
    listConversations.mockResolvedValueOnce([c]);
    await act(async () => {
      await result.current.reloadConversations();
    });
    await act(async () => {
      mount.resolve([row("a")]);
      await mount.promise;
    });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.conversations).toEqual([c]);
  });

  it("of two overlapping reloads the later one wins", async () => {
    listConversations.mockResolvedValueOnce([]);
    const { result } = renderHook(() => useHistory());
    await waitFor(() => expect(listConversations).toHaveBeenCalledTimes(1));
    const first = deferred<ConversationListItem[]>();
    const second = deferred<ConversationListItem[]>();
    listConversations.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    let p1!: Promise<ConversationListItem[] | null>;
    let p2!: Promise<ConversationListItem[] | null>;
    act(() => {
      p1 = result.current.reloadConversations();
      p2 = result.current.reloadConversations();
    });
    const newer = [row("n")];
    await act(async () => {
      second.resolve(newer);
      await p2;
      first.resolve([row("old")]);
    });
    expect(await p1).toBeNull();
    expect(await p2).toEqual(newer);
    expect(result.current.conversations).toEqual(newer);
  });

  it("reloadConversations keeps its identity across renders", async () => {
    listConversations.mockResolvedValue([]);
    const { result, rerender } = renderHook(() => useHistory());
    const first = result.current.reloadConversations;
    rerender();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.reloadConversations).toBe(first);
  });
});

describe("useHistory title channels", () => {
  async function mounted(rows: ConversationListItem[]) {
    listConversations.mockResolvedValueOnce(rows);
    const hook = renderHook(() => useHistory());
    await waitFor(() => expect(hook.result.current.conversations).toHaveLength(rows.length));
    return hook;
  }
  const storage = (key: string, newValue: string | null) =>
    window.dispatchEvent(new StorageEvent("storage", { key, newValue }));

  it("a storage event patches title and titleSource", async () => {
    const { result } = await mounted([row("a")]);
    act(() =>
      storage(
        CONVERSATION_RENAMED_KEY,
        JSON.stringify({ id: "a", title: "X", titleSource: "calendar", timestamp: 1 })
      )
    );
    expect(result.current.conversations[0]).toMatchObject({ title: "X", titleSource: "calendar" });
  });

  it("the window event patches titleSource", async () => {
    const { result } = await mounted([row("a")]);
    act(() => {
      window.dispatchEvent(
        new CustomEvent("conversation-title-updated", {
          detail: { id: "a", title: "Y", titleSource: "manual" },
        })
      );
    });
    expect(result.current.conversations[0]).toMatchObject({ title: "Y", titleSource: "manual" });
  });

  it("a window event without titleSource keeps the row's titleSource", async () => {
    const { result } = await mounted([row("a", { titleSource: "manual" })]);
    act(() => {
      window.dispatchEvent(
        new CustomEvent("conversation-title-updated", { detail: { id: "a", title: "Z" } })
      );
    });
    expect(result.current.conversations[0]).toMatchObject({ title: "Z", titleSource: "manual" });
  });

  it("a malformed storage value is ignored", async () => {
    const { result } = await mounted([row("a")]);
    act(() => storage(CONVERSATION_RENAMED_KEY, "{nope"));
    act(() => storage(CONVERSATION_RENAMED_KEY, JSON.stringify({ title: "no id" })));
    act(() => storage(CONVERSATION_RENAMED_KEY, null));
    expect(result.current.conversations[0].title).toBe("T-a");
  });

  it("another key is ignored", async () => {
    const { result } = await mounted([row("a")]);
    act(() => storage("other", JSON.stringify({ id: "a", title: "X" })));
    expect(result.current.conversations[0].title).toBe("T-a");
  });
});
