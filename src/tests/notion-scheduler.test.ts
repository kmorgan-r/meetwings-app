import fs from "node:fs";
import path from "node:path";
import initSqlJs, { type Database as SqlJsDatabase } from "sql.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let db: SqlJsDatabase;

async function rawExecute(sql: string, params?: unknown[]) {
  db.run(sql, (params ?? []) as never[]);
  return { rowsAffected: db.getRowsModified(), lastInsertId: 0 };
}
async function rawSelect(sql: string, params?: unknown[]) {
  const stmt = db.prepare(sql);
  stmt.bind((params ?? []) as never[]);
  const out: Record<string, unknown>[] = [];
  while (stmt.step()) out.push(stmt.getAsObject());
  stmt.free();
  return out;
}

const m = vi.hoisted(() => ({
  execute: vi.fn(),
  select: vi.fn(),
  emit: vi.fn(),
  listen: vi.fn(),
  runNotionSend: vi.fn(),
  buildSendDeps: vi.fn(),
  isConfigured: vi.fn(),
  unlisten: vi.fn(),
  active: {
    id: null as string | null,
    capturing: null as string | null,
    meeting: null as string | null,
  },
}));

vi.mock("@/lib/database/config", () => ({
  getDatabase: async () => ({ execute: m.execute, select: m.select }),
}));
vi.mock("@tauri-apps/api/event", () => ({ emit: m.emit, listen: m.listen }));
vi.mock("@/lib/notion/send", () => ({ runNotionSend: m.runNotionSend, buildSendDeps: m.buildSendDeps }));
vi.mock("@/lib/storage/notion-config.storage", () => ({ isNotionConfigured: m.isConfigured }));
vi.mock("@/lib/storage/active-conversation.storage", () => ({
  getActiveConversationId: () => m.active.id,
  getCapturingConversationId: () => m.active.capturing,
  getMeetingConversationId: () => m.active.meeting,
  isConversationRecording: (id: string) => id === m.active.capturing || id === m.active.meeting,
}));

import { MEETING_CONVERSATION_GAP_MS } from "@/config";
import type { NotionItem, WaitingRow } from "@/lib/database/notion-queue.action";
import { HOLD_MS } from "@/lib/odoo/meeting-log";
import {
  dontSendToNotion,
  retryNotionSend,
  sendConversationToNotion,
  sendRowsToNotion,
} from "@/lib/notion/actions";
import { isQuiet, joinSets, openSends } from "@/lib/notion/join";
import {
  NOTION_KICK_EVENT,
  NOTION_TICK_MS,
  ensureNotionScheduler,
  isNotionSchedulerStarted,
  resetNotionSchedulerForTests,
  runNotionTick,
  type SchedulerDeps,
} from "@/lib/notion/scheduler";
import { outcomeFor } from "@/lib/notion/errors";
import { deleteConversation } from "@/lib/database/chat-history.action";
import { saveCalendarSnapshot } from "@/lib/database/calendar-snapshot.action";
import { parseSnapshot, type CalendarSnapshot } from "@/lib/calendar/calendar-snapshot";
import { MIGRATIONS, applyMigration14 } from "./helpers/migration-14";

const GAP = MEETING_CONVERSATION_GAP_MS;
const MIN = 60_000;
const T0 = 1_700_000_000_000;

function seedRow(over: Record<string, unknown>, orphan = false) {
  // A waiting row's conversation exists unless the test is about a deleted one.
  const conv = over.conversation_id === undefined ? "c1" : (over.conversation_id as string | null);
  if (!orphan && conv !== null) {
    db.run("INSERT OR IGNORE INTO conversations (id, title, created_at, updated_at) VALUES (?, 't', 1, 1)", [conv]);
  }
  const row = {
    id: "r1", session_key: `k-${over.id ?? "r1"}`, conversation_id: "c1", instance: "",
    contact_id: null, lead_id: null, transcript: "t", transcript_start_at: T0,
    transcript_end_at: T0 + 10 * MIN, status: "none", attempts: 0, meeting_started_at: T0,
    created_at: T0, notion_status: "waiting", notion_send_id: null,
    ...over,
  };
  db.run(
    `INSERT INTO meeting_log_queue (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`,
    Object.values(row) as never[]
  );
}

let msgN = 0;
function message(conv: string, timestamp: number, over: Record<string, unknown> = {}) {
  if (!(db.exec(`SELECT 1 FROM conversations WHERE id='${conv}'`)[0])) {
    db.run("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, 't', 1, 1)", [conv]);
  }
  const row = {
    id: `m${++msgN}`, conversation_id: conv, role: "user", content: "hello", timestamp,
    attached_files: null, speaker: null, audio_source: "microphone", ...over,
  };
  db.run(
    `INSERT INTO messages (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`,
    Object.values(row) as never[]
  );
}

const rowOf = async (id: string) => (await rawSelect("SELECT * FROM meeting_log_queue WHERE id=?", [id]))[0];
const sends = () => rawSelect("SELECT * FROM notion_sends ORDER BY id");
const queue = () => rawSelect("SELECT * FROM meeting_log_queue ORDER BY transcript_start_at");

function deps(now: number, over: Partial<SchedulerDeps> = {}): SchedulerDeps {
  return { now: () => now, liveLastLineAt: () => null, fallbackProvider: () => undefined, ...over };
}

function wrow(id: string, conv: string | null, start: number, end: number): WaitingRow {
  return { id, conversation_id: conv, transcript_start_at: start, transcript_end_at: end, created_at: 0 };
}

beforeEach(async () => {
  vi.clearAllMocks();
  resetNotionSchedulerForTests();
  m.active.id = null;
  m.active.capturing = null;
  m.active.meeting = null;
  m.isConfigured.mockResolvedValue(true);
  m.emit.mockResolvedValue(undefined);
  m.unlisten = vi.fn();
  m.listen.mockResolvedValue(m.unlisten);
  m.runNotionSend.mockResolvedValue({});
  m.buildSendDeps.mockResolvedValue({ client: "c" });
  const wasmBinary = fs.readFileSync(path.resolve(__dirname, "../../node_modules/sql.js/dist/sql-wasm.wasm"));
  const SQL = await initSqlJs({ wasmBinary });
  db = new SQL.Database();
  for (const f of ["chat-history.sql", "chat-history-v8.sql", "odoo-contacts.sql", "meeting-log-queue.sql", "odoo-lead-only-target.sql"]) {
    db.run(fs.readFileSync(path.join(MIGRATIONS, f), "utf8"));
  }
  await applyMigration14(db);
  db.run(fs.readFileSync(path.join(MIGRATIONS, "notion-sends.sql"), "utf8"));
  db.run(fs.readFileSync(path.join(MIGRATIONS, "calendar-snapshots.sql"), "utf8"));
  m.execute.mockImplementation(async (sql: string, args?: unknown[]) => rawExecute(sql, args));
  m.select.mockImplementation(async (sql: string, args?: unknown[]) => rawSelect(sql, args));
});

