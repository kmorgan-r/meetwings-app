import { describe, expect, it } from "vitest";
import { decideSnapshot, googleSnapshot } from "@/lib/calendar/capture-decision";
import type { FetchCurrentMeetingsResult } from "@/lib/calendar/fetch-current-meetings";
import type { FetchGoogleMeetingsResult } from "@/lib/calendar/fetch-google-meetings";
import type { CalendarEvent } from "@/types";

const MIN = 60_000;
const AT = Date.UTC(2026, 11, 15, 10, 0);

function event(id: string, startOffsetMin: number, endOffsetMin: number): CalendarEvent {
  return {
    id,
    subject: `Meeting ${id}`,
    startMs: AT + startOffsetMin * MIN,
    endMs: AT + endOffsetMin * MIN,
    isCancelled: false,
    isAllDay: false,
    ownResponse: "accepted",
    hasMeetLink: false,
    participants: [
      { address: "me@example.org", name: "Me", type: "required", isOrganizer: true },
      { address: `${id}@guest.example`, name: `Guest ${id}`, type: "required", isOrganizer: false },
    ],
  };
}

const ok = (...events: CalendarEvent[]) => ({
  kind: "ok" as const,
  ownAddress: "me@example.org",
  events,
});
const gOne: FetchGoogleMeetingsResult = ok(event("G", -5, 25));
const gNone: FetchGoogleMeetingsResult = ok();
const gAbsent: FetchGoogleMeetingsResult = { kind: "absent" };
const gError: FetchGoogleMeetingsResult = {
  kind: "error",
  code: "GOOGLE_NETWORK",
  config: "complete",
};
const oOne: FetchCurrentMeetingsResult = ok(event("O", -5, 25));
const oNone: FetchCurrentMeetingsResult = ok();
const oAbsent: FetchCurrentMeetingsResult = { kind: "absent" };
const oError: FetchCurrentMeetingsResult = { kind: "error", code: "GRAPH_NETWORK" };

const savedKey = (d: ReturnType<typeof decideSnapshot>) =>
  d?.kind === "save" ? `${d.snapshot.source}:${d.snapshot.key}` : d?.kind ?? null;

describe("googleSnapshot", () => {
  it("builds a google snapshot from a usable pick", () => {
    expect(googleSnapshot(gOne, AT)).toMatchObject({ key: "G", source: "google" });
  });

  it("is null for none, absent and error", () => {
    for (const g of [gNone, gAbsent, gError]) expect(googleSnapshot(g, AT)).toBeNull();
  });
});

describe("decideSnapshot", () => {
  for (const src of ["capture", "reconnect"] as const) {
    describe(`src=${src}`, () => {
      it("Google one saves google, even when Outlook has a pick", () => {
        expect(savedKey(decideSnapshot(src, gOne, oNone, AT))).toBe("google:G");
        expect(savedKey(decideSnapshot(src, gOne, oOne, AT))).toBe("google:G");
        expect(savedKey(decideSnapshot(src, gOne, "timeout", AT))).toBe("google:G");
      });

      it("Google several saves the latest-started event that contains the capture time", () => {
        // G1 contains AT but started first; G2 starts after AT (early join);
        // G3 contains AT and started latest.
        const several = ok(event("G1", -30, 30), event("G2", 3, 30), event("G3", -10, 20));
        expect(savedKey(decideSnapshot(src, several, oNone, AT))).toBe("google:G3");
      });

      it("Google several with none containing the capture time saves the earliest", () => {
        const several = ok(event("G1", 4, 30), event("G2", 2, 30));
        expect(savedKey(decideSnapshot(src, several, oNone, AT))).toBe("google:G2");
      });

      it("Google none and Outlook one saves outlook", () => {
        const d = decideSnapshot(src, gNone, oOne, AT);
        expect(savedKey(d)).toBe("outlook:O");
        expect(d?.kind === "save" && d.snapshot.source).toBe("outlook");
        expect(d?.kind === "save" && d.snapshot.ownAddress).toBe("me@example.org");
      });

      it("Google absent and Outlook one saves outlook", () => {
        expect(savedKey(decideSnapshot(src, gAbsent, oOne, AT))).toBe("outlook:O");
      });

      it("Google error and Outlook one saves outlook", () => {
        expect(savedKey(decideSnapshot(src, gError, oOne, AT))).toBe("outlook:O");
      });

      it("neither calendar has a meeting: delete", () => {
        expect(decideSnapshot(src, gNone, oNone, AT)).toEqual({ kind: "delete" });
      });

      it("Google none and Outlook absent: delete", () => {
        expect(decideSnapshot(src, gNone, oAbsent, AT)).toEqual({ kind: "delete" });
      });
    });
  }

  it("capture: Google none with an Outlook error or timeout deletes", () => {
    expect(decideSnapshot("capture", gNone, oError, AT)).toEqual({ kind: "delete" });
    expect(decideSnapshot("capture", gNone, "timeout", AT)).toEqual({ kind: "delete" });
  });

  it("reconnect: Google none with an Outlook error or timeout writes nothing", () => {
    expect(decideSnapshot("reconnect", gNone, oError, AT)).toBeNull();
    expect(decideSnapshot("reconnect", gNone, "timeout", AT)).toBeNull();
  });

  it("Google error with Outlook ok and no pick: capture deletes, reconnect writes nothing", () => {
    expect(decideSnapshot("capture", gError, oNone, AT)).toEqual({ kind: "delete" });
    expect(decideSnapshot("reconnect", gError, oNone, AT)).toBeNull();
  });

  it("Google absent with Outlook ok and no pick: capture deletes, reconnect writes nothing", () => {
    expect(decideSnapshot("capture", gAbsent, oNone, AT)).toEqual({ kind: "delete" });
    expect(decideSnapshot("reconnect", gAbsent, oNone, AT)).toBeNull();
  });
});
