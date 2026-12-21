import { beforeEach, describe, expect, it, vi } from "vitest";

const mockExecute = vi.fn();
const mockSelect = vi.fn();

vi.mock("@/lib/database/config", () => ({
  getDatabase: vi.fn(async () => ({ execute: mockExecute, select: mockSelect })),
}));

vi.mock("@/lib", () => ({
  safeLocalStorage: {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
}));

import {
  countConversationRows,
  moveConversationRows,
  updateConversation,
} from "@/lib/database/chat-history.action";

const MOVES = ["messages", "api_usage", "meeting_log_queue", "notion_sends"].map(
  (table) => [
    `UPDATE ${table} SET conversation_id = ? WHERE conversation_id = ?`,
    ["a", "b"],
  ]
);
const DELETES = ["calendar_snapshots", "meeting_summaries"].map((table) => [
  `DELETE FROM ${table} WHERE conversation_id = ?`,
  ["b"],
]);

beforeEach(() => {
  vi.resetAllMocks();
  mockExecute.mockResolvedValue({ rowsAffected: 1, lastInsertId: 0 });
  mockSelect.mockResolvedValue([]);
});

describe("moveConversationRows", () => {
  it("moves the rows, then deletes the source's per-conversation rows", async () => {
    await moveConversationRows("b", "a");

    expect(mockExecute.mock.calls).toEqual([...MOVES, ...DELETES]);
    expect(mockExecute.mock.calls.some(([sql]) => /BEGIN/i.test(sql))).toBe(false);
  });

  it("issues the same statements when run again", async () => {
    await moveConversationRows("b", "a");
    await moveConversationRows("b", "a");

    expect(mockExecute.mock.calls).toEqual([
      ...MOVES,
      ...DELETES,
      ...MOVES,
      ...DELETES,
    ]);
  });

  it("stops at the first failing statement", async () => {
    mockExecute.mockRejectedValueOnce(new Error("locked"));

    await expect(moveConversationRows("b", "a")).rejects.toThrow("locked");

    expect(mockExecute).toHaveBeenCalledTimes(1);
  });
});

describe("countConversationRows", () => {
  it("sums the rows of the four moved tables", async () => {
    [1, 2, 3, 4].forEach((n) => mockSelect.mockResolvedValueOnce([{ count: n }]));

    await expect(countConversationRows("b")).resolves.toBe(10);

    expect(mockSelect.mock.calls).toEqual(
      ["messages", "api_usage", "meeting_log_queue", "notion_sends"].map(
        (table) => [
          `SELECT COUNT(*) AS count FROM ${table} WHERE conversation_id = ?`,
          ["b"],
        ]
      )
    );
  });
});

describe("updateConversation", () => {
  const conversation = {
    id: "a",
    title: "Standup",
    createdAt: 1,
    updatedAt: 2,
    messages: [{ id: "msg-1", role: "user" as const, content: "one", timestamp: 1 }],
  };
  const messageInserts = () =>
    mockExecute.mock.calls
      .map(([sql]) => String(sql))
      .filter((sql) => sql.includes("INTO messages"));

  it("replaces a message still stored under another conversation", async () => {
    await updateConversation(conversation);

    expect(messageInserts()).toEqual([
      expect.stringMatching(/^INSERT OR REPLACE INTO messages /),
    ]);
  });

  it("keeps the rollback re-insert a plain INSERT", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockSelect.mockResolvedValue([
      { id: "old", conversation_id: "a", role: "user", content: "x", timestamp: 1 },
    ]);
    mockExecute.mockImplementation(async (sql: string) => {
      if (sql.startsWith("INSERT OR REPLACE")) throw new Error("disk full");
      return { rowsAffected: 1, lastInsertId: 0 };
    });

    await expect(updateConversation(conversation)).rejects.toThrow("disk full");

    expect(messageInserts()[1]).toMatch(/^INSERT INTO messages /);
  });
});