afterEach(() => {
  resetNotionSchedulerForTests();
  vi.useRealTimers();
});

describe("joinSets / isQuiet", () => {
  it("joinSets: 29:59 gap joins, 30:00 does not; different conversations never join", () => {
    const e = 10 * MIN;
    expect(joinSets([wrow("a", "c", 0, e), wrow("b", "c", e + GAP - 1000, e + GAP + MIN)])).toHaveLength(1);
    expect(joinSets([wrow("a", "c", 0, e), wrow("b", "c", e + GAP, e + GAP + MIN)])).toHaveLength(2);
    expect(joinSets([wrow("a", "c1", 0, e), wrow("b", "c2", 1000, e)])).toHaveLength(2);
  });

  it("joinSets measures the gap from the set's max end, not the last row's end", () => {
    const sets = joinSets([wrow("a", "c", 0, 100 * MIN), wrow("b", "c", 10 * MIN, 20 * MIN), wrow("d", "c", 110 * MIN, 120 * MIN)]);
    expect(sets.map((s) => s.map((r) => r.id))).toEqual([["a", "b", "d"]]);
  });

  it("rows with a null conversation id each form their own set", () => {
    expect(joinSets([wrow("a", null, 0, MIN), wrow("b", null, 2 * MIN, 3 * MIN)])).toHaveLength(2);
  });

  it("isQuiet is inclusive at exactly the gap", () => {
    expect(isQuiet(0, GAP - 1)).toBe(false);
    expect(isQuiet(0, GAP)).toBe(true);
  });
});

describe("runNotionTick", () => {
  it("cancelled rows and rows not bound for Notion are never in a set", async () => {
    seedRow({ id: "a", notion_status: "cancelled" });
    seedRow({ id: "b", notion_status: null });
    seedRow({ id: "c", notion_status: "offered" });
    seedRow({ id: "d", notion_status: "held", created_at: T0 + 10 * MIN + 2 * GAP });
    await runNotionTick(deps(T0 + 10 * MIN + 2 * GAP));
    expect(await sends()).toEqual([]);
  });

  it("a waiting row whose conversation was deleted is cancelled and creates no send; one whose conversation exists still joins", async () => {
    seedRow({ id: "gone", conversation_id: "deleted" }, true);
    seedRow({ id: "kept", conversation_id: "c1" });
    await runNotionTick(deps(T0 + 10 * MIN + 2 * GAP));
    expect((await rowOf("gone")).notion_status).toBe("cancelled");
    expect((await rowOf("gone")).notion_send_id).toBeNull();
    expect((await sends()).map((s) => s.id)).toEqual(["kept"]);
  });

  it("flap flush at minute 10 + 40 min of unbroken talk → nothing until 30 min after the last spoken line", async () => {
    seedRow({ id: "r1" });
    for (let t = 0; t <= 50; t += 5) message("c1", T0 + t * MIN);
    await runNotionTick(deps(T0 + 45 * MIN));
    await runNotionTick(deps(T0 + 79 * MIN));
    expect(await sends()).toEqual([]);
    await runNotionTick(deps(T0 + 80 * MIN));
    expect(await sends()).toHaveLength(1);
    expect((await rowOf("r1")).notion_status).toBe("joined");
  });

  it("live transcript keeps a conversation open even with no new saved messages", async () => {
    seedRow({ id: "r1" });
    const now = T0 + 10 * MIN + GAP;
    await runNotionTick(deps(now, { liveLastLineAt: () => now - MIN }));
    expect(await sends()).toEqual([]);
    await runNotionTick(deps(now));
    expect(await sends()).toHaveLength(1);
  });

  it("a conversation with a live sending send is skipped", async () => {
    seedRow({ id: "r1", notion_status: "joined", notion_send_id: "r1" });
    db.run(
      "INSERT INTO notion_sends (id, conversation_id, status, claimed_at, next_at, span_start_at, span_end_at, created_at) VALUES ('r1','c1','sending',?,0,1,2,1)",
      [T0 + 100 * MIN]
    );
    seedRow({ id: "r2", transcript_start_at: T0 + 20 * MIN, transcript_end_at: T0 + 30 * MIN });
    await runNotionTick(deps(T0 + 100 * MIN + 1000));
    expect((await rowOf("r2")).notion_status).toBe("waiting");
    expect(m.runNotionSend).not.toHaveBeenCalled();
  });

  it("stale held Notion rows are promoted to waiting only after HOLD_MS + NOTION_TICK_MS", async () => {
    const now = T0 + 5 * MIN;
    seedRow({ id: "old", notion_status: "held", created_at: now - HOLD_MS - NOTION_TICK_MS, transcript_end_at: now });
    seedRow({ id: "fresh", notion_status: "held", created_at: now - HOLD_MS - 1000, transcript_end_at: now });
    await runNotionTick(deps(now));
    expect((await rowOf("old")).notion_status).toBe("waiting");
    expect((await rowOf("fresh")).notion_status).toBe("held");
  });

  it("not configured → the tick reads and writes nothing", async () => {
    m.isConfigured.mockResolvedValue(false);
    seedRow({ id: "r1" });
    await runNotionTick(deps(T0 + 10 * MIN + 2 * GAP));
    expect(m.select).not.toHaveBeenCalled();
    expect(m.execute).not.toHaveBeenCalled();
  });

  it("the tick swallows an isNotionConfigured throw: nothing written, no rejection", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    m.isConfigured.mockRejectedValue(new Error("secret meeting text"));
    await expect(runNotionTick(deps(T0))).resolves.toBeUndefined();
    expect(m.execute).not.toHaveBeenCalled();
    expect(err).toHaveBeenCalledWith("[notion] NOTION_INTERNAL", "Error");
    expect(JSON.stringify(err.mock.calls)).not.toContain("secret");
    err.mockRestore();
  });

  it("a sysaudio_conv_ waiting row never becomes a send", async () => {
    seedRow({ id: "r1", conversation_id: "sysaudio_conv_1" });
    await runNotionTick(deps(T0 + 10 * MIN + 2 * GAP));
    expect(await sends()).toEqual([]);
  });

  it("two overlapping ticks run runNotionSend once", async () => {
    seedRow({ id: "r1", notion_status: "joined", notion_send_id: "r1" });
    db.run("INSERT INTO notion_sends (id, conversation_id, status, next_at, span_start_at, span_end_at, created_at) VALUES ('r1','c1','retry',0,1,2,1)");
    let release!: () => void;
    m.runNotionSend.mockImplementation(() => new Promise<void>((r) => (release = r)));
    const d = deps(T0);
    const both = Promise.all([runNotionTick(d), runNotionTick(d)]);
    await vi.waitFor(() => expect(m.runNotionSend).toHaveBeenCalledTimes(1));
    release();
    await both;
    expect(m.runNotionSend).toHaveBeenCalledTimes(1);
  });

  it("buildSendDeps is called once for a tick with two due sends, which run sequentially", async () => {
    for (const id of ["s1", "s2"]) {
      db.run("INSERT INTO notion_sends (id, conversation_id, status, next_at, span_start_at, span_end_at, created_at) VALUES (?, ?, 'retry',0,1,2,1)", [id, id]);
    }
    await runNotionTick(deps(T0));
    expect(m.buildSendDeps).toHaveBeenCalledTimes(1);
    expect(m.runNotionSend.mock.calls.map((c) => c[0])).toEqual(["s1", "s2"]);
  });

  it("buildSendDeps error → each due send is finished with that code (failed for KEYCHAIN_UNAVAILABLE) and runNotionSend is not called", async () => {
    m.buildSendDeps.mockResolvedValue({ error: "NOTION_KEYCHAIN_UNAVAILABLE" });
    for (const id of ["s1", "s2"]) {
      db.run("INSERT INTO notion_sends (id, conversation_id, status, next_at, span_start_at, span_end_at, created_at) VALUES (?, ?, 'retry',0,1,2,1)", [id, id]);
    }
    await runNotionTick(deps(T0));
    expect(m.runNotionSend).not.toHaveBeenCalled();
    for (const s of await sends()) {
      expect(s).toMatchObject({ status: "failed", error_code: "NOTION_KEYCHAIN_UNAVAILABLE", attempts: 1, claimed_at: null });
    }
  });

  it.each(["saved message", "live line", "row end"])(
    "quiet is measured from the latest of the three sources (%s latest)",
    async (latest) => {
      const now = T0 + 200 * MIN;
      const recent = now - GAP + MIN; // 29 min ago: not quiet
      const old = now - GAP - 60 * MIN;
      seedRow({
        id: "r1", transcript_start_at: old - MIN,
        transcript_end_at: latest === "row end" ? recent : old,
      });
      message("c1", latest === "saved message" ? recent : old);
      const live = latest === "live line" ? recent : old;
      await runNotionTick(deps(now, { liveLastLineAt: () => live }));
      expect(await sends()).toEqual([]);
      // and with all three old it does send
      await runNotionTick(deps(now + 2 * GAP, { liveLastLineAt: () => live }));
      expect(await sends()).toHaveLength(1);
    }
  );

  it("a restart mid-meeting: recovered rows join the pre-crash rows into one send", async () => {
    seedRow({ id: "pre", transcript_start_at: T0, transcript_end_at: T0 + 10 * MIN });
    seedRow({ id: "rec", transcript_start_at: T0 + 12 * MIN, transcript_end_at: T0 + 20 * MIN });
    await runNotionTick(deps(T0 + 20 * MIN + GAP));
    const [s] = await sends();
    expect(await sends()).toHaveLength(1);
    expect(s).toMatchObject({ id: "pre", span_start_at: T0, span_end_at: T0 + 20 * MIN });
    expect((await rowOf("rec")).notion_send_id).toBe("pre");
  });
});

