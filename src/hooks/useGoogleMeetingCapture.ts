import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import type { CalendarSnapshot } from "@/lib/calendar/calendar-snapshot";
import {
  OUTLOOK_CHECK_TIMEOUT_MS,
  decideCheckOne,
  withTimeout,
} from "@/lib/calendar/auto-notion";
import { decideSnapshot, googleSnapshot } from "@/lib/calendar/capture-decision";
import { pickCurrentMeeting } from "@/lib/calendar/current-meeting";
import {
  QUERY_WINDOW_MS,
  fetchCurrentMeetings,
  fetchMeetingsBetween,
} from "@/lib/calendar/fetch-current-meetings";
import { fetchCurrentGoogleMeetings } from "@/lib/calendar/fetch-google-meetings";
import { detectionLog } from "@/lib/detection-log";
import { applyCalendarTitle } from "@/lib/database/chat-history.action";
import {
  deleteCalendarSnapshot,
  saveCalendarSnapshot,
} from "@/lib/database/calendar-snapshot.action";
import { amberKindFor } from "@/lib/meeting-detect";
import {
  dismissAmber,
  getActiveAutoRecording,
  setCardEvent,
  showAmber,
  type ActiveAutoRecording,
} from "@/lib/meeting-cards.store";
import { GOOGLE_CONNECTION_CHANGED_EVENT } from "@/lib/storage/google-config.storage";
import type { UseNotionPickReturn } from "@/hooks/useNotionPick";

export interface GoogleMeetingCaptureInputs {
  currentConversationId: string | null;
  /** True when Notion is available to tick. Gates only the tick: Outlook is
   * always read for the snapshot. */
  tickEnabled: boolean;
  notionPick: Pick<UseNotionPickReturn, "autoTick" | "autoUntick" | "handTouchesRef">;
}

// Names one failed-read warning; survives remounts so a new one never reuses an id.
let amberEpisode = 0;

type Pending = { kind: "save"; snapshot: CalendarSnapshot } | { kind: "delete" };

// The capture a read is for: its start time, recording and conversation generation.
type ReadCtx = { at: number; rec: ActiveAutoRecording | null; gen: number };

/**
 * When meeting capture starts, reads Google and Outlook once and stores the
 * current meeting's guests as the conversation's snapshot, then names the
 * conversation after it. Google's usable pick wins, else Outlook's; with
 * neither, the older snapshot is removed (decideSnapshot). Fire-and-forget: it
 * never throws into the capture dispatch and never delays the recording. A
 * failed Google capture-start read shows the amber warning and arms one re-read
 * at the original capture time after a Google reconnect; each read writes one
 * detection.log line per calendar.
 */
