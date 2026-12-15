import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { getMeetingSummaryByConversation, getEntitiesForSummary } = vi.hoisted(() => ({
  getMeetingSummaryByConversation: vi.fn(),
  getEntitiesForSummary: vi.fn(async () => []),
}));
vi.mock("@/lib/database", () => ({ getMeetingSummaryByConversation, getEntitiesForSummary }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));

import { CalendarRow, type CalendarRowProps } from "@/pages/meetings/components/CalendarRow";
import { ConversationRow, type ConversationRowProps } from "@/pages/meetings/components/ConversationRow";
import { RecordingActions, type RecordingActionsProps } from "@/pages/meetings/components/RecordingActions";
import { mergeMeetings } from "@/lib/meetings/merge-meetings";
import type { ParticipantView } from "@/lib/meetings/participants";
import type { CalendarEvent, MeetingSummary } from "@/types";

const people = (...p: ParticipantView[]) => JSON.stringify(p);
const ANA: ParticipantView = { label: "Ana", you: false, tentative: true };
const BOB: ParticipantView = { label: "Bob", you: false, tentative: false };

function rowProps(over: Partial<ConversationRowProps> = {}): ConversationRowProps {
  return {
    id: "conv-1",
    title: "Quarterly review",
    messageCount: 8,
    updatedAt: 1_700_000_000_000,
    badgeStatus: null,
    badgeCount: 0,
    whoLabel: null,
    onOpen: vi.fn(),
    isRenaming: false,
    onStartRename: vi.fn(),
    onCommitRename: vi.fn(async () => true),
    onCancelRename: vi.fn(),
    onSendToOdoo: null,
    notionLabel: null,
    notionUrl: null,
    notionTone: null,
    onSendToNotion: null,
    participantsJson: "[]",
    participantsFromTranscript: false,
    summaryLine: "",
    sourceLabel: "",
    aiSuggestedTitle: null,
    ...over,
  };
}

function calProps(over: Partial<CalendarRowProps> = {}): CalendarRowProps {
  return {
    itemKey: "g:1",
    title: "Planning",
    startMs: 0,
    endMs: 1,
    isAllDay: false,
    kind: "upcoming",
    sourceLabel: "G",
    participantsJson: "[]",
    ...over,
  };
}

function actionProps(over: Partial<RecordingActionsProps> = {}): RecordingActionsProps {
  return {
    id: "conv-1",
    badgeStatus: null,
    badgeCount: 0,
    whoLabel: null,
    onSendToOdoo: null,
    notionLabel: null,
    notionUrl: null,
    notionTone: null,
    onSendToNotion: null,
    ...over,
  };
}

const SUMMARY: MeetingSummary = {
  id: "s1", conversationId: "conv-1", summary: "The meeting summary.",
  title: "T", topics: [], goals: [], actionItems: [], nextSteps: [],
  decisions: [], teamUpdates: [], participants: [], exchangeCount: 4,
  durationSeconds: null, meetingStartedAt: null, meetingEndedAt: null,
  createdAt: 1, updatedAt: 1,
};

beforeEach(() => {
  getMeetingSummaryByConversation.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("ConversationRow calendar fields", () => {
  it("shows participants, one-line summary and source icons", () => {
    render(
      <ConversationRow
        {...rowProps({
          participantsJson: people(BOB),
          participantsFromTranscript: true,
          summaryLine: "We agreed on the plan.",
          sourceLabel: "GO",
        })}
      />
    );
    expect(screen.getByText("Bob").closest("p")).toHaveTextContent("Bob · from transcript");
    expect(screen.getByText("We agreed on the plan.")).toHaveClass("truncate");
    expect(screen.getByLabelText("Google Calendar")).toBeInTheDocument();
    expect(screen.getByLabelText("Outlook")).toBeInTheDocument();
  });

  it("a tentative participant renders in italics with ?", () => {
    render(<ConversationRow {...rowProps({ participantsJson: people(ANA, BOB) })} />);
    const em = screen.getByText("Ana?");
    expect(em.tagName).toBe("EM");
    expect(screen.getByText("Bob").tagName).not.toBe("EM");
  });

  it("the one-liner hides when the summary is expanded", async () => {
    getMeetingSummaryByConversation.mockResolvedValue(SUMMARY);
    render(<ConversationRow {...rowProps({ summaryLine: "One liner here" })} />);
    expect(screen.getByText("One liner here")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /show summary/i }));
    await waitFor(() => expect(screen.getByText("The meeting summary.")).toBeInTheDocument());
    expect(screen.queryByText("One liner here")).not.toBeInTheDocument();
  });

  it("the Named from the calendar event line shows only when aiSuggestedTitle is set", async () => {
    getMeetingSummaryByConversation.mockResolvedValue(SUMMARY);
    const { unmount } = render(<ConversationRow {...rowProps({ aiSuggestedTitle: "Budget sync" })} />);
    await userEvent.click(screen.getByRole("button", { name: /show summary/i }));
    await waitFor(() => expect(screen.getByText("The meeting summary.")).toBeInTheDocument());
    expect(screen.getByText(/Named from the calendar event\. The AI suggested "Budget sync"\./)).toBeInTheDocument();
    unmount();

    render(<ConversationRow {...rowProps({ aiSuggestedTitle: null })} />);
    await userEvent.click(screen.getByRole("button", { name: /show summary/i }));
    await waitFor(() => expect(screen.getByText("The meeting summary.")).toBeInTheDocument());
    expect(screen.queryByText(/Named from the calendar event/)).not.toBeInTheDocument();
  });
});