describe("calendar snapshot copy at send creation", () => {
  const event = (startMs: number, endMs: number): CalendarSnapshot => ({
    key: "ev1", subject: "Sync", startMs, endMs, ownAddress: "me@example.org",
    participants: [{ address: "me@example.org", name: "Me", response: null }, { address: "you@example.org", name: null, response: null }], source: "google",
  });
  const calJson = async (id: string) => (await rawSelect("SELECT calendar_json FROM notion_sends WHERE id=?", [id]))[0].calendar_json as string | null;

  it("a send inside the saved event carries a copy of the snapshot", async () => {
    const snap = event(T0, T0 + 10 * MIN);
    seedRow({ id: "r1" });
    await saveCalendarSnapshot("c1", snap, T0);
    await runNotionTick(deps(T0 + 10 * MIN + 2 * GAP));
    const json = await calJson("r1");
    expect(json).not.toBeNull();
    expect(parseSnapshot(json)).toEqual(snap);
  });

  it("a joined send 10:00-11:30 over a 10:00-10:30 event carries none", async () => {
    seedRow({ id: "r1", transcript_start_at: T0, transcript_end_at: T0 + 30 * MIN });
    seedRow({ id: "r2", transcript_start_at: T0 + 40 * MIN, transcript_end_at: T0 + 90 * MIN });
    await saveCalendarSnapshot("c1", event(T0, T0 + 30 * MIN), T0);
    await runNotionTick(deps(T0 + 90 * MIN + 2 * GAP));
    expect(await sends()).toHaveLength(1);
    expect(await calJson("r1")).toBeNull();
  });

  it("a joined send's snapshot span starts at its first row", async () => {
    // Span T0..T0+50 overlaps the T0+40..T0+100 event by 10 of 50 min: not inside.
    // From the last row's start (T0+40..T0+50) it would be wholly inside.
    seedRow({ id: "r1", transcript_start_at: T0, transcript_end_at: T0 + 30 * MIN });
    seedRow({ id: "r2", transcript_start_at: T0 + 40 * MIN, transcript_end_at: T0 + 50 * MIN });
    await saveCalendarSnapshot("c1", event(T0 + 40 * MIN, T0 + 100 * MIN), T0);
    await runNotionTick(deps(T0 + 50 * MIN + 2 * GAP));
    expect(await sends()).toHaveLength(1);
    expect((await rowOf("r2")).notion_send_id).toBe("r1");
    expect(await calJson("r1")).toBeNull();
  });

  it("a conversation's second meeting gets no snapshot", async () => {
    seedRow({ id: "r1", transcript_start_at: T0, transcript_end_at: T0 + 10 * MIN });
    seedRow({ id: "r2", transcript_start_at: T0 + 10 * MIN + 2 * GAP, transcript_end_at: T0 + 20 * MIN + 2 * GAP });
    await saveCalendarSnapshot("c1", event(T0, T0 + 10 * MIN), T0);
    await runNotionTick(deps(T0 + 20 * MIN + 4 * GAP));
    expect(await sends()).toHaveLength(2);
    expect(parseSnapshot(await calJson("r1"))).not.toBeNull();
    expect(await calJson("r2")).toBeNull();
  });

  it("deleting the conversation after the send is created leaves the copy", async () => {
    seedRow({ id: "r1" });
    await saveCalendarSnapshot("c1", event(T0, T0 + 10 * MIN), T0);
    await runNotionTick(deps(T0 + 10 * MIN + 2 * GAP));
    const before = await calJson("r1");
    expect(before).not.toBeNull();
    await deleteConversation("c1");
    expect(await rawSelect("SELECT 1 FROM calendar_snapshots WHERE conversation_id='c1'")).toEqual([]);
    expect(await calJson("r1")).toBe(before);
  });

  it("a null conversation id never reads a snapshot", async () => {
    seedRow({ id: "r1", conversation_id: null });
    await runNotionTick(deps(T0 + 10 * MIN + 2 * GAP));
    expect(await sends()).toHaveLength(1);
    expect(await calJson("r1")).toBeNull();
    expect(m.select.mock.calls.some((c) => String(c[0]).includes("calendar_snapshots"))).toBe(false);
  });
});

