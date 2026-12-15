import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button, Empty, Input, Tabs, TabsList, TabsTrigger } from "@/components";
import { MessageCircleIcon, Search } from "lucide-react";
// LEAF paths, never "@/hooks" and never "./components".
//
// The hooks barrel star-exports useCompletion, useSystemAudio and a dozen more;
// the components barrel now carries View.tsx, which imports that same barrel.
// Either one would drag the whole chat-completion graph into this page's test
// suites, which mock only the leaves the queue needs.
import { useBoundaryClock } from "@/hooks/useBoundaryClock";
import { rangeEvents, useCalendarRange } from "@/hooks/useCalendarRange";
import { useHistory } from "@/hooks/useHistory";
import { useMeetingSources } from "@/hooks/useMeetingSources";
import { targetNameOf, useMeetingLogQueue } from "@/hooks/useMeetingLogQueue";
import { useNotionQueue } from "@/hooks/useNotionQueue";
import { PageLayout } from "@/layouts";
import { isNoContactChosen, resolveBadge, resolveBadgeRow } from "@/lib/odoo/meeting-log";
import { renameConversationManually } from "@/lib/database/chat-history.action";
import { safeLocalStorage } from "@/lib/storage/helper";
import { STORAGE_KEYS } from "@/config/constants";
import { announceConversationTitle } from "@/lib/conversation-title-announce";
import {
  mergeMeetings,
  nextBoundary,
  splitList,
  type MeetingItem,
  type MergeInput,
} from "@/lib/meetings/merge-meetings";
import { listRange, localDayKey, MAX_EXTRA_WEEKS, startOfLocalDay } from "@/lib/meetings/ranges";
import type { ConversationBadgeRow } from "@/types";
import { AssignDialog } from "./components/AssignDialog";
import { CalendarErrorLine } from "./components/CalendarErrorLine";
import { CalendarView } from "./components/CalendarView";
import { ConversationList } from "./components/ConversationList";
import { ProviderConfigReader } from "./components/ProviderConfigReader";
import { NotionSection } from "./components/NotionSection";
import { QueueStrip } from "./components/QueueStrip";
import { UpcomingSection } from "./components/UpcomingSection";

function plural(n: number): string {
  return `${n} ${n === 1 ? "meeting is" : "meetings are"} waiting.`;
}

/**
 * The conversation history and the Odoo queue, on one page.
 *
 * Every queue read, action and piece of queue state lives in
 * `useMeetingLogQueue` (hooks/useMeetingLogQueue.ts) along with the comments
 * explaining why each is shaped the way it is. Nothing about the queue is
 * decided here.
 *
 * The conversation list is `useHistory`'s state and the queue never touches it.
 * That is the whole of the error isolation this page needs: `reload`'s single
 * catch sets `loadError`, `loadError` renders above the strip, and a queue that
 * cannot be read leaves a conversation history that was never queue data alone.
 */
