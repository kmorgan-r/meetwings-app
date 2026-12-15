import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ConversationListItem } from "@/types";
import { mergeMeetings, splitList, type DayGroup } from "@/lib/meetings/merge-meetings";
import { ConversationList } from "@/pages/meetings/components/ConversationList";

// ConversationList's page never sets `renamingId` yet - nothing in the app
// renders a rename UI (Task 14). But the branch that reads it ships today, and
// nothing in meetings-page.test.tsx or elsewhere can reach it with the page
// hardcoding `null`. This file exercises the component directly so the branch
// is not dead code with zero coverage.

const OLDER_DATE = 1_700_000_000_000;
const NEWER_DATE = OLDER_DATE + 86_400_000;

function conversation(over: Partial<ConversationListItem> = {}): ConversationListItem {
  return {
    id: "c1",
    title: "Quarterly review",
    messageCount: 0,
    createdAt: OLDER_DATE,
    updatedAt: OLDER_DATE,
    ...over,
  };
}

/** The page's own pipeline over plain conversations: no calendar, snapshots or digests. */
function groupsOf(conversations: ConversationListItem[]): DayGroup[] {
  const now = NEWER_DATE + 86_400_000;
  const input = { conversations, snapshots: new Map(), digests: new Map(), google: null, outlook: null, now };
  return splitList(mergeMeetings(input, []), now, now).past;
}

