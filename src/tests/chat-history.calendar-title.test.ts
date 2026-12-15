import fs from "node:fs";
import path from "node:path";
import initSqlJs, { type Database as SqlJsDatabase } from "sql.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readMigration } from "./helpers/migration-14";

let db: SqlJsDatabase;
const execute = vi.fn();
let failDb = false;

function bind(sql: string, params?: unknown[]) {
  const stmt = db.prepare(sql);
  stmt.bind((params ?? []) as never[]);
  return stmt;
}

vi.mock("@/lib/database/config", () => ({
  getDatabase: async () => {
    if (failDb) throw new Error("db down");
    return {
      execute: async (sql: string, params?: unknown[]) => {
        execute(sql, params);
        db.run(sql, (params ?? []) as never[]);
        return { rowsAffected: db.getRowsModified(), lastInsertId: 0 };
      },
      select: async (sql: string, params?: unknown[]) => {
        const stmt = bind(sql, params);
        const out: Record<string, unknown>[] = [];
        while (stmt.step()) out.push(stmt.getAsObject());
        stmt.free();
        return out;
      },
    };
  },
}));

import {
  applyCalendarTitle,
  applySummaryTitleToConversation,
  createConversation,
  renameConversationManually,
  updateConversationTitle,
} from "@/lib/database/chat-history.action";
import * as snapshotAction from "@/lib/database/calendar-snapshot.action";
import { saveCalendarSnapshot } from "@/lib/database/calendar-snapshot.action";
import { MAX_SUBJECT, type CalendarSnapshot } from "@/lib/calendar/calendar-snapshot";
import { safeLocalStorage } from "@/lib/storage/helper";

function snap(subject: string | null): CalendarSnapshot {
  return { key: "k", subject, startMs: 1, endMs: 2, ownAddress: null, participants: [] };
}

function addRow(id: string, title: string, source: string) {
  db.run(
    "INSERT INTO conversations (id, title, created_at, updated_at, title_source) VALUES (?, ?, 1, 1, ?)",
    [id, title, source]
  );
}

function row(id: string) {
  const stmt = bind("SELECT title, title_source FROM conversations WHERE id = ?", [id]);
  stmt.step();
  const r = stmt.getAsObject();
  stmt.free();
  return [r.title, r.title_source];
}

const conversation = (id: string) => ({
  id,
  title: "Original",
  createdAt: 1,
  updatedAt: 1,
  messages: [{ id: `${id}-m`, role: "user" as const, content: "hi", timestamp: 1 }],
});

