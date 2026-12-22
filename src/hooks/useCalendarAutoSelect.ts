import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { listen } from "@tauri-apps/api/event";
import { isCalendarAutoSelectEnabled, planAutoSelect } from "@/lib/calendar/auto-select";
import { pickCurrentMeeting } from "@/lib/calendar/current-meeting";
import { fetchCurrentMeetings } from "@/lib/calendar/fetch-current-meetings";
import { detectionLog } from "@/lib/detection-log";
import {
  getActiveAutoRecording,
  setCardEvent,
  type ActiveAutoRecording,
} from "@/lib/meeting-cards.store";
import type {
  CalendarParticipant,
  CreateContactResult,
  OdooContact,
  SelectedTarget,
  SelectedTargets,
} from "@/types";

interface AutoSelectInputs {
  /** The synced contact cache, or `null` while it is not ready. */
  contacts: OdooContact[] | null;
  /** Meeting capture is on (useCompletion's `recording`). A waiting run waits for it too. */
  recording: boolean;
  targetsRef: RefObject<SelectedTargets>;
  addTarget: (t: SelectedTarget) => Promise<{ ok: boolean; reason?: "cap" }>;
  onCreateContact: (
    participant: CalendarParticipant,
    draft: { name: string; parentId: number | null }
  ) => Promise<CreateContactResult>;
}

/**
 * When meeting capture starts (useCompletion's `meetingCaptureStarted`), adds
 * the current Outlook meeting's attendees as Odoo targets, creating a contact
 * for a clearly new attendee, with no confirm click. Only the clear case -
 * see planAutoSelect - and only while CALENDAR_AUTO_SELECT_ENABLED is on.
 *
 * Writes through useOdooTarget's own addTarget/onCreateContact, so the picker,
 * the "Logging to" list and the database stay in step. Silent in the UI: a
 * skipped or failed run leaves today's confirm-only flow. Each outcome is one
 * detection.log line ("autoselect ..."), the only trace a release build keeps.
 *
 * A capture that finds the contact cache not ready yet (the app launched into a
 * call already on, so the mic opens before the app-start sync finishes) waits,
 * and runs once when the cache turns ready while capture is on - unless the
 * targets moved on first (new conversation, Clear, instance change, meeting over).
 */