export function useGoogleMeetingCapture(inputs: GoogleMeetingCaptureInputs): void {
  // Declared BEFORE the flush layout effect so flush sees the new id on the
  // same commit.
  const latest = useRef(inputs);
  useLayoutEffect(() => {
    latest.current = inputs;
  });

  // Bumped by every capture start and by a Google connection change.
  const readSeq = useRef(0);
  // Bumped by newConversationStarted and conversationLoaded (not
  // odooTargetsCleared, spec 8.3).
  const convGen = useRef(0);
  // Bumped by those two AND odooTargetsCleared: guards the tick.
  const tickGen = useRef(0);
  const pending = useRef<Pending | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());

  const flush = useCallback(() => {
    const job = pending.current;
    // The rollover dispatches meetingCaptureStarted before React commits the
    // null id, so a result resolving before that commit would flush to the
    // previous conversation. Safe only because the read awaits IPC plus HTTP.
    // Opening another conversation mid-read drops the result instead
    // (conversationLoaded below): no snapshot beats the wrong one.
    const id = latest.current.currentConversationId;
    if (!job || !id) return;
    pending.current = null;
    const now = Date.now();
    const write = async () => {
      if (job.kind === "delete") return deleteCalendarSnapshot(id);
      await saveCalendarSnapshot(id, job.snapshot, now);
      await applyCalendarTitle(id, job.snapshot.subject);
    };
    chain.current = chain.current.then(write).catch(() => {});
  }, []);

  useLayoutEffect(() => {
    flush();
  }, [inputs.currentConversationId, flush]);

  useEffect(() => {
    const onNewConversation = () => {
      convGen.current += 1;
      tickGen.current += 1;
      pending.current = null;
      if (arm.current) dismissAmber(arm.current.episode);
      arm.current = null;
    };
    // Drops a late tick but never the snapshot (spec 8.3).
    const onTargetsCleared = () => {
      tickGen.current += 1;
    };
    window.addEventListener("newConversationStarted", onNewConversation);
    window.addEventListener("conversationLoaded", onNewConversation);
    window.addEventListener("odooTargetsCleared", onTargetsCleared);
    return () => {
      window.removeEventListener("newConversationStarted", onNewConversation);
      window.removeEventListener("conversationLoaded", onNewConversation);
      window.removeEventListener("odooTargetsCleared", onTargetsCleared);
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen(GOOGLE_CONNECTION_CHANGED_EVENT, () => {
      readSeq.current += 1;
      pending.current = null;
      // Exactly one re-read: two would drop each other, and an older capture's
      // arm must never decide the current conversation's snapshot.
      const ctx = inflight.current ?? arm.current;
      if (ctx) void read.current("reconnect", ctx).catch(() => {});
    }).then((fn) => {
      if (disposed) {
        fn();
        return;
      }
      unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Held across renders so the capture and connection-changed listeners share
  // one read. Re-assigned each run of the effect below.
  const read = useRef<(src: "capture" | "reconnect", ctx: ReadCtx) => Promise<void>>(
    async () => {}
  );
  // Set by a capture read that errored: lets a Google reconnect re-read the
  // same meeting (at the capture-start time, for the same recording).
  const arm = useRef<{
    at: number;
    rec: ActiveAutoRecording | null;
    gen: number;
    episode: number;
  } | null>(null);
  // The read in progress, so a Google reconnect can re-read it: an Outlook-only
  // capture never sets `arm`.
  const inflight = useRef<ReadCtx | null>(null);

  useEffect(() => {
    read.current = async (src, ctx) => {
      // Its own copy: a re-read of the same capture is a new entry, so this
      // read's finally never clears it.
      const mine = { ...ctx };
      inflight.current = mine;
      try {
        const { at, rec, gen } = mine;
        const seq = ++readSeq.current;
        // Captured before any await: the touch count at the event, and the
        // tick generation.
        const tick = tickGen.current;
        const touches = latest.current.notionPick.handTouchesRef.current;
        const tickEnabled = src === "capture" && latest.current.tickEnabled;
        const now = at;
        const g = fetchCurrentGoogleMeetings(now);
        // Always read, whatever the auto-select setting or tickEnabled. Never
        // rejects, so it is safe to leave unawaited if the Google result is dropped.
        const o = withTimeout(
          src === "capture"
            ? fetchCurrentMeetings()
            : fetchMeetingsBetween(at - QUERY_WINDOW_MS, at + QUERY_WINDOW_MS),
          OUTLOOK_CHECK_TIMEOUT_MS
        );
        const result = await g;
        if (seq !== readSeq.current || gen !== convGen.current) {
          detectionLog(`google read stale src=${src}`);
          return;
        }
        const pick = result.kind === "ok" ? pickCurrentMeeting(result.events, now) : null;
        if (result.kind === "ok") {
          detectionLog(`google read ok events=${result.events.length} pick=${pick?.kind} src=${src}`);
        } else if (result.kind === "error") {
          detectionLog(`google read error ${result.code} src=${src}`);
        } else {
          detectionLog(`google read absent src=${src}`);
        }
        if (result.kind === "error") {
          if (src === "capture") {
            const episode = arm.current?.episode ?? ++amberEpisode;
            showAmber({ variant: amberKindFor(result.code, result.config), episode });
            arm.current = { at, rec, gen, episode };
          }
        } else {
          if (arm.current) dismissAmber(arm.current.episode);
          arm.current = null;
        }
        if (rec?.gated && result.kind === "ok" && pick?.kind === "one") {
          setCardEvent(rec.id, pick.event, result.ownAddress);
        }
        // Google's pick is stored before the Outlook wait; without one the
        // save-or-delete decision waits for Outlook.
        const early = googleSnapshot(result, at);
        if (early) {
          pending.current = { kind: "save", snapshot: early };
          flush();
        }
        const outlook = await o;
        const outcome =
          outlook === "timeout"
            ? "timeout"
            : outlook.kind === "ok"
              ? `ok events=${outlook.events.length}`
              : outlook.kind === "error"
                ? `error ${outlook.code}`
                : "absent";
        detectionLog(`outlook read ${outcome} src=${src}`);
        // Never tickGen: odooTargetsCleared drops a late tick but never the snapshot.
        if (!early && seq === readSeq.current && gen === convGen.current) {
          const decision = decideSnapshot(src, result, outlook, at);
          if (decision) {
            pending.current = decision;
            flush();
          }
        }
        if (!tickEnabled) return;
        if (seq !== readSeq.current || tick !== tickGen.current) return;
        // Notion may have become unavailable while Outlook was pending.
        if (!latest.current.tickEnabled) return;
        const { notionPick } = latest.current;
        if (decideCheckOne(result, outlook, now) === "tick") notionPick.autoTick(touches);
        else notionPick.autoUntick();
      } finally {
        if (inflight.current === mine) inflight.current = null;
      }
    };
  }, [flush]);

  useEffect(() => {
    const onCaptureStarted = () => {
      // Read synchronously: a result landing after a newer recording started
      // must not label it (setCardEvent ignores the stale id). A reconnect
      // read labels the recording the capture read saw.
      const ctx = { at: Date.now(), rec: getActiveAutoRecording(), gen: convGen.current };
      read.current("capture", ctx).catch(() => {});
    };
    window.addEventListener("meetingCaptureStarted", onCaptureStarted);
    return () => window.removeEventListener("meetingCaptureStarted", onCaptureStarted);
  }, []);
}
