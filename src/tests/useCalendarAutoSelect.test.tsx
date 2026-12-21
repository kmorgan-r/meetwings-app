import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchCurrentMeetings = vi.hoisted(() => vi.fn());
vi.mock("@/lib/calendar/fetch-current-meetings", () => ({ fetchCurrentMeetings }));

const listeners = vi.hoisted(() => new Map<string, Set<(e: unknown) => void>>());
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: (e: unknown) => void) => {
    const set = listeners.get(name) ?? new Set();
    set.add(handler);
    listeners.set(name, set);
    return () => set.delete(handler);
  }),
}));

import { useCalendarAutoSelect } from "@/hooks/useCalendarAutoSelect";
import { detectionLog } from "@/lib/detection-log";
import {
  autoRecordingStarted,
  getActiveAutoRecording,
  resetMeetingCardsForTests,
} from "@/lib/meeting-cards.store";
import type {
  CalendarParticipant,
  CreateContactResult,
  OdooContact,
  SelectedTarget,
} from "@/types";

const MIN = 60_000;

function contact(id: number, email: string, name = `Contact ${id}`): OdooContact {
  return {
    id, name, email, phone: null, companyName: null, parentId: null, isCompany: false,
    active: true, writeDate: "2026-10-01 00:00:00", isColleague: false, lastMeetingAt: null,
  };
}

function person(address: string, name: string): CalendarParticipant {
  return { address, name, type: "required", isOrganizer: false };
}

const CFO = contact(7, "cfo@acme.example", "Cleo Cfo");
const CTO = contact(8, "cto@acme.example", "Theo Cto");
const CONTACTS = [CFO, CTO];
const AT_CFO = person("cfo@acme.example", "Cleo Cfo");
const AT_CTO = person("cto@acme.example", "Theo Cto");
const NEW_A = person("ana@newco.example", "Ana Newco");
const NEW_B = person("ben@otherco.example", "Ben Otherco");

