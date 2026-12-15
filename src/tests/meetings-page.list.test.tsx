import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { memo } from "react";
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

const actions = vi.hoisted(() => ({
  retryMeetingLog: vi.fn(),
  assignMeetingLog: vi.fn(),
  deleteMeetingLog: vi.fn(),
  retryTarget: vi.fn(),
  removeQueueTarget: vi.fn(),
  enqueueConversation: vi.fn(),
}));
vi.mock("@/lib/odoo/meeting-log-actions", () => actions);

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

// Notion set up, with nothing in flight: only the row's send button is exercised.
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

const summaries = vi.hoisted(() => ({
  getMeetingSummaryByConversation: vi.fn(),
  getEntitiesForSummary: vi.fn(async () => []),
}));
vi.mock("@/lib/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/database")>()),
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

// The real range store's fetch leaves, for the tests that restore the real hook.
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

// Render counters. Each spy is itself `memo`'d with the default shallow
// compare, so it renders exactly when the real boundary would.
const renders = vi.hoisted(() => ({ row: vi.fn(), list: vi.fn() }));
vi.mock("@/pages/meetings/components/ConversationRow", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/pages/meetings/components/ConversationRow")>();
  const Real = actual.ConversationRow;
  const Spy = memo(function Spy(props: React.ComponentProps<typeof Real>) {
    renders.row(props.id);
    return <Real {...props} />;
  });
  return { ...actual, ConversationRow: Spy };
});
vi.mock("@/pages/meetings/components/ConversationList", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/pages/meetings/components/ConversationList")>();
  const Real = actual.ConversationList;
  const Spy = memo(function Spy(props: React.ComponentProps<typeof Real>) {
    renders.list();
    return <Real {...props} />;
  });
  return { ...actual, ConversationList: Spy };
});

import Meetings from "@/pages/meetings";
import { useCalendarRange, type CalendarRanges } from "@/hooks/useCalendarRange";
import { listCalendarSnapshots } from "@/lib/database/calendar-snapshot.action";
import { listSummaryDigests, type SummaryDigest } from "@/lib/database/summary-digest.action";
import { buildSnapshot } from "@/lib/calendar/calendar-snapshot";
import { GOOGLE_COPY } from "@/lib/calendar/google-errors";
import { OUTLOOK_COPY } from "@/lib/calendar/outlook-errors";
import { listRange } from "@/lib/meetings/ranges";
import type {
  CalendarEvent,
  CalendarParticipant,
  ConversationListItem,
  MeetingLogListRow,
  MeetingSummary,
} from "@/types";

const realRange = await vi.importActual<typeof import("@/hooks/useCalendarRange")>(
  "@/hooks/useCalendarRange"
);

const ME = "me@acme.com";
const INSTANCE = "http://h:8069|odoo";
const CONFIG = { url: "http://h:8069", db: "odoo", login: "bob", apiKey: "k" };

/** Local wall-clock time in December 2026, read under the TZ set below. Never at module load. */
const at = (d: number, h: number, mi = 0) => new Date(2026, 11, d, h, mi).getTime();
/** Tuesday Dec 15, 08:20. */
const NOW = () => at(15, 8, 20);

const person = (address: string, name: string, isOrganizer = false): CalendarParticipant => ({
  address,
  name,
  type: "required",
  isOrganizer,
});
const ANN = person("ann@client.io", "Ann Lee");
const BO = person("bo@vendor.io", "Bo Chen");
const CY = person("cy@partner.io", "Cy Park");

function ev(id: string, subject: string, startMs: number, endMs: number, over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id,
    subject,
    startMs,
    endMs,
    isCancelled: false,
    isAllDay: false,
    ownResponse: "accepted",
    hasMeetLink: false,
    participants: [person(ME, "Me", true), ANN],
    ...over,
  };
}

/** c1's own event: linked through the snapshot, so never a calendar-only row. */
const quarterly = () => ev("gq", "Quarterly review", at(14, 9), at(14, 10));
const designCrit = () => ev("gm", "Design crit", at(14, 14), at(14, 15), { participants: [person(ME, "Me", true), BO] });
const standup = () => ev("gs", "Standup", at(15, 10), at(15, 10, 30));
const roadmap = () => ev("gr", "Roadmap", at(16, 11), at(16, 12), { participants: [person(ME, "Me", true), CY] });
const offsite = () =>
  ev("ga", "Offsite", Date.UTC(2026, 11, 17), Date.UTC(2026, 11, 18), { isAllDay: true });