describe("CalendarRow", () => {
  it("has no badges, send buttons or rename", () => {
    render(<CalendarRow {...calProps()} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByText(/messages/)).not.toBeInTheDocument();
  });

  it("pill reads Now, In 1 h 40 min, Upcoming and Not recorded", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 15, 10, 20));
    const at = (h: number, d = 15) => new Date(2026, 11, d, h).getTime();

    const { rerender } = render(<CalendarRow {...calProps({ startMs: at(12), endMs: at(13) })} />);
    expect(screen.getByText("In 1 h 40 min")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText("In 1 h 39 min")).toBeInTheDocument();

    rerender(<CalendarRow {...calProps({ startMs: at(10), endMs: at(11) })} />);
    expect(screen.getByText("Now")).toBeInTheDocument();
    rerender(<CalendarRow {...calProps({ startMs: at(9, 16), endMs: at(10, 16) })} />);
    expect(screen.getByText("Upcoming")).toBeInTheDocument();
    rerender(<CalendarRow {...calProps({ kind: "notRecorded", startMs: at(8), endMs: at(9) })} />);
    expect(screen.getByText("Not recorded")).toBeInTheDocument();
  });

  it("pill reads All day for an all-day event, and Ended, never a negative time, once it is over", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 15, 10, 20));
    const at = (h: number, mi = 0) => new Date(2026, 11, 15, h, mi).getTime();
    const day = (d: number) => new Date(2026, 11, d).getTime();

    const { rerender } = render(<CalendarRow {...calProps({ isAllDay: true, startMs: day(15), endMs: day(16) })} />);
    expect(screen.getByText("All day")).toBeInTheDocument();
    expect(screen.queryByText("Now")).toBeNull();
    // A past one keeps its Not recorded pill and still says All day.
    rerender(<CalendarRow {...calProps({ kind: "notRecorded", isAllDay: true, startMs: day(14), endMs: day(15) })} />);
    expect(screen.getByText("All day")).toBeInTheDocument();
    expect(screen.getByText("Not recorded")).toBeInTheDocument();

    // Still Upcoming until the page re-splits it at the next boundary.
    rerender(<CalendarRow {...calProps({ startMs: at(10), endMs: at(10, 21) })} />);
    expect(screen.getByText("Now")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText("Ended")).toBeInTheDocument();

    rerender(<CalendarRow {...calProps({ startMs: at(9), endMs: at(10) })} />);
    expect(screen.getByText("Ended")).toBeInTheDocument();
    expect(screen.queryByText(/In -/)).toBeNull();
  });

  it("shows (No title) for an untitled event", () => {
    const start = new Date(2026, 11, 16, 9).getTime();
    const event: CalendarEvent = {
      id: "e1",
      subject: "  ",
      startMs: start,
      endMs: start + 3_600_000,
      isCancelled: false,
      isAllDay: false,
      ownResponse: "accepted",
      hasMeetLink: false,
      participants: [
        { address: "me@acme.com", name: "Me", type: "required", isOrganizer: true },
        { address: "ann@client.io", name: "Ann", type: "required", isOrganizer: false },
      ],
    };
    const [item] = mergeMeetings(
      {
        conversations: [],
        snapshots: new Map(),
        digests: new Map(),
        google: { events: [event], ownAddress: "me@acme.com" },
        outlook: null,
        now: new Date(2026, 11, 15, 10).getTime(),
      },
      []
    );
    render(
      <CalendarRow
        itemKey={item.key}
        title={item.title}
        startMs={item.startMs}
        endMs={item.endMs}
        isAllDay={item.isAllDay}
        kind={item.kind as "upcoming" | "notRecorded"}
        sourceLabel={item.sourceLabel}
        participantsJson={JSON.stringify(item.people)}
      />
    );
    expect(screen.getByText("(No title)")).toBeInTheDocument();
    expect(screen.getByText(/Ann/)).toBeInTheDocument();
  });
});

describe("RecordingActions", () => {
  it("keeps the sysaudio_conv_ Notion rule", () => {
    const send = vi.fn(async () => null);
    const { rerender } = render(<RecordingActions {...actionProps({ id: "conv-1", onSendToNotion: send })} />);
    expect(screen.getByRole("button", { name: "Send to Notion" })).toBeInTheDocument();
    rerender(<RecordingActions {...actionProps({ id: "sysaudio_conv_1", onSendToNotion: send })} />);
    expect(screen.queryByRole("button", { name: "Send to Notion" })).not.toBeInTheDocument();
  });

  it("shows the Odoo and Notion send errors, and a later null clears them", async () => {
    const odoo = vi.fn<(id: string) => Promise<string | null>>(async () => "Odoo is down");
    const notion = vi.fn<(id: string) => Promise<string | null>>(async () => "Notion is down");
    const { container } = render(
      <RecordingActions {...actionProps({ onSendToOdoo: odoo, onSendToNotion: notion })} />
    );
    await userEvent.click(screen.getByRole("button", { name: "Send to Odoo" }));
    await userEvent.click(screen.getByRole("button", { name: "Send to Notion" }));
    expect(await within(container).findByText("Odoo is down")).toBeInTheDocument();
    expect(await within(container).findByText("Notion is down")).toBeInTheDocument();

    odoo.mockResolvedValue(null);
    notion.mockResolvedValue(null);
    await userEvent.click(screen.getByRole("button", { name: "Send to Odoo" }));
    await userEvent.click(screen.getByRole("button", { name: "Send to Notion" }));
    await waitFor(() => {
      expect(screen.queryByText("Odoo is down")).not.toBeInTheDocument();
      expect(screen.queryByText("Notion is down")).not.toBeInTheDocument();
    });
  });
});