describe("ensureNotionScheduler", () => {
  it("starts once however many times it is called", async () => {
    vi.useFakeTimers();
    ensureNotionScheduler(deps(T0));
    ensureNotionScheduler(deps(T0));
    ensureNotionScheduler(deps(T0));
    expect(isNotionSchedulerStarted()).toBe(true);
    expect(m.listen).toHaveBeenCalledTimes(1);
    expect(m.listen.mock.calls[0][0]).toBe(NOTION_KICK_EVENT);
    await vi.advanceTimersByTimeAsync(0);
    expect(m.isConfigured).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(NOTION_TICK_MS);
    expect(m.isConfigured).toHaveBeenCalledTimes(2);
  });

  it("a NOTION_KICK_EVENT runs a tick with the overlay's latest deps", async () => {
    vi.useFakeTimers();
    const first = deps(T0, { now: vi.fn(() => T0) });
    const latest = deps(T0, { now: vi.fn(() => T0) });
    ensureNotionScheduler(first);
    await vi.advanceTimersByTimeAsync(0);
    ensureNotionScheduler(latest);
    (first.now as ReturnType<typeof vi.fn>).mockClear();
    const handler = m.listen.mock.calls[0][1] as () => void;
    handler();
    await vi.advanceTimersByTimeAsync(0);
    expect(latest.now).toHaveBeenCalled();
    expect(first.now).not.toHaveBeenCalled();
  });
});

