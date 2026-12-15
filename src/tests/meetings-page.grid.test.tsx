import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Every module-level mock is `vi.hoisted`, for the reason meetings-page.test.tsx
// states: vitest hoists `vi.mock` above the imports.
const db = vi.hoisted(() => ({
  listActionableRows: vi.fn(),
  countActionableQueued: vi.fn(),
  getQueueTranscript: vi.fn(),
  getQueueRow: vi.fn(),
  listConversationBadgeRows: vi.fn(),
  NOTION_LANE_OPEN: "1",
}));
vi.mock("@/lib/database/meeting-log.action", () => db);

const history = vi.hoisted(() => ({
  listConversations: vi.fn(),
  deleteConversation: vi.fn(),
  renameConversationManually: vi.fn(),
  getConversationById: vi.fn(),
}));
vi.mock("@/lib/database/chat-history.action", () => history);

vi.mock("@/lib/odoo/meeting-log-actions", () => ({
  retryMeetingLog: vi.fn(),
  assignMeetingLog: vi.fn(),
  deleteMeetingLog: vi.fn(),
  retryTarget: vi.fn(),
  removeQueueTarget: vi.fn(),
  enqueueConversation: vi.fn(),
}));

const odooStorage = vi.hoisted(() => ({
  loadOdooConfigState: vi.fn(),
  loadOdooConfig: vi.fn(async () => null),
  requireOdooConfig: vi.fn(),
  saveOdooConfig: vi.fn(),
  clearOdooConfig: vi.fn(async () => {}),
  instanceFingerprint: vi.fn((url: string, database: string) => `${url}|${database}`),
}));
vi.mock("@/lib/storage/odoo-config.storage", () => odooStorage);

const contacts = vi.hoisted(() => ({ listContacts: vi.fn() }));
vi.mock("@/lib/database/odoo-contacts.action", () => contacts);
vi.mock("@/lib/functions/meetwings.api", () => ({ shouldUseMeetwingsAPI: vi.fn(async () => false) }));
vi.mock("@/contexts", () => ({ useApp: () => ({ allAiProviders: [], selectedAIProvider: {} }) }));
vi.mock("@/layouts", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));

// Notion set up, with nothing in flight: the panel's send button is all that shows.
const notion = vi.hoisted(() => ({
  configured: true,
  items: [],
  byConversation: new Map(),
  reload: async () => {},
  onSendRows: async () => {},
  onRetry: async () => {},
  onDontSend: async () => {},
  onSendConversation: vi.fn(async (_id: string): Promise<string | null> => null),
}));
vi.mock("@/hooks/useNotionQueue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useNotionQueue")>()),
  useNotionQueue: () => notion,
}));

// The panel's summary loaders, by leaf; the List's rows reach the same module through the barrel.
const summaries = vi.hoisted(() => ({
  getMeetingSummaryByConversation: vi.fn(),
  getEntitiesForSummary: vi.fn(async () => []),
}));
vi.mock("@/lib/database/meeting-context.action", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/database/meeting-context.action")>()),
  ...summaries,
}));

// Focus handlers are live from registration, as Tauri's are.
const focus = vi.hoisted(() => new Set<(e: { payload: boolean }) => void>());
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    onFocusChanged: (handler: (e: { payload: boolean }) => void) => {
      focus.add(handler);
      return Promise.resolve(() => {
        focus.delete(handler);
      });
    },
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

// The real range store's fetch leaves, for the test that restores the real hook.
const fetchGoogleMeetingsBetween = vi.hoisted(() => vi.fn());
vi.mock("@/lib/calendar/fetch-google-meetings", () => ({ fetchGoogleMeetingsBetween }));
const fetchMeetingsBetween = vi.hoisted(() => vi.fn());
vi.mock("@/lib/calendar/fetch-current-meetings", () => ({ fetchMeetingsBetween }));

