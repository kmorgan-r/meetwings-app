import fs from "node:fs";
import path from "node:path";
import initSqlJs, { type Database as SqlJsDatabase } from "sql.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readMigration } from "./helpers/migration-14";

let db: SqlJsDatabase;
let failing = false;

async function rawSelect(sql: string, params?: unknown[]) {
  if (failing) throw new Error("db down");
  const stmt = db.prepare(sql);
  stmt.bind((params ?? []) as never[]);
  const out: Record<string, unknown>[] = [];
  while (stmt.step()) out.push(stmt.getAsObject());
  stmt.free();
  return out;
}

vi.mock("@/lib/database/config", () => ({
  getDatabase: async () => ({ select: rawSelect }),
}));

import { listSummaryDigests } from "@/lib/database/summary-digest.action";

function addSummary(
  conversationId: string,
  cols: { participants?: string | null; actionItems?: string | null; title?: string | null } = {}
) {
  db.run(
    `INSERT INTO meeting_summaries
       (id, conversation_id, summary, title, participants, action_items, meeting_started_at, meeting_ended_at, created_at, updated_at)
     VALUES (?, ?, 'sum', ?, ?, ?, 100, 200, 1, 1)`,
    [
      `id-${conversationId}`,
      conversationId,
      cols.title ?? null,
      cols.participants ?? null,
      cols.actionItems ?? null,
    ]
  );
}

beforeEach(async () => {
  failing = false;
  const wasmBinary = fs.readFileSync(
    path.resolve(__dirname, "../../node_modules/sql.js/dist/sql-wasm.wasm")
  );
  const SQL = await initSqlJs({ wasmBinary });
  db = new SQL.Database();
  db.run(readMigration("chat-history.sql"));
  db.run(readMigration("chat-history-v8.sql"));
  db.run(readMigration("meeting-context.sql"));
  db.run(readMigration("meeting-context-v7.sql"));
  db.run(readMigration("meeting-context-v9.sql"));
});

afterEach(() => {
  db.close();
});

describe("listSummaryDigests", () => {
  it("maps every column", async () => {
    addSummary("c1", { title: "Kickoff", participants: '["Ann","Bob"]', actionItems: '["Ship it"]' });
    addSummary("c2", { participants: "{not json", actionItems: null, title: "" });
    const map = await listSummaryDigests();
    expect(map?.get("c1")).toEqual({
      summary: "sum",
      title: "Kickoff",
      participants: ["Ann", "Bob"],
      actionItems: ["Ship it"],
      meetingStartedAt: 100,
      meetingEndedAt: 200,
    });
    expect(map?.get("c2")).toMatchObject({ title: null, participants: [], actionItems: [] });
  });

  it("keeps only string entries of array columns", async () => {
    addSummary("c1", { participants: '{"a":1}', actionItems: '["Ann", 3, null]' });
    addSummary("c2", { participants: '["Ann", 3, null]' });
    const map = await listSummaryDigests();
    expect(map?.get("c1")).toMatchObject({ participants: [], actionItems: ["Ann"] });
    expect(map?.get("c2")?.participants).toEqual(["Ann"]);
  });

  it("an empty table gives an empty map", async () => {
    expect((await listSummaryDigests())?.size).toBe(0);
  });

  it("resolves null when the database throws", async () => {
    failing = true;
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await listSummaryDigests()).toBeNull();
    err.mockRestore();
  });
});
