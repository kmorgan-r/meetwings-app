import { parseSnapshot, type CalendarSnapshot } from "@/lib/calendar/calendar-snapshot";
import { insideEvent } from "@/lib/calendar/current-meeting";
import { getDatabase } from "./config";

/**
 * One calendar snapshot per conversation. There is deliberately no foreign
 * key: deleteConversation / deleteAllConversations remove the row explicitly.
 * NO `BEGIN` / `COMMIT` here (see the top of notion-queue.action.ts).
 */
export const CALENDAR_SNAPSHOT_SQL = {
  upsert: `
INSERT INTO calendar_snapshots (conversation_id, snapshot_json, updated_at)
VALUES (?, ?, ?)
ON CONFLICT(conversation_id) DO UPDATE SET
  snapshot_json = excluded.snapshot_json,
  updated_at = excluded.updated_at`,
  byConversation: "SELECT snapshot_json FROM calendar_snapshots WHERE conversation_id = ?",
  listAll: "SELECT conversation_id, snapshot_json FROM calendar_snapshots",
  deleteOne: "DELETE FROM calendar_snapshots WHERE conversation_id = ?",
  deleteAll: "DELETE FROM calendar_snapshots",
} as const;

export async function saveCalendarSnapshot(
  conversationId: string,
  snapshot: CalendarSnapshot,
  now: number
): Promise<void> {
  const db = await getDatabase();
  await db.execute(CALENDAR_SNAPSHOT_SQL.upsert, [
    conversationId,
    JSON.stringify(snapshot),
    now,
  ]);
}

export async function deleteCalendarSnapshot(conversationId: string): Promise<void> {
  const db = await getDatabase();
  await db.execute(CALENDAR_SNAPSHOT_SQL.deleteOne, [conversationId]);
}

/** A missing or corrupt row reads as null; parseSnapshot never throws. */
export async function getCalendarSnapshot(
  conversationId: string
): Promise<CalendarSnapshot | null> {
  const db = await getDatabase();
  const found = await db.select<{ snapshot_json: string }[]>(
    CALENDAR_SNAPSHOT_SQL.byConversation,
    [conversationId]
  );
  return parseSnapshot(found[0]?.snapshot_json ?? null);
}

/** Every parseable snapshot by conversation id; null means the read failed. */
export async function listCalendarSnapshots(): Promise<Map<string, CalendarSnapshot> | null> {
  try {
    const db = await getDatabase();
    const rows = await db.select<{ conversation_id: string; snapshot_json: string }[]>(
      CALENDAR_SNAPSHOT_SQL.listAll
    );
    const map = new Map<string, CalendarSnapshot>();
    for (const row of rows) {
      const snapshot = parseSnapshot(row.snapshot_json);
      if (snapshot) map.set(row.conversation_id, snapshot);
    }
    return map;
  } catch (error) {
    console.error("Failed to list calendar snapshots:", error);
    return null;
  }
}

/**
 * The JSON a new send stores: the conversation's snapshot when the send's span
 * lies inside its event, otherwise null. Decided once at send creation; the
 * send never re-reads the snapshot. Re-serialized, so a stored copy is always
 * the normalized form parseSnapshot reads back.
 */
export async function snapshotJsonForSpan(
  conversationId: string,
  span: { start: number; end: number }
): Promise<string | null> {
  const snapshot = await getCalendarSnapshot(conversationId);
  return snapshot !== null && insideEvent(span, snapshot) ? JSON.stringify(snapshot) : null;
}