export function useCalendarAutoSelect(inputs: AutoSelectInputs): void {
  // The listeners below register once; they read the latest props through this.
  // A LAYOUT effect, like useOdooTarget's mirrors: useCompletion's capture-edge
  // effect can dispatch meetingCaptureStarted synchronously inside the same
  // commit's passive-effect flush, before a passive sync here would have run.
  const latest = useRef(inputs);
  useLayoutEffect(() => {
    latest.current = inputs;
  });

  const inFlight = useRef(false);
  // Bumped by anything that moves the targets to another conversation or
  // instance, or empties them (the picker's Clear). A run stops at its next
  // write when this changes under it.
  const generation = useRef(0);
  // After an instance change the cache still holds the OUTGOING instance's rows
  // until the resync replaces the array (CalendarProposalState's `idle` doc);
  // an id from one instance names a different partner in another.
  const staleContacts = useRef<OdooContact[] | null | undefined>(undefined);
  // A capture that found the cache unusable, holding the recording it saw.
  const waiting = useRef<{ rec: ActiveAutoRecording | null } | null>(null);

  const dropWaiting = () => {
    if (!waiting.current) return;
    waiting.current = null;
    detectionLog("autoselect wait dropped");
  };

  useEffect(() => {
    const bump = () => {
      generation.current += 1;
      dropWaiting();
    };
    window.addEventListener("newConversationStarted", bump);
    window.addEventListener("odooTargetsCleared", bump);
    window.addEventListener("conversationTargetsRestored", bump);
    window.addEventListener("meetingOver", dropWaiting);
    return () => {
      window.removeEventListener("newConversationStarted", bump);
      window.removeEventListener("odooTargetsCleared", bump);
      window.removeEventListener("conversationTargetsRestored", bump);
      window.removeEventListener("meetingOver", dropWaiting);
    };
  }, []);

  useEffect(() => {
    // Disposed flag: see useCalendarProposal's listeners for the
    // unmount-before-resolve race.
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen("odoo-instance-changed", () => {
      generation.current += 1;
      staleContacts.current = latest.current.contacts;
      dropWaiting();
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

  const failed = (err: unknown) => {
    // No message text in the log: it can carry contact or calendar data.
    detectionLog("autoselect error");
    console.error("Calendar auto-select failed:", err);
  };

  /** Why the cache cannot be used yet, or null when it can. */
  const unusable = (contacts: OdooContact[] | null) =>
    contacts === null
      ? "null"
      : contacts.length === 0
        ? "empty"
        : contacts === staleContacts.current
          ? "stale"
          : null;

  // Reads only refs, so one instance serves both callers below.
  const run = useCallback(async (rec: ActiveAutoRecording | null) => {
    if (inFlight.current) {
      detectionLog("autoselect skip in-flight");
      return;
    }
    inFlight.current = true;
    try {
      if (!isCalendarAutoSelectEnabled()) {
        detectionLog("autoselect skip disabled");
        return;
      }
      const { contacts } = latest.current;
      const notReady = unusable(contacts);
      if (contacts === null || notReady) {
        waiting.current = { rec };
        detectionLog(`autoselect wait contacts=${notReady}`);
        return;
      }
      const mine = generation.current;

      const fetched = await fetchCurrentMeetings();
      if (fetched.kind !== "ok") {
        detectionLog(
          `autoselect skip calendar=${fetched.kind === "error" ? `error ${fetched.code}` : fetched.kind}`
        );
        return;
      }
      if (rec && !rec.gated) {
        const pick = pickCurrentMeeting(fetched.events, Date.now());
        if (pick.kind === "one") setCardEvent(rec.id, pick.event, fetched.ownAddress);
      }
      const plan = planAutoSelect({
        events: fetched.events,
        ownAddress: fetched.ownAddress,
        contacts,
        targets: latest.current.targetsRef.current,
        now: Date.now(),
      });
      if (plan.kind === "skip") {
        detectionLog(`autoselect skip plan=${plan.reason}`);
        return;
      }
      detectionLog(`autoselect apply add=${plan.add.length} create=${plan.create.length}`);

      const movedOn = () => {
        if (generation.current === mine) return false;
        detectionLog("autoselect stop targets-changed");
        return true;
      };
      const refused = (added: { ok: boolean }) => {
        if (added.ok) return false;
        detectionLog("autoselect stop add-refused");
        return true;
      };
      // Sequential: addSelectedTarget is a non-atomic check-then-act. Matches
      // first, so an Odoo failure on a create cannot cost them.
      for (const contact of plan.add) {
        if (movedOn()) return;
        const added = await latest.current.addTarget({
          model: "res.partner",
          resId: contact.id,
          name: contact.name,
        });
        // Any refusal (cap, or an error addTarget already toasted) would only repeat.
        if (refused(added)) return;
      }
      for (const { participant, name, parentId } of plan.create) {
        if (movedOn()) return;
        const created = await latest.current.onCreateContact(participant, { name, parentId });
        if (created.kind !== "created" && created.kind !== "adopted-active") {
          detectionLog(`autoselect create ${created.kind}`);
          continue;
        }
        if (movedOn()) return;
        const added = await latest.current.addTarget({
          model: "res.partner",
          resId: created.contact.id,
          name: created.contact.name,
        });
        if (refused(added)) return;
      }
    } finally {
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    const onCaptureStarted = () => {
      run(getActiveAutoRecording()).catch(failed);
    };
    window.addEventListener("meetingCaptureStarted", onCaptureStarted);
    return () => window.removeEventListener("meetingCaptureStarted", onCaptureStarted);
  }, [run]);

  // Once, for the capture that found the cache not ready. Every reload passes a
  // new array, so this sees the sync that fills it. Held, not dropped, while
  // capture is off: detection flaps mid-call, and a restart inside the gap
  // dispatches no new meetingCaptureStarted.
  useEffect(() => {
    const capture = waiting.current;
    if (!capture || !inputs.recording || unusable(inputs.contacts)) return;
    waiting.current = null;
    detectionLog("autoselect retry");
    run(capture.rec).catch(failed);
  }, [inputs.contacts, inputs.recording, run]);
}