/** One current meeting with these attendees, as fetchCurrentMeetings returns it. */
function meetingWith(...people: CalendarParticipant[]) {
  const now = Date.now();
  return {
    kind: "ok" as const,
    ownAddress: "me@corp.test",
    events: [
      {
        id: "ev1", subject: "Sync", startMs: now - 5 * MIN, endMs: now + 25 * MIN,
        isCancelled: false, isAllDay: false, ownResponse: "accepted",
        hasMeetLink: false,
        participants: [
          { address: "me@corp.test", name: "Me", type: "required" as const, isOrganizer: true },
          ...people,
        ],
      },
    ],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

type AddResult = { ok: boolean; reason?: "cap" };

function setup(contacts: OdooContact[] | null = CONTACTS, recording = true) {
  const addTarget = vi.fn(async (_t: SelectedTarget): Promise<AddResult> => ({ ok: true }));
  const onCreateContact = vi.fn(
    async (p: CalendarParticipant, _d: { name: string; parentId: number | null }): Promise<CreateContactResult> => ({
      kind: "created",
      contact: contact(200, p.address, p.name ?? ""),
    })
  );
  const targetsRef = { current: [] as SelectedTarget[] };
  const view = renderHook(
    (p: { contacts: OdooContact[] | null; recording?: boolean }) =>
      useCalendarAutoSelect({
        contacts: p.contacts,
        recording: p.recording ?? true,
        targetsRef,
        addTarget,
        onCreateContact,
      }),
    { initialProps: { contacts, recording } as { contacts: OdooContact[] | null; recording?: boolean } }
  );
  return { ...view, addTarget, onCreateContact, targetsRef };
}

async function captureStarts() {
  await act(async () => {
    window.dispatchEvent(new CustomEvent("meetingCaptureStarted"));
  });
}

/** The detection.log lines written so far (setup.ts mocks the logger). */
const logged = () => vi.mocked(detectionLog).mock.calls.map(([line]) => line);

/** Lets a run that is not parked on a deferred reach its end. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetMeetingCardsForTests();
  listeners.clear();
  vi.mocked(localStorage.getItem).mockReset();
  fetchCurrentMeetings.mockReset();
  fetchCurrentMeetings.mockImplementation(async () => meetingWith(AT_CFO));
});

describe("useCalendarAutoSelect card content", () => {
  it("a Teams auto recording gets the picked Outlook event", async () => {
    autoRecordingStarted({ app: "Microsoft Teams", gated: false, stop: () => {} });
    setup();
    await captureStarts();
    await waitFor(() => expect(getActiveAutoRecording()?.event?.title).toBe("Sync"));
  });

  it("a Meet auto recording gets no Outlook event", async () => {
    autoRecordingStarted({ app: "Google Meet", gated: true, stop: () => {} });
    const { addTarget } = setup();
    await captureStarts();
    await waitFor(() => expect(addTarget).toHaveBeenCalled());
    expect(getActiveAutoRecording()?.event).toBeNull();
  });
});

describe("useCalendarAutoSelect", () => {
  it("does nothing until meeting capture starts", async () => {
    setup();
    await settle();
    expect(fetchCurrentMeetings).not.toHaveBeenCalled();
  });

  it("adds the meeting's matched contact when capture starts", async () => {
    const { addTarget } = setup();
    await captureStarts();
    await waitFor(() =>
      expect(addTarget).toHaveBeenCalledWith({ model: "res.partner", resId: 7, name: "Cleo Cfo" })
    );
  });

  it("does not fetch when the setting is off", async () => {
    vi.mocked(localStorage.getItem).mockImplementation((key: string) =>
      key === "calendar_auto_select_enabled" ? "false" : null
    );
    setup();
    await captureStarts();
    await settle();
    expect(fetchCurrentMeetings).not.toHaveBeenCalled();
  });

  it.each([
    ["not ready", null],
    ["empty", []],
  ])("does not fetch when the contact cache is %s", async (_label, contacts) => {
    setup(contacts as OdooContact[] | null);
    await captureStarts();
    await settle();
    expect(fetchCurrentMeetings).not.toHaveBeenCalled();
  });

  it("waits out a stale cache after an instance change and runs once the contacts are replaced", async () => {
    const { rerender } = setup();
    await waitFor(() => expect(listeners.get("odoo-instance-changed")?.size).toBe(1));
    await act(async () => {
      for (const handler of listeners.get("odoo-instance-changed") ?? []) handler({ payload: null });
    });

    await captureStarts();
    await settle();
    expect(fetchCurrentMeetings).not.toHaveBeenCalled();

    rerender({ contacts: [...CONTACTS] });
    await waitFor(() => expect(fetchCurrentMeetings).toHaveBeenCalledTimes(1));
  });

  it("writes nothing when the calendar call fails", async () => {
    fetchCurrentMeetings.mockImplementation(async () => ({ kind: "error", code: "GRAPH_NETWORK" }));
    const { addTarget, onCreateContact } = setup();
    await captureStarts();
    await settle();
    expect(fetchCurrentMeetings).toHaveBeenCalledTimes(1);
    expect(addTarget).not.toHaveBeenCalled();
    expect(onCreateContact).not.toHaveBeenCalled();
  });

  it("writes one target at a time", async () => {
    fetchCurrentMeetings.mockImplementation(async () => meetingWith(AT_CFO, AT_CTO));
    const first = deferred<AddResult>();
    const { addTarget } = setup();
    addTarget.mockImplementationOnce(() => first.promise);

    await captureStarts();
    await waitFor(() => expect(addTarget).toHaveBeenCalledTimes(1));
    await settle();
    expect(addTarget).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.resolve({ ok: true });
    });
    await waitFor(() => expect(addTarget).toHaveBeenCalledTimes(2));
  });

  it("adds every matched contact before creating anyone", async () => {
    fetchCurrentMeetings.mockImplementation(async () => meetingWith(NEW_A, AT_CFO));
    const { addTarget, onCreateContact } = setup();
    await captureStarts();
    await waitFor(() => expect(onCreateContact).toHaveBeenCalledTimes(1));
    expect(addTarget.mock.invocationCallOrder[0]).toBeLessThan(
      onCreateContact.mock.invocationCallOrder[0]
    );
  });

  const MADE = contact(100, NEW_A.address, "Ana Newco");
  it.each<[CreateContactResult, boolean]>([
    [{ kind: "created", contact: MADE }, true],
    [{ kind: "adopted-active", contact: MADE }, true],
    [{ kind: "adopted-archived", contact: MADE }, false],
    [{ kind: "created-invisible" }, false],
    [{ kind: "cached-failed" }, false],
    [{ kind: "failed", code: "ODOO_UNREACHABLE" }, false],
    [{ kind: "abandoned" }, false],
    [{ kind: "busy" }, false],
  ])("after a create returning %o, adds it: %s, and moves on to the next attendee", async (outcome, adds) => {
    fetchCurrentMeetings.mockImplementation(async () => meetingWith(NEW_A, NEW_B));
    const { addTarget, onCreateContact } = setup();
    onCreateContact.mockResolvedValueOnce(outcome);

    await captureStarts();
    await waitFor(() => expect(onCreateContact).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(addTarget).toHaveBeenCalledWith({ model: "res.partner", resId: 200, name: "Ben Otherco" })
    );
    expect(addTarget.mock.calls.some(([t]) => t.resId === 100)).toBe(adds);
  });

  it.each<[AddResult]>([[{ ok: false, reason: "cap" }], [{ ok: false }]])(
    "stops at the first refused add (%o)",
    async (refusal) => {
      fetchCurrentMeetings.mockImplementation(async () => meetingWith(AT_CFO, AT_CTO, NEW_A));
      const { addTarget, onCreateContact } = setup();
      addTarget.mockResolvedValueOnce(refusal);

      await captureStarts();
      await waitFor(() => expect(addTarget).toHaveBeenCalledTimes(1));
      await settle();
      expect(addTarget).toHaveBeenCalledTimes(1);
      expect(onCreateContact).not.toHaveBeenCalled();
      expect(logged()).toContain("autoselect stop add-refused");
    }
  );

  it("stops when the add after a create is refused", async () => {
    fetchCurrentMeetings.mockImplementation(async () => meetingWith(NEW_A, NEW_B));
    const { addTarget, onCreateContact } = setup();
    addTarget.mockResolvedValueOnce({ ok: false, reason: "cap" });

    await captureStarts();
    await waitFor(() => expect(addTarget).toHaveBeenCalledTimes(1));
    await settle();
    expect(onCreateContact).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => void]>([
    ["a new conversation starts", () => window.dispatchEvent(new CustomEvent("newConversationStarted"))],
    ["the user clears the targets", () => window.dispatchEvent(new CustomEvent("odooTargetsCleared"))],
    ["a merge restores the targets", () => window.dispatchEvent(new CustomEvent("conversationTargetsRestored"))],
    [
      "the Odoo instance changes",
      () => {
        for (const handler of listeners.get("odoo-instance-changed") ?? []) handler({ payload: null });
      },
    ],
  ])("stops before the next write when %s mid-run", async (_label, interrupt) => {
    fetchCurrentMeetings.mockImplementation(async () => meetingWith(AT_CFO, AT_CTO));
    const first = deferred<AddResult>();
    const { addTarget } = setup();
    addTarget.mockImplementationOnce(() => first.promise);
    await waitFor(() => expect(listeners.get("odoo-instance-changed")?.size).toBe(1));

    await captureStarts();
    await waitFor(() => expect(addTarget).toHaveBeenCalledTimes(1));
    await act(async () => {
      interrupt();
      first.resolve({ ok: true });
    });
    await settle();
    expect(addTarget).toHaveBeenCalledTimes(1);
    expect(logged()).toContain("autoselect stop targets-changed");
  });

  it("adds nothing when the targets are restored during the calendar call", async () => {
    const parked = deferred<ReturnType<typeof meetingWith>>();
    fetchCurrentMeetings.mockImplementationOnce(() => parked.promise);
    const { addTarget, onCreateContact } = setup();

    await captureStarts();
    await act(async () => {
      window.dispatchEvent(new CustomEvent("conversationTargetsRestored"));
      parked.resolve(meetingWith(AT_CFO, NEW_A));
    });
    await settle();
    expect(addTarget).not.toHaveBeenCalled();
    expect(onCreateContact).not.toHaveBeenCalled();
  });

  it("writes nothing when a new conversation starts during the calendar call", async () => {
    const parked = deferred<ReturnType<typeof meetingWith>>();
    fetchCurrentMeetings.mockImplementationOnce(() => parked.promise);
    const { addTarget, onCreateContact } = setup();

    await captureStarts();
    await act(async () => {
      window.dispatchEvent(new CustomEvent("newConversationStarted"));
      parked.resolve(meetingWith(AT_CFO, NEW_A));
    });
    await settle();
    expect(addTarget).not.toHaveBeenCalled();
    expect(onCreateContact).not.toHaveBeenCalled();
  });

  it("creates nothing when a new conversation starts during the calendar call and every attendee is new", async () => {
    const parked = deferred<ReturnType<typeof meetingWith>>();
    fetchCurrentMeetings.mockImplementationOnce(() => parked.promise);
    const { addTarget, onCreateContact } = setup();

    await captureStarts();
    await act(async () => {
      window.dispatchEvent(new CustomEvent("newConversationStarted"));
      parked.resolve(meetingWith(NEW_A));
    });
    await settle();
    expect(onCreateContact).not.toHaveBeenCalled();
    expect(addTarget).not.toHaveBeenCalled();
  });

  it("does not add a created contact when a new conversation starts during the create", async () => {
    fetchCurrentMeetings.mockImplementation(async () => meetingWith(NEW_A));
    const created = deferred<CreateContactResult>();
    const { addTarget, onCreateContact } = setup();
    onCreateContact.mockImplementationOnce(() => created.promise);

    await captureStarts();
    await waitFor(() => expect(onCreateContact).toHaveBeenCalledTimes(1));
    await act(async () => {
      window.dispatchEvent(new CustomEvent("newConversationStarted"));
      created.resolve({ kind: "created", contact: contact(100, NEW_A.address, "Ana Newco") });
    });
    await settle();
    expect(addTarget).not.toHaveBeenCalled();
  });

  it("ignores a capture start while a run is in flight", async () => {
    const parked = deferred<ReturnType<typeof meetingWith>>();
    fetchCurrentMeetings.mockImplementationOnce(() => parked.promise);
    const { addTarget } = setup();

    await captureStarts();
    await captureStarts();
    expect(fetchCurrentMeetings).toHaveBeenCalledTimes(1);
    expect(logged()).toContain("autoselect skip in-flight");

    await act(async () => {
      parked.resolve(meetingWith(AT_CFO));
    });
    await waitFor(() => expect(addTarget).toHaveBeenCalledTimes(1));
  });

  it("runs again for a later capture, after a failed run and after a finished one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fetchCurrentMeetings.mockImplementationOnce(async () => {
      throw new Error("boom");
    });
    setup();

    await captureStarts();
    await settle();
    await captureStarts();
    await settle();
    await captureStarts();
    await settle();
    expect(fetchCurrentMeetings).toHaveBeenCalledTimes(3);
  });
});

// The app launched into a call that was already on: detection opens the mic
// about 2 s after launch, before the app-start Odoo sync has filled the cache.
describe("useCalendarAutoSelect when capture starts before the contact cache is ready", () => {
  it("runs once the cache turns ready", async () => {
    const { rerender, addTarget } = setup(null);
    await captureStarts();
    await settle();
    expect(fetchCurrentMeetings).not.toHaveBeenCalled();

    rerender({ contacts: CONTACTS });
    await waitFor(() =>
      expect(addTarget).toHaveBeenCalledWith({ model: "res.partner", resId: 7, name: "Cleo Cfo" })
    );
    expect(logged()).toContain("autoselect retry");
  });

  it("keeps waiting through an empty cache", async () => {
    const { rerender } = setup(null);
    await captureStarts();
    rerender({ contacts: [] });
    await settle();
    expect(fetchCurrentMeetings).not.toHaveBeenCalled();

    rerender({ contacts: CONTACTS });
    await waitFor(() => expect(fetchCurrentMeetings).toHaveBeenCalledTimes(1));
  });

  it("runs only once", async () => {
    const { rerender } = setup(null);
    await captureStarts();
    rerender({ contacts: CONTACTS });
    await waitFor(() => expect(fetchCurrentMeetings).toHaveBeenCalledTimes(1));
    await settle();

    rerender({ contacts: [...CONTACTS] });
    await settle();
    expect(fetchCurrentMeetings).toHaveBeenCalledTimes(1);
  });

  it("holds the retry while capture is stopped and runs when it resumes", async () => {
    const { rerender } = setup(null);
    await captureStarts();
    rerender({ contacts: null, recording: false });
    rerender({ contacts: CONTACTS, recording: false });
    await settle();
    expect(fetchCurrentMeetings).not.toHaveBeenCalled();

    rerender({ contacts: CONTACTS, recording: true });
    await waitFor(() => expect(fetchCurrentMeetings).toHaveBeenCalledTimes(1));
  });

  it("does not run when the cache turns ready with no capture waiting", async () => {
    const { rerender } = setup(null);
    rerender({ contacts: CONTACTS });
    await settle();
    expect(fetchCurrentMeetings).not.toHaveBeenCalled();
  });

  it.each<[string, () => void]>([
    ["a new conversation starts", () => window.dispatchEvent(new CustomEvent("newConversationStarted"))],
    ["the user clears the targets", () => window.dispatchEvent(new CustomEvent("odooTargetsCleared"))],
    ["a merge restores the targets", () => window.dispatchEvent(new CustomEvent("conversationTargetsRestored"))],
    ["the meeting is over", () => window.dispatchEvent(new CustomEvent("meetingOver"))],
    [
      "the Odoo instance changes",
      () => {
        for (const handler of listeners.get("odoo-instance-changed") ?? []) handler({ payload: null });
      },
    ],
  ])("stops waiting when %s first", async (_label, interrupt) => {
    const { rerender } = setup(null);
    await waitFor(() => expect(listeners.get("odoo-instance-changed")?.size).toBe(1));
    await captureStarts();
    await act(async () => {
      interrupt();
    });

    rerender({ contacts: CONTACTS });
    await settle();
    expect(fetchCurrentMeetings).not.toHaveBeenCalled();
    expect(logged()).toContain("autoselect wait dropped");
  });
});

describe("useCalendarAutoSelect detection.log", () => {
  it.each<[string, () => OdooContact[] | null, string]>([
    [
      "the setting is off",
      () => {
        vi.mocked(localStorage.getItem).mockImplementation((key: string) =>
          key === "calendar_auto_select_enabled" ? "false" : null
        );
        return CONTACTS;
      },
      "autoselect skip disabled",
    ],
    ["the cache is not ready", () => null, "autoselect wait contacts=null"],
    ["the cache is empty", () => [], "autoselect wait contacts=empty"],
    [
      "Outlook is not connected",
      () => {
        fetchCurrentMeetings.mockImplementation(async () => ({ kind: "absent" }));
        return CONTACTS;
      },
      "autoselect skip calendar=absent",
    ],
    [
      "the calendar call fails",
      () => {
        fetchCurrentMeetings.mockImplementation(async () => ({ kind: "error", code: "GRAPH_NETWORK" }));
        return CONTACTS;
      },
      "autoselect skip calendar=error GRAPH_NETWORK",
    ],
    [
      "no meeting is on now",
      () => {
        fetchCurrentMeetings.mockImplementation(async () => ({ ...meetingWith(), events: [] }));
        return CONTACTS;
      },
      "autoselect skip plan=no-meeting",
    ],
    ["it adds the attendees", () => CONTACTS, "autoselect apply add=1 create=0"],
    [
      "a create does not give a usable contact",
      () => {
        fetchCurrentMeetings.mockImplementation(async () => meetingWith(NEW_A));
        return CONTACTS;
      },
      "autoselect create busy",
    ],
    [
      "the run throws",
      () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        fetchCurrentMeetings.mockImplementation(async () => {
          throw new Error("boom");
        });
        return CONTACTS;
      },
      "autoselect error",
    ],
  ])("says why when %s", async (_label, arrange, line) => {
    const { onCreateContact } = setup(arrange());
    onCreateContact.mockResolvedValue({ kind: "busy" });
    await captureStarts();
    await settle();
    await waitFor(() => expect(logged()).toContain(line));
  });
});