vi.mock("@/hooks/useCalendarRange", async () => (await import("./helpers/meetings-page-mocks")).calendarRangeModule);
vi.mock(
  "@/lib/database/calendar-snapshot.action",
  async () => (await import("./helpers/meetings-page-mocks")).calendarSnapshotActionModule
);
vi.mock(
  "@/lib/database/summary-digest.action",
  async () => (await import("./helpers/meetings-page-mocks")).summaryDigestModule
);

import Meetings from "@/pages/meetings";
import { useCalendarRange, type CalendarRanges } from "@/hooks/useCalendarRange";
import { listCalendarSnapshots } from "@/lib/database/calendar-snapshot.action";
import { listSummaryDigests, type SummaryDigest } from "@/lib/database/summary-digest.action";
import { buildSnapshot } from "@/lib/calendar/calendar-snapshot";
import { GOOGLE_COPY } from "@/lib/calendar/google-errors";
import { listRange, weekRange } from "@/lib/meetings/ranges";
import type { CalendarEvent, CalendarParticipant, ConversationListItem, MeetingSummary } from "@/types";
import { ABSENT_RANGES } from "./helpers/meetings-page-mocks";

const realRange = await vi.importActual<typeof import("@/hooks/useCalendarRange")>(
  "@/hooks/useCalendarRange"
);

const ME = "me@acme.com";

/** Local wall-clock time in December 2026, read under the TZ set below. Never at module load. */
const at = (d: number, h: number, mi = 0) => new Date(2026, 11, d, h, mi).getTime();
/** Tuesday Dec 15, 11:20. The week runs Mon Dec 14 to Mon Dec 21. */
const NOW = () => at(15, 11, 20);

const person = (address: string, name: string, over: Partial<CalendarParticipant> = {}): CalendarParticipant => ({
  address,
  name,
  type: "required",
  isOrganizer: false,
  ...over,
});
const SELF = person(ME, "Me", { isOrganizer: true });
const ANN = person("ann@client.io", "Ann Lee");
const DEE = person("dee@client.io", "Dee Fox", { response: "tentative" });
const BO = person("bo@vendor.io", "Bo Chen");

function ev(id: string, subject: string | null, startMs: number, endMs: number, over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id,
    subject: subject as string,
    startMs,
    endMs,
    isCancelled: false,
    isAllDay: false,
    ownResponse: "accepted",
    hasMeetLink: false,
    participants: [SELF, ANN],
    ...over,
  };
}

/** c1's own event, linked through its snapshot. */
const quarterly = () => ev("gq", "Quarterly review", at(14, 9), at(14, 10), { participants: [SELF, ANN, DEE] });
const designCrit = () => ev("gm", "Design crit", at(14, 14), at(14, 15), { participants: [SELF, BO] });
const standup = () => ev("gs", "Standup", at(15, 13), at(15, 13, 30));
const untitled = () => ev("gb", "   ", at(16, 10), at(16, 11));
const EVENTS = () => [quarterly(), designCrit(), standup(), untitled()];

function conversation(id: string, title: string, createdAt: number, updatedAt: number, over: Partial<ConversationListItem> = {}): ConversationListItem {
  return { id, title, createdAt, updatedAt, messageCount: 3, ...over };
}

const CONVERSATIONS = () => [
  // Linked to Quarterly review.
  conversation("c1", "Quarterly review", at(14, 9), at(14, 10), { titleSource: "calendar" }),
  // No event, but a summary: in the grid, dashed.
  conversation("c2", "Supplier onboarding", at(15, 8), at(15, 8, 45)),
  // No event and no summary: a quick chat, List only.
  conversation("c3", "Quick question", at(15, 9), at(15, 9, 5)),
  // Last week's summary: not in this week's list.
  conversation("c4", "Last week retro", at(9, 9), at(9, 10)),
];

function digest(over: Partial<SummaryDigest> = {}): SummaryDigest {
  return {
    summary: "",
    title: null,
    participants: [],
    actionItems: [],
    meetingStartedAt: null,
    meetingEndedAt: null,
    ...over,
  };
}

