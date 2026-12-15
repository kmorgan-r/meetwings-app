import moment from "moment";
import type { NotionBadge } from "@/hooks/useNotionQueue";
import type { MeetingItem } from "@/lib/meetings/merge-meetings";
import { CalendarRow } from "./CalendarRow";
import { ConversationRow } from "./ConversationRow";

/** "Today · Tue, Dec 15" or "Tue, Dec 15". A <p>, not a heading: see DateGroup. */
export function DayHeading({ dayKey, isToday }: { dayKey: string; isToday: boolean }) {
  return (
    <p data-day-key={dayKey} className="text-xs text-muted-foreground select-none font-medium">
      {`${isToday ? "Today · " : ""}${moment(dayKey).format("ddd, MMM D")}`}
    </p>
  );
}

export interface DateGroupProps {
  /** `YYYY-MM-DD`, the key the page grouped on. */
  dayKey: string;
  isToday: boolean;
  /** Recordings and Not recorded calendar items, already in display order. */
  items: MeetingItem[];
  badges: ReadonlyMap<string, { status: string; count: number }>;
  whoNames: ReadonlyMap<string, string>;
  onOpen: (id: string) => void;
  /** The conversation open for an inline rename, or `null`. See `ConversationList`'s doc comment. */
  renamingId: string | null;
  onStartRename: (id: string) => void;
  /** Resolves to whether the write landed - see ConversationRow. */
  onCommitRename: (id: string, title: string) => Promise<boolean>;
  onCancelRename: () => void;
  onSendToOdoo: ((id: string) => Promise<string | null>) | null;
  notionBadges: ReadonlyMap<string, NotionBadge>;
  onSendToNotion: ((id: string) => Promise<string | null>) | null;
}

/**
 * One day of the conversation list.
 *
 * The date heading is a <p>, not an <h2>: the queue strip owns the only <h2>s
 * on this page, and its own suite addresses its sections by heading level.
 */
export function DateGroup({
  dayKey,
  isToday,
  items,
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
}: DateGroupProps) {
  return (
    <div className="flex flex-col gap-3">
      <DayHeading dayKey={dayKey} isToday={isToday} />
      <div className="grid grid-cols-1 gap-3">
        {items.map((item) => {
          // Flattened HERE, to primitives: a row never receives the item, the
          // people array or a map - each gets a new identity on every reload.
          const participantsJson = JSON.stringify(item.people);
          const id = item.conversationId;
          if (id === null) {
            return (
              <CalendarRow
                key={item.key}
                itemKey={item.key}
                title={item.title}
                startMs={item.startMs}
                endMs={item.endMs}
                isAllDay={item.isAllDay}
                kind="notRecorded"
                sourceLabel={item.sourceLabel}
                participantsJson={participantsJson}
              />
            );
          }
          const badge = badges.get(id) ?? null;
          const whoLabel = whoNames.get(id) ?? null;
          const notion = notionBadges.get(id) ?? null;
          return (
            <ConversationRow
              key={item.key}
              id={id}
              title={item.title}
              messageCount={item.messageCount}
              updatedAt={item.updatedAt}
              badgeStatus={badge?.status ?? null}
              badgeCount={badge?.count ?? 0}
              whoLabel={whoLabel}
              onOpen={onOpen}
              isRenaming={id === renamingId}
              onStartRename={onStartRename}
              onCommitRename={onCommitRename}
              onCancelRename={onCancelRename}
              onSendToOdoo={onSendToOdoo}
              notionLabel={notion?.label ?? null}
              notionUrl={notion?.url ?? null}
              notionTone={notion?.tone ?? null}
              onSendToNotion={onSendToNotion}
              participantsJson={participantsJson}
              participantsFromTranscript={item.participantsFromTranscript}
              summaryLine={item.summaryLine}
              sourceLabel={item.sourceLabel}
              aiSuggestedTitle={item.aiSuggestedTitle}
            />
          );
        })}
      </div>
    </div>
  );
}
