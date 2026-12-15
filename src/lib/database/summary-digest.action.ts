import { getDatabase } from "./config";
import { safeJsonParse } from "./meeting-context.action";

export interface SummaryDigest {
  summary: string;
  title: string | null;
  participants: string[];
  actionItems: string[];
  meetingStartedAt: number | null;
  meetingEndedAt: number | null;
}

interface DigestRow {
  conversation_id: string;
  summary: string;
  title: string | null;
  participants: string | null;
  action_items: string | null;
  meeting_started_at: number | null;
  meeting_ended_at: number | null;
}

function stringList(json: string | null): string[] {
  const parsed = safeJsonParse<unknown>(json, []);
  return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
}

/** Every summary digest by conversation id; null means the read failed. */
export async function listSummaryDigests(): Promise<Map<string, SummaryDigest> | null> {
  try {
    const db = await getDatabase();
    const rows = await db.select<DigestRow[]>(
      "SELECT conversation_id, summary, title, participants, action_items, meeting_started_at, meeting_ended_at FROM meeting_summaries"
    );
    return new Map(
      rows.map((row) => [
        row.conversation_id,
        {
          summary: row.summary,
          title: row.title || null,
          participants: stringList(row.participants),
          actionItems: stringList(row.action_items),
          meetingStartedAt: row.meeting_started_at ?? null,
          meetingEndedAt: row.meeting_ended_at ?? null,
        },
      ])
    );
  } catch (error) {
    console.error("Failed to list summary digests:", error);
    return null;
  }
}