const DIGESTS = () =>
  new Map<string, SummaryDigest>([
    [
      "c1",
      digest({
        summary: "We agreed on the Q1 plan.",
        title: "Q1 planning sync",
        actionItems: ["Ann: send the deck", "Dee: book the room", "Me: draft the memo", "Bo: fourth item"],
      }),
    ],
    [
      "c2",
      digest({
        summary: "Supplier wants weekly calls.",
        participants: ["Sam Supplier"],
        meetingStartedAt: at(15, 8),
        meetingEndedAt: at(15, 8, 45),
      }),
    ],
    ["c4", digest({ summary: "Retro notes.", meetingStartedAt: at(9, 9), meetingEndedAt: at(9, 10) })],
  ]);

const SUMMARY: MeetingSummary = {
  id: "s1", conversationId: "c1", summary: "The full meeting summary.",
  title: "T", topics: [], goals: [], actionItems: [], nextSteps: [],
  decisions: [], teamUpdates: [], participants: [], exchangeCount: 4,
  durationSeconds: null, meetingStartedAt: null, meetingEndedAt: null,
  createdAt: 1, updatedAt: 1,
};

function google(...events: CalendarEvent[]): CalendarRanges {
  return { google: { kind: "ok", events, ownAddress: ME }, outlook: { kind: "absent" } };
}

/** ONE object per range for every render, as the real hook returns when nothing changed. */
function calendarReturns(ranges: CalendarRanges) {
  vi.mocked(useCalendarRange).mockReturnValue(ranges);
}

const store = new Map<string, string>();

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function renderPage() {
  const view = render(
    <MemoryRouter>
      <Meetings />
    </MemoryRouter>
  );
  await waitFor(() => expect(history.listConversations).toHaveBeenCalled());
  await waitFor(() => expect(listSummaryDigests).toHaveBeenCalled());
  await flush();
  return view;
}

/** Radix tabs switch on mouse down, not click. */
function showView(name: "List" | "Calendar") {
  fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });
}

async function renderCalendar() {
  const view = await renderPage();
  showView("Calendar");
  await flush();
  return view;
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const block = (key: string) => document.querySelector(`[data-grid-item="${key}"]`) as HTMLElement | null;
const panel = () => screen.getByRole("complementary", { name: "Meeting details" });
const weekList = () => within(panel()).queryAllByRole("button", { name: /^Show / });
const columns = () => [...document.querySelectorAll("[data-grid-day]")].map((el) => el.getAttribute("data-grid-day"));
const search = (text: string) =>
  fireEvent.change(screen.getByPlaceholderText("Search conversations..."), { target: { value: text } });
/** Distinct [startMs, endMs] pairs the page has asked useCalendarRange for. */
const rangesRead = () =>
  [...new Set(vi.mocked(useCalendarRange).mock.calls.map(([s, e]) => `${s}-${e}`))].sort();
const key = (r: { startMs: number; endMs: number }) => `${r.startMs}-${r.endMs}`;

let originalTZ: string | undefined;
beforeAll(() => {
  originalTZ = process.env.TZ;
  process.env.TZ = "Europe/Amsterdam";
});
afterAll(() => {
  if (originalTZ === undefined) delete process.env.TZ;
  else process.env.TZ = originalTZ;
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW());
  focus.clear();
  store.clear();
  vi.mocked(localStorage.getItem).mockImplementation((k: string) => store.get(k) ?? null);
  vi.mocked(localStorage.setItem).mockImplementation((k: string, v: string) => {
    store.set(k, v);
  });
  realRange.resetCalendarRangeCache();
  vi.mocked(useCalendarRange).mockReset();
  vi.mocked(listCalendarSnapshots).mockReset();
  vi.mocked(listSummaryDigests).mockReset();
  vi.mocked(listCalendarSnapshots).mockResolvedValue(
    new Map([["c1", buildSnapshot(quarterly(), ME, "google")]])
  );
  vi.mocked(listSummaryDigests).mockResolvedValue(DIGESTS());
  calendarReturns(google(...EVENTS()));
  fetchGoogleMeetingsBetween.mockReset();
  fetchMeetingsBetween.mockReset();
  fetchMeetingsBetween.mockResolvedValue({ kind: "absent" });
  odooStorage.loadOdooConfigState.mockResolvedValue({ state: "absent", config: null });
  db.listActionableRows.mockResolvedValue([]);
  db.countActionableQueued.mockResolvedValue(0);
  db.getQueueTranscript.mockResolvedValue("");
  db.getQueueRow.mockResolvedValue(null);
  db.listConversationBadgeRows.mockResolvedValue([]);
  contacts.listContacts.mockResolvedValue([]);
  history.listConversations.mockImplementation(async () => CONVERSATIONS());
  summaries.getMeetingSummaryByConversation.mockResolvedValue(SUMMARY);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the toggle", () => {
  it("the toggle persists to localStorage and restores Calendar on remount", async () => {
    const first = await renderPage();
    expect(screen.getByRole("tab", { name: "List" })).toHaveAttribute("aria-selected", "true");
    expect(block("c1")).toBeNull();

    showView("Calendar");
    await flush();
    expect(localStorage.setItem).toHaveBeenCalledWith("meetings_view", "calendar");
    expect(block("c1")).not.toBeNull();
    first.unmount();

    await renderPage();
    expect(screen.getByRole("tab", { name: "Calendar" })).toHaveAttribute("aria-selected", "true");
    expect(block("c1")).not.toBeNull();
  });

  it("an unknown stored view reads as List", async () => {
    store.set("meetings_view", "grid");
    await renderPage();

    expect(screen.getByRole("tab", { name: "List" })).toHaveAttribute("aria-selected", "true");
    expect(block("c1")).toBeNull();
  });
});