describe("page actions", () => {
  it("sendConversationToNotion refuses system audio and converts offered rows", async () => {
    expect(await sendConversationToNotion("sysaudio_conv_1", T0)).toBe("system-audio");
    seedRow({ id: "r1", notion_status: "offered" });
    seedRow({ id: "r2", notion_status: null, transcript_start_at: T0 + 2 * GAP, transcript_end_at: T0 + 2 * GAP + MIN });
    expect(await sendConversationToNotion("c1", T0)).toBe("queued");
    expect(await rowOf("r1")).toMatchObject({ notion_status: "joined", notion_send_id: "r1" });
    expect(await rowOf("r2")).toMatchObject({ notion_status: "joined", notion_send_id: "r2" });
    expect(await sends()).toHaveLength(2);
    expect(m.emit).toHaveBeenCalledWith(NOTION_KICK_EVENT);
  });

  it("refuses the recording and the capturing conversation, and an unconfigured Notion", async () => {
    m.active.meeting = "c1";
    expect(await sendConversationToNotion("c1", T0)).toBe("active");
    m.active.meeting = null;
    m.active.capturing = "c1";
    expect(await sendConversationToNotion("c1", T0)).toBe("active");
    m.active.capturing = null;
    m.isConfigured.mockResolvedValue(false);
    expect(await sendConversationToNotion("c1", T0)).toBe("not-configured");
    expect(m.emit).not.toHaveBeenCalled();
  });

  it("accepts the conversation the overlay only has open", async () => {
    m.active.id = "c1";
    seedRow({ id: "r1", notion_status: "offered" });
    expect(await sendConversationToNotion("c1", T0)).toBe("queued");
    expect(await sends()).toHaveLength(1);
    expect(await sends()).toMatchObject([{ conversation_id: "c1" }]);
    const r = await rowOf("r1");
    expect(r.notion_status).toBe("joined");
    expect(r.notion_send_id).toBe((await sends())[0].id);
  });

  it("returns already for an open lane, a sent send, and a cancelled send with a page", async () => {
    seedRow({ id: "r1", notion_status: "joined", notion_send_id: "r1" });
    db.run("INSERT INTO notion_sends (id, conversation_id, status, span_start_at, span_end_at, created_at) VALUES ('r1','c1','sent',1,2,1)");
    expect(await sendConversationToNotion("c1", T0)).toBe("already");
    db.run("UPDATE notion_sends SET status='cancelled', page_id='p'");
    expect(await sendConversationToNotion("c1", T0)).toBe("already");
    db.run("UPDATE notion_sends SET page_id=NULL");
    seedRow({ id: "r2", notion_status: null, transcript_start_at: T0 + 2 * GAP, transcript_end_at: T0 + 2 * GAP + MIN });
    expect(await sendConversationToNotion("c1", T0)).toBe("queued");
  });

  it("a press opens a conversation auto-Notion already queued", async () => {
    seedRow({ id: "r1" });
    expect(await sendConversationToNotion("c1", T0 + 20 * MIN)).toBe("queued");
    expect(await rowOf("r1")).toMatchObject({ notion_status: "joined", notion_send_id: "r1" });
    expect(await sends()).toHaveLength(1);
  });

  it("sendConversationToNotion with no Odoo config writes status 'none' rows", async () => {
    m.active.id = "c1";
    message("c1", T0);
    message("c1", T0 + MIN);
    message("c1", T0 + 3 * GAP);
    expect(await sendConversationToNotion("c1", T0 + 4 * GAP)).toBe("queued");
    const q = await queue();
    expect(q).toHaveLength(2);
    for (const r of q) {
      expect(r).toMatchObject({ status: "none", notion_status: "joined", instance: "", conversation_id: "c1" });
      expect(String(r.session_key)).toMatch(/^notion:c1:\d+:\d+$/);
    }
    expect(m.emit).toHaveBeenCalledWith(NOTION_KICK_EVENT);
  });

  it("sendConversationToNotion on a conversation whose Odoo rows were pruned blank writes fresh 'none' rows from the saved transcript", async () => {
    seedRow({ id: "pruned", notion_status: null, status: "sent", transcript: "" });
    message("c1", T0 + 5 * MIN, { content: "real words" });
    expect(await sendConversationToNotion("c1", T0 + 4 * GAP)).toBe("queued");
    expect((await rowOf("pruned")).notion_status).toBeNull();
    const fresh = (await queue()).filter((r) => r.id !== "pruned");
    expect(fresh).toHaveLength(1);
    expect(fresh[0]).toMatchObject({ status: "none", notion_status: "joined" });
    expect(String(fresh[0].transcript)).toContain("real words");
  });

  it("returns empty when there is nothing to send, without a kick", async () => {
    expect(await sendConversationToNotion("c1", T0)).toBe("empty");
    expect(m.emit).not.toHaveBeenCalled();
  });

  it("an emit failure does not reject the action", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    m.emit.mockRejectedValue(new Error("boom"));
    seedRow({ id: "r1", notion_status: "offered" });
    await expect(sendRowsToNotion(["r1"], "c1")).resolves.toBeUndefined();
    expect((await rowOf("r1")).notion_status).toBe("joined");
    err.mockRestore();
  });

  it("page actions never call runNotionSend; they emit NOTION_KICK_EVENT", async () => {
    seedRow({ id: "r1", notion_status: "offered" });
    await sendRowsToNotion(["r1"], "c1");
    db.run("INSERT INTO notion_sends (id, conversation_id, status, span_start_at, span_end_at, created_at, error_code) VALUES ('s1','c9','failed',1,2,1,'X')");
    await retryNotionSend("s1");
    expect((await sends()).find((s) => s.id === "s1")).toMatchObject({ status: "retry", error_code: null });
    seedRow({ id: "r2", conversation_id: "c2", notion_status: "offered" });
    const rowsItem: NotionItem = { kind: "rows", conversationId: "c2", rowIds: ["r2"], status: "offered", startAt: 1, endAt: 2 };
    expect(await dontSendToNotion(rowsItem)).toBe(true);
    expect((await rowOf("r2")).notion_status).toBe("cancelled");
    expect(await dontSendToNotion(rowsItem)).toBe(false);
    expect(m.emit).toHaveBeenCalledTimes(3);
    expect(m.emit.mock.calls.every((c) => c[0] === NOTION_KICK_EVENT)).toBe(true);
    expect(m.runNotionSend).not.toHaveBeenCalled();
  });

  it("dontSendToNotion on a waiting rows item cancels the rows, and the next tick creates no send", async () => {
    seedRow({ id: "w1" });
    const item = { kind: "rows", conversationId: "c1", rowIds: ["w1"], status: "waiting", startAt: T0, endAt: T0 + 10 * MIN } as unknown as NotionItem;
    expect(await dontSendToNotion(item)).toBe(true);
    expect((await rowOf("w1")).notion_status).toBe("cancelled");
    await runNotionTick(deps(T0 + 10 * MIN + 2 * GAP));
    expect(await sends()).toEqual([]);
  });

  it("dontSendToNotion on a send item cancels the send", async () => {
    db.run("INSERT INTO notion_sends (id, conversation_id, status, span_start_at, span_end_at, created_at) VALUES ('s1','c9','retry',1,2,1)");
    const item = { kind: "send", send: (await sends())[0], rowIds: [] } as unknown as NotionItem;
    expect(await dontSendToNotion(item)).toBe(true);
    expect((await sends())[0].status).toBe("cancelled");
  });
});

