import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { CalendarSnapshot } from "@/lib/calendar/calendar-snapshot";
import { listCalendarSnapshots } from "@/lib/database/calendar-snapshot.action";
import {
  listSummaryDigests,
  type SummaryDigest,
} from "@/lib/database/summary-digest.action";
import type { ConversationListItem } from "@/types/completion";

export interface MeetingSources {
  snapshots: Map<string, CalendarSnapshot>;
  digests: Map<string, SummaryDigest>;
}

/**
 * Snapshot and digest maps, refreshed with the conversation list on mount and
 * on window focus. The list reloads first, so the maps never run ahead of it.
 */
export function useMeetingSources(
  reloadConversations: () => Promise<ConversationListItem[] | null>
): MeetingSources {
  const [sources, setSources] = useState<MeetingSources>(() => ({
    snapshots: new Map(),
    digests: new Map(),
  }));
  // Write-only mirror, so the focus listener registers once.
  const reloadRef = useRef(reloadConversations);
  useLayoutEffect(() => {
    reloadRef.current = reloadConversations;
  });
  // Latest wins: only the newest refresh may commit.
  const seq = useRef(0);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const token = ++seq.current;
      const current = () => active && token === seq.current;
      let list: ConversationListItem[] | null = null;
      try {
        list = await reloadRef.current();
      } catch (error) {
        console.error("Failed to reload conversations:", error);
      }
      if (list === null || !current()) return;
      // Neither read rejects: each resolves null on failure.
      const [snapshots, digests] = await Promise.all([
        listCalendarSnapshots(),
        listSummaryDigests(),
      ]);
      if (!current()) return;
      setSources((prev) => ({
        snapshots: snapshots ?? prev.snapshots,
        digests: digests ?? prev.digests,
      }));
    };

    void refresh();
    let un: (() => void) | undefined;
    void getCurrentWebviewWindow()
      .onFocusChanged(({ payload }) => {
        // It fires on blur too.
        if (payload && active) void refresh();
      })
      .then((stop) => {
        // Unmounted while onFocusChanged was pending: release at once.
        if (active) un = stop;
        else stop();
      });
    return () => {
      active = false;
      un?.();
    };
  }, []);

  return sources;
}