describe("the grid: blocks", () => {
  it("the grid shows blocks for linked, unlinked-with-summary, not-recorded and upcoming items with their state class", async () => {
    await renderCalendar();

    expect(block("c1")).toHaveAttribute("data-state", "recorded");
    expect(block("c1")!.className).toMatch(/green/);
    expect(block("c2")).toHaveAttribute("data-state", "adhoc");
    expect(block("c2")).toHaveClass("border-dashed");
    expect(block("c2")!.className).toMatch(/violet/);
    expect(block("g:gm")).toHaveAttribute("data-state", "missed");
    expect(block("g:gm")!.className).toMatch(/repeating-linear-gradient/);
    expect(block("g:gs")).toHaveAttribute("data-state", "upcoming");
    expect(block("g:gs")!.className).toMatch(/blue/);
    // Each on its own day's column.
    expect(block("c1")!.closest("[data-grid-day]")).toHaveAttribute("data-grid-day", "2026-12-14");
    expect(block("g:gs")!.closest("[data-grid-day]")).toHaveAttribute("data-grid-day", "2026-12-15");
    // Review Focus 5: a blank subject is a "(No title)" block, never an empty one.
    expect(within(block("g:gb")!).getByText("(No title)")).toBeInTheDocument();
    // 30 min or more: the time and avatars, "You" left out.
    expect(within(block("c1")!).getByText("09:00 – 10:00")).toBeInTheDocument();
    expect(within(block("c1")!).getAllByTestId("avatar").map((a) => a.textContent)).toEqual(["AL", "DF"]);
    // Opened at 08:00, the earliest start this week, with its hour label in view.
    const scroller = document.querySelector("[data-grid-scroll]") as HTMLElement;
    expect(scroller.scrollTop).toBe(parseFloat(block("c2")!.style.top) - 8);
  });

  it("shows at most 3 avatars and +N", async () => {
    const many = ev("gx", "All hands", at(17, 9), at(17, 10), {
      participants: [SELF, ANN, DEE, BO, person("cy@partner.io", "Cy Park"), person("di@partner.io", "Di Ng")],
    });
    calendarReturns(google(many));
    await renderCalendar();

    expect(within(block("g:gx")!).getAllByTestId("avatar")).toHaveLength(3);
    expect(within(block("g:gx")!).getByText("+2")).toBeInTheDocument();
  });

  it("an unlinked conversation with no summary is not in the grid but is in the List", async () => {
    await renderCalendar();
    expect(block("c2")).not.toBeNull();
    expect(block("c3")).toBeNull();

    showView("List");
    await flush();

    expect(document.querySelector('[data-conversation-id="c3"]')).not.toBeNull();
  });

  it("a no-summary chat during a meeting leaves the meeting's block in the grid", async () => {
    // c3 (Dec 15, 09:00-09:05) has no event and no summary.
    calendarReturns(google(...EVENTS(), ev("gc", "Client call", at(15, 9), at(15, 10))));
    await renderCalendar();

    expect(block("c3")).toBeNull();
    expect(block("g:gc")).toHaveAttribute("data-state", "missed");
  });

  it("search dims non-matching blocks", async () => {
    await renderCalendar();
    for (const k of ["c1", "c2", "g:gm", "g:gs", "g:gb"]) expect(block(k)).not.toHaveClass("opacity-30");

    search("bo chen");

    expect(block("g:gm")).not.toHaveClass("opacity-30");
    for (const k of ["c1", "c2", "g:gs", "g:gb"]) expect(block(k)).toHaveClass("opacity-30");
  });

  it("search keeps a block whose Odoo contact matches undimmed", async () => {
    odooStorage.loadOdooConfigState.mockResolvedValue({
      state: "complete",
      config: { url: "http://h:8069", db: "odoo", login: "bob", apiKey: "k" },
    });
    contacts.listContacts.mockResolvedValue([
      {
        id: 7, name: "Ada Lovelace", email: "ada@example.com", phone: null, companyName: null,
        parentId: null, isCompany: false, active: true, writeDate: "2024-01-01",
        isColleague: false, lastMeetingAt: null,
      },
    ]);
    db.listConversationBadgeRows.mockResolvedValue([
      { id: "b1", conversationId: "c2", status: "sent", instance: "http://h:8069|odoo", contact_id: 7, lead_id: null, targets: [] },
    ]);
    await renderCalendar();
    // The who name is loaded once the badge shows on the selected recording.
    fireEvent.click(block("c2")!);
    await waitFor(() => expect(panel().querySelector("[data-badge-status]")?.textContent).toContain("Ada Lovelace"));

    // Neither the title nor the transcript names say "lovelace"; only the Odoo contact does.
    search("lovelace");

    expect(block("c2")).not.toHaveClass("opacity-30");
    for (const k of ["c1", "g:gm", "g:gs", "g:gb"]) expect(block(k)).toHaveClass("opacity-30");
  });

  it("weekend columns appear only when an event falls there", async () => {
    await renderCalendar();
    expect(columns()).toEqual(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]);
  });

  it("a Saturday event adds the Saturday column only", async () => {
    calendarReturns(google(...EVENTS(), ev("gw", "Weekend sync", at(19, 10), at(19, 11))));
    await renderCalendar();

    expect(columns()).toEqual([
      "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19",
    ]);
    expect(block("g:gw")!.closest("[data-grid-day]")).toHaveAttribute("data-grid-day", "2026-12-19");
  });

  it("the now-line sits on today's column and moves with the minute clock", async () => {
    await renderCalendar();
    const line = () => document.querySelector("[data-now-line]") as HTMLElement;

    expect(document.querySelectorAll("[data-now-line]")).toHaveLength(1);
    expect(line().closest("[data-grid-day]")).toHaveAttribute("data-grid-day", "2026-12-15");
    const top = parseFloat(line().style.top);
    // 11:20 sits a third of the way between the 11:00 and 12:00 positions.
    expect(top).toBeGreaterThan(0);

    await advance(60_000);

    expect(parseFloat(line().style.top)).toBeGreaterThan(top);
    expect(line().closest("[data-grid-day]")).toHaveAttribute("data-grid-day", "2026-12-15");
  });
});

