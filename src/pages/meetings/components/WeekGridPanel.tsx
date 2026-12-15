import { useEffect, useMemo, useState } from "react";
import moment from "moment";
import { Button } from "@/components";
import type { NotionBadge } from "@/hooks/useNotionQueue";
import {
  getEntitiesForSummary,
  getMeetingSummaryByConversation,
} from "@/lib/database/meeting-context.action";
import type { MeetingItem } from "@/lib/meetings/merge-meetings";
import type { ParticipantView } from "@/lib/meetings/participants";
import { SummaryContent } from "@/pages/context-memory/components/SummaryContent";
import type { KnowledgeEntity, MeetingSummary } from "@/types";
import { ParticipantsLine, SourceIcons } from "./CalendarRow";
import { MeetingWhen } from "./MeetingHoverCard";
import { RecordingActions } from "./RecordingActions";
import { Avatars } from "./WeekGrid";

export interface WeekGridPanelProps {
  /** The week's items. */
  items: MeetingItem[];
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
  badges: ReadonlyMap<string, { status: string; count: number }>;
  whoNames: ReadonlyMap<string, string>;
  notionBadges: ReadonlyMap<string, NotionBadge>;
  onSendToOdoo: ((id: string) => Promise<string | null>) | null;
  onSendToNotion: ((id: string) => Promise<string | null>) | null;
}

/** Tentative guests in italics with "?". */
function Person({ p }: { p: ParticipantView }) {
  return <p className="text-sm">{p.tentative ? <em>{`${p.label}?`}</em> : p.label}</p>;
}

function Group({ label, people }: { label: string; people: ParticipantView[] }) {
  if (people.length === 0) return null;
  return (
    <>
      <p className="mt-1 text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
      {people.map((p, i) => (
        <Person key={i} p={p} />
      ))}
    </>
  );
}

/** The full summary, loaded when the meeting is selected; entities for this meeting only. */
function FullSummary({ id, aiSuggestedTitle }: { id: string; aiSuggestedTitle: string | null }) {
  const [state, setState] = useState<{ summary: MeetingSummary | null; entities: KnowledgeEntity[] } | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const summary = await getMeetingSummaryByConversation(id);
        const entities = summary ? await getEntitiesForSummary(summary.id) : [];
        if (active) setState({ summary, entities });
      } catch (error) {
        // getMeetingSummaryByConversation's getDatabase() call sits outside its own try/catch.
        console.error("Failed to load meeting summary:", error);
        if (active) setState({ summary: null, entities: [] });
      }
    })();
    return () => {
      active = false;
    };
  }, [id]);

  return (
    <div className="flex flex-col gap-2">
      {aiSuggestedTitle !== null && (
        <p className="text-xs text-muted-foreground">
          Named from the calendar event. The AI suggested "{aiSuggestedTitle}".
        </p>
      )}
      {state === null ? (
        <p className="text-xs text-muted-foreground">Loading summary…</p>
      ) : state.summary ? (
        <SummaryContent summary={state.summary} entities={state.entities} />
      ) : (
        <p className="text-xs text-muted-foreground">No summary available</p>
      )}
    </div>
  );
}

function Details({
  item,
  onBack,
  badges,
  whoNames,
  notionBadges,
  onSendToOdoo,
  onSendToNotion,
}: Omit<WeekGridPanelProps, "items" | "selectedKey" | "onSelect"> & { item: MeetingItem; onBack: () => void }) {
  const id = item.conversationId;
  const groups = item.groups;
  // Flattened per selected item, as DateGroup does per row.
  const badge = id === null ? null : (badges.get(id) ?? null);
  const notion = id === null ? null : (notionBadges.get(id) ?? null);
  return (
    <>
      <Button size="sm" variant="ghost" className="self-start" onClick={onBack}>
        ← This week's summaries
      </Button>
      <div className="flex items-center gap-2">
        <SourceIcons label={item.sourceLabel} />
        <h3 className="text-base font-semibold">{item.title}</h3>
      </div>
      <p className="text-xs text-muted-foreground">
        <MeetingWhen item={item} />
      </p>
      {groups !== null ? (
        <div className="flex flex-col gap-1">
          <Group label={groups.teamLabel} people={groups.team} />
          {groups.external.map((g) => (
            <Group key={g.domain} label={g.domain} people={g.people} />
          ))}
          <Group label="Guests" people={groups.otherGuests} />
          {groups.omitted > 0 && <p className="text-xs text-muted-foreground">{`and ${groups.omitted} more`}</p>}
        </div>
      ) : (
        <ParticipantsLine json={JSON.stringify(item.people)} fromTranscript={item.participantsFromTranscript} />
      )}
      {id !== null ? (
        <>
          <RecordingActions
            id={id}
            badgeStatus={badge?.status ?? null}
            badgeCount={badge?.count ?? 0}
            whoLabel={whoNames.get(id) ?? null}
            onSendToOdoo={onSendToOdoo}
            notionLabel={notion?.label ?? null}
            notionUrl={notion?.url ?? null}
            notionTone={notion?.tone ?? null}
            onSendToNotion={onSendToNotion}
          />
          <FullSummary id={id} aiSuggestedTitle={item.aiSuggestedTitle} />
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          {item.kind === "upcoming" ? "Not started yet." : "This meeting wasn't recorded."}
        </p>
      )}
    </>
  );
}

/** Beside the grid: this week's summaries, or the selected meeting's details. */
export function WeekGridPanel({ items, selectedKey, onSelect, ...actions }: WeekGridPanelProps) {
  const selected = selectedKey === null ? undefined : items.find((item) => item.key === selectedKey);
  const summaries = useMemo(
    () =>
      items
        .filter((item) => item.kind === "recording" && item.summaryLine !== "")
        .sort((a, b) => b.startMs - a.startMs),
    [items]
  );

  return (
    <aside
      aria-label="Meeting details"
      className="flex max-h-[680px] flex-col gap-3 overflow-y-auto rounded-xl border p-4"
    >
      {selected !== undefined ? (
        // Keyed, so a send in flight or a loaded summary never carries over to another meeting.
        <Details key={selected.key} item={selected} onBack={() => onSelect(null)} {...actions} />
      ) : (
        <>
          <div className="flex items-baseline justify-between">
            <h3 className="text-sm font-semibold">This week's summaries</h3>
            <span className="text-xs text-muted-foreground">{`${summaries.length} recorded`}</span>
          </div>
          {summaries.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-label={`Show ${item.title}`}
              className="flex flex-col gap-1 rounded-lg border bg-black/5 p-3 text-left hover:border-primary/50 dark:bg-white/5"
              onClick={() => onSelect(item.key)}
            >
              <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>{moment(item.startMs).format("ddd, MMM D · HH:mm")}</span>
                <Avatars people={item.people} />
              </span>
              <span className="flex items-center gap-1 text-sm font-medium">
                <SourceIcons label={item.sourceLabel} />
                {item.title}
              </span>
              <span className="line-clamp-2 text-xs text-muted-foreground">{item.summaryLine}</span>
            </button>
          ))}
        </>
      )}
    </aside>
  );
}