describe("a press opens the send now", () => {
  const N = T0 + 10 * MIN + 2 * GAP;
  const lateWords = () => {
    message("c1", T0 + 5 * MIN);
    message("c1", T0 + 10 * MIN + 30_000, { content: "late words" });
  };
  const others = async (...ids: string[]) => (await queue()).filter((r) => !ids.includes(r.id as string));

  it("a press opens the offered rows now, with no quiet wait", async () => {
    seedRow({ id: "r1", notion_status: "offered" });
    expect(await sendConversationToNotion("c1", T0 + 11 * MIN)).toBe("queued");
    expect(await rowOf("r1")).toMatchObject({ notion_status: "joined", notion_send_id: "r1" });
    const all = await sends();
    expect(all).toHaveLength(1);
    expect(all[0].next_at).toBe(0);
    expect(m.emit).toHaveBeenCalledWith(NOTION_KICK_EVENT);
  });

  it("saved lines past the rows rebuild the send from the transcript", async () => {
    seedRow({ id: "r1", notion_status: null });
    lateWords();
    expect(await sendConversationToNotion("c1", T0 + 20 * MIN)).toBe("queued");
    expect((await rowOf("r1")).notion_status).toBeNull();
    const fresh = await others("r1");
    expect(fresh).toHaveLength(1);
    expect(fresh[0].notion_status).toBe("joined");
    expect(String(fresh[0].transcript)).toContain("late words");
    expect(await sends()).toHaveLength(1);
  });

  it("the tail rule applies to an auto-queued conversation too", async () => {
    seedRow({ id: "r1", notion_status: "waiting" });
    lateWords();
    expect(await sendConversationToNotion("c1", T0 + 20 * MIN)).toBe("queued");
    expect((await rowOf("r1")).notion_status).toBe("cancelled");
    const fresh = await others("r1");
    expect(fresh).toHaveLength(1);
    expect(fresh[0].notion_status).toBe("joined");
    expect(String(fresh[0].transcript)).toContain("late words");
    expect(await sends()).toHaveLength(1);
  });

  it("sendRowsToNotion opens an ended conversation and joins its waiting siblings", async () => {
    seedRow({ id: "r1", notion_status: "offered" });
    seedRow({ id: "r2", transcript_start_at: T0 + 15 * MIN, transcript_end_at: T0 + 20 * MIN });
    await sendRowsToNotion(["r1"], "c1", T0 + 21 * MIN);
    expect(await rowOf("r1")).toMatchObject({ notion_status: "joined", notion_send_id: "r1" });
    expect(await rowOf("r2")).toMatchObject({ notion_status: "joined", notion_send_id: "r1" });
    expect(await sends()).toHaveLength(1);
  });

  it("sendRowsToNotion rebuilds from the transcript when saved lines pass the rows", async () => {
    seedRow({ id: "r1", notion_status: "offered" });
    lateWords();
    await sendRowsToNotion(["r1"], "c1", T0 + 20 * MIN);
    expect((await rowOf("r1")).notion_status).toBe("cancelled");
    const fresh = await others("r1");
    expect(fresh).toHaveLength(1);
    expect(fresh[0].notion_status).toBe("joined");
    expect(String(fresh[0].transcript)).toContain("late words");
    expect(await sends()).toHaveLength(1);
  });

  it("a saved line exactly at the row end does not rebuild", async () => {
    seedRow({ id: "r1", notion_status: "offered" });
    message("c1", T0 + 10 * MIN);
    expect(await sendConversationToNotion("c1", T0 + 20 * MIN)).toBe("queued");
    expect(await rowOf("r1")).toMatchObject({ notion_status: "joined", notion_send_id: "r1" });
    expect(await others("r1")).toEqual([]);
    expect(await sends()).toHaveLength(1);
  });

  it("a typed line past the row end does not rebuild", async () => {
    seedRow({ id: "r1", notion_status: "offered" });
    message("c1", T0 + 15 * MIN, { audio_source: null });
    expect(await sendConversationToNotion("c1", T0 + 20 * MIN)).toBe("queued");
    expect((await rowOf("r1")).notion_status).toBe("joined");
    expect(await others("r1")).toEqual([]);
    expect(await sends()).toHaveLength(1);
  });

  it("sendRowsToNotion on a stale item sends nothing", async () => {
    seedRow({ id: "r1", notion_status: "cancelled" });
    message("c1", T0 + 15 * MIN);
    await sendRowsToNotion(["r1"], "c1", T0 + 20 * MIN);
    expect(await others("r1")).toEqual([]);
    expect(await sends()).toEqual([]);
    expect(m.emit).toHaveBeenCalledWith(NOTION_KICK_EVENT);
  });

  it("a tail rebuild leaves an earlier meeting already in Notion alone", async () => {
    seedRow({ id: "r1", notion_status: "joined", notion_send_id: "s1" });
    db.run("INSERT INTO notion_sends (id, conversation_id, status, span_start_at, span_end_at, created_at) VALUES ('s1','c1','sent',1,2,1)");
    message("c1", T0 + 5 * MIN);
    seedRow({ id: "r2", notion_status: "offered", transcript_start_at: T0 + 50 * MIN, transcript_end_at: T0 + 60 * MIN });
    message("c1", T0 + 55 * MIN);
    message("c1", T0 + 60 * MIN + 30_000, { content: "late words" });
    await sendRowsToNotion(["r2"], "c1", T0 + 70 * MIN);
    expect((await rowOf("r2")).notion_status).toBe("cancelled");
    const fresh = await others("r1", "r2");
    expect(fresh).toHaveLength(1);
    expect(fresh[0]).toMatchObject({ transcript_start_at: T0 + 55 * MIN, notion_status: "joined" });
    expect(String(fresh[0].transcript)).toContain("late words");
    expect((await sends()).map((x) => x.id)).toContain("s1");
    expect(await sends()).toHaveLength(2);
  });

  it("a press on an earlier meeting does not re-send a later one", async () => {
    seedRow({ id: "rA", notion_status: "offered" });
    message("c1", T0 + 5 * MIN);
    seedRow({ id: "rB", notion_status: "joined", notion_send_id: "sB", transcript_start_at: T0 + 50 * MIN, transcript_end_at: T0 + 60 * MIN });
    db.run("INSERT INTO notion_sends (id, conversation_id, status, span_start_at, span_end_at, created_at) VALUES ('sB','c1','sent',1,2,1)");
    message("c1", T0 + 55 * MIN);
    await sendRowsToNotion(["rA"], "c1", T0 + 70 * MIN);
    expect(await rowOf("rA")).toMatchObject({ notion_status: "joined", notion_send_id: "rA" });
    expect(await others("rA", "rB")).toEqual([]);
    expect((await sends()).map((x) => x.id).sort()).toEqual(["rA", "sB"]);
  });

  it("a press opens only its own conversation", async () => {
    const now = T0 + 25 * MIN; // c2 ended 5 min ago: not quiet
    seedRow({ id: "w2", conversation_id: "c2", notion_status: "waiting", transcript_end_at: T0 + 20 * MIN });
    seedRow({ id: "r1", notion_status: "offered" });
    expect(await sendConversationToNotion("c1", now)).toBe("queued");
    expect((await rowOf("r1")).notion_status).toBe("joined");
    expect((await rowOf("w2")).notion_status).toBe("waiting");
    expect((await sends()).filter((x) => x.conversation_id === "c2")).toEqual([]);
    seedRow({ id: "r3", notion_status: "offered", transcript_start_at: T0 + 2 * GAP, transcript_end_at: T0 + 2 * GAP + MIN });
    await sendRowsToNotion(["r3"], "c1", now + 2 * GAP + 2 * MIN);
    expect((await rowOf("r3")).notion_status).toBe("joined");
    expect((await rowOf("w2")).notion_status).toBe("waiting");
    expect((await sends()).filter((x) => x.conversation_id === "c2")).toEqual([]);
  });

  it("a null-conversation press opens only the pressed rows", async () => {
    seedRow({ id: "n1", conversation_id: null, notion_status: "offered" });
    // offered rows never reach the waiting list, so n2 is waiting: the filter alone keeps it out.
    seedRow({ id: "n2", conversation_id: null, notion_status: "waiting" });
    await sendRowsToNotion(["n1"], null, T0 + 70 * MIN);
    expect((await rowOf("n1")).notion_status).toBe("joined");
    expect(await rowOf("n2")).toMatchObject({ notion_status: "waiting", notion_send_id: null });
    expect(await sends()).toHaveLength(1);
  });

  it("a tail rebuild of an earlier meeting leaves a later meeting alone", async () => {
    seedRow({ id: "rA", notion_status: "offered" });
    message("c1", T0 + 5 * MIN);
    message("c1", T0 + 10 * MIN + 30_000, { content: "late words" });
    seedRow({ id: "rB", notion_status: "joined", notion_send_id: "sB", transcript_start_at: T0 + 50 * MIN, transcript_end_at: T0 + 60 * MIN });
    db.run("INSERT INTO notion_sends (id, conversation_id, status, span_start_at, span_end_at, created_at) VALUES ('sB','c1','sent',1,2,1)");
    message("c1", T0 + 55 * MIN, { content: "meeting b" });
    await sendRowsToNotion(["rA"], "c1", T0 + 70 * MIN);
    expect((await rowOf("rA")).notion_status).toBe("cancelled");
    const fresh = await others("rA", "rB");
    expect(fresh).toHaveLength(1);
    expect(fresh[0].notion_status).toBe("joined");
    expect(String(fresh[0].transcript)).toContain("late words");
    expect(String(fresh[0].transcript)).not.toContain("meeting b");
    const all = await sends();
    expect(all).toHaveLength(2);
    expect(all.map((x) => x.id)).toContain("sB");
  });

  it("a conversation press does not send a later meeting the user cancelled", async () => {
    seedRow({ id: "rA", notion_status: "offered" });
    message("c1", T0 + 5 * MIN);
    seedRow({ id: "rB", notion_status: "cancelled", transcript_start_at: T0 + 50 * MIN, transcript_end_at: T0 + 60 * MIN });
    message("c1", T0 + 55 * MIN);
    expect(await sendConversationToNotion("c1", T0 + 70 * MIN)).toBe("queued");
    expect((await rowOf("rA")).notion_status).toBe("joined");
    expect(await others("rA", "rB")).toEqual([]);
    expect(await sends()).toHaveLength(1);
    expect((await rowOf("rB")).notion_status).toBe("cancelled");
  });

  it("a failed fresh insert leaves nothing queued twice", async () => {
    seedRow({ id: "r1" });
    message("c1", T0 + 5 * MIN);
    message("c1", T0 + 10 * MIN + 30_000);
    let failed = false;
    m.execute.mockImplementation(async (sql: string, args?: unknown[]) => {
      if (!failed && sql.includes("INSERT INTO meeting_log_queue")) {
        failed = true;
        throw new Error("disk");
      }
      return rawExecute(sql, args);
    });
    await expect(sendConversationToNotion("c1", T0 + 20 * MIN)).rejects.toThrow();
    expect((await rowOf("r1")).notion_status).toBe("cancelled");
    expect(await others("r1")).toEqual([]);
    expect(await sends()).toEqual([]);
    expect(await sendConversationToNotion("c1", T0 + 20 * MIN)).toBe("queued");
    const fresh = await others("r1");
    expect(fresh).toHaveLength(1);
    expect(fresh[0].notion_status).toBe("joined");
    expect(await sends()).toHaveLength(1);
  });

  it("sendRowsToNotion leaves a recording conversation waiting", async () => {
    m.active.meeting = "c1";
    seedRow({ id: "r1", notion_status: "offered" });
    await sendRowsToNotion(["r1"], "c1", N);
    expect((await rowOf("r1")).notion_status).toBe("waiting");
    expect(await sends()).toEqual([]);
    expect(m.emit).toHaveBeenCalledWith(NOTION_KICK_EVENT);
  });

  it("sendRowsToNotion opens a row with no conversation now", async () => {
    seedRow({ id: "r1", conversation_id: null, notion_status: "offered" });
    await sendRowsToNotion(["r1"], null, N);
    expect((await rowOf("r1")).notion_status).toBe("joined");
    const all = await sends();
    expect(all).toHaveLength(1);
    expect(all[0].conversation_id).toBeNull();
  });

  it("sendRowsToNotion does not open system audio", async () => {
    seedRow({ id: "r1", conversation_id: "sysaudio_conv_1", notion_status: "offered" });
    await sendRowsToNotion(["r1"], "sysaudio_conv_1", N);
    expect((await rowOf("r1")).notion_status).toBe("waiting");
    expect(await sends()).toEqual([]);
  });

  it("a press racing a tick gives exactly one send", async () => {
    seedRow({ id: "r1", notion_status: null });
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let snapshotCalls = 0;
    m.select.mockImplementation(async (sql: string, args?: unknown[]) => {
      if (sql.includes("calendar_snapshots")) {
        if (++snapshotCalls === 1) await gate;
        else open();
      }
      return rawSelect(sql, args);
    });
    const p = sendConversationToNotion("c1", N);
    await vi.waitFor(async () => expect((await rowOf("r1")).notion_status).toBe("waiting"));
    const t = runNotionTick(deps(N));
    await Promise.all([p, t]);
    expect(await sends()).toHaveLength(1);
    expect(await rowOf("r1")).toMatchObject({ notion_status: "joined", notion_send_id: "r1" });
  });

  it("a press then a tick leaves one send", async () => {
    seedRow({ id: "r1", notion_status: null });
    await sendConversationToNotion("c1", N);
    await runNotionTick(deps(N));
    expect(await sends()).toHaveLength(1);
  });

  it("a re-press after a failed link heals the send", async () => {
    seedRow({ id: "r1", notion_status: "offered" });
    let failed = false;
    m.execute.mockImplementation(async (sql: string, args?: unknown[]) => {
      if (!failed && sql.includes("SET notion_status = 'joined'")) {
        failed = true;
        throw new Error("disk");
      }
      return rawExecute(sql, args);
    });
    await expect(sendConversationToNotion("c1", N)).rejects.toThrow();
    expect(await sendConversationToNotion("c1", N)).toBe("queued");
    expect(await rowOf("r1")).toMatchObject({ notion_status: "joined", notion_send_id: "r1" });
    const all = await sends();
    expect(all).toHaveLength(1);
    expect(all[0].next_at).toBe(N + 60_000);
  });
});