describe("ConversationList", () => {
  // The list gets a count from listConversations, not the messages themselves.
  it("shows each row's message count", () => {
    render(
      <ConversationList
        groups={groupsOf([conversation({ messageCount: 42 })])}
        todayKey=""
        search=""
        badges={new Map()}
        whoNames={new Map()}
        notionBadges={new Map()}
        onSendToNotion={null}
        onSendToOdoo={null}
        onOpen={vi.fn()}
        onStartRename={vi.fn()}
        onCommitRename={vi.fn()}
        onCancelRename={vi.fn()}
        renamingId={null}
      />
    );

    expect(screen.getByText("42 messages")).toBeInTheDocument();
  });

  it("filters out a date group with no title match when nothing is being renamed", () => {
    const matching = conversation({ id: "c1", title: "Quarterly review", updatedAt: NEWER_DATE });
    const nonMatching = conversation({ id: "c2", title: "Supplier onboarding", updatedAt: OLDER_DATE });

    render(
      <ConversationList
        groups={groupsOf([matching, nonMatching])}
        todayKey=""
        search="quarterly"
        badges={new Map()}
        whoNames={new Map()}
        notionBadges={new Map()}
        onSendToNotion={null}
        onOpen={vi.fn()}
        onStartRename={vi.fn()}
        onCommitRename={vi.fn()}
        onCancelRename={vi.fn()}
        renamingId={null}
      />
    );

    expect(screen.getByText("Quarterly review")).toBeInTheDocument();
    expect(screen.queryByText("Supplier onboarding")).toBeNull();
  });

  it("keeps a date group alive for the row being renamed even with zero title matches", () => {
    const matching = conversation({ id: "c1", title: "Quarterly review", updatedAt: NEWER_DATE });
    // Its title does not match "zzz-no-match", and it is on its own date group,
    // so without the renamingId escape hatch the whole group - and this row's
    // open editor - would unmount.
    const beingRenamed = conversation({ id: "c2", title: "Supplier onboarding", updatedAt: OLDER_DATE });

    render(
      <ConversationList
        groups={groupsOf([matching, beingRenamed])}
        todayKey=""
        search="zzz-no-match"
        badges={new Map()}
        whoNames={new Map()}
        notionBadges={new Map()}
        onSendToNotion={null}
        onOpen={vi.fn()}
        onStartRename={vi.fn()}
        onCommitRename={vi.fn()}
        onCancelRename={vi.fn()}
        renamingId="c2"
      />
    );

    expect(screen.queryByText("Quarterly review")).toBeNull();
    // c2's row survives - and ConversationRow renders it as the open editor
    // (an input, not the read-only title text) because `renamingId` matches
    // its id, so the title shows up as the input's value, not as text.
    expect(document.querySelector('[data-conversation-id="c2"]')).not.toBeNull();
    expect(screen.getByRole("textbox")).toHaveValue("Supplier onboarding");
  });

  it("drops that same group once renamingId is null again", () => {
    // Counter-case for the test above: proves the previous pass was the
    // renamingId branch, not the search term coincidentally matching.
    const beingRenamed = conversation({ id: "c2", title: "Supplier onboarding", updatedAt: OLDER_DATE });

    render(
      <ConversationList
        groups={groupsOf([beingRenamed])}
        todayKey=""
        search="zzz-no-match"
        badges={new Map()}
        whoNames={new Map()}
        notionBadges={new Map()}
        onSendToNotion={null}
        onOpen={vi.fn()}
        onStartRename={vi.fn()}
        onCommitRename={vi.fn()}
        onCancelRename={vi.fn()}
        renamingId={null}
      />
    );

    expect(screen.queryByText("Supplier onboarding")).toBeNull();
  });

  it("filters within a date group, not just across groups", () => {
    // Both on the SAME day. The old filter kept or dropped the whole bucket, so
    // one match dragged every unrelated conversation from that day onto the
    // screen with it.
    const matching = conversation({ id: "c1", title: "Quarterly review", updatedAt: OLDER_DATE });
    const nonMatching = conversation({ id: "c2", title: "Supplier onboarding", updatedAt: OLDER_DATE + 1 });

    render(
      <ConversationList
        groups={groupsOf([matching, nonMatching])}
        todayKey=""
        search="quarterly"
        badges={new Map()}
        whoNames={new Map()}
        notionBadges={new Map()}
        onSendToNotion={null}
        onOpen={vi.fn()}
        onStartRename={vi.fn()}
        onCommitRename={vi.fn()}
        onCancelRename={vi.fn()}
        renamingId={null}
      />
    );

    expect(screen.getByText("Quarterly review")).toBeInTheDocument();
    expect(screen.queryByText("Supplier onboarding")).toBeNull();
  });

  it("keeps the renamed row while dropping its non-matching group-mate", () => {
    // The escape hatch is now per row too: it has to spare the row holding the
    // open editor WITHOUT re-admitting the rest of that row's day.
    const beingRenamed = conversation({ id: "c2", title: "Supplier onboarding", updatedAt: OLDER_DATE });
    const sameDay = conversation({ id: "c3", title: "Budget sign-off", updatedAt: OLDER_DATE + 1 });

    render(
      <ConversationList
        groups={groupsOf([beingRenamed, sameDay])}
        todayKey=""
        search="zzz-no-match"
        badges={new Map()}
        whoNames={new Map()}
        notionBadges={new Map()}
        onSendToNotion={null}
        onOpen={vi.fn()}
        onStartRename={vi.fn()}
        onCommitRename={vi.fn()}
        onCancelRename={vi.fn()}
        renamingId="c2"
      />
    );

    expect(document.querySelector('[data-conversation-id="c2"]')).not.toBeNull();
    expect(screen.getByRole("textbox")).toHaveValue("Supplier onboarding");
    expect(document.querySelector('[data-conversation-id="c3"]')).toBeNull();
    expect(screen.queryByText("Budget sign-off")).toBeNull();
  });

  it("matches on who the meeting was with, not just the title", () => {
    // Neither title mentions "jane" - only whoNames does. A title-only filter
    // would drop this conversation even though it is exactly the meeting
    // being searched for.
    const withJane = conversation({ id: "c1", title: "Quarterly review", updatedAt: OLDER_DATE });
    const withoutJane = conversation({ id: "c2", title: "Supplier onboarding", updatedAt: OLDER_DATE });

    render(
      <ConversationList
        groups={groupsOf([withJane, withoutJane])}
        todayKey=""
        search="jane"
        badges={new Map()}
        whoNames={new Map([["c1", "Jane Doe"]])}
        notionBadges={new Map()}
        onSendToNotion={null}
        onOpen={vi.fn()}
        onStartRename={vi.fn()}
        onCommitRename={vi.fn()}
        onCancelRename={vi.fn()}
        renamingId={null}
      />
    );

    expect(screen.getByText("Quarterly review")).toBeInTheDocument();
    expect(screen.queryByText("Supplier onboarding")).toBeNull();
  });

  it("matches a who-name search case-insensitively", () => {
    const withJane = conversation({ id: "c1", title: "Quarterly review", updatedAt: OLDER_DATE });

    render(
      <ConversationList
        groups={groupsOf([withJane])}
        todayKey=""
        search="JANE"
        badges={new Map()}
        whoNames={new Map([["c1", "Jane Doe"]])}
        notionBadges={new Map()}
        onSendToNotion={null}
        onOpen={vi.fn()}
        onStartRename={vi.fn()}
        onCommitRename={vi.fn()}
        onCancelRename={vi.fn()}
        renamingId={null}
      />
    );

    expect(screen.getByText("Quarterly review")).toBeInTheDocument();
  });

  it("appends the who label to the badge, not in place of it", () => {
    const withJane = conversation({ id: "c1", title: "Quarterly review", updatedAt: OLDER_DATE });

    render(
      <ConversationList
        groups={groupsOf([withJane])}
        todayKey=""
        search=""
        badges={new Map([["c1", { status: "sent", count: 1 }]])}
        whoNames={new Map([["c1", "Jane Doe"]])}
        notionBadges={new Map()}
        onSendToNotion={null}
        onOpen={vi.fn()}
        onStartRename={vi.fn()}
        onCommitRename={vi.fn()}
        onCancelRename={vi.fn()}
        renamingId={null}
      />
    );

    const badge = document.querySelector('[data-badge-status="sent"]');
    expect(badge).not.toBeNull();
    expect(badge!.textContent).toBe("Sent to Odoo · Jane Doe");
  });

  it("renders no who label when the badge has none", () => {
    const withoutWho = conversation({ id: "c1", title: "Quarterly review", updatedAt: OLDER_DATE });

    render(
      <ConversationList
        groups={groupsOf([withoutWho])}
        todayKey=""
        search=""
        badges={new Map([["c1", { status: "unassigned", count: 1 }]])}
        whoNames={new Map()}
        notionBadges={new Map()}
        onSendToNotion={null}
        onOpen={vi.fn()}
        onStartRename={vi.fn()}
        onCommitRename={vi.fn()}
        onCancelRename={vi.fn()}
        renamingId={null}
      />
    );

    const badge = document.querySelector('[data-badge-status="unassigned"]');
    expect(badge!.textContent).toBe("Needs a contact");
  });
});