const EVENTS = () => [quarterly(), designCrit(), standup(), roadmap(), offsite()];

function conversation(id: string, title: string, createdAt: number, updatedAt: number, over: Partial<ConversationListItem> = {}): ConversationListItem {
  return { id, title, createdAt, updatedAt, messageCount: 3, ...over };
}

/** c1 is named after its linked event; c2 is a plain recording with no event. */
const CONVERSATIONS = () => [
  conversation("c1", "Quarterly review", at(14, 9), at(14, 10), { titleSource: "calendar", messageCount: 12 }),
  conversation("c2", "Supplier onboarding", at(13, 15), at(13, 15, 30)),
];

function digest(over: Partial<SummaryDigest> = {}): SummaryDigest {
  return {
    summary: "We agreed on the Q1 plan.",
    title: "Q1 planning sync",
    participants: [],
    actionItems: [],
    meetingStartedAt: null,
    meetingEndedAt: null,
    ...over,
  };
}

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

/** Returns ONE object for every render, as the real hook does when nothing changed. */
function calendarReturns(ranges: CalendarRanges) {
  vi.mocked(useCalendarRange).mockReturnValue(ranges);
}

/** The real range store, over the mocked fetch leaves. */
function useRealCalendar() {
  vi.mocked(useCalendarRange).mockImplementation(realRange.useCalendarRange);
}

function queueRow(over: Partial<MeetingLogListRow> = {}): MeetingLogListRow {
  return {
    id: "r1", session_key: "s1", conversation_id: null, instance: INSTANCE, contact_id: 7,
    lead_id: null, transcript_start_at: 0, transcript_end_at: 60_000, attachment_id: null,
    message_id: null, status: "failed", attempts: 1, claimed_at: null, last_error: null,
    last_error_code: null, meeting_started_at: 0, created_at: 0, sent_at: null, targets: [],
    ...over,
  };
}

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

/** Moves the fake clock in one step, then lets the page re-arm its boundary timer. */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

const card = (id: string) => document.querySelector(`[data-conversation-id="${id}"]`) as HTMLElement | null;
const calendarCard = (key: string) => document.querySelector(`[data-calendar-item="${key}"]`) as HTMLElement | null;
const upcoming = () => screen.queryByRole("region", { name: "Upcoming" });
const search = (text: string) =>
  fireEvent.change(screen.getByPlaceholderText("Search conversations..."), { target: { value: text } });

async function expandSummary(id: string) {
  fireEvent.click(within(card(id)!).getByRole("button", { name: "Show summary" }));
  await within(card(id)!).findByText("The full meeting summary.");
}

const NAMED_LINE = /Named from the calendar event/;

