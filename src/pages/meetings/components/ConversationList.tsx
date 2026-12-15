import { memo, useMemo } from "react";
import type { NotionBadge } from "@/hooks/useNotionQueue";
import type { DayGroup, MeetingItem } from "@/lib/meetings/merge-meetings";
import { DateGroup } from "./DateGroup";

export interface ConversationListProps {
  /** splitList's `past`: recordings and Not recorded items, newest day first. */
  groups: DayGroup[];
  /** `YYYY-MM-DD` of the page's clock, for the "Today" heading. */
  todayKey: string;
  search: string;
  badges: ReadonlyMap<string, { status: string; count: number }>;
  /** Conversation id -> who the meeting was with, for the badge label AND the
   * search box below - see the page's own `whoNames` doc comment. */
  whoNames: ReadonlyMap<string, string>;
  onOpen: (id: string) => void;
  /**
   * The conversation currently open for an inline rename, or `null`.
   *
   * Owned by the page (`pages/meetings/index.tsx`), not this component:
   * threaded through because the filter below drops any row whose title does
   * not match the search box, and the stored title can change out from under
   * an open editor with no user action: `useHistory`'s
   * `conversation-title-updated` listener patches `conversations` whenever a
   * background AI titler finishes. If that patch renames the row away from the
   * search term, the row holding the open editor unmounts mid-edit. That is
   * the same caret-loss failure `renameConversationManually` guards against
   * from the sort side by never touching `updated_at`.
   */
  renamingId: string | null;
  onStartRename: (id: string) => void;
  /** Resolves to whether the write landed - see ConversationRow. */
  onCommitRename: (id: string, title: string) => Promise<boolean>;
  onCancelRename: () => void;
  /** `null` until Odoo is fully set up - see ConversationRow. */
  onSendToOdoo: ((id: string) => Promise<string | null>) | null;
  /** Conversation id -> Notion badge; DateGroup flattens it to primitives per row. */
  notionBadges: ReadonlyMap<string, NotionBadge>;
  /** `null` until Notion is set up - see ConversationRow. */
  onSendToNotion: ((id: string) => Promise<string | null>) | null;
}

/**
 * The date-grouped past list, as its own `React.memo` boundary.
 *
 * The page groups and sorts once (`splitList`, in a `useMemo` over the merged
 * items); the search filter is a `useMemo` owned HERE. `useMeetingLogQueue`'s
 * stale-claim clock (`now`) ticks every `STALE_TICK_MS` and re-renders the
 * page that owns it; without this component - and the `memo` below - that
 * tick would re-run the filter over every conversation `listConversations`
 * returned, to redraw a clock only the queue strip needs. `React.memo`'s
 * default shallow compare is enough: `groups` only changes with the merged
 * items or the page's boundary clock, `search`, `todayKey` and `renamingId`
 * are primitives, `badges` and `whoNames` are the page's queue-derived maps
 * (rebuilt together, on `reload`, not on the tick - see the page's own
 * `badges`/`whoNames` doc comment), and `onOpen`, `onStartRename`,
 * `onCommitRename` and `onCancelRename` are page-level `useCallback`s with an
 * empty dependency array.
 */
function ConversationListInner({
  groups,
  todayKey,
  search,
  badges,
  whoNames,
  onOpen,
  renamingId,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onSendToOdoo,
  notionBadges,
  onSendToNotion,
}: ConversationListProps) {
  const shown = useMemo<DayGroup[]>(() => {
    const term = search.toLowerCase();
    if (term === "") return groups;
    // Filters per ROW, then drops the days left empty: one match must not drag
    // the rest of its day onto the screen with it.
    const kept = (item: MeetingItem) =>
      item.searchText.includes(term) ||
      (item.conversationId !== null &&
        // Who the meeting was with is searchable too - a title search alone
        // cannot find a meeting by the person in it.
        ((whoNames.get(item.conversationId)?.toLowerCase().includes(term) ?? false) ||
          // The row mid-rename survives the filter with no match at all -
          // see the `renamingId` doc comment above.
          item.conversationId === renamingId));
    return groups
      .map((g) => ({ dayKey: g.dayKey, items: g.items.filter(kept) }))
      .filter((g) => g.items.length > 0);
  }, [groups, search, renamingId, whoNames]);

  return (
    <>
      {shown.map(({ dayKey, items }) => (
        <DateGroup
          key={dayKey}
          dayKey={dayKey}
          isToday={dayKey === todayKey}
          items={items}
          badges={badges}
          whoNames={whoNames}
          onOpen={onOpen}
          renamingId={renamingId}
          onStartRename={onStartRename}
          onCommitRename={onCommitRename}
          onCancelRename={onCancelRename}
          onSendToOdoo={onSendToOdoo}
          notionBadges={notionBadges}
          onSendToNotion={onSendToNotion}
        />
      ))}
    </>
  );
}

export const ConversationList = memo(ConversationListInner);
