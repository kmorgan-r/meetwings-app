import { describe, expect, it } from "vitest";
import type { CalendarSnapshot, SnapshotParticipant } from "@/lib/calendar/calendar-snapshot";
import {
  flatPeople,
  participantGroups,
  participantLine,
} from "@/lib/meetings/participants";

function snap(participants: SnapshotParticipant[], ownAddress: string | null): CalendarSnapshot {
  return { key: "e1", subject: "Sync", startMs: 0, endMs: 1, ownAddress, participants, source: "google" };
}

const p = (address: string, name: string | null, response: string | null = null) => ({
  address,
  name,
  response,
});

describe("participantGroups", () => {
  it("You first in team", () => {
    const groups = participantGroups(
      snap(
        [
          p("ann@acme.com", "Ann"),
          p("zoe@zeta.io", "Zoe"),
          p("bob@alpha.io", "Bob"),
          p(" ME@acme.com ", "Me Myself"),
          p("guest@gmail.com", null),
        ],
        "me@acme.com"
      )
    );
    expect(groups.teamLabel).toBe("Team (acme.com)");
    expect(groups.team).toEqual([
      { label: "You", you: true, tentative: false },
      { label: "Ann", you: false, tentative: false },
    ]);
    expect(groups.external.map((g) => g.domain)).toEqual(["alpha.io", "zeta.io"]);
    expect(groups.otherGuests.map((v) => v.label)).toEqual(["guest@gmail.com"]);
    expect(flatPeople(groups).map((v) => v.label)).toEqual([
      "You",
      "Ann",
      "Bob",
      "Zoe",
      "guest@gmail.com",
    ]);
  });

  it("tentative and tentativelyAccepted are marked", () => {
    const groups = participantGroups(
      snap(
        [
          p("a@x.io", "A", "tentative"),
          p("b@x.io", "B", "tentativelyAccepted"),
          p("c@x.io", "C", "accepted"),
          p("d@x.io", "D", null),
        ],
        null
      )
    );
    expect(flatPeople(groups).map((v) => [v.label, v.tentative])).toEqual([
      ["A", true],
      ["B", true],
      ["C", false],
      ["D", false],
    ]);
  });

  it("no ownAddress match pins nobody", () => {
    const people = [p("carl@acme.com", "Carl"), p("ann@acme.com", "Ann")];
    const upn = participantGroups(snap(people, "me.upn@acme.com"));
    expect(upn.teamLabel).toBe("Team (acme.com)");
    expect(upn.team.map((v) => v.label)).toEqual(["Carl", "Ann"]);
    expect(upn.team.some((v) => v.you)).toBe(false);

    const none = participantGroups(snap(people, null));
    expect(flatPeople(none).some((v) => v.you || v.label === "You")).toBe(false);
  });

  it("participantLine joins with ? on tentative people", () => {
    expect(
      participantLine([
        { label: "You", you: true, tentative: false },
        { label: "Ann", you: false, tentative: true },
        { label: "Bob", you: false, tentative: false },
      ])
    ).toBe("You, Ann?, Bob");
    expect(participantLine([])).toBe("");
  });
});