let originalTZ: string | undefined;
beforeAll(() => {
  originalTZ = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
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
  realRange.resetCalendarRangeCache();
  vi.mocked(useCalendarRange).mockReset();
  vi.mocked(listCalendarSnapshots).mockReset();
  vi.mocked(listSummaryDigests).mockReset();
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
  history.renameConversationManually.mockResolvedValue(true);
  summaries.getMeetingSummaryByConversation.mockResolvedValue(SUMMARY);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** c1's snapshot, so c1 is linked to its event and shows its participants. */
function withSnapshotAndDigest(digests: [string, SummaryDigest][] = [["c1", digest()]]) {
  vi.mocked(listCalendarSnapshots).mockResolvedValue(
    new Map([["c1", buildSnapshot(quarterly(), ME, "google")]])
  );
  vi.mocked(listSummaryDigests).mockResolvedValue(new Map(digests));
}

describe("the List: calendars and their errors", () => {
  it("shows recordings when both calendars are absent", async () => {
    await renderPage();

    expect(await screen.findByText("Quarterly review")).toBeInTheDocument();
    expect(screen.getByText("Supplier onboarding")).toBeInTheDocument();
    expect(upcoming()).toBeNull();
    expect(screen.queryByRole("button", { name: "Show more upcoming" })).toBeNull();
    expect(screen.queryByText(/Could not read your/)).toBeNull();
  });

  it("a Google config with no connection shows no error line and the plain list", async () => {
    useRealCalendar();
    fetchGoogleMeetingsBetween.mockResolvedValue({ kind: "error", code: "GOOGLE_NOT_CONNECTED", config: "complete" });
    await renderPage();

    expect(await screen.findByText("Quarterly review")).toBeInTheDocument();
    expect(screen.getByText("Supplier onboarding")).toBeInTheDocument();
    await waitFor(() => expect(fetchGoogleMeetingsBetween).toHaveBeenCalled());
    await flush();
    expect(screen.queryByText(/Could not read your/)).toBeNull();
    expect(upcoming()).toBeNull();
  });

  it("shows the error line naming Google and still shows recordings", async () => {
    calendarReturns({ google: { kind: "error", code: "GOOGLE_NETWORK", last: null }, outlook: { kind: "absent" } });
    await renderPage();

    expect(
      await screen.findByText(`Could not read your Google calendar: ${GOOGLE_COPY.GOOGLE_NETWORK}`)
    ).toBeInTheDocument();
    expect(screen.getByText("Quarterly review")).toBeInTheDocument();
    expect(screen.getByText("Supplier onboarding")).toBeInTheDocument();
  });

  it("a calendar error with last events shows the error line and the Upcoming rows", async () => {
    calendarReturns({
      google: { kind: "error", code: "GOOGLE_NETWORK", last: { events: [standup()], ownAddress: ME } },
      outlook: { kind: "absent" },
    });
    await renderPage();

    expect(
      await screen.findByText(`Could not read your Google calendar: ${GOOGLE_COPY.GOOGLE_NETWORK}`)
    ).toBeInTheDocument();
    expect(within(upcoming()!).getByText("Standup")).toBeInTheDocument();
  });

  it("both providers errored show two lines", async () => {
    calendarReturns({
      google: { kind: "error", code: "GOOGLE_NETWORK", last: null },
      outlook: { kind: "error", code: "GRAPH_NETWORK", last: null },
    });
    await renderPage();

    expect(
      await screen.findByText(`Could not read your Google calendar: ${GOOGLE_COPY.GOOGLE_NETWORK}`)
    ).toBeInTheDocument();
    expect(
      screen.getByText(`Could not read your Outlook calendar: ${OUTLOOK_COPY.GRAPH_NETWORK}`)
    ).toBeInTheDocument();
  });

  it("a Show more whose read fails keeps the earlier Upcoming rows and shows the error line", async () => {
    useRealCalendar();
    const first = listRange(NOW(), 0);
    fetchGoogleMeetingsBetween.mockImplementation(async (startMs: number, endMs: number) =>
      startMs === first.startMs && endMs === first.endMs
        ? { kind: "ok", events: [standup()], ownAddress: ME }
        : { kind: "error", code: "GOOGLE_NETWORK", config: "complete" }
    );
    await renderPage();
    expect(await within(await screen.findByRole("region", { name: "Upcoming" })).findByText("Standup")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show more upcoming" }));

    expect(
      await screen.findByText(`Could not read your Google calendar: ${GOOGLE_COPY.GOOGLE_NETWORK}`)
    ).toBeInTheDocument();
    expect(fetchGoogleMeetingsBetween).toHaveBeenCalledWith(first.startMs, listRange(NOW(), 1).endMs);
    expect(within(upcoming()!).getByText("Standup")).toBeInTheDocument();
  });
});

describe("the List: Upcoming", () => {
  it("shows the Upcoming section with In 1 h 40 min and Upcoming pills", async () => {
    calendarReturns(google(...EVENTS()));
    await renderPage();

    const section = await screen.findByRole("region", { name: "Upcoming" });
    expect(within(calendarCard("g:gs")!).getByText("In 1 h 40 min")).toBeInTheDocument();
    expect(within(calendarCard("g:gr")!).getByText("Upcoming")).toBeInTheDocument();
    // Soonest day first, and the all-day event on its own date, not the day before.
    const headings = [...section.querySelectorAll("[data-day-key]")].map((el) => el.getAttribute("data-day-key"));
    expect(headings).toEqual(["2026-12-15", "2026-12-16", "2026-12-17"]);
    expect(within(calendarCard("g:ga")!).getByText("All day")).toBeInTheDocument();
    // Past meetings are not in Upcoming.
    expect(within(section).queryByText("Design crit")).toBeNull();
    expect(within(calendarCard("g:gm")!).getByText("Not recorded")).toBeInTheDocument();
  });

  it("Show more upcoming extends the range by 7 days and stops after 3", async () => {
    calendarReturns(google(standup()));
    await renderPage();
    const start = listRange(NOW(), 0).startMs;
    expect(useCalendarRange).toHaveBeenCalledWith(start, listRange(NOW(), 0).endMs, { keepPrevious: true });

    for (const weeks of [1, 2, 3]) {
      fireEvent.click(await screen.findByRole("button", { name: "Show more upcoming" }));
      await flush();
      expect(useCalendarRange).toHaveBeenLastCalledWith(start, listRange(NOW(), weeks).endMs, {
        keepPrevious: true,
      });
    }
    // Each extension is exactly 7 local days.
    expect(listRange(NOW(), 3).endMs).toBe(new Date(2026, 11, 16 + 7 + 21).getTime());
    expect(screen.queryByRole("button", { name: "Show more upcoming" })).toBeNull();
  });

  it("a declined, cancelled or solo event is not shown", async () => {
    calendarReturns(
      google(
        standup(),
        ev("gd", "Declined one", at(15, 11), at(15, 12), { ownResponse: "declined" }),
        ev("gc", "Cancelled one", at(15, 13), at(15, 14), { isCancelled: true }),
        ev("gl", "Solo focus", at(15, 15), at(15, 16), { participants: [person(ME, "Me", true)] }),
        ev("gd2", "Declined past", at(14, 11), at(14, 12), { ownResponse: "declined" })
      )
    );
    await renderPage();

    expect(await within(await screen.findByRole("region", { name: "Upcoming" })).findByText("Standup")).toBeInTheDocument();
    for (const title of ["Declined one", "Cancelled one", "Solo focus", "Declined past"]) {
      expect(screen.queryByText(title)).toBeNull();
    }
  });
});

describe("the List: recordings", () => {
  it("shows one-line summaries from digests", async () => {
    withSnapshotAndDigest();
    await renderPage();

    const line = await within(card("c1")!).findByText("We agreed on the Q1 plan.");
    expect(line).toHaveClass("truncate");
    // The linked recording shows its event's participants and source.
    expect(within(card("c1")!).getByText("Ann Lee")).toBeInTheDocument();
    expect(within(card("c1")!).getByLabelText("Google Calendar")).toBeInTheDocument();
  });

  it("hides the one-liner when the summary is expanded", async () => {
    withSnapshotAndDigest();
    await renderPage();
    await within(card("c1")!).findByText("We agreed on the Q1 plan.");

    await expandSummary("c1");

    expect(within(card("c1")!).queryByText("We agreed on the Q1 plan.")).toBeNull();
  });

  it("the Named from the calendar event line and its omit conditions", async () => {
    history.listConversations.mockImplementation(async () => [
      ...CONVERSATIONS(),
      // No summary title.
      conversation("c3", "Board prep", at(12, 9), at(12, 10), { titleSource: "calendar" }),
      // The summary title equals the calendar name, case and spaces aside.
      conversation("c4", "Hiring sync", at(11, 9), at(11, 10), { titleSource: "calendar" }),
    ]);
    withSnapshotAndDigest([
      ["c1", digest()],
      ["c3", digest({ title: null })],
      ["c4", digest({ title: "  hiring SYNC " })],
    ]);
    await renderPage();
    await within(card("c1")!).findByText("We agreed on the Q1 plan.");

    await expandSummary("c1");
    expect(
      within(card("c1")!).getByText('Named from the calendar event. The AI suggested "Q1 planning sync".')
    ).toBeInTheDocument();

    await expandSummary("c3");
    await expandSummary("c4");
    expect(within(card("c3")!).queryByText(NAMED_LINE)).toBeNull();
    expect(within(card("c4")!).queryByText(NAMED_LINE)).toBeNull();
  });

  it("a manual rename of a calendar-named row hides the Named line at once", async () => {
    withSnapshotAndDigest();
    await renderPage();
    await within(card("c1")!).findByText("We agreed on the Q1 plan.");
    await expandSummary("c1");
    expect(within(card("c1")!).getByText(NAMED_LINE)).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(
        new CustomEvent("conversation-title-updated", {
          detail: { id: "c1", title: "Quarterly review", titleSource: "manual" },
        })
      );
    });

    expect(within(card("c1")!).queryByText(NAMED_LINE)).toBeNull();
    // Still expanded: only the line went.
    expect(within(card("c1")!).getByText("The full meeting summary.")).toBeInTheDocument();
  });

  it("calendar-only rows have no badges, send buttons or rename", async () => {
    odooStorage.loadOdooConfigState.mockResolvedValue({ state: "complete", config: CONFIG });
    calendarReturns(google(...EVENTS()));
    await renderPage();
    await waitFor(() =>
      expect(within(card("c2")!).getByRole("button", { name: "Send to Odoo" })).toBeInTheDocument()
    );

    for (const key of ["g:gm", "g:gs", "g:gr", "g:ga"]) {
      const row = calendarCard(key)!;
      expect(within(row).queryAllByRole("button")).toHaveLength(0);
      expect(row.querySelector("[data-badge-status]")).toBeNull();
      expect(within(row).queryByText(/messages/)).toBeNull();
    }
  });

  it("G5: rename on a calendar-titled row, Odoo send, Notion send, badges and expand summary still work", async () => {
    odooStorage.loadOdooConfigState.mockResolvedValue({ state: "complete", config: CONFIG });
    db.listConversationBadgeRows.mockResolvedValue([{ conversationId: "c2", status: "sent", instance: INSTANCE }]);
    actions.enqueueConversation.mockResolvedValue({ kind: "active" });
    withSnapshotAndDigest();
    calendarReturns(google(...EVENTS()));
    await renderPage();

    // Badges.
    const badge = await waitFor(() => {
      const el = card("c2")!.querySelector("[data-badge-status]");
      expect(el).not.toBeNull();
      return el!;
    });
    expect(badge.textContent).toContain("Sent to Odoo");
    expect(within(card("c1")!).getByText("12 messages")).toBeInTheDocument();

    // Odoo send.
    fireEvent.click(within(card("c1")!).getByRole("button", { name: "Send to Odoo" }));
    expect(await within(card("c1")!).findByText(/still being recorded, or only just ended/)).toBeInTheDocument();
    expect(actions.enqueueConversation).toHaveBeenCalledWith("c1", expect.any(Number));

    // Notion send.
    fireEvent.click(within(card("c1")!).getByRole("button", { name: "Send to Notion" }));
    await waitFor(() => expect(notion.onSendConversation).toHaveBeenCalledWith("c1"));

    // Expand summary.
    await expandSummary("c1");

    // Rename on the calendar-titled row.
    fireEvent.click(within(card("c1")!).getByRole("button", { name: "Rename conversation" }));
    const input = within(card("c1")!).getByRole("textbox");
    expect(input).toHaveValue("Quarterly review");
    fireEvent.change(input, { target: { value: "Q1 review with Ann" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(history.renameConversationManually).toHaveBeenCalledWith("c1", "Q1 review with Ann")
    );
    expect(await within(card("c1")!).findByText("Q1 review with Ann")).toBeInTheDocument();
    expect(within(card("c1")!).queryByText(NAMED_LINE)).toBeNull();
  });

  it("a no-summary conversation during a meeting leaves the meeting's Not recorded row", async () => {
    // c2 (Dec 13, 15:00-15:30) has no snapshot and no digest: a quick chat.
    calendarReturns(google(ev("gv", "Vendor sync", at(13, 15), at(13, 16))));
    await renderPage();

    expect(await screen.findByText("Supplier onboarding")).toBeInTheDocument();
    expect(card("c2")).not.toBeNull();
    expect(calendarCard("g:gv")).not.toBeNull();
    expect(within(calendarCard("g:gv")!).getByText("Not recorded")).toBeInTheDocument();
  });
});

describe("the List: search", () => {
  it("search still matches a queue who name", async () => {
    odooStorage.loadOdooConfigState.mockResolvedValue({ state: "complete", config: CONFIG });
    contacts.listContacts.mockResolvedValue([
      {
        id: 7, name: "Ada Lovelace", email: "ada@example.com", phone: null, companyName: null,
        parentId: null, isCompany: false, active: true, writeDate: "2024-01-01",
        isColleague: false, lastMeetingAt: null,
      },
    ]);
    db.listConversationBadgeRows.mockResolvedValue([
      { id: "b1", conversationId: "c2", status: "sent", instance: INSTANCE, contact_id: 7, lead_id: null, targets: [] },
    ]);
    await renderPage();
    await waitFor(() => expect(card("c2")!.querySelector("[data-badge-status]")?.textContent).toContain("Ada Lovelace"));

    search("lovelace");

    expect(card("c2")).not.toBeNull();
    expect(card("c1")).toBeNull();
  });

  it("search matches participant names and addresses and calendar-only items", async () => {
    withSnapshotAndDigest();
    calendarReturns(google(...EVENTS()));
    await renderPage();
    await screen.findByRole("region", { name: "Upcoming" });

    // An address, on a past calendar-only item: Upcoming keeps no rows and no day headings.
    search("bo@vendor.io");
    expect(calendarCard("g:gm")).not.toBeNull();
    expect(card("c1")).toBeNull();
    expect(card("c2")).toBeNull();
    expect(upcoming()!.querySelector("[data-calendar-item]")).toBeNull();
    expect(upcoming()!.querySelector("[data-day-key]")).toBeNull();

    // A name, on an upcoming item only.
    search("CY PARK");
    expect(within(upcoming()!).getByText("Roadmap")).toBeInTheDocument();
    expect(calendarCard("g:gs")).toBeNull();
    expect(calendarCard("g:gm")).toBeNull();

    // A name on both a linked recording and an upcoming item.
    search("ann lee");
    expect(card("c1")).not.toBeNull();
    expect(card("c2")).toBeNull();
    expect(within(upcoming()!).getByText("Standup")).toBeInTheDocument();
    expect(calendarCard("g:gr")).toBeNull();
  });
});

describe("the List: Empty state", () => {
  it("Empty state only when there are no conversations and no calendar items", async () => {
    history.listConversations.mockResolvedValue([]);
    const first = await renderPage();
    expect(await screen.findByText("No conversations found")).toBeInTheDocument();
    first.unmount();

    // A past calendar item is enough to show the list.
    calendarReturns(google(designCrit()));
    await renderPage();
    expect(await screen.findByText("Design crit")).toBeInTheDocument();
    expect(screen.queryByText("No conversations found")).toBeNull();
  });

  it("a new user with a connected calendar and no recordings sees Upcoming", async () => {
    history.listConversations.mockResolvedValue([]);
    calendarReturns(google(standup()));
    await renderPage();

    expect(await within(await screen.findByRole("region", { name: "Upcoming" })).findByText("Standup")).toBeInTheDocument();
    expect(screen.queryByText("No conversations found")).toBeNull();
    expect(screen.getByPlaceholderText("Search conversations...")).toBeInTheDocument();
  });

  it("a failed calendar read with no recordings shows the error line above the Empty state", async () => {
    history.listConversations.mockResolvedValue([]);
    calendarReturns({ google: { kind: "error", code: "GOOGLE_NETWORK", last: null }, outlook: { kind: "absent" } });
    await renderPage();

    expect(await screen.findByText("No conversations found")).toBeInTheDocument();
    expect(
      screen.getAllByText(`Could not read your Google calendar: ${GOOGLE_COPY.GOOGLE_NETWORK}`)
    ).toHaveLength(1);
  });
});

describe("the List: memo boundaries", () => {
  it("the queue tick does not re-render ConversationList or ConversationRow", async () => {
    odooStorage.loadOdooConfigState.mockResolvedValue({ state: "complete", config: CONFIG });
    // A fresh claim is what runs the queue's 30-second tick.
    db.listActionableRows.mockResolvedValue([queueRow({ id: "live", status: "sending", claimed_at: Date.now() })]);
    withSnapshotAndDigest();
    calendarReturns(google(...EVENTS()));
    await renderPage();
    await waitFor(() => expect(document.querySelector('[data-row-id="live"]')).not.toBeNull());
    await within(card("c1")!).findByText("We agreed on the Q1 plan.");

    const rows = renders.row.mock.calls.length;
    const lists = renders.list.mock.calls.length;
    const pageRenders = vi.mocked(useCalendarRange).mock.calls.length;
    await advance(30_000);

    // The page did re-render on the tick...
    expect(vi.mocked(useCalendarRange).mock.calls.length).toBeGreaterThan(pageRenders);
    // ...and neither boundary below it did.
    expect(renders.list.mock.calls.length).toBe(lists);
    expect(renders.row.mock.calls.length).toBe(rows);
  });

  it("a focus refresh with unchanged data does not re-render unchanged rows", async () => {
    withSnapshotAndDigest();
    calendarReturns(google(...EVENTS()));
    await renderPage();
    await within(card("c1")!).findByText("We agreed on the Q1 plan.");

    const rows = renders.row.mock.calls.length;
    const reads = vi.mocked(listSummaryDigests).mock.calls.length;
    act(() => {
      for (const handler of [...focus]) handler({ payload: true });
    });
    await waitFor(() => expect(vi.mocked(listSummaryDigests).mock.calls.length).toBeGreaterThan(reads));
    await flush();
    await flush();

    expect(renders.row.mock.calls.length).toBe(rows);
  });
});

describe("the List: the clock", () => {
  it("an event moves from Upcoming to Not recorded at its end", async () => {
    calendarReturns(google(standup()));
    await renderPage();
    expect(await within(await screen.findByRole("region", { name: "Upcoming" })).findByText("Standup")).toBeInTheDocument();

    await advance(at(15, 10) - Date.now() + 1_000); // its start
    expect(within(calendarCard("g:gs")!).getByText("Now")).toBeInTheDocument();
    await advance(at(15, 10, 30) - Date.now() + 1_000); // its end

    expect(within(calendarCard("g:gs")!).getByText("Not recorded")).toBeInTheDocument();
    expect(upcoming()!.querySelector("[data-calendar-item]")).toBeNull();
  });

  it("an event that arrives after mount still flips at its end", async () => {
    useRealCalendar();
    let resolveGoogle: (value: unknown) => void = () => {};
    fetchGoogleMeetingsBetween.mockImplementation(() => new Promise((resolve) => (resolveGoogle = resolve)));
    await renderPage();
    expect(upcoming()).toBeNull();

    // Before midnight, so only the event's own boundaries can flip it today.
    const late = ev("gx", "Late sync", at(15, 9), at(15, 9, 30));
    await act(async () => {
      resolveGoogle({ kind: "ok", events: [late], ownAddress: ME });
    });
    expect(await within(await screen.findByRole("region", { name: "Upcoming" })).findByText("Late sync")).toBeInTheDocument();

    await advance(at(15, 9) - Date.now() + 1_000);
    await advance(at(15, 9, 30) - Date.now() + 1_000);

    expect(within(calendarCard("g:gx")!).getByText("Not recorded")).toBeInTheDocument();
  });

  it("Today moves across midnight", async () => {
    vi.setSystemTime(at(15, 23, 50));
    history.listConversations.mockImplementation(async () => [
      conversation("c9", "Late call", at(15, 22), at(15, 22, 30)),
    ]);
    calendarReturns(google(ev("gt", "Tomorrow sync", at(16, 9), at(16, 10))));
    await renderPage();

    expect(await screen.findByText("Today · Tue, Dec 15")).toBeInTheDocument();
    expect(within(upcoming()!).getByText("Wed, Dec 16")).toBeInTheDocument();

    await advance(at(16, 0) - Date.now() + 1_000);

    expect(within(upcoming()!).getByText("Today · Wed, Dec 16")).toBeInTheDocument();
    expect(screen.getByText("Tue, Dec 15")).toBeInTheDocument();
    expect(useCalendarRange).toHaveBeenLastCalledWith(
      listRange(at(16, 0), 0).startMs,
      listRange(at(16, 0), 0).endMs,
      { keepPrevious: true }
    );
  });
});