describe("fix round 1", () => {
  const insertSend = (id: string, status: string, extra = "") =>
    db.run(
      `INSERT INTO notion_sends (id, conversation_id, status, next_at, span_start_at, span_end_at, created_at${extra ? ", " + extra.split("=")[0] : ""}) VALUES (?, ?, ?, 0, 1, 2, 1${extra ? ", " + extra.split("=")[1] : ""})`,
      [id, id, status]
    );

  it("one blank and one non-blank candidate → fresh insert, not a conversion", async () => {
    seedRow({ id: "blank", notion_status: null, status: "sent", transcript: "" });
    seedRow({ id: "full", notion_status: null, status: "sent", transcript: "words", transcript_start_at: T0 + 2 * GAP, transcript_end_at: T0 + 2 * GAP + MIN });
    message("c1", T0 + 5 * MIN, { content: "saved words" });
    expect(await sendConversationToNotion("c1", T0 + 4 * GAP)).toBe("queued");
    expect((await rowOf("blank")).notion_status).toBeNull();
    expect((await rowOf("full")).notion_status).toBeNull();
    const fresh = (await queue()).filter((r) => r.id !== "blank" && r.id !== "full");
    expect(fresh).toHaveLength(1);
    expect(fresh[0].notion_status).toBe("joined");
  });

  it("fresh rows supersede an offered blank row: it is cancelled, one joined set remains", async () => {
    seedRow({ id: "old", notion_status: "offered", status: "sent", transcript: "" });
    message("c1", T0 + 5 * MIN, { content: "saved words" });
    expect(await sendConversationToNotion("c1", T0 + 4 * GAP)).toBe("queued");
    expect((await rowOf("old")).notion_status).toBe("cancelled");
    expect((await queue()).filter((r) => r.notion_status === "joined")).toHaveLength(1);
  });

  it("a kick during a slow tick causes exactly one follow-up tick, however many kicks", async () => {
    insertSend("s1", "retry");
    let release!: () => void;
    m.runNotionSend.mockImplementationOnce(() => new Promise<void>((r) => (release = r)));
    const d = deps(T0);
    const first = runNotionTick(d);
    await vi.waitFor(() => expect(m.runNotionSend).toHaveBeenCalledTimes(1));
    void runNotionTick(d);
    void runNotionTick(d);
    expect(m.isConfigured).toHaveBeenCalledTimes(1);
    release();
    await first;
    await vi.waitFor(() => expect(m.isConfigured).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(m.isConfigured).toHaveBeenCalledTimes(2);
  });

  it("actions.ts imports neither the scheduler nor the sender", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../lib/notion/actions.ts"), "utf8");
    expect(src).not.toMatch(/from\s+["']\.\/scheduler["']/);
    expect(src).not.toMatch(/from\s+["']\.\/send["']/);
  });

  it("buildSendDeps retry-class error: next_at follows the backoff for attempt 3; a fresh sending send is untouched", async () => {
    m.buildSendDeps.mockResolvedValue({ error: "NOTION_SERVER" });
    insertSend("s1", "retry", "attempts=2");
    insertSend("busy", "sending", "claimed_at=" + (T0 - 1000));
    await runNotionTick(deps(T0));
    const all = Object.fromEntries((await sends()).map((x) => [x.id as string, x]));
    expect(outcomeFor("NOTION_SERVER", 3, T0).nextAt).toBe(T0 + 240_000);
    expect(all.s1).toMatchObject({ status: "retry", error_code: "NOTION_SERVER", attempts: 3, next_at: T0 + 240_000 });
    expect(all.busy).toMatchObject({ status: "sending", attempts: 0, claimed_at: T0 - 1000, error_code: null });
  });

  it("sendConversationToNotion rejects when isNotionConfigured throws or the DB throws", async () => {
    m.isConfigured.mockRejectedValueOnce(new Error("x"));
    await expect(sendConversationToNotion("c1", T0)).rejects.toThrow("x");
    m.select.mockRejectedValueOnce(new Error("db"));
    await expect(sendConversationToNotion("c1", T0)).rejects.toThrow("db");
  });

  it("after a tick whose body throws, the next tick actually runs", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    m.isConfigured.mockRejectedValueOnce(new Error("x"));
    await runNotionTick(deps(T0));
    m.isConfigured.mockClear();
    await runNotionTick(deps(T0));
    expect(m.isConfigured).toHaveBeenCalledTimes(1);
    err.mockRestore();
  });

  it("reset calls the unlisten and no interval tick fires afterwards", async () => {
    vi.useFakeTimers();
    ensureNotionScheduler(deps(T0));
    await vi.advanceTimersByTimeAsync(0);
    m.isConfigured.mockClear();
    resetNotionSchedulerForTests();
    expect(m.unlisten).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3 * NOTION_TICK_MS);
    expect(m.isConfigured).not.toHaveBeenCalled();
  });
});

describe("held sends and the heal", () => {
  const Q = T0 + 10 * MIN + GAP + MIN;
  const joinedSql = "SET notion_status = 'joined'";

  it("a new send is released once its rows are linked", async () => {
    seedRow({ id: "r1" });
    await runNotionTick(deps(Q));
    expect((await sends())[0]).toMatchObject({ next_at: 0 });
    expect((await rowOf("r1")).notion_status).toBe("joined");
    expect(m.runNotionSend).toHaveBeenCalledWith("r1", expect.anything());
  });

  it("a send whose link failed is held, then healed by the next tick", async () => {
    seedRow({ id: "r1" });
    let failed = false;
    m.execute.mockImplementation(async (sql: string, args?: unknown[]) => {
      if (!failed && sql.includes(joinedSql)) {
        failed = true;
        throw new Error("link failed");
      }
      return rawExecute(sql, args);
    });
    await runNotionTick(deps(Q));
    const rows = await sends();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "r1", next_at: Q + 60_000 });
    expect((await rowOf("r1")).notion_status).toBe("waiting");
    expect(m.runNotionSend).not.toHaveBeenCalled();

    await runNotionTick(deps(Q + MIN / 2));
    expect((await rowOf("r1")).notion_status).toBe("joined");
    expect(m.runNotionSend).not.toHaveBeenCalled();

    await runNotionTick(deps(Q + 60_000));
    expect(m.runNotionSend).toHaveBeenCalledTimes(1);
    expect(m.runNotionSend).toHaveBeenCalledWith("r1", expect.anything());
  });

  it("the tick re-links a set whose send exists even when it is not quiet", async () => {
    db.run(
      "INSERT INTO notion_sends (id, conversation_id, status, next_at, span_start_at, span_end_at, created_at) VALUES ('r1','c1','retry',?,1,2,1)",
      [Q + 100 * MIN]
    );
    seedRow({ id: "r1", transcript_end_at: Q - MIN });
    await runNotionTick(deps(Q));
    expect(await rowOf("r1")).toMatchObject({ notion_status: "joined", notion_send_id: "r1" });
  });

  it("openSends skips system audio and a conversation with a live send", async () => {
    db.run(
      "INSERT INTO notion_sends (id, conversation_id, status, claimed_at, next_at, span_start_at, span_end_at, created_at) VALUES ('pre','c2','sending',?,0,1,2,1)",
      [Q]
    );
    await openSends([wrow("a", "sysaudio_conv_1", T0, T0 + MIN), wrow("b", "c2", T0, T0 + MIN)], Q);
    expect((await sends()).map((x) => x.id)).toEqual(["pre"]);
  });
});