describe("the grid: hover card", () => {
  it("the hover card shows summary and up to 3 action items for recordings only", async () => {
    await renderCalendar();

    fireEvent.pointerEnter(block("c1")!);
    const card = await screen.findByRole("dialog");
    expect(within(card).getByText("Quarterly review")).toBeInTheDocument();
    expect(within(card).getByText(/Mon, Dec 14 · 09:00 – 10:00/)).toBeInTheDocument();
    expect(within(card).getByText("Ann Lee")).toBeInTheDocument();
    expect(within(card).getByText("We agreed on the Q1 plan.")).toBeInTheDocument();
    expect(within(card).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Ann: send the deck",
      "Dee: book the room",
      "Me: draft the memo",
    ]);
    fireEvent.pointerLeave(block("c1")!);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.pointerEnter(block("g:gs")!);
    const upcoming = await screen.findByRole("dialog");
    expect(within(upcoming).getByText("Standup")).toBeInTheDocument();
    expect(within(upcoming).getByText("Ann Lee")).toBeInTheDocument();
    expect(within(upcoming).queryByRole("listitem")).toBeNull();
    expect(within(upcoming).queryByText("Action items")).toBeNull();
  });

  it("hovering a block opens its card without moving focus, and clicking it selects the meeting", async () => {
    await renderCalendar();
    const input = screen.getByPlaceholderText("Search conversations...");
    input.focus();
    expect(document.activeElement).toBe(input);

    fireEvent.pointerEnter(block("g:gm")!);
    await screen.findByRole("dialog");
    expect(document.activeElement).toBe(input);

    fireEvent.click(block("g:gm")!);

    expect(within(panel()).getByRole("heading", { name: "Design crit" })).toBeInTheDocument();
    expect(within(panel()).getByText("This meeting wasn't recorded.")).toBeInTheDocument();
    // A calendar-only meeting has no badges, send buttons or summary load.
    expect(within(panel()).queryByRole("button", { name: /Send to/ })).toBeNull();
    expect(summaries.getMeetingSummaryByConversation).not.toHaveBeenCalled();
  });
});