beforeEach(async () => {
  const wasmBinary = fs.readFileSync(
    path.resolve(__dirname, "../../node_modules/sql.js/dist/sql-wasm.wasm")
  );
  const SQL = await initSqlJs({ wasmBinary });
  db = new SQL.Database();
  db.run(readMigration("chat-history.sql"));
  db.run(readMigration("chat-history-v8.sql"));
  db.run(readMigration("conversation-title-source.sql"));
  // calendar-snapshots.sql alters notion_sends; only its existence matters here.
  db.run(
    "CREATE TABLE notion_sends (id TEXT PRIMARY KEY, span_start_at INTEGER, span_end_at INTEGER, created_at INTEGER)"
  );
  db.run(readMigration("calendar-snapshots.sql"));
  execute.mockClear();
  failDb = false;
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

describe("applyCalendarTitle", () => {
  it("auto becomes calendar", async () => {
    addRow("c", "Old", "auto");
    expect(await applyCalendarTitle("c", "Weekly sync")).toBe(true);
    expect(row("c")).toEqual(["Weekly sync", "calendar"]);
  });

  it("calendar is replaced by a newer calendar title", async () => {
    addRow("c", "Old", "calendar");
    expect(await applyCalendarTitle("c", "Renamed event")).toBe(true);
    expect(row("c")).toEqual(["Renamed event", "calendar"]);
  });

  it("manual is never touched", async () => {
    addRow("c", "Mine", "manual");
    expect(await applyCalendarTitle("c", "Weekly sync")).toBe(false);
    expect(row("c")).toEqual(["Mine", "manual"]);
  });

  it("blank subject does nothing", async () => {
    addRow("c", "Old", "auto");
    expect(await applyCalendarTitle("c", "   ")).toBe(false);
    expect(await applyCalendarTitle("c", null)).toBe(false);
    expect(execute).not.toHaveBeenCalled();
    expect(row("c")).toEqual(["Old", "auto"]);
  });

  it("subject is trimmed and capped at MAX_SUBJECT", async () => {
    addRow("c", "Old", "auto");
    await applyCalendarTitle("c", `  ${"x".repeat(250)}  `);
    expect((row("c")[0] as string).length).toBe(MAX_SUBJECT);
  });

  it("a throwing database returns false", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    failDb = true;
    expect(await applyCalendarTitle("c", "x")).toBe(false);
  });

  it("snapshot first, then INSERT adopts the calendar title", async () => {
    await saveCalendarSnapshot("c", snap("Board review"), 5);
    expect(await applyCalendarTitle("c", "Board review")).toBe(false);
    await createConversation(conversation("c"));
    expect(row("c")).toEqual(["Board review", "calendar"]);
  });

  it("INSERT first, then the snapshot save renames", async () => {
    await createConversation(conversation("c"));
    await saveCalendarSnapshot("c", snap("Board review"), 5);
    expect(await applyCalendarTitle("c", "Board review")).toBe(true);
    expect(row("c")).toEqual(["Board review", "calendar"]);
  });

  it("manual rename between snapshot save and INSERT wins", async () => {
    await saveCalendarSnapshot("c", snap("Board review"), 5);
    await createConversation(conversation("c"));
    await renameConversationManually("c", "Mine");
    expect(await applyCalendarTitle("c", "Board review")).toBe(false);
    expect(row("c")).toEqual(["Mine", "manual"]);
  });

  it("manual rename after INSERT is not overwritten", async () => {
    await createConversation(conversation("c"));
    await renameConversationManually("c", "Mine");
    expect(await applyCalendarTitle("c", "Board review")).toBe(false);
    expect(row("c")).toEqual(["Mine", "manual"]);
  });

  it("announce fires only when a row changed", async () => {
    const dispatch = vi.spyOn(window, "dispatchEvent");
    const setItem = vi.spyOn(safeLocalStorage, "setItem").mockImplementation(() => {});
    addRow("a", "Old", "auto");
    addRow("m", "Mine", "manual");

    await applyCalendarTitle("m", "Nope");
    expect(dispatch).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();

    await applyCalendarTitle("a", "Yes");
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect((dispatch.mock.calls[0][0] as CustomEvent).detail).toEqual({
      id: "a",
      title: "Yes",
      titleSource: "calendar",
    });
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(setItem.mock.calls[0][1] as string)).toMatchObject({
      id: "a",
      title: "Yes",
      titleSource: "calendar",
    });
  });

  it("adopt failure leaves the inserted row and resolves", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(snapshotAction, "getCalendarSnapshot").mockRejectedValue(new Error("boom"));
    await expect(createConversation(conversation("c"))).resolves.toMatchObject({ id: "c" });
    expect(row("c")).toEqual(["Original", "auto"]);
    const stmt = bind("SELECT COUNT(*) AS n FROM messages WHERE conversation_id = 'c'");
    stmt.step();
    expect(stmt.getAsObject().n).toBe(1);
    stmt.free();
  });

  it("automatic title paths never touch a calendar row", async () => {
    addRow("c", "From event", "calendar");
    await updateConversationTitle("c", "Auto");
    await applySummaryTitleToConversation("c", "Summary");
    expect(row("c")).toEqual(["From event", "calendar"]);
  });
});