export default function Meetings() {
  /*
    CALLED UNCONDITIONALLY, at the top level. The focus listener's `[]` effect
    and the write-only mirror refs depend on mounting exactly once; calling this
    from inside the conditionally-rendered strip would re-register the Tauri
    listener across its lossy async listen() gap on every mount.
  */
  const queue = useMeetingLogQueue();
  // Independent of Odoo config: a Notion-only user has no Odoo queue to speak of.
  const notion = useNotionQueue();
  const conversations = useHistory();
  // AFTER useHistory: its mount load would otherwise supersede this hook's
  // mount reload, which then resolves null and leaves both maps empty until
  // the first window focus.
  const { snapshots, digests } = useMeetingSources(conversations.reloadConversations);
  const navigate = useNavigate();

  /**
   * The merge's clock. It moves only at the next event start or end, or at
   * local midnight (useBoundaryClock), never on a tick: every change re-merges
   * and re-renders the list. The minute-level pills keep their own clocks.
   */
  const [now, setNow] = useState(() => Date.now());
  // List | Calendar, remembered across visits; anything unknown reads as List.
  const [view, setView] = useState<"list" | "calendar">(() =>
    safeLocalStorage.getItem(STORAGE_KEYS.MEETINGS_VIEW) === "calendar" ? "calendar" : "list"
  );
  const handleViewChange = useCallback((value: string) => {
    const next = value === "calendar" ? "calendar" : "list";
    setView(next);
    safeLocalStorage.setItem(STORAGE_KEYS.MEETINGS_VIEW, next);
  }, []);
  // "Show more upcoming" clicks, each adding a week to the List range.
  const [extraWeeks, setExtraWeeks] = useState(0);
  const dayStart = startOfLocalDay(now);
  // Day-snapped and memoised: a fresh range on every render would read the
  // calendars on every render.
  const listR = useMemo(() => listRange(dayStart, extraWeeks), [dayStart, extraWeeks]);
  const cal = useCalendarRange(listR.startMs, listR.endMs, { keepPrevious: true });

  // None of these inputs moves on the queue's 30-second tick.
  const mergeInput = useMemo<MergeInput>(
    () => ({
      conversations: conversations.conversations,
      snapshots,
      digests,
      google: rangeEvents(cal.google),
      outlook: rangeEvents(cal.outlook),
      now,
    }),
    [conversations.conversations, snapshots, digests, cal, now]
  );
  // The last merge, so unchanged items keep their identity across refreshes.
  const prevItemsRef = useRef<MeetingItem[]>([]);
  const items = useMemo(() => mergeMeetings(mergeInput, prevItemsRef.current), [mergeInput]);
  useEffect(() => {
    prevItemsRef.current = items;
  }, [items]);
  // Re-arms whenever events arrive or the clock moves.
  const boundaryMs = useMemo(() => nextBoundary(mergeInput, now), [mergeInput, now]);
  useBoundaryClock(boundaryMs, setNow);

  const { upcoming, past } = useMemo(
    () => splitList(items, now, listR.endMs),
    [items, now, listR.endMs]
  );
  const todayKey = localDayKey(now);
  const handleShowMore = useCallback(() => {
    setExtraWeeks((weeks) => Math.min(weeks + 1, MAX_EXTRA_WEEKS));
  }, []);
  // A new user with a calendar and no recordings still gets the list.
  const hasCalendarItems = items.some((item) => item.conversationId === null);
  // Hidden with no calendar read, so that user's List is today's list.
  const showUpcoming =
    upcoming.length > 0 || cal.google.kind === "ok" || cal.outlook.kind === "ok";

  /**
   * One badge - and one "who was this with" name - per conversation, from the
   * raw rows the hook read.
   *
   * Gated on a complete config: `instance` is "" until then, and every stored
   * row would count as another database's - which `resolveBadge` badges when it
   * says `sent`. A half-configured page must show no badges (and no names) at
   * all.
   *
   * ONE pass, ONE grouping, for both maps: `resolveBadge` and `resolveBadgeRow`
   * are built off the same `worstEligible` core and so can never disagree about
   * which rows a conversation's badge is drawn from - computing `whoNames` from
   * a second, separately-grouped pass would risk exactly that drift.
   */
  const { badges, whoNames } = useMemo(() => {
    const resolved = new Map<string, { status: string; count: number }>();
    const who = new Map<string, string>();
    if (queue.configState !== "complete") return { badges: resolved, whoNames: who };

    const byConversation = new Map<string, ConversationBadgeRow[]>();
    for (const row of queue.badgeRows) {
      const bucket = byConversation.get(row.conversationId);
      if (bucket) bucket.push(row);
      else byConversation.set(row.conversationId, [row]);
    }
    for (const [conversationId, rows] of byConversation) {
      const badge = resolveBadge(rows, queue.instance);
      if (!badge) continue;
      resolved.set(conversationId, badge);

      const source = resolveBadgeRow(rows, queue.instance);
      if (source) {
        const name = targetNameOf(source, queue.contacts);
        // The generic placeholder is not a name - showing it beside the badge
        // would say nothing "Needs a contact" doesn't already say.
        if (!isNoContactChosen(name)) who.set(conversationId, name);
      }
    }
    return { badges: resolved, whoNames: who };
  }, [queue.badgeRows, queue.contacts, queue.instance, queue.configState]);

  /**
   * Conversation id -> title, for the strip's rows.
   *
   * Read off the SAME `useHistory` state the list below renders, not a second
   * query: `listConversations` is unbounded, so every conversation a queue
   * row can point at is already here, and a rename committed on either surface
   * repaints both through useHistory's own `conversation-title-updated`
   * listener. A queue-side read would drift from the list the moment one of
   * them refreshed.
   */
  const conversationTitles = useMemo(() => {
    const titles = new Map<string, string>();
    for (const conversation of conversations.conversations) {
      titles.set(conversation.id, conversation.title);
    }
    return titles;
  }, [conversations.conversations]);

  // Captured, so the dialog's onConfirm closes over a non-null row rather than
  // re-reading `queue.assignRow` behind a `!`.
  const assignRow = queue.assignRow;
  const retarget = queue.retarget;
  const search = conversations.search ?? "";

  // Stable across renders so `ConversationList`'s `React.memo` boundary holds:
  // an inline arrow here would give every render a fresh `onOpen` identity
  // and defeat the memo on every keystroke and every 30-second queue tick.
  const handleOpenConversation = useCallback(
    (id: string) => navigate(`/meetings/view/${id}`),
    [navigate]
  );

  // The one conversation currently open for an inline rename, or none. Lives
  // here rather than in ConversationList/ConversationRow because a rename in
  // progress must survive ConversationList's own search-filter re-render -
  // see that component's `renamingId` doc comment.
  const [renamingId, setRenamingId] = useState<string | null>(null);

  /**
   * The QUEUE ROW - by row id, never by conversation id - whose conversation
   * name is open for an inline rename.
   *
   * Its own state rather than a share of `renamingId`, because both surfaces
   * can show the same conversation at once: one pencil click would then open
   * an `autoFocus` editor on the strip row AND on the card below it, and the
   * later mount would steal the focus from the one the user clicked.
   *
   * By ROW id for the same reason one step down: two queue rows can carry the
   * same `conversation_id` (the duplicate-mint pairs already in the database),
   * and keying on the conversation would open an editor on every one of them.
   */
  const [renamingQueueRowId, setRenamingQueueRowId] = useState<string | null>(null);

  // Stable identities, like `handleOpenConversation` above: ConversationList
  // and ConversationRow are `React.memo` boundaries this page must not defeat.
  const handleStartRename = useCallback((id: string) => {
    setRenamingId(id);
  }, []);

  const handleCancelRename = useCallback(() => {
    setRenamingId(null);
  }, []);

  const handleStartQueueRename = useCallback((rowId: string) => {
    setRenamingQueueRowId(rowId);
  }, []);

  const handleCancelQueueRename = useCallback(() => {
    setRenamingQueueRowId(null);
  }, []);

  /**
   * The write, shared by both surfaces. Owns everything about the rename
   * EXCEPT closing the editor, which is the one part that differs - each
   * surface tracks its own open editor, and a single path that closed both
   * would cancel an unrelated edit in the other one.
   *
   * REPORTS ITS OUTCOME rather than returning void. Every way this can fail -
   * an empty name, a conversation deleted under the editor, a database that
   * refuses the write - used to end in the same silent `return`, so a rename
   * that never happened looked exactly like one that did.
   */
  const commitRename = useCallback(async (id: string, title: string): Promise<boolean> => {
    const trimmed = title.trim();
    if (!trimmed) return false;

    // `false` means no row matched - the conversation was deleted between
    // render and commit. Announcing a rename that did not happen would patch
    // the overlay's cache with a title no row holds. `renameConversation-
    // Manually` RETHROWS a database error rather than returning false, so the
    // catch is what keeps that from becoming an unhandled rejection nobody
    // sees.
    let renamed = false;
    try {
      renamed = await renameConversationManually(id, trimmed);
    } catch (error) {
      console.error("Failed to rename conversation:", error);
      return false;
    }
    if (!renamed) return false;

    announceConversationTitle({ id, title: trimmed, titleSource: "manual" });
    return true;
  }, []);

  // Closes the editor ONLY on a write that landed - the same contract as the
  // strip's commit below, for the same reason: a rename refused because the
  // conversation was deleted under the editor, or because the database threw,
  // used to close the row and take the typed name with it, saying nothing.
  // Re-entrancy (a second Enter fired while the first write is in flight) is
  // handled in the row, which disables both commit paths while one is open.
  const handleCommitRename = useCallback(
    async (id: string, title: string) => {
      const renamed = await commitRename(id, title);
      if (renamed) setRenamingId(null);
      return renamed;
    },
    [commitRename]
  );

  // Takes the CONVERSATION id, like the list's: `renamingQueueRowId` is what
  // identifies the open editor, but the write is against the conversation.
  //
  // Closes the editor ONLY on a write that landed. A failed rename leaves the
  // row open with what the user typed still in it, beside the row's own error
  // line - losing their text to a silent close is how a save failure reads as
  // "it just does not save". Re-entrancy is handled in the row instead, which
  // disables both commit paths while one is in flight.
  const handleCommitQueueRename = useCallback(
    async (id: string, title: string) => {
      const renamed = await commitRename(id, title);
      if (renamed) setRenamingQueueRowId(null);
      return renamed;
    },
    [commitRename]
  );

  // A half-filled Odoo config counts as set up: its backlog still shows below.
  const odooSetUp = queue.configState === "complete" || queue.configState === "incomplete";
  const description = odooSetUp
    ? notion.configured
      ? "Your conversations, and the meetings waiting to reach Odoo and Notion."
      : "Your conversations, and the meetings waiting to reach Odoo."
    : notion.configured
      ? "Your conversations, and the meetings waiting to reach Notion."
      : "Your conversations.";

  return (
    <PageLayout title="Meetings" description={description}>
      {/*
        A LEAF, and OUTSIDE every conditional. AppProvider rebuilds its value
        every render and calls loadData() on cross-window `storage` events, so
        consuming the context in this shell would repaint the whole list; and
        mounted conditionally, `providerConfigRef` would be empty exactly when
        an action needs it.
      */}
      <ProviderConfigReader configRef={queue.providerConfigRef} />

      {/*
        ABOVE THE STRIP ONLY. This is the queue's failure, not the list's - the
        conversation history below is useHistory state that `reload` never
        writes, and blanking it here would be the merge inventing a new error
        path for data that has none.
      */}
      {queue.loadError !== null && (
        <p className="text-sm text-destructive">{queue.loadError}</p>
      )}

      {/*
        Records whose row is not on screen. Rendered ABOVE the groups so the one
        sentence `degraded` exists to produce is not below 200 rows, and
        persistent until dismissed - a toast here would be the same
        disappearing-message bug on a shorter timer.
      */}
      {queue.notices.length > 0 && (
        <section aria-label="Finished meetings" className="flex flex-col gap-2">
          <ul className="flex flex-col gap-2">
            {queue.notices.map((notice) => (
              <li
                key={notice.id}
                data-notice-id={notice.id}
                className="flex items-start justify-between gap-3 rounded-xl border p-3"
              >
                <div className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">{notice.label}</span>
                  <span className="text-sm">{notice.text}</span>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => queue.setResult(notice.id, null)}
                  aria-label={`Dismiss the result for ${notice.label}`}
                >
                  Dismiss
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {queue.configState !== "loading" &&
        queue.configState !== "complete" &&
        // Hidden for a user with no Odoo backlog while Notion is on or its setup is
        // still being read: "0 meetings are waiting. Finish setting Odoo up" would be
        // Odoo copy a Notion-only user never asked for. An incomplete Odoo setup keeps
        // its nudge either way.
        (queue.stranded > 0 || queue.configState === "incomplete" || notion.configured === false) && (
        <p className="text-sm">
          {`${plural(queue.stranded)} Finish setting Odoo up on the `}
          <Link to="/integrations" className="underline">
            Integrations page
          </Link>
          {" to see and send them."}
        </p>
      )}

      <NotionSection
        items={notion.items}
        onSendRows={notion.onSendRows}
        onRetry={notion.onRetry}
        onDontSend={notion.onDontSend}
      />

      <QueueStrip
        rows={queue.rows}
        grouped={queue.grouped}
        contacts={queue.contacts}
        instance={queue.instance}
        busy={queue.busy}
        results={queue.results}
        transcript={queue.transcript}
        now={queue.now}
        handleRetry={queue.handleRetry}
        handleAssign={queue.handleAssign}
        handleDelete={queue.handleDelete}
        toggleTranscript={queue.toggleTranscript}
        readTranscript={queue.readTranscript}
        handleRetryTarget={queue.handleRetryTarget}
        handleRemoveTarget={queue.handleRemoveTarget}
        handleRetargetTarget={queue.handleRetargetTarget}
        conversationTitles={conversationTitles}
        renamingRowId={renamingQueueRowId}
        onStartRename={handleStartQueueRename}
        onCommitRename={handleCommitQueueRename}
        onCancelRename={handleCancelQueueRename}
      />

      {conversations.conversations.length === 0 && !hasCalendarItems ? (
        <>
          {/* A failed read must still say why a connected calendar shows nothing. */}
          <CalendarErrorLine google={cal.google} outlook={cal.outlook} />
          <Empty
            isLoading={conversations.isLoading}
            icon={MessageCircleIcon}
            title="No conversations found"
            description="Start a new conversation to get started"
          />
        </>
      ) : (
        <div className="flex flex-col gap-6 pb-8">
          <Tabs value={view} onValueChange={handleViewChange}>
            <TabsList>
              <TabsTrigger value="list">List</TabsTrigger>
              <TabsTrigger value="calendar">Calendar</TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="relative mb-4 w-1/3">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="text"
              placeholder="Search conversations..."
              className="pl-9 focus-visible:ring-0 focus-visible:ring-offset-0"
              value={conversations.search}
              onChange={(e) => conversations.setSearch(e.target.value)}
            />
          </div>
          {view === "calendar" ? (
            <CalendarView
              conversations={conversations.conversations}
              snapshots={snapshots}
              digests={digests}
              now={now}
              search={search}
              badges={badges}
              whoNames={whoNames}
              notionBadges={notion.byConversation}
              onSendToOdoo={
                queue.configState === "complete" ? queue.handleSendConversation : null
              }
              onSendToNotion={notion.configured === true ? notion.onSendConversation : null}
            />
          ) : (
            <>
              <CalendarErrorLine google={cal.google} outlook={cal.outlook} />
              {showUpcoming && (
                <UpcomingSection
                  groups={upcoming}
                  search={search}
                  canShowMore={extraWeeks < MAX_EXTRA_WEEKS}
                  onShowMore={handleShowMore}
                  todayKey={todayKey}
                />
              )}
              {/*
                The search filters THESE lists and nothing above them. The strip is
                a worklist, not a view of the history: filtering it would hide the
                one thing on the page that will not resolve itself.

                The filter is a memo owned by ConversationList itself, and that
                component is a React.memo boundary - see its own doc comment for
                why: the queue's 30-second stale-claim tick lives on this page
                (`queue.now`, consumed above by QueueStrip) and must not re-run
                this list's filter just to redraw a clock.
              */}
              <ConversationList
                groups={past}
                todayKey={todayKey}
                search={search}
                badges={badges}
                whoNames={whoNames}
                onOpen={handleOpenConversation}
                renamingId={renamingId}
                onStartRename={handleStartRename}
                onCommitRename={handleCommitRename}
                onCancelRename={handleCancelRename}
                onSendToOdoo={
                  queue.configState === "complete" ? queue.handleSendConversation : null
                }
                notionBadges={notion.byConversation}
                onSendToNotion={notion.configured === true ? notion.onSendConversation : null}
              />
            </>
          )}
        </div>
      )}

      {/*
        MOUNTED ONLY WHILE OPEN, and keyed on the row. Rendered unconditionally
        behind an `open` prop, its one-client-per-session ref would live as long
        as this page does - and the page stays mounted, because the dashboard
        webview is hidden rather than destroyed.
      */}
      {assignRow !== null && (
        <AssignDialog
          key={assignRow.id}
          row={assignRow}
          instance={queue.instance}
          onConfirm={(payload) => queue.handleAssignConfirm(assignRow, payload)}
          onCancel={queue.handleAssignCancel}
        />
      )}
      {retarget !== null && (
        <AssignDialog
          key={`${retarget.row.id}:${retarget.target.id}`}
          row={retarget.row}
          replacing={retarget.target}
          instance={queue.instance}
          onConfirm={(payload) =>
            queue.handleRetargetConfirm(retarget.row, retarget.target, payload)
          }
          onCancel={queue.handleRetargetCancel}
        />
      )}
    </PageLayout>
  );
}