describe("the grid: panel", () => {
  it("the panel lists this week's summaries newest first and selecting one shows details and back", async () => {
    await renderCalendar();

    expect(within(panel()).getByText("This week's summaries")).toBeInTheDocument();
    expect(weekList().map((b) => b.getAttribute("aria-label"))).toEqual([
      "Show Supplier onboarding",
      "Show Quarterly review",
    ]);
    const first = weekList()[0];
    expect(within(first).getByText("Supplier wants weekly calls.")).toHaveClass("line-clamp-2");
    expect(within(first).getByText(/Tue, Dec 15 · 08:00/)).toBeInTheDocument();
    // Entities and the full summary load only for a selected meeting.
    expect(summaries.getMeetingSummaryByConversation).not.toHaveBeenCalled();

    fireEvent.click(weekList()[1]);

    expect(within(panel()).getByRole("heading", { name: "Quarterly review" })).toBeInTheDocument();
    // Team, then the company's domain; tentative in italics with "?".
    expect(within(panel()).getByText("Team (acme.com)")).toBeInTheDocument();
    expect(within(panel()).getByText("You")).toBeInTheDocument();
    expect(within(panel()).getByText("client.io")).toBeInTheDocument();
    expect(within(panel()).getByText("Ann Lee")).toBeInTheDocument();
    expect(within(panel()).getByText("Dee Fox?").tagName).toBe("EM");
    expect(within(panel()).getByRole("button", { name: "Send to Notion" })).toBeInTheDocument();
    expect(await within(panel()).findByText("The full meeting summary.")).toBeInTheDocument();
    expect(
      within(panel()).getByText('Named from the calendar event. The AI suggested "Q1 planning sync".')
    ).toBeInTheDocument();
    expect(summaries.getMeetingSummaryByConversation).toHaveBeenCalledTimes(1);
    expect(summaries.getMeetingSummaryByConversation).toHaveBeenCalledWith("c1");
    expect(summaries.getEntitiesForSummary).toHaveBeenCalledWith("s1");

    fireEvent.click(within(panel()).getByRole("button", { name: "← This week's summaries" }));

    expect(within(panel()).getByText("This week's summaries")).toBeInTheDocument();
    expect(weekList()).toHaveLength(2);
  });

  it("an unlinked recording shows its transcript names in the panel", async () => {
    await renderCalendar();

    fireEvent.click(block("c2")!);

    expect(within(panel()).getByRole("heading", { name: "Supplier onboarding" })).toBeInTheDocument();
    expect(within(panel()).getByText(/from transcript/)).toBeInTheDocument();
    expect(within(panel()).getByText("Sam Supplier")).toBeInTheDocument();
    expect(await within(panel()).findByText("The full meeting summary.")).toBeInTheDocument();
    expect(summaries.getMeetingSummaryByConversation).toHaveBeenCalledWith("c2");
  });

  it("the selection clears when the week changes", async () => {
    await renderCalendar();
    fireEvent.click(block("c1")!);
    expect(within(panel()).getByRole("heading", { name: "Quarterly review" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next week" }));
    expect(within(panel()).getByText("This week's summaries")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    expect(within(panel()).getByText("This week's summaries")).toBeInTheDocument();
    expect(within(panel()).queryByRole("heading", { name: "Quarterly review" })).toBeNull();
  });
});

describe("the grid: ranges", () => {
  it("prev, Today and next change the week range passed to useCalendarRange", async () => {
    await renderCalendar();
    const thisWeek = weekRange(NOW());
    // The grid's own read: no keepPrevious, so another week's events never stand in.
    expect(useCalendarRange).toHaveBeenLastCalledWith(thisWeek.startMs, thisWeek.endMs);
    expect(screen.getByText("Dec 14 – Dec 20, 2026")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next week" }));
    const next = weekRange(at(21, 12));
    expect(useCalendarRange).toHaveBeenLastCalledWith(next.startMs, next.endMs);
    expect(screen.getByText("Dec 21 – Dec 27, 2026")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    const prev = weekRange(at(7, 12));
    expect(useCalendarRange).toHaveBeenLastCalledWith(prev.startMs, prev.endMs);

    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(useCalendarRange).toHaveBeenLastCalledWith(thisWeek.startMs, thisWeek.endMs);
  });

  it("the List view makes one range read and the Calendar view adds exactly one more", async () => {
    vi.mocked(useCalendarRange).mockImplementation(realRange.useCalendarRange);
    fetchGoogleMeetingsBetween.mockResolvedValue({ kind: "ok", events: [], ownAddress: ME });
    const list = listRange(NOW(), 0);
    const week = weekRange(NOW());
    const fetches = () => fetchGoogleMeetingsBetween.mock.calls.map(([s, e]) => `${s}-${e}`);

    await renderPage();
    expect(rangesRead()).toEqual([key(list)]);
    expect(fetches()).toEqual([key(list)]);

    showView("Calendar");
    await flush();
    expect(rangesRead()).toEqual([key(list), key(week)].sort());
    expect(fetches()).toEqual([key(list), key(week)]);

    showView("List");
    await flush();
    vi.mocked(useCalendarRange).mockClear();
    fetchGoogleMeetingsBetween.mockClear();
    // A focus re-reads every mounted range: the grid's hook is gone.
    act(() => {
      for (const handler of [...focus]) handler({ payload: true });
    });
    await flush();
    expect(fetches()).toEqual([key(list)]);
    search("x");
    expect(rangesRead()).toEqual([key(list)]);
  });

  it("a grid-range read error shows the error line above the grid", async () => {
    const week = weekRange(NOW());
    const failed: CalendarRanges = {
      google: { kind: "error", code: "GOOGLE_NETWORK", last: null },
      outlook: { kind: "absent" },
    };
    vi.mocked(useCalendarRange).mockImplementation((startMs) =>
      startMs === week.startMs ? failed : ABSENT_RANGES
    );
    await renderPage();
    const message = `Could not read your Google calendar: ${GOOGLE_COPY.GOOGLE_NETWORK}`;
    expect(screen.queryByText(message)).toBeNull();

    showView("Calendar");
    await flush();

    const line = screen.getByText(message);
    expect(screen.getAllByText(message)).toHaveLength(1);
    const grid = document.querySelector("[data-grid-scroll]")!;
    expect(line.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Recordings still show.
    expect(block("c1")).not.toBeNull();
  });
});
