import {
  useState,
  useCallback,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  type SetStateAction,
} from "react";
import { toast } from "sonner";
import { openToolbar, useWindowResize } from "./useWindow";
import {
  getToolbarOpen,
  setManualStartedAt,
  subscribeToToolbarOpen,
} from "@/lib/overlay-capsule.store";
import { useGlobalShortcuts } from "@/hooks";
import {
  MAX_FILES,
  MEETING_ASSIST_SYSTEM_PROMPT,
  DEFAULT_SYSTEM_PROMPT,
  MEETING_TRANSCRIPT_AUTOSAVE_INTERVAL,
  AUTOSAVE_FAILURE_REPORT_THRESHOLD,
  NEW_CONVERSATION_GAP_MS,
} from "@/config";
import { useApp } from "@/contexts";
import {
  fetchAIResponse,
  saveConversation,
  appendMessagesToConversation,
  getConversationById,
  conversationExists,
  createConversation,
  moveConversationRows,
  countConversationRows,
  deleteConversation,
  generateConversationTitle,
  shouldUseMeetwingsAPI,
  MESSAGE_ID_OFFSET,
  ensureConversationId,
  generateMessageId,
  generateRequestId,
  getResponseSettings,
  createUsageRecord,
  calculateCost,
  calculateSTTCost,
  setActiveConversationId,
  clearActiveConversationId,
} from "@/lib";
import {
  lastMeetingLineAt,
  meetingGapEndedAt,
} from "@/lib/functions/meeting-gap.function";
import { ensureMeetingSummary } from "@/lib/functions/meeting-summarizer";
import {
  applyAIConversationTitle,
  type TitleProviderConfig,
} from "@/lib/functions/conversation-title";
import { speakerLabelFor } from "@/lib/functions/speaker-label.function";
// Leaf path, not the barrel above: the meeting-assist test suite replaces the
// whole @/lib barrel with a hand-written mock factory, so a barrel import
// here would be undefined in that suite and the listener's key comparison
// would short-circuit on every event.
import { CONVERSATION_RENAMED_KEY } from "@/lib/chat-constants";
// Leaf path for the same reason: the usage listener must get the real helper.
import { isSameModel } from "@/lib/functions/active-model.function";
import { useReportCaptureActivity } from "@/lib/updater/recording-activity.store";
import { getActiveAutoRecording } from "@/lib/meeting-cards.store";
// Leaf path, for the reason at :38-41: the meeting-assist suite mocks the barrel.
import { setMeetingConversationId } from "@/lib/storage/active-conversation.storage";
import type {
  UsageData,
  TranscriptEntry,
  SpeakerInfo,
  RespondedModel,
  SplitSnapshot,
  MergeUndo,
} from "@/types";
import { SpeakerIdFactory } from "@/types";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

// Types for completion
interface AttachedFile {
  id: string;
  name: string;
  type: string;
  base64: string;
  size: number;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: number;
  /** Optional translation of the message content (for STT messages) */
  translation?: string;
  /** Translation error if translation failed */
  translationError?: string;
  /** Speaker info for meeting transcripts (You vs Guest) */
  speaker?: SpeakerInfo;
  /** Audio source for meeting transcripts */
  audioSource?: 'microphone' | 'system';
}

// TranscriptEntry is now imported from @/types

/**
 * Session-level speaker mapping for within-session speaker identification.
 */
interface SessionSpeakerMapping {
  label: string; // Display name (e.g., "You", "Sarah - Client")
  profileId?: string; // If matched to enrolled profile
  assignedAt: number; // Timestamp of assignment
}

interface SessionSpeakerMap {
  [speakerId: string]: SessionSpeakerMapping;
}

interface ChatConversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
}

interface CompletionState {
  input: string;
  response: string;
  isLoading: boolean;
  error: string | null;
  attachedFiles: AttachedFile[];
  currentConversationId: string | null;
  conversationHistory: ChatMessage[];
}

// The "Same meeting" merge's toasts: before its switch to A, and after it.
const MERGE_FAILED_TOAST = "Couldn't merge into the previous meeting";
const MERGE_PARTIAL_TOAST = "Some of this call's lines stayed in a separate meeting";

export const useCompletion = () => {
  const {
    selectedAIProvider,
    allAiProviders,
    systemPrompt,
    screenshotConfiguration,
    setScreenshotConfiguration,
    meetwingsApiEnabled,
    selectedSttProvider,
  } = useApp();
  const toolbarOpen = useSyncExternalStore(subscribeToToolbarOpen, getToolbarOpen);
  const globalShortcuts = useGlobalShortcuts();

  const [state, setState] = useState<CompletionState>({
    input: "",
    response: "",
    isLoading: false,
    error: null,
    attachedFiles: [],
    currentConversationId: null,
    conversationHistory: [],
  });
  const [enableVAD, setEnableVAD] = useState(false);
  // Feeds the silent-updater install gate: VAD listening counts as an active
  // capture. enableVAD is the only mic flag (auto-record, pill and capsule all drive it).
  useReportCaptureActivity("mic", enableVAD);
  const [messageHistoryOpen, setMessageHistoryOpen] = useState(false);
  const [isFilesPopoverOpen, setIsFilesPopoverOpenState] = useState(false);
  // Opening a picker is a user request: it opens the toolbar in the same call.
  const setIsFilesPopoverOpen = useCallback((v: SetStateAction<boolean>) => {
    if (v === true) openToolbar();
    setIsFilesPopoverOpenState(v);
  }, []);
  // Mirrors isFilesPopoverOpen: threaded to useOdooTarget (see
  // src/pages/app/components/completion/index.tsx) so ContactPicker's
  // Popover is controlled from here, and this hook's resize effect below can
  // see it open/close. See Finding 1 in the odoo-contact-picker review.
  const [isContactPickerOpen, setIsContactPickerOpenState] = useState(false);
  const setIsContactPickerOpen = useCallback((v: SetStateAction<boolean>) => {
    if (v === true) openToolbar();
    setIsContactPickerOpenState(v);
  }, []);
  // Task 12: the size of useOdooTarget's flat multi-target list. Threaded
  // down to useOdooTarget as setTargetCount (see
  // src/pages/app/components/completion/index.tsx), which calls it whenever
  // its own `targets` changes - mirroring isContactPickerOpen's own pattern
  // exactly, and for the same reason: useCompletion runs BEFORE useOdooTarget
  // in <Completion />, so this hook cannot read targetCount off
  // useOdooTarget's return value, only own a slot the other hook writes into.
  const [targetCount, setTargetCount] = useState(0);
  // Whether the calendar proposal block will occupy space in the picker.
  //
  // Mirrors targetCount above EXACTLY, including why: useCompletion runs
  // before useCalendarProposal in <Completion />, so this hook cannot read the
  // value off that hook - only own a slot it writes into.
  //
  // This is the STATIC half of the absence rule. Not connected, Odoo
  // unconfigured or an empty contact cache are all known BEFORE the popover
  // opens, so they belong in this flag-driven effect. "Connected but no
  // meeting right now" resolves AFTER open and is handled inside the block by
  // the identical-footprint rule instead.
  const [calendarBlockPresent, setCalendarBlockPresent] = useState(false);
  const [isScreenshotLoading, setIsScreenshotLoading] = useState(false);
  const [keepEngaged, setKeepEngaged] = useState(false);
  // The panel's X during a meeting hides it instead of clearing the meeting
  // (issue #72). New transcript lines keep it hidden; the input, a new
  // request, or a new conversation shows it again.
  const [meetingPanelHidden, setMeetingPanelHidden] = useState(false);
  // Set when the mic closes (the meeting is over), cleared when it opens again
  // or the user reopens the panel. Hides the transcript panel only: an answer
  // being read stays up.
  const [meetingTranscriptHidden, setMeetingTranscriptHidden] = useState(false);
  // The model behind the answer in the panel. Only the panel's own requests
  // set it, so a background call (titles, translation) can't overwrite it.
  const [respondedModel, setRespondedModel] = useState<RespondedModel | null>(
    null
  );

  // Meeting mode is always on: a call is recorded whenever the mic is open.
  const meetingAssistMode = true;
  // Read by the meeting-key helpers below; their effects are further down.
  const meetingCaptureActive = meetingAssistMode && enableVAD;
  const wasMeetingCaptureActiveRef = useRef(meetingCaptureActive);
  const hadCaptureRef = useRef(false);
  const [meetingTranscript, setMeetingTranscript] = useState<TranscriptEntry[]>([]);

  // Session-level speaker mapping (resets when meeting transcript is cleared)
  const [sessionSpeakerMap, setSessionSpeakerMap] = useState<SessionSpeakerMap>({});

  const inputRef = useRef<HTMLInputElement | null>(null);
  const isProcessingScreenshotRef = useRef(false);
  const screenshotConfigRef = useRef(screenshotConfiguration);
  const hasCheckedPermissionRef = useRef(false);
  const screenshotInitiatedByThisContext = useRef(false);

  const { resizeWindow } = useWindowResize();

  useEffect(() => {
    screenshotConfigRef.current = screenshotConfiguration;
  }, [screenshotConfiguration]);

  // Keep conversation history ref in sync with state (for stale closure prevention)
  useEffect(() => {
    conversationHistoryRef.current = state.conversationHistory;
  }, [state.conversationHistory]);

  const scrollAreaRef = useRef<HTMLDivElement>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const currentRequestIdRef = useRef<string | null>(null);
  const currentConversationIdRef = useRef<string | null>(null);
  const conversationHistoryRef = useRef<ChatMessage[]>([]);
  // True while a Meeting Assist meeting can still add lines to the current
  // conversation: from capture start (or a line with capture off) through the
  // over point after the stop, once the over-point save lands. Mirrored to
  // meeting_conversation_id, which the Meetings page reads to refuse a send.
  const meetingOpenRef = useRef(false);
  // Bumped to (re)start the over effect's check after a line with capture off.
  const [overCheckEpoch, setOverCheckEpoch] = useState(0);
  // Writes the key from the two refs; called after each site that changes one.
  const syncMeetingKey = useCallback(
    () =>
      setMeetingConversationId(
        meetingOpenRef.current ? currentConversationIdRef.current : null
      ),
    []
  );

  // Index into meetingTranscript at which the CURRENT conversation's own
  // live activity begins. meetingTranscript is a session-wide buffer, never
  // cleared per conversation (see meeting-log.ts's doc comment on the same
  // fact) - this ref is what lets summarizeCurrentConversation slice out
  // only the entries that belong to the conversation actually being left,
  // mirroring the watermark useMeetingLog.ts's Odoo trigger already needs
  // for the identical reason.
  const conversationTranscriptStartRef = useRef(0);
  // Its render-time mirror, written beside it at every site: what the overlay
  // shows is this conversation's lines, not every meeting since launch.
  const [conversationTranscriptStart, setConversationTranscriptStart] = useState(0);

  // Track meeting transcript length and what has been auto-saved so we can
  // periodically persist transcripts to chat history without stale closures.
  const meetingTranscriptLengthRef = useRef(0);
  const lastAutoSavedTranscriptCountRef = useRef(0);
  // Transcript loss is reported ONLY from the autosave catch below, and only
  // once the tail has failed to shrink across consecutive attempts. A plain
  // one-shot budget is measurably wrong here: a failed save advances no
  // watermark, so the periodic autosave retries on the next segment and a
  // transient failure repairs itself - spending the budget on a blip and
  // leaving a later permanent failure silent.
  const consecutiveAutosaveFailuresRef = useRef(0);
  const transcriptLossReportedRef = useRef(false);
  // Which of conversationHistoryRef.current's messages are already persisted
  // for the current conversation. Lets the periodic autosave append only what
  // is new instead of redoing a full delete+reinsert of every message each
  // time. Any full-rewrite save (quick action, normal submit, initial
  // creation) adds everything it just wrote.
  //
  // Identity, NOT a count of a leading prefix. conversationHistory is rendered
  // through `.sort(...)`, which reorders in place, so the array this reads is
  // routinely newest-first rather than append-ordered. A positional slice then
  // selects the already-written head, INSERT OR IGNORE silently discards it,
  // and every later segment is lost while the save reports success.
  const persistedMessageIdsRef = useRef<Set<string>>(new Set());
  // Cached title/createdAt for the conversation currently being auto-saved, so
  // repeated autosaves don't re-read the row just to recover fields that never
  // change after the first save. Keyed by id: a mismatched/absent id means a
  // different (or new) conversation, so the cache is naturally treated as a miss.
  const conversationMetaCacheRef = useRef<{
    id: string;
    title: string;
    createdAt: number;
  } | null>(null);
  // Serializes writes to the currently open conversation's row — periodic
  // autosave, manual save, and quick-action save all funnel through this so
  // two of them can never run concurrent saveConversation calls against the
  // same conversation id (which does a full delete+reinsert of messages).
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  // Count of autosaves enqueued but not yet finished. Lets the periodic
  // trigger skip queuing another save while one is already pending instead of
  // piling up back-to-back writes during a burst of fast-arriving segments —
  // the pending save reads conversationHistoryRef fresh when it actually runs,
  // so it picks up whatever arrived in the meantime.
  const pendingAutosaveCountRef = useRef(0);
  // Which conversation the refs above belong to, as a count. Bumped by every
  // switch (split, load, clear, merge), so a save that started under an older
  // one can tell, even when the id has come back to the same conversation.
  const conversationGenRef = useRef(0);
  // B -> A, for each conversation merged into another. A save for B redirects there.
  const mergedIntoRef = useRef(new Map<string, string>());

  // Provider wiring for the background title call, held in a ref so the save
  // callbacks below don't take the provider list as a dependency and get a new
  // identity every time it changes.
  const titleProviderConfigRef = useRef<TitleProviderConfig>({
    provider: undefined,
    selectedProvider: { provider: "", variables: {} },
  });
  useEffect(() => {
    titleProviderConfigRef.current = {
      provider: allAiProviders.find((p) => p.id === selectedAIProvider.provider),
      selectedProvider: selectedAIProvider,
    };
  }, [allAiProviders, selectedAIProvider]);

  // Replaces a just-created conversation's fallback title (the raw first
  // message) with an AI-generated one. Fire-and-forget on purpose: it must not
  // delay the save path, and applyAIConversationTitle swallows its own
  // failures, leaving the fallback title in place.
  const requestAITitle = useCallback(
    (conversationId: string, messages: ChatMessage[]) => {
      void applyAIConversationTitle(
        conversationId,
        messages.map((msg) => ({ role: msg.role, content: msg.content })),
        titleProviderConfigRef.current
      );
    },
    []
  );

  // The generated title lands in the database directly, so the cached copy the
  // transcript autosave reuses has to be corrected — otherwise the next append
  // writes the stale fallback title back over it.
  useEffect(() => {
    const handleTitleUpdated = (event: Event) => {
      const { id, title } = (event as CustomEvent).detail || {};
      const cached = conversationMetaCacheRef.current;
      if (cached && cached.id === id && typeof title === "string") {
        conversationMetaCacheRef.current = { ...cached, title };
      }
    };

    window.addEventListener("conversation-title-updated", handleTitleUpdated);
    return () =>
      window.removeEventListener(
        "conversation-title-updated",
        handleTitleUpdated
      );
  }, []);

  // The rename UI lives in the DASHBOARD webview; this hook runs in the overlay.
  // window CustomEvents do not cross Tauri webviews (useHistory.ts:184 uses
  // localStorage for exactly this reason), so the in-window event above never
  // fires here for a dashboard rename - and without this the next autosave
  // writes the stale cached title back over the user's rename.
  useEffect(() => {
    const handleRenamedElsewhere = (event: StorageEvent) => {
      if (event.key !== CONVERSATION_RENAMED_KEY || !event.newValue) return;
      let payload: { id?: string; title?: string };
      try {
        payload = JSON.parse(event.newValue);
      } catch {
        return;
      }
      // JSON.parse("null") succeeds and yields JS null (a legitimate
      // localStorage value, e.g. someone writing the literal string "null"),
      // and destructuring null throws - so fall back to {} before destructuring
      // rather than trusting parse success to mean "an object came back".
      const { id, title } = payload ?? {};
      if (!id || typeof title !== "string") return;

      const cached = conversationMetaCacheRef.current;
      // A rename for a DIFFERENT conversation is a no-op, mirroring the shipped
      // in-window handler at :261-264. Nulling the cache here would be a bug:
      // renaming conversation B in the dashboard while the overlay is mid-meeting
      // on A would drop A's entry, sending the next autosave into the re-read
      // branch - and getConversationById returns null on a FAILED read as well as
      // a missing row (chat-history.action.ts:345-351), so a transient error
      // invents a "Meeting transcript - <date>" title with hasStoredTitle false,
      // the one state that hands the conversation to the AI titler.
      if (!cached || cached.id !== id) return;
      conversationMetaCacheRef.current = { ...cached, title };
    };

    window.addEventListener("storage", handleRenamedElsewhere);
    return () => window.removeEventListener("storage", handleRenamedElsewhere);
  }, []);

  // Chains a write onto saveQueueRef so it can't run concurrently with any
  // other queued conversation write. The queue itself never rejects (each
  // task's outcome is absorbed here) so one failed write can't jam the queue
  // for whatever runs after it; the caller still sees the task's own
  // rejection through the returned promise.
  const queueConversationWrite = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const result = saveQueueRef.current.then(task, task);
    saveQueueRef.current = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }, []);

  // Saves one AI exchange for its turn's conversation. Decided inside the
  // queued job, from the live refs, so a split, load or merge that lands
  // first is seen:
  // - merged away: the pair goes to the conversation it merged into;
  // - left (another id is current, or the same id under a newer generation):
  //   the captured history may be another conversation's, so only the pair is
  //   written, under the turn's own id;
  // - otherwise: the full save, as before.
  const saveExchange = useCallback(
    (
      conversation: ChatConversation,
      pair: [ChatMessage, ChatMessage],
      gen: number
    ): Promise<"saved" | "redirected" | "detached"> =>
      queueConversationWrite(async () => {
        const target = mergedIntoRef.current.get(conversation.id);
        let dest: string;
        if (target) {
          const meta = conversationMetaCacheRef.current;
          const title =
            (meta?.id === target
              ? meta.title
              : (await getConversationById(target))?.title) || conversation.title;
          await appendMessagesToConversation(target, title, Date.now(), pair);
          dest = target;
        } else if (
          currentConversationIdRef.current !== conversation.id ||
          conversationGenRef.current !== gen
        ) {
          // Not getConversationById, which returns null for a failed read too.
          // And never saveConversation with only the pair: for an existing
          // row it deletes every message first.
          if (await conversationExists(conversation.id)) {
            await appendMessagesToConversation(
              conversation.id,
              conversation.title,
              Date.now(),
              pair
            );
          } else {
            await createConversation({ ...conversation, messages: pair });
          }
          dest = conversation.id;
        } else {
          await saveConversation(conversation);
          return "saved";
        }
        // Here, not after the caller's await, so a merge job queued next sees
        // the pair. Only for the live conversation: these refs are its.
        if (currentConversationIdRef.current === dest) {
          const have = new Set(conversationHistoryRef.current.map((m) => m.id));
          conversationHistoryRef.current = [
            ...conversationHistoryRef.current,
            ...pair.filter((m) => !have.has(m.id)),
          ];
          for (const m of pair) persistedMessageIdsRef.current.add(m.id);
        }
        return target ? "redirected" : "detached";
      }),
    [queueConversationWrite]
  );

  // Generate a readable title for a meeting transcript conversation when it is
  // first auto-saved. Falls back to a timestamped title if no user text exists.
  function generateMeetingTranscriptTitle(firstMessage?: string): string {
    if (firstMessage?.trim()) {
      return firstMessage.trim().slice(0, 100);
    }
    return `Meeting transcript - ${new Date().toLocaleString()}`;
  }

  // Persist the current in-memory meeting transcript to chat history. Used by
  // the periodic autosave and the final flush when the transcript is cleared.
  // Queued (not fired directly) so concurrent triggers serialize instead of
  // racing; callers can still `await` the returned promise for the flush to
  // actually land before proceeding. Reads conversationHistoryRef and the live
  // transcript length at execution time (not enqueue time), so the watermark
  // it sets always reflects what was actually saved, however long it sat in
  // the queue.
  const autoSaveMeetingTranscript = useCallback(() => {
    pendingAutosaveCountRef.current += 1;

    const run = async () => {
      try {
        const messages = conversationHistoryRef.current;
        if (messages.length === 0) {
          return;
        }
        // Captured alongside messages, before any await below, so the
        // watermark this run sets always matches what messages actually
        // contains — not whatever the live ref has advanced to by the time
        // the save finishes.
        const transcriptLengthAtSnapshot = meetingTranscriptLengthRef.current;
        const persistedIdsAtSnapshot = new Set(persistedMessageIdsRef.current);

        const conversationId = ensureConversationId(currentConversationIdRef);
        syncMeetingKey();

        const cachedMeta = conversationMetaCacheRef.current;
        let title: string;
        let createdAt: number;
        // Whether `title` is a name this conversation already had, as opposed
        // to one this run just invented. Only the invented case may be handed
        // to the AI titler — the rest are somebody's real title.
        let hasStoredTitle: boolean;

        if (cachedMeta && cachedMeta.id === conversationId) {
          title = cachedMeta.title;
          createdAt = cachedMeta.createdAt;
          hasStoredTitle = true;
        } else {
          let existingConversation: ChatConversation | null = null;
          try {
            existingConversation = await getConversationById(conversationId);
          } catch (error) {
            console.error(
              "[Meeting Transcript Autosave] Failed to load existing conversation:",
              error
            );
          }

          const firstUserMessage = messages.find((msg) => msg.role === "user");
          title =
            existingConversation?.title ||
            generateMeetingTranscriptTitle(firstUserMessage?.content);
          createdAt = existingConversation?.createdAt || Date.now();
          hasStoredTitle = Boolean(existingConversation?.title);
        }

        try {
          if (persistedIdsAtSnapshot.size > 0) {
            // Row already exists — append just what is new instead of a
            // full delete+reinsert, so autosave cost stays proportional to
            // what changed rather than the whole conversation's size.
            const newTailMessages = messages.filter(
              (message) => !persistedIdsAtSnapshot.has(message.id)
            );
            if (newTailMessages.length > 0) {
              await appendMessagesToConversation(
                conversationId,
                title,
                Date.now(),
                newTailMessages
              );
              consecutiveAutosaveFailuresRef.current = 0;
              transcriptLossReportedRef.current = false;
            }
          } else {
            // First save for this conversation — need the full create/update
            // upsert since there may be no row yet.
            const conversation: ChatConversation = {
              id: conversationId,
              title,
              messages,
              createdAt,
              updatedAt: Date.now(),
            };
            await saveConversation(conversation);
            consecutiveAutosaveFailuresRef.current = 0;
            transcriptLossReportedRef.current = false;
          }
          setActiveConversationId(conversationId);
          const savedCount = transcriptLengthAtSnapshot;
          lastAutoSavedTranscriptCountRef.current = savedCount;
          for (const message of messages) {
            persistedMessageIdsRef.current.add(message.id);
          }
          const latestMeta = conversationMetaCacheRef.current;
          conversationMetaCacheRef.current = {
            id: conversationId,
            // A generated title may have landed while this save was in flight.
            // Restoring the title this run started with would put the fallback
            // back in the cache, and the next append would write it to the row.
            title:
              latestMeta?.id === conversationId ? latestMeta.title : title,
            createdAt,
          };
          if (!hasStoredTitle) {
            requestAITitle(conversationId, messages);
          }
          console.log(
            `[Meeting Transcript Autosave] Saved ${savedCount} transcript segment(s) to conversation ${conversationId}`
          );
        } catch (error) {
          console.error(
            "[Meeting Transcript Autosave] Failed to save meeting transcript:",
            error
          );
          consecutiveAutosaveFailuresRef.current += 1;
          if (
            consecutiveAutosaveFailuresRef.current >=
              AUTOSAVE_FAILURE_REPORT_THRESHOLD &&
            !transcriptLossReportedRef.current
          ) {
            transcriptLossReportedRef.current = true;
            toast.error(
              "Meeting transcript could not be saved — recent segments may be lost"
            );
          }
        }
      } finally {
        pendingAutosaveCountRef.current -= 1;
      }
    };

    return queueConversationWrite(run);
  }, [queueConversationWrite, requestAITitle, syncMeetingKey]);

  // Keep a ref in sync with the current meeting transcript length so async
  // save paths (normal submit, quick actions) can update the autosave watermark.
  //
  // useLayoutEffect, NOT useEffect. useMeetingAutoRecord's ownership layout
  // effect can call enqueue(handleStop), so handleStop runs on a microtask
  // scheduled during the commit phase - BEFORE that commit's passive effects
  // flush. A passive mirror would be one commit stale on exactly that path.
  //
  // This does NOT close the setState->commit gap (a Tauri callback arriving on
  // a macrotask can still read a pre-commit value); that residual is accepted,
  // because the flush only gates on `unsavedCount > 0` and the actual payload
  // is conversationHistoryRef.current, which addMeetingTranscript assigns
  // synchronously and which therefore leads state rather than lagging it.
  //
  // NO TEST GUARDS THIS - RTL act()-wraps render/rerender, so passive effects
  // flush before any assertion. Keep it deliberately; do not "simplify" it.
  useLayoutEffect(() => {
    meetingTranscriptLengthRef.current = meetingTranscript.length;
  }, [meetingTranscript.length]);

  // Periodically auto-save meeting transcripts to chat history while in meeting
  // assist mode, so nothing is lost if the user never asks the AI a question.
  useEffect(() => {
    if (!meetingAssistMode || meetingTranscript.length === 0) return;
    // A save is already queued/running — it'll read the latest transcript when
    // it executes, so don't pile on another one.
    if (pendingAutosaveCountRef.current > 0) return;

    const nextThreshold =
      lastAutoSavedTranscriptCountRef.current + MEETING_TRANSCRIPT_AUTOSAVE_INTERVAL;
    if (meetingTranscript.length >= nextThreshold) {
      autoSaveMeetingTranscript();
    }
  }, [meetingAssistMode, meetingTranscript.length, autoSaveMeetingTranscript]);

  // Whether transcript segments exist that the latest successful save does
  // not cover. The flush below and the over point's release share it.
  const hasUnsavedMeetingTranscript = useCallback(
    (): boolean =>
      meetingTranscriptLengthRef.current -
        lastAutoSavedTranscriptCountRef.current >
        0 &&
      !!currentConversationIdRef.current &&
      conversationHistoryRef.current.length > 0,
    []
  );

  // Flush any transcript segments not covered by the latest successful save.
  // Every meeting-session boundary uses this helper so the persistence guard
  // and watermark calculation stay consistent.
  const flushUnsavedMeetingTranscript = useCallback((): Promise<void> => {
    if (!hasUnsavedMeetingTranscript()) return Promise.resolve();
    return autoSaveMeetingTranscript();
  }, [autoSaveMeetingTranscript, hasUnsavedMeetingTranscript]);

  // A meeting line with capture off (a late STT result, or a line after the
  // over point) opens the meeting again and re-arms the over check, its only
  // release. During capture the rollover effect has already opened it.
  const noteMeetingLine = useCallback(() => {
    if (meetingOpenRef.current || wasMeetingCaptureActiveRef.current) return;
    meetingOpenRef.current = true;
    // Past the over effect's launch guard: a keyed conversation needs the check.
    hadCaptureRef.current = true;
    setOverCheckEpoch((n) => n + 1);
  }, []);

  const setInput = useCallback((value: string) => {
    setState((prev) => ({ ...prev, input: value }));
  }, []);

  const setResponse = useCallback((value: string) => {
    setState((prev) => ({ ...prev, response: value }));
  }, []);

  const addFile = useCallback(async (file: File) => {
    try {
      const base64 = await fileToBase64(file);
      const attachedFile: AttachedFile = {
        id: Date.now().toString(),
        name: file.name,
        type: file.type,
        base64,
        size: file.size,
      };

      setState((prev) => ({
        ...prev,
        attachedFiles: [...prev.attachedFiles, attachedFile],
      }));
    } catch (error) {
      console.error("Failed to process file:", error);
    }
  }, []);

  const removeFile = useCallback((fileId: string) => {
    setState((prev) => ({
      ...prev,
      attachedFiles: prev.attachedFiles.filter((f) => f.id !== fileId),
    }));
  }, []);

  const clearFiles = useCallback(() => {
    setState((prev) => ({ ...prev, attachedFiles: [] }));
  }, []);

  // Meeting Assist Mode functions
  const addMeetingTranscript = useCallback((
    transcript: string,
    speakerInfo?: SpeakerInfo,
    audioSource?: 'microphone' | 'system'
  ): number => {
    const timestamp = Date.now();
    if (!transcript.trim()) return timestamp;

    // A brand-new conversation starts with THIS entry - captured before the
    // push below so conversationTranscriptStartRef points at it, not past it.
    if (!currentConversationIdRef.current) {
      conversationTranscriptStartRef.current = meetingTranscriptLengthRef.current;
      setConversationTranscriptStart(meetingTranscriptLengthRef.current);
    }

    // Add to meeting transcript array with TranscriptEntry structure
    const entry: TranscriptEntry = {
      original: transcript,
      timestamp,
      speaker: speakerInfo,
      audioSource,
    };
    setMeetingTranscript((prev) => [...prev, entry]);

    // Also add to conversation history as a user message (for display)
    // Use ref for conversation ID to avoid stale closure - ref is always current
    if (audioSource != null) noteMeetingLine();
    const conversationId = ensureConversationId(currentConversationIdRef);
    syncMeetingKey();

    const userMessage: ChatMessage = {
      id: generateMessageId("user", timestamp),
      role: "user",
      content: transcript,
      timestamp,
      speaker: speakerInfo,
      audioSource,
    };

    // Update ref immediately for sync
    conversationHistoryRef.current = [...conversationHistoryRef.current, userMessage];

    setState((prev) => ({
      ...prev,
      currentConversationId: conversationId,
      conversationHistory: [...prev.conversationHistory, userMessage],
    }));

    return timestamp;
  }, [noteMeetingLine, syncMeetingKey]); // Stable deps only - uses ref for conversation ID and functional setState for latest state

  /**
   * Adds multiple transcript entries from diarization result.
   * Each entry may have speaker information attached.
   */
  const addMeetingTranscriptEntries = useCallback(
    (entries: TranscriptEntry[]): void => {
      if (entries.length === 0) return;

      // Filter out empty entries
      const validEntries = entries.filter((e) => e.original.trim());
      if (validEntries.length === 0) return;

      // A brand-new conversation starts with THIS entry - captured before the
      // push below so conversationTranscriptStartRef points at it, not past it.
      if (!currentConversationIdRef.current) {
        conversationTranscriptStartRef.current = meetingTranscriptLengthRef.current;
        setConversationTranscriptStart(meetingTranscriptLengthRef.current);
      }

      // Add all entries to meeting transcript
      setMeetingTranscript((prev) => [...prev, ...validEntries]);

      // Also add to conversation history as user messages (for display)
      if (validEntries.some((e) => e.audioSource != null)) noteMeetingLine();
      const conversationId = ensureConversationId(currentConversationIdRef);
      syncMeetingKey();

      const userMessages: ChatMessage[] = validEntries.map((entry) => ({
        id: generateMessageId("user", entry.timestamp),
        role: "user" as const,
        content: entry.original,
        timestamp: entry.timestamp,
        // Matching addMeetingTranscript (:574-581) and addSystemAudioTranscript
        // (:701-708). Without these the row persists with both columns null and
        // the transcript export labels a guest's line "You:".
        speaker: entry.speaker,
        audioSource: entry.audioSource,
      }));

      // Update ref immediately for sync
      conversationHistoryRef.current = [
        ...conversationHistoryRef.current,
        ...userMessages,
      ];

      setState((prev) => ({
        ...prev,
        currentConversationId: conversationId,
        conversationHistory: [...prev.conversationHistory, ...userMessages],
      }));
    },
    [noteMeetingLine, syncMeetingKey]
  );

  // Update translation for a specific transcript entry (updates both meetingTranscript and conversationHistory)
  const updateTranscriptTranslation = useCallback(
    (timestamp: number, translation?: string, error?: string) => {
      // Update meetingTranscript
      setMeetingTranscript((prev) =>
        prev.map((entry) =>
          entry.timestamp === timestamp
            ? { ...entry, translation, translationError: error }
            : entry
        )
      );

      // Also update conversationHistory for the same timestamp
      // This ensures translations persist when view switches from MeetingTranscriptPanel to conversation view
      conversationHistoryRef.current = conversationHistoryRef.current.map((msg) =>
        msg.timestamp === timestamp
          ? { ...msg, translation, translationError: error }
          : msg
      );

      setState((prev) => ({
        ...prev,
        conversationHistory: prev.conversationHistory.map((msg) =>
          msg.timestamp === timestamp
            ? { ...msg, translation, translationError: error }
            : msg
        ),
      }));
    },
    []
  );

  /**
   * Adds a transcript entry from system audio (other meeting participants).
   * Labels as "Guest" with confirmed: false (can be updated by diarization later).
   *
   * Each entry gets a unique speakerId (guest_<timestamp>) so that diarization
   * can update individual entries rather than all "Guest" entries at once.
   */
  const addSystemAudioTranscript = useCallback(
    (text: string, timestamp: number): void => {
      if (!text.trim()) return;

      const entry: TranscriptEntry = {
        original: text,
        timestamp,
        audioSource: 'system',
        speaker: {
          // Unique ID per entry so diarization can update individually
          // After diarization, entries with same speaker get same speakerId
          speakerId: SpeakerIdFactory.guest(timestamp),
          speakerLabel: 'Guest',
          confirmed: false, // Will be updated by diarization in Phase 3
        },
      };

      // A brand-new conversation starts with THIS entry - same guard as
      // addMeetingTranscript, needed here too because system audio can be
      // the first speaker in a meeting.
      if (!currentConversationIdRef.current) {
        conversationTranscriptStartRef.current = meetingTranscriptLengthRef.current;
        setConversationTranscriptStart(meetingTranscriptLengthRef.current);
      }

      // Just append - timestamps are monotonically increasing
      setMeetingTranscript((prev) => [...prev, entry]);

      // Also add to conversation history
      noteMeetingLine();
      const conversationId = ensureConversationId(currentConversationIdRef);
      syncMeetingKey();

      const userMessage: ChatMessage = {
        id: generateMessageId("user", timestamp),
        role: "user" as const,
        content: text,
        timestamp,
        speaker: entry.speaker,
        audioSource: entry.audioSource,
      };

      conversationHistoryRef.current = [
        ...conversationHistoryRef.current,
        userMessage,
      ];

      setState((prev) => ({
        ...prev,
        currentConversationId: conversationId,
        conversationHistory: [...prev.conversationHistory, userMessage],
      }));
    },
    [noteMeetingLine, syncMeetingKey]
  );

  const clearMeetingTranscript = useCallback(async () => {
    // Flush any remaining unsaved transcript segments before clearing so the
    // user does not lose the final batch if they never hit the autosave threshold.
    // Must be awaited: autoSaveMeetingTranscript updates
    // lastAutoSavedTranscriptCountRef asynchronously, and if it resolves after
    // the synchronous reset below, it would stomp the reset with the old count.
    await flushUnsavedMeetingTranscript();

    setMeetingTranscript([]);
    setMeetingPanelHidden(false);
    // Also clear session speaker mapping
    setSessionSpeakerMap({});
    // Also reset conversation when clearing meeting transcript. Must clear the
    // persisted active-conversation id too: autoSaveMeetingTranscript marks the
    // conversation active on every save, and the knowledge backfill skips
    // whatever conversation is marked active so it isn't summarized early —
    // leaving it set would permanently exclude this meeting from "Update
    // Knowledge" once cleared.
    clearActiveConversationId();
    conversationTranscriptStartRef.current = 0;
    setConversationTranscriptStart(0);
    currentConversationIdRef.current = null;
    conversationGenRef.current += 1;
    if (!wasMeetingCaptureActiveRef.current) meetingOpenRef.current = false;
    syncMeetingKey();
    conversationHistoryRef.current = []; // Update ref immediately
    lastAutoSavedTranscriptCountRef.current = 0;
    persistedMessageIdsRef.current = new Set();
    setState((prev) => ({
      ...prev,
      currentConversationId: null,
      conversationHistory: [],
      response: "",
    }));

    // A FOURTH, independent path to the same blank-slate signature
    // startNewConversation announces: MeetingTranscriptPanel's Clear button
    // and Input.tsx's X button (non-keepEngaged, meeting-assist branch) both
    // call this directly, without going through startNewConversation. Ending
    // a meeting with customer A and clearing the transcript to start the
    // next one must not leave the Odoo target pinned to A - see
    // useOdooTarget's listener for "newConversationStarted".
    //
    // In the keepEngaged close-button branch (Input.tsx), startNewConversation
    // and this function are BOTH awaited in sequence, so this dispatches a
    // second time there. That is safe, not a bug to guard against: the
    // listener is useOdooTarget's handleNewChat, which bumps its own
    // selection token and calls clearTargets(instance) - the plural,
    // full-instance wipe, not commit() - so a second dispatch is a harmless
    // no-op against an already-empty target list, not a stale write.
    window.dispatchEvent(new CustomEvent("newConversationStarted"));
  }, [flushUnsavedMeetingTranscript, syncMeetingKey]);

  /**
   * Assigns a speaker label to a speaker ID and propagates to all matching entries.
   * Use this for manual assignment (e.g., user says "Speaker 1 is John").
   */
  const assignSpeaker = useCallback(
    (speakerId: string, label: string, profileId?: string) => {
      // Update session mapping
      setSessionSpeakerMap((prev) => ({
        ...prev,
        [speakerId]: { label, profileId, assignedAt: Date.now() },
      }));

      // Update all transcript entries with this speaker ID
      setMeetingTranscript((prev) =>
        prev.map((entry) => {
          if (entry.speaker?.speakerId === speakerId) {
            return {
              ...entry,
              speaker: {
                ...entry.speaker,
                speakerLabel: label,
                speakerProfileId: profileId,
              },
            };
          }
          return entry;
        })
      );
    },
    []
  );

  /**
   * Updates speaker info for a specific transcript entry by timestamp.
   * Used by Phase 3 diarization to assign speakers to individual entries.
   *
   * @param timestamp - The entry's timestamp (unique identifier)
   * @param speakerInfo - The new speaker info (speakerId, speakerLabel, etc.)
   */
  const updateEntrySpeaker = useCallback(
    (timestamp: number, speakerInfo: SpeakerInfo) => {
      // Update meeting transcript
      setMeetingTranscript((prev) =>
        prev.map((entry) => {
          if (entry.timestamp === timestamp) {
            return {
              ...entry,
              speaker: speakerInfo,
            };
          }
          return entry;
        })
      );

      // Update conversation history (for conversation mode display)
      conversationHistoryRef.current = conversationHistoryRef.current.map((msg) => {
        if (msg.role === "user" && msg.timestamp === timestamp) {
          return {
            ...msg,
            speaker: speakerInfo,
          };
        }
        return msg;
      });

      // Update state as well
      setState((prev) => ({
        ...prev,
        conversationHistory: conversationHistoryRef.current,
      }));

      // If this speaker has a session mapping, use it; otherwise add mapping
      // Only update if we have both speakerId and speakerLabel (required for mapping)
      const { speakerId, speakerLabel, speakerProfileId } = speakerInfo;
      if (speakerId && speakerLabel) {
        setSessionSpeakerMap((prev) => ({
          ...prev,
          [speakerId]: {
            label: speakerLabel, // Now guaranteed to be string
            profileId: speakerProfileId,
            assignedAt: Date.now(),
          },
        }));
      }
    },
    []
  );

  const submit = useCallback(
    async (speechText?: string) => {
      console.log("[Cost Tracking] submit() called");
      const input = speechText || state.input;

      if (!input.trim()) {
        console.log("[Cost Tracking] Input is empty, returning");
        return;
      }
      openToolbar();

      if (speechText) {
        setState((prev) => ({
          ...prev,
          input: speechText,
        }));
      }

      // Generate unique request ID
      const requestId = generateRequestId();
      currentRequestIdRef.current = requestId;

      // Generate conversation ID upfront for new conversations
      // This ensures the ID is available when usage events are captured
      const conversationId = ensureConversationId(currentConversationIdRef);
      syncMeetingKey();
      console.log("[Cost Tracking] Set conversation ID ref to:", conversationId);
      // Functional and keyed on the live value, NOT `if (!state.currentConversationId)`:
      // after the substitution the id comes from the ref while that guard reads a
      // possibly-stale snapshot, and the two no longer share a source. Reachable:
      // clearMeetingTranscript does not clear state.input, so submit's memo does not
      // re-form, the snapshot still holds the pre-reset id, the guard is falsy, the
      // mirror never fires, and state.currentConversationId stays null — which sends
      // every enqueue to useMeetingLog's getActiveConversationId() recovery path.
      setState((prev) =>
        prev.currentConversationId === conversationId
          ? prev
          : { ...prev, currentConversationId: conversationId }
      );

      // Cancel any existing request
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }

      abortControllerRef.current = new AbortController();
      const signal = abortControllerRef.current.signal;

      try {
        // Prepare message history for the AI (use ref to avoid stale closure)
        const messageHistory = conversationHistoryRef.current.map((msg) => ({
          role: msg.role,
          content: msg.content,
        }));

        // Handle image attachments
        const imagesBase64: string[] = [];
        if (state.attachedFiles.length > 0) {
          state.attachedFiles.forEach((file) => {
            if (file.type.startsWith("image/")) {
              imagesBase64.push(file.base64);
            }
          });
        }

        let fullResponse = "";

        const useMeetwingsAPI = await shouldUseMeetwingsAPI();
        // Check if AI provider is configured
        if (!selectedAIProvider.provider && !useMeetwingsAPI) {
          setState((prev) => ({
            ...prev,
            error: "Please select an AI provider in settings",
          }));
          return;
        }

        const provider = allAiProviders.find(
          (p) => p.id === selectedAIProvider.provider
        );
        if (!provider && !useMeetwingsAPI) {
          setState((prev) => ({
            ...prev,
            error: "Invalid provider selected",
          }));
          return;
        }

        // Clear previous response and set loading state
        setState((prev) => ({
          ...prev,
          isLoading: true,
          error: null,
          response: "",
        }));
        setRespondedModel(null);

        try {
          // Use the fetchAIResponse function with signal
          console.log("[Cost Tracking] About to call fetchAIResponse");
          for await (const chunk of fetchAIResponse({
            provider: useMeetwingsAPI ? undefined : provider,
            selectedProvider: selectedAIProvider,
            systemPrompt: systemPrompt || undefined,
            history: messageHistory,
            userMessage: input,
            imagesBase64,
            signal,
            onModel: (model) => {
              if (currentRequestIdRef.current === requestId) {
                setRespondedModel({
                  requested: selectedAIProvider.variables?.model ?? "",
                  model,
                });
              }
            },
          })) {
            // Only update if this is still the current request
            if (currentRequestIdRef.current !== requestId) {
              return; // Request was superseded, stop processing
            }

            // Check if request was aborted
            if (signal.aborted) {
              return; // Request was cancelled, stop processing
            }

            fullResponse += chunk;
            setState((prev) => ({
              ...prev,
              response: prev.response + chunk,
            }));
          }
        } catch (e: any) {
          // Only show error if this is still the current request and not aborted
          if (currentRequestIdRef.current === requestId && !signal.aborted) {
            setState((prev) => ({
              ...prev,
              isLoading: false,
              error: e.message || "An error occurred",
            }));
            openToolbar();
          }
          return;
        }

        // Only proceed if this is still the current request
        if (currentRequestIdRef.current !== requestId || signal.aborted) {
          return;
        }

        setState((prev) => ({ ...prev, isLoading: false }));

        // Focus input after AI response is complete
        setTimeout(() => {
          inputRef.current?.focus();
        }, 100);

        // Save the conversation after successful completion
        if (fullResponse) {
          await saveCurrentConversation(
            input,
            fullResponse,
            state.attachedFiles,
            conversationId
          );
          // Clear input and attached files after saving
          setState((prev) => ({
            ...prev,
            input: "",
            attachedFiles: [],
          }));
        }
      } catch (error) {
        // Only show error if not aborted
        if (!signal?.aborted && currentRequestIdRef.current === requestId) {
          setState((prev) => ({
            ...prev,
            error: error instanceof Error ? error.message : "An error occurred",
            isLoading: false,
          }));
          openToolbar();
        }
      }
    },
    [
      state.input,
      state.attachedFiles,
      selectedAIProvider,
      allAiProviders,
      systemPrompt,
      syncMeetingKey,
      // Note: conversationHistory removed - using conversationHistoryRef to avoid stale closure
    ]
  );

  // Submit a quick action with meeting transcript context
  const submitWithMeetingContext = useCallback(
    async (action: string) => {
      openToolbar();
      // This conversation's lines only, the same slice
      // summarizeCurrentConversation uses. The buffer is session-wide, so the
      // whole array would carry every earlier meeting into this prompt.
      const transcript = meetingTranscript.slice(conversationTranscriptStartRef.current);
      if (transcript.length === 0) {
        // No meeting context, just submit the action as a regular message
        setState((prev) => ({ ...prev, input: action }));
        await submit(action);
        return;
      }

      // Build the meeting context prompt with speaker attribution
      const meetingContext = transcript
        .map((entry) => {
          const speakerLabel = speakerLabelFor(entry);
          // No speaker info - return text as-is (backwards compatible)
          return speakerLabel ? `${speakerLabel}: ${entry.original}` : entry.original;
        })
        .join("\n\n");

      // Find the most recent thing said by someone OTHER than the user, so the
      // model answers the LATEST question instead of an earlier one. Fall back
      // to the last line if we can't tell who spoke.
      const lastParticipant =
        [...transcript].reverse().find((e) => speakerLabelFor(e) !== "You") ??
        transcript[transcript.length - 1];
      const latestLine = lastParticipant
        ? `${speakerLabelFor(lastParticipant) ?? "Them"}: ${lastParticipant.original}`
        : "";

      const contextualPrompt = `## Meeting Transcript:\n${meetingContext}\n\n## MOST RECENT thing said to you (answer THIS):\n${latestLine}\n\n## Your Request: ${action}`;

      // Generate unique request ID
      const requestId = generateRequestId();
      currentRequestIdRef.current = requestId;

      // Generate conversation ID upfront (use "chat" type for meeting assist conversations)
      const conversationId = ensureConversationId(currentConversationIdRef);
      syncMeetingKey();
      // See the note at the sibling site in `submit`: functional, keyed on the live
      // value, because the guard would otherwise read a stale snapshot.
      setState((prev) =>
        prev.currentConversationId === conversationId
          ? prev
          : { ...prev, currentConversationId: conversationId }
      );

      // Cancel any existing request
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }

      abortControllerRef.current = new AbortController();
      const signal = abortControllerRef.current.signal;

      try {
        const useMeetwingsAPI = await shouldUseMeetwingsAPI();
        if (!selectedAIProvider.provider && !useMeetwingsAPI) {
          setState((prev) => ({
            ...prev,
            error: "Please select an AI provider in settings",
          }));
          return;
        }

        const provider = allAiProviders.find(
          (p) => p.id === selectedAIProvider.provider
        );
        if (!provider && !useMeetwingsAPI) {
          setState((prev) => ({
            ...prev,
            error: "Invalid provider selected",
          }));
          return;
        }

        // Set loading state and show the action
        setState((prev) => ({
          ...prev,
          input: action,
          isLoading: true,
          error: null,
          response: "",
        }));
        setRespondedModel(null);

        let fullResponse = "";

        // Prepare message history (use ref to avoid stale closure)
        const messageHistory = conversationHistoryRef.current.map((msg) => ({
          role: msg.role,
          content: msg.content,
        }));

        // Use Meeting Assist system prompt for better context, and fold in the
        // user's own system prompt (their background/context) so answers are
        // personalized. The default generic prompt adds nothing, so skip it.
        const userContext =
          systemPrompt && systemPrompt !== DEFAULT_SYSTEM_PROMPT
            ? `\n\nAbout the user (use this to make answers specific and in their voice):\n${systemPrompt}`
            : "";
        for await (const chunk of fetchAIResponse({
          provider: useMeetwingsAPI ? undefined : provider,
          selectedProvider: selectedAIProvider,
          systemPrompt: MEETING_ASSIST_SYSTEM_PROMPT + userContext,
          history: messageHistory,
          userMessage: contextualPrompt,
          signal,
          onModel: (model) => {
            if (currentRequestIdRef.current === requestId) {
              setRespondedModel({
                requested: selectedAIProvider.variables?.model ?? "",
                model,
              });
            }
          },
        })) {
          if (currentRequestIdRef.current !== requestId || signal.aborted) {
            return;
          }

          fullResponse += chunk;
          setState((prev) => ({
            ...prev,
            response: prev.response + chunk,
          }));
        }

        if (currentRequestIdRef.current !== requestId || signal.aborted) {
          return;
        }

        setState((prev) => ({ ...prev, isLoading: false }));

        // Focus input after response
        setTimeout(() => {
          inputRef.current?.focus();
        }, 100);

        // Save the conversation (save the action, not the full contextual prompt)
        if (fullResponse) {
          const timestamp = Date.now();
          const userMsg: ChatMessage = {
            id: generateMessageId("user", timestamp),
            role: "user",
            content: action,
            timestamp,
          };
          const assistantMsg: ChatMessage = {
            id: generateMessageId("assistant", timestamp + MESSAGE_ID_OFFSET),
            role: "assistant",
            content: fullResponse,
            timestamp: timestamp + MESSAGE_ID_OFFSET,
          };
          const currentHistory = conversationHistoryRef.current;
          const gen = conversationGenRef.current;
          const newMessages = [...currentHistory, userMsg, assistantMsg];
          // Captured alongside newMessages, before the write below, so the
          // watermark matches what was actually persisted even if more
          // transcript segments stream in while the write is in flight.
          const transcriptLengthAtSnapshot = meetingTranscriptLengthRef.current;

          // Same existing-row read autoSaveMeetingTranscript uses
          // (useCompletion.ts:253-267): a quick action names a conversation
          // that has no name, it never renames one. currentHistory is not the
          // right signal — it tracks in-memory messages, not whether a row
          // exists.
          let existingConversation: ChatConversation | null = null;
          try {
            existingConversation = await getConversationById(conversationId);
          } catch (error) {
            console.error(
              "[Meeting Assist] Failed to load existing conversation:",
              error
            );
          }

          const conversation: ChatConversation = {
            id: conversationId,
            title:
              existingConversation?.title || generateConversationTitle(action),
            messages: newMessages,
            createdAt: existingConversation?.createdAt || timestamp,
            updatedAt: timestamp,
          };

          const outcome = await saveExchange(conversation, [userMsg, assistantMsg], gen);
          // Left mid-save (see saveCurrentConversation): newMessages is not
          // the live conversation's list, so none of the writes below apply.
          if (outcome !== "saved" || conversationGenRef.current !== gen) {
            const live = conversationHistoryRef.current;
            setState((prev) => ({ ...prev, conversationHistory: live, input: "" }));
            return;
          }
          // Update ref immediately
          conversationHistoryRef.current = newMessages;
          setState((prev) => ({
            ...prev,
            currentConversationId: conversationId,
            conversationHistory: newMessages,
            input: "",
          }));
          // Quick-action saves already persisted any accumulated meeting
          // transcript, so advance the autosave watermark.
          lastAutoSavedTranscriptCountRef.current = transcriptLengthAtSnapshot;
          // This was a full rewrite of every message, so all of them are now
          // persisted — the next periodic autosave can append from here.
          persistedMessageIdsRef.current = new Set(
            newMessages.map((message) => message.id)
          );
          // Same rule as the title above: name a conversation that has none,
          // never rename one.
          if (!existingConversation?.title) {
            requestAITitle(conversationId, newMessages);
          }
        }
      } catch (error) {
        if (!signal?.aborted && currentRequestIdRef.current === requestId) {
          setState((prev) => ({
            ...prev,
            error: error instanceof Error ? error.message : "An error occurred",
            isLoading: false,
          }));
          openToolbar();
        }
      }
    },
    [
      meetingTranscript,
      // state.currentConversationId removed - ensureConversationId reads the ref directly,
      // and the setState mirror below is functional, so this callback no longer closes
      // over the state value.
      // Note: conversationHistory removed - using conversationHistoryRef to avoid stale closure
      selectedAIProvider,
      allAiProviders,
      systemPrompt,
      submit,
      saveExchange,
      requestAITitle,
      syncMeetingKey,
    ]
  );

  const cancel = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    currentRequestIdRef.current = null;
    setState((prev) => ({ ...prev, isLoading: false }));
  }, []);

  const reset = useCallback(() => {
    // Don't reset if keep engaged mode is active
    if (keepEngaged) {
      return;
    }
    cancel();
    setState((prev) => ({
      ...prev,
      input: "",
      response: "",
      error: null,
      attachedFiles: [],
    }));
  }, [cancel, keepEngaged]);

  // Helper function to convert file to base64
  const fileToBase64 = useCallback(async (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = () => {
        const base64 = (reader.result as string)?.split(",")[1] || "";
        resolve(base64);
      };
      reader.onerror = reject;
    });
  }, []);

  // Note: saveConversation, getConversationById, and generateConversationTitle
  // are now imported from lib/database/chat-history.action.ts

  // Helper function to summarize the current conversation before switching
  const summarizeCurrentConversation = useCallback(() => {
    // MUST be the very first thing this function does, before any await.
    // loadConversation/startNewConversation call this function fire-and-
    // forget and then IMMEDIATELY run their own remaining synchronous
    // statements - including the line that advances
    // conversationTranscriptStartRef to the NEW conversation. Calling an
    // async function runs its body synchronously up to its first await;
    // anything after that await runs as a later microtask, AFTER the
    // caller's synchronous code has already finished. Reading the ref here,
    // before any await, guarantees this read happens before the caller's
    // own advance - moving this below an await makes the slice empty on
    // EVERY switch, deterministically, not as a rare race.
    if (!state.currentConversationId) {
      return;
    }
    const slice = meetingTranscript.slice(conversationTranscriptStartRef.current);

    void (async () => {
      const useMeetwingsAPI = await shouldUseMeetwingsAPI();
      const provider = allAiProviders.find(p => p.id === selectedAIProvider.provider);

      ensureMeetingSummary(
        state.currentConversationId,
        slice,
        useMeetwingsAPI ? undefined : provider ? {
          provider,
          selectedProvider: selectedAIProvider,
        } : undefined
      ).then(result => {
        if (result) {
          console.log("[Context Memory] Conversation summarized successfully");
        }
      }).catch(error => {
        console.error("[Context Memory] Failed to summarize conversation:", error);
      });
    })();
  }, [
    state.currentConversationId,
    meetingTranscript,
    allAiProviders,
    selectedAIProvider
  ]);

  const loadConversation = useCallback(async (conversation: ChatConversation) => {
    // Flush any unsaved meeting transcript segments belonging to the
    // conversation we're currently on before overwriting the refs to point at
    // a different one — otherwise those segments are lost, and any further
    // live transcript growth gets appended onto the newly loaded (unrelated)
    // conversation instead.
    await flushUnsavedMeetingTranscript();

    // Summarize current conversation before switching
    summarizeCurrentConversation();

    // The loaded conversation is now the in-progress one.
    setActiveConversationId(conversation.id);
    conversationTranscriptStartRef.current = meetingTranscript.length;
    setConversationTranscriptStart(meetingTranscript.length);
    const switching = currentConversationIdRef.current !== conversation.id;
    currentConversationIdRef.current = conversation.id;
    // A reload of the same id keeps a save in flight for it on the full path.
    if (switching) conversationGenRef.current += 1;
    if (!wasMeetingCaptureActiveRef.current) meetingOpenRef.current = false;
    syncMeetingKey();
    conversationHistoryRef.current = conversation.messages; // Update ref immediately
    // Reset autosave watermark relative to any existing meeting transcript so
    // newly added segments start a fresh count toward the next auto-save.
    lastAutoSavedTranscriptCountRef.current = meetingTranscript.length;
    // Everything in the loaded conversation is already in the DB.
    persistedMessageIdsRef.current = new Set(
      conversation.messages.map((message) => message.id)
    );
    // Before the new id commits: useGoogleMeetingCapture drops a snapshot read
    // still in flight for the outgoing conversation, which would otherwise be
    // written to this one. Not newConversationStarted: that clears Odoo targets.
    if (switching) window.dispatchEvent(new CustomEvent("conversationLoaded"));
    setState((prev) => ({
      ...prev,
      currentConversationId: conversation.id,
      conversationHistory: conversation.messages,
      input: "",
      response: "",
      error: null,
      isLoading: false,
    }));
  }, [
    summarizeCurrentConversation,
    meetingTranscript.length,
    flushUnsavedMeetingTranscript,
    syncMeetingKey,
  ]);

  const startNewConversation = useCallback(async (
    opts?: { requireSaved?: boolean }
  ): Promise<SplitSnapshot> => {
    // Taken before the flush: a line that lands during a flush that works
    // must not count as unsaved and fail the split.
    const needed =
      opts?.requireSaved && hasUnsavedMeetingTranscript()
        ? meetingTranscriptLengthRef.current
        : null;
    // Flush any remaining unsaved meeting transcript before starting a new
    // conversation so the previous meeting is not lost. Must be awaited — see
    // clearMeetingTranscript for why (async watermark update vs sync reset below).
    await flushUnsavedMeetingTranscript();
    // The autosave catches its own write errors and resolves, so the watermark
    // is the only sign the flush failed. Thrown before any reset: A stays current.
    if (needed !== null && lastAutoSavedTranscriptCountRef.current < needed) {
      throw new Error("Meeting transcript flush failed");
    }

    // Summarize current conversation before starting new
    summarizeCurrentConversation();

    // A as the flush left it, for a merge back. The generation moves to B's.
    conversationGenRef.current += 1;
    const snapshot: SplitSnapshot = {
      conversationId: currentConversationIdRef.current,
      messages: conversationHistoryRef.current,
      persistedIds: new Set(persistedMessageIdsRef.current),
      transcriptStart: conversationTranscriptStartRef.current,
      generation: conversationGenRef.current,
    };

    // No in-progress conversation until the first exchange is saved.
    clearActiveConversationId();
    setMeetingPanelHidden(false);
    conversationTranscriptStartRef.current = meetingTranscript.length;
    setConversationTranscriptStart(meetingTranscript.length);
    currentConversationIdRef.current = null;
    if (!wasMeetingCaptureActiveRef.current) meetingOpenRef.current = false;
    syncMeetingKey();
    conversationHistoryRef.current = []; // Update ref immediately
    lastAutoSavedTranscriptCountRef.current = 0;
    persistedMessageIdsRef.current = new Set();
    setState((prev) => ({
      ...prev,
      currentConversationId: null,
      conversationHistory: [],
      input: "",
      response: "",
      error: null,
      isLoading: false,
      attachedFiles: [],
    }));

    // Every path that starts a new chat (the "newConversation" request event
    // below, a deleted-conversation fallback, and the keepEngaged close
    // button in Input.tsx) funnels through this one function, so this is the
    // single place to announce that a chat actually started - as opposed to
    // "newConversation", which only requests one. Odoo's contact target is
    // scoped to a conversation and must not survive into the next one; see
    // useOdooTarget's listener for "newConversationStarted".
    window.dispatchEvent(new CustomEvent("newConversationStarted"));
    return snapshot;
  }, [
    summarizeCurrentConversation,
    meetingTranscript.length,
    flushUnsavedMeetingTranscript,
    hasUnsavedMeetingTranscript,
    syncMeetingKey,
  ]);

  // The last meeting line's time, while it is still within the new-conversation gap.
  const getMeetingGap = useCallback((): { endedAt: number } | null => {
    const endedAt = meetingGapEndedAt(conversationHistoryRef.current, Date.now());
    return endedAt === null ? null : { endedAt };
  }, []);

  // "Same meeting": files B, the conversation a split just started, back into
  // A (spec 5.4). One job on the write queue, so every write queued after it
  // runs against A. Calls the database directly: awaiting anything that
  // enqueues here would wait on itself. Never rejects; failures are toasts.
  const mergeIntoConversation = useCallback(
    (undo: MergeUndo): Promise<void> =>
      queueConversationWrite(async () => {
        let switched = false;
        try {
          const aId = undo.conversationId;
          if (
            conversationGenRef.current !== undo.generation ||
            getActiveAutoRecording()?.id !== undo.recordingId ||
            !aId
          ) {
            return;
          }
          // null for a failed read as well as a missing row.
          const a = await getConversationById(aId);
          if (!a) {
            toast.error(MERGE_FAILED_TOAST);
            return;
          }
          if (
            conversationGenRef.current !== undo.generation ||
            getActiveAutoRecording()?.id !== undo.recordingId
          ) {
            return;
          }

          // The switch, in one synchronous block. bId is null when B has no line yet.
          const bId = currentConversationIdRef.current;
          // Drops B's calendar snapshot read still in flight (see loadConversation).
          window.dispatchEvent(new CustomEvent("conversationLoaded"));
          switched = true;
          currentConversationIdRef.current = aId;
          // The union keeps every id, a.messages' own included (a pair a
          // detached A answer appended after the split). Its order fixes only
          // each id's position. Which copy a duplicate keeps is the map's call:
          // the in-memory one (undo's, then the live one), as translation has
          // no column.
          const inMemory = new Map<string, ChatMessage>();
          for (const m of [...conversationHistoryRef.current, ...undo.messages]) {
            inMemory.set(m.id, m);
          }
          const seen = new Set<string>();
          const history = [
            ...a.messages,
            ...undo.messages,
            ...conversationHistoryRef.current,
          ]
            .filter((m) => {
              if (seen.has(m.id)) return false;
              seen.add(m.id);
              return true;
            })
            .map((m) => inMemory.get(m.id) ?? m);
          conversationHistoryRef.current = history;
          persistedMessageIdsRef.current = new Set([
            ...a.messages.map((m) => m.id),
            ...undo.persistedIds,
            ...persistedMessageIdsRef.current,
          ]);
          conversationMetaCacheRef.current = {
            id: aId,
            title: a.title,
            createdAt: a.createdAt,
          };
          // The autosave watermark stays B's: the append below moves it, only
          // when it lands, so B's unsaved lines stay unsaved until then.
          conversationGenRef.current += 1;
          const gen = conversationGenRef.current;
          conversationTranscriptStartRef.current = undo.transcriptStart;
          setConversationTranscriptStart(undo.transcriptStart);
          setActiveConversationId(aId);
          syncMeetingKey();
          if (bId) mergedIntoRef.current.set(bId, aId);
          // Not the input: the user may be typing.
          setState((prev) => ({
            ...prev,
            currentConversationId: aId,
            conversationHistory: history,
          }));

          // Before any row moves, so a failure below still restores A's contact.
          if (undo.targets) {
            window.dispatchEvent(
              new CustomEvent("conversationTargetsRestored", { detail: undo.targets })
            );
          }

          let partial = false;
          const unsaved = conversationHistoryRef.current.filter(
            (m) => !persistedMessageIdsRef.current.has(m.id)
          );
          const transcriptLength = meetingTranscriptLengthRef.current;
          try {
            await appendMessagesToConversation(aId, a.title, Date.now(), unsaved);
            // A clear or new chat meanwhile reset these refs for another conversation.
            if (conversationGenRef.current === gen) {
              for (const m of unsaved) persistedMessageIdsRef.current.add(m.id);
              lastAutoSavedTranscriptCountRef.current = transcriptLength;
            }
          } catch (e) {
            // Still unsaved and in memory: the next autosave appends them to A.
            console.error("Same-meeting merge: saving B's lines failed:", e);
            partial = true;
          }

          if (bId) {
            // Independent of the append above: these are B's saved rows.
            try {
              await moveConversationRows(bId, aId);
            } catch (e) {
              console.error("Same-meeting merge: moving B's rows failed:", e);
              partial = true;
            }
          }

          // messages and api_usage cascade on delete, so B goes only once
          // nothing is left under it. A late api_usage write can land there
          // outside the queue.
          // Between the count and the delete it can still land: at most one cost row lost.
          if (bId && !partial) {
            try {
              const left = await countConversationRows(bId);
              if (left === 0) await deleteConversation(bId);
              else partial = true;
            } catch (e) {
              console.error("Same-meeting merge: deleting B failed:", e);
              partial = true;
            }
          }

          if (partial) toast.error(MERGE_PARTIAL_TOAST);
        } catch (e) {
          console.error("Same-meeting merge failed:", e);
          toast.error(switched ? MERGE_PARTIAL_TOAST : MERGE_FAILED_TOAST);
        }
      }),
    [queueConversationWrite, syncMeetingKey]
  );

  // A meeting capture that opens long after this conversation's last meeting
  // line is a new meeting. Left alone it appends to the old conversation, which
  // then spans both meetings under the first one's title, summary and download.
  // Gap-based rather than tied to meeting-detected: detection flaps mid-call.
  // The gap is short (NEW_CONVERSATION_GAP_MS), so a mic paused or dropped
  // mid-call for longer than it does split the call.
  //
  // At the capture edge, not inside the add*Transcript functions: the autosave
  // reads the refs when it RUNS, so startNewConversation must flush the old
  // conversation before its refs reset, which needs an await. The first new
  // line arrives an STT round trip after the mic opens.
  useEffect(() => {
    const wasActive = wasMeetingCaptureActiveRef.current;
    wasMeetingCaptureActiveRef.current = meetingCaptureActive;
    if (wasActive !== meetingCaptureActive) {
      setManualStartedAt(meetingCaptureActive ? Date.now() : null);
    }
    if (wasActive || !meetingCaptureActive) return;
    (async () => {
      const history = conversationHistoryRef.current;
      if (history.length > 0) {
        // Meeting lines are the messages with an audioSource. Role can't tell them
        // apart: a question typed to the AI after the meeting is role "user" too,
        // and would hold the next meeting in this conversation. A chat with no
        // meeting in it falls back to its last message.
        // Max, not the last element: the history is sorted newest-first in place.
        const lastLineAt =
          lastMeetingLineAt(history) ?? Math.max(...history.map((m) => m.timestamp));
        if (Date.now() - lastLineAt > NEW_CONVERSATION_GAP_MS) {
          // Awaited: its newConversationStarted clears the Odoo targets, and
          // auto-select must land after that, not be wiped by it.
          await startNewConversation();
          // Capture stopped during the flush (the effect re-ran and mirrored
          // it): nobody is recording this conversation, so announce nothing.
          if (!wasMeetingCaptureActiveRef.current) return;
        }
      }
      meetingOpenRef.current = true;
      syncMeetingKey();
      // Only a conversation with no meeting in it yet. A capture restart
      // inside the gap keeps its targets.
      // NOT meetingTranscript: that buffer is session-wide and never cleared
      // per conversation, so it would block every rollover. Every transcript
      // line reaches conversationHistoryRef with its audioSource on arrival.
      if (!conversationHistoryRef.current.some((m) => m.audioSource != null)) {
        window.dispatchEvent(new CustomEvent("meetingCaptureStarted"));
      }
      // The flush inside startNewConversation can reject. Logged rather than
      // left unhandled; the capture itself carries on either way.
    })().catch((err) => {
      console.error("Meeting capture rollover failed:", err);
      // A rejected startNewConversation must not leave a live capture unkeyed.
      if (wasMeetingCaptureActiveRef.current) {
        meetingOpenRef.current = true;
        syncMeetingKey();
      }
    });
  }, [meetingCaptureActive, startNewConversation, syncMeetingKey]);

  // Recording stop = the meeting is over. A layout effect that compares before
  // it assigns, seeded from the first render (no edge on mount): a stop and a
  // start inside one commit leave prev === current and so are no edge. Placed
  // after the capture-edge effect so the transcript length mirror (a layout
  // effect) has already run in this commit when the flush reads it.
  const prevRecordingRef = useRef(meetingCaptureActive);
  useLayoutEffect(() => {
    const prev = prevRecordingRef.current;
    prevRecordingRef.current = meetingCaptureActive;
    if (prev === meetingCaptureActive) return;
    setMeetingTranscriptHidden(!meetingCaptureActive);
    if (prev) {
      void flushUnsavedMeetingTranscript().catch((e) =>
        console.error("Recording-stop flush failed:", e)
      );
    }
  }, [meetingCaptureActive, flushUnsavedMeetingTranscript]);

  // The mic has stayed closed past the gap after a meeting: it is over, by the
  // rollover's own test (the next capture would start a new conversation).
  // Announced now, so its Odoo contact leaves the overlay (useOdooTarget)
  // rather than waiting there for the next call. The Odoo row was cut at the
  // stop (useMeetingLog); the conversation and any answer stay for a recap.
  useEffect(() => {
    if (meetingCaptureActive) {
      hadCaptureRef.current = true;
      return;
    }
    if (!hadCaptureRef.current) return; // launch: no meeting has run
    let timer: ReturnType<typeof setTimeout>;
    let cancelled = false;
    // The meeting can add no more lines, so the key goes once they are all
    // saved: until then a send from the Meetings page would miss the tail.
    const release = async () => {
      const lenBefore = meetingTranscriptLengthRef.current;
      await flushUnsavedMeetingTranscript().catch((e) =>
        console.error("Over-point flush failed:", e)
      );
      if (cancelled) return;
      if (hasUnsavedMeetingTranscript()) {
        // A line landed during the flush (noteMeetingLine skipped it, the
        // meeting being still open): check again from it. A failed save with
        // no new line just keeps the key. Never re-armed for that: each check
        // dispatches meetingOver, which clears the overlay's Odoo targets.
        if (meetingTranscriptLengthRef.current !== lenBefore) {
          setOverCheckEpoch((n) => n + 1);
        }
        return;
      }
      meetingOpenRef.current = false;
      syncMeetingKey();
    };
    const check = () => {
      const lastLineAt = conversationHistoryRef.current.reduce(
        (max, m) => (m.audioSource != null && m.timestamp > max ? m.timestamp : max),
        0
      );
      if (lastLineAt === 0) {
        void release(); // nothing said, no meeting to end
        return;
      }
      // A line that landed after the stop moves the end.
      const wait = lastLineAt + NEW_CONVERSATION_GAP_MS - Date.now();
      if (wait >= 0) timer = setTimeout(check, wait + 1);
      else {
        window.dispatchEvent(new CustomEvent("meetingOver"));
        void release();
      }
    };
    timer = setTimeout(check, NEW_CONVERSATION_GAP_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    meetingCaptureActive,
    overCheckEpoch,
    flushUnsavedMeetingTranscript,
    hasUnsavedMeetingTranscript,
    syncMeetingKey,
  ]);

  const saveCurrentConversation = useCallback(
    async (
      userMessage: string,
      assistantResponse: string,
      _attachedFiles: AttachedFile[],
      conversationId: string
    ) => {
      // Validate inputs
      if (!userMessage || !assistantResponse) {
        console.error("Cannot save conversation: missing message content");
        return;
      }

      const timestamp = Date.now();

      const userMsg: ChatMessage = {
        id: generateMessageId("user", timestamp),
        role: "user",
        content: userMessage,
        timestamp,
      };

      const assistantMsg: ChatMessage = {
        id: generateMessageId("assistant", timestamp + MESSAGE_ID_OFFSET),
        role: "assistant",
        content: assistantResponse,
        timestamp: timestamp + MESSAGE_ID_OFFSET,
      };

      // Use ref to avoid stale closure
      const currentHistory = conversationHistoryRef.current;
      const gen = conversationGenRef.current;
      const newMessages = [...currentHistory, userMsg, assistantMsg];
      // Captured alongside newMessages, before the awaits below, so the
      // watermark matches what was actually persisted even if more
      // transcript segments stream in while this save is in flight.
      const transcriptLengthAtSnapshot = meetingTranscriptLengthRef.current;

      // Get existing conversation if updating. Reads the turn's own id, not
      // state: state.currentConversationId is stale-null in exactly the
      // scenario this parameter exists to fix, and a null lookup here silently
      // renames the conversation to its first message and re-fires the titler.
      let existingConversation = null;
      if (conversationId) {
        try {
          existingConversation = await getConversationById(conversationId);
        } catch (error) {
          console.error("Failed to get existing conversation:", error);
        }
      }

      const title =
        currentHistory.length === 0
          ? generateConversationTitle(userMessage)
          : existingConversation?.title ||
            generateConversationTitle(userMessage);

      const conversation: ChatConversation = {
        id: conversationId,
        title,
        messages: newMessages,
        createdAt: existingConversation?.createdAt || timestamp,
        updatedAt: timestamp,
      };

      try {
        const outcome = await saveExchange(conversation, [userMsg, assistantMsg], gen);
        // Left mid-save, or the save went elsewhere: newMessages is not the
        // live conversation's list. A split with nothing unsaved does not wait
        // for the queue, so even a full save can find the generation moved.
        if (outcome !== "saved" || conversationGenRef.current !== gen) {
          const live = conversationHistoryRef.current;
          setState((prev) => ({ ...prev, conversationHistory: live }));
          return;
        }

        // Update ref immediately
        conversationHistoryRef.current = newMessages;
        // Mark this as the in-progress conversation so the knowledge backfill
        // doesn't summarize (and freeze) it while it can still grow.
        setActiveConversationId(conversationId);
        setState((prev) => ({
          ...prev,
          currentConversationId: conversationId,
          conversationHistory: newMessages,
        }));
        // Normal AI saves already persisted any accumulated meeting transcript,
        // so advance the autosave watermark to avoid a redundant flush.
        lastAutoSavedTranscriptCountRef.current = transcriptLengthAtSnapshot;
        // This was a full rewrite of every message, so all of them are now
        // persisted — the next periodic autosave can append from here.
        persistedMessageIdsRef.current = new Set(
          newMessages.map((message) => message.id)
        );
        // The conversation had no name before this save, so the title stored
        // above is the raw first message — hand it to the AI titler.
        if (!existingConversation?.title) {
          requestAITitle(conversationId, newMessages);
        }
      } catch (error) {
        console.error("Failed to save conversation:", error);
        // Show error to user
        setState((prev) => ({
          ...prev,
          error: "Failed to save conversation. Please try again.",
        }));
      }
    },
    [saveExchange, requestAITitle] // Note: conversationHistory removed - using conversationHistoryRef
  );

  // On startup there is no in-progress conversation (state resets to null), so
  // any persisted active-conversation id is stale — e.g. the app was quit
  // mid-conversation without going through startNewConversation. Clear it so the
  // knowledge backfill doesn't skip that conversation forever.
  useEffect(() => {
    clearActiveConversationId();
    setMeetingConversationId(null);
  }, []);

  // Listen for conversation events from the main ChatHistory component
  useEffect(() => {
    const handleConversationSelected = async (event: any) => {
      console.log(event, "event");
      // Only the conversation ID is passed through the event
      const { id } = event.detail;
      console.log(id, "id");
      if (!id || typeof id !== "string") {
        console.error("No conversation ID provided");
        setState((prev) => ({
          ...prev,
          error: "Invalid conversation selected",
        }));
        return;
      }
      console.log(id, "id");
      try {
        // Fetch the full conversation from SQLite
        const conversation = await getConversationById(id);

        if (conversation) {
          loadConversation(conversation);
        } else {
          console.error(`Conversation ${id} not found in database`);
          setState((prev) => ({
            ...prev,
            error: "Conversation not found. It may have been deleted.",
          }));
        }
      } catch (error) {
        console.error("Failed to load conversation:", error);
        setState((prev) => ({
          ...prev,
          error: "Failed to load conversation. Please try again.",
        }));
      }
    };

    const handleNewConversation = () => {
      startNewConversation();
    };

    const handleConversationDeleted = (event: any) => {
      const deletedId = event.detail;
      // If the currently active conversation was deleted, start a new one.
      // Clear the conversation refs first so startNewConversation's unsaved-
      // transcript flush doesn't resurrect the just-deleted conversation —
      // saveConversation upserts, and getConversationById now returns null for
      // the deleted id, so an unguarded flush would recreate it.
      if (state.currentConversationId === deletedId) {
        currentConversationIdRef.current = null;
        conversationHistoryRef.current = [];
        startNewConversation();
      }
    };

    const handleStorageChange = async (e: StorageEvent) => {
      if (e.key === "meetwings-conversation-selected" && e.newValue) {
        try {
          const data = JSON.parse(e.newValue);
          const { id } = data;
          if (id && typeof id === "string") {
            const conversation = await getConversationById(id);
            if (conversation) {
              loadConversation(conversation);
            }
          }
        } catch (error) {
          console.error("Failed to parse conversation selection:", error);
        }
      }
    };

    window.addEventListener("conversationSelected", handleConversationSelected);
    window.addEventListener("newConversation", handleNewConversation);
    window.addEventListener("conversationDeleted", handleConversationDeleted);
    window.addEventListener("storage", handleStorageChange);

    return () => {
      window.removeEventListener(
        "conversationSelected",
        handleConversationSelected
      );
      window.removeEventListener("newConversation", handleNewConversation);
      window.removeEventListener(
        "conversationDeleted",
        handleConversationDeleted
      );
      window.removeEventListener("storage", handleStorageChange);
    };
  }, [loadConversation, startNewConversation, state.currentConversationId]);

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    const MAX_FILES = 6;

    files.forEach((file) => {
      if (
        file.type.startsWith("image/") &&
        state.attachedFiles.length < MAX_FILES
      ) {
        addFile(file);
      }
    });

    // Reset input so same file can be selected again
    e.target.value = "";
  };

  const handleScreenshotSubmit = useCallback(
    async (base64: string, prompt?: string) => {
      if (state.attachedFiles.length >= MAX_FILES) {
        setState((prev) => ({
          ...prev,
          error: `You can only upload ${MAX_FILES} files`,
        }));
        return;
      }

      try {
        if (prompt) {
          // Auto mode: Submit directly to AI with screenshot
          const attachedFile: AttachedFile = {
            id: Date.now().toString(),
            name: `screenshot_${Date.now()}.png`,
            type: "image/png",
            base64: base64,
            size: base64.length,
          };

          // Generate unique request ID
          const requestId = generateRequestId();
          currentRequestIdRef.current = requestId;

          // A screenshot submit is a real turn - join the current conversation
          // if one exists, rather than letting saveCurrentConversation mint its
          // own id from stale state.
          const conversationId = ensureConversationId(currentConversationIdRef);
          syncMeetingKey();
          // Mirror into state as well, functional and keyed on the live value
          // for the reason spelled out at submit()'s copy of this block. Only
          // the ref was being set here, so a conversation a screenshot STARTED
          // stayed invisible to everything reading state.currentConversationId
          // until a text turn happened afterwards: summarizeCurrentConversation
          // bailed at its null guard, the conversation-deleted handler below
          // could not tell the deleted conversation was the open one, and
          // useMeetingLog fell back to its getActiveConversationId() recovery
          // path for every enqueue.
          setState((prev) =>
            prev.currentConversationId === conversationId
              ? prev
              : { ...prev, currentConversationId: conversationId }
          );

          // Cancel any existing request
          if (abortControllerRef.current) {
            abortControllerRef.current.abort();
          }

          abortControllerRef.current = new AbortController();
          const signal = abortControllerRef.current.signal;

          try {
            // Prepare message history for the AI (use ref to avoid stale closure)
            const messageHistory = conversationHistoryRef.current.map((msg) => ({
              role: msg.role,
              content: msg.content,
            }));

            let fullResponse = "";

            const useMeetwingsAPI = await shouldUseMeetwingsAPI();
            // Check if AI provider is configured
            if (!selectedAIProvider.provider && !useMeetwingsAPI) {
              setState((prev) => ({
                ...prev,
                error: "Please select an AI provider in settings",
              }));
              return;
            }

            const provider = allAiProviders.find(
              (p) => p.id === selectedAIProvider.provider
            );
            if (!provider && !useMeetwingsAPI) {
              setState((prev) => ({
                ...prev,
                error: "Invalid provider selected",
              }));
              return;
            }

            // Clear previous response and set loading state
            setState((prev) => ({
              ...prev,
              input: prompt,
              isLoading: true,
              error: null,
              response: "",
            }));
            setRespondedModel(null);

            // Use the fetchAIResponse function with image and signal
            for await (const chunk of fetchAIResponse({
              provider: useMeetwingsAPI ? undefined : provider,
              selectedProvider: selectedAIProvider,
              systemPrompt: systemPrompt || undefined,
              history: messageHistory,
              userMessage: prompt,
              imagesBase64: [base64],
              signal,
              onModel: (model) => {
                if (currentRequestIdRef.current === requestId) {
                  setRespondedModel({
                    requested: selectedAIProvider.variables?.model ?? "",
                    model,
                  });
                }
              },
            })) {
              // Only update if this is still the current request
              if (currentRequestIdRef.current !== requestId || signal.aborted) {
                return; // Request was superseded or cancelled
              }

              fullResponse += chunk;
              setState((prev) => ({
                ...prev,
                response: prev.response + chunk,
              }));
            }

            // Only proceed if this is still the current request
            if (currentRequestIdRef.current !== requestId || signal.aborted) {
              return;
            }

            setState((prev) => ({ ...prev, isLoading: false }));

            // Focus input after screenshot AI response is complete
            setTimeout(() => {
              inputRef.current?.focus();
            }, 100);

            // Save the conversation after successful completion
            if (fullResponse) {
              await saveCurrentConversation(prompt, fullResponse, [
                attachedFile,
              ], conversationId);
              // Clear input after saving
              setState((prev) => ({
                ...prev,
                input: "",
              }));
            }
          } catch (e: any) {
            // Only show error if this is still the current request and not aborted
            if (currentRequestIdRef.current === requestId && !signal.aborted) {
              setState((prev) => ({
                ...prev,
                error: e.message || "An error occurred",
              }));
              openToolbar();
            }
          } finally {
            // Only update loading state if this is still the current request
            if (currentRequestIdRef.current === requestId && !signal.aborted) {
              setState((prev) => ({ ...prev, isLoading: false }));
            }
          }
        } else {
          // Manual mode: Add to attached files
          const attachedFile: AttachedFile = {
            id: Date.now().toString(),
            name: `screenshot_${Date.now()}.png`,
            type: "image/png",
            base64: base64,
            size: base64.length,
          };

          setState((prev) => ({
            ...prev,
            attachedFiles: [...prev.attachedFiles, attachedFile],
          }));
        }
      } catch (error) {
        console.error("Failed to process screenshot:", error);
        setState((prev) => ({
          ...prev,
          error:
            error instanceof Error
              ? error.message
              : "An error occurred processing screenshot",
          isLoading: false,
        }));
        openToolbar();
      }
    },
    [
      state.attachedFiles.length,
      // Note: conversationHistory removed - using conversationHistoryRef to avoid stale closure
      selectedAIProvider,
      allAiProviders,
      systemPrompt,
      saveCurrentConversation,
      inputRef,
      syncMeetingKey,
    ]
  );

  const onRemoveAllFiles = () => {
    clearFiles();
    setIsFilesPopoverOpen(false);
  };

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!state.isLoading && state.input.trim()) {
        submit();
      }
    }
  };

  const handlePaste = useCallback(
    async (e: React.ClipboardEvent) => {
      // Check if clipboard contains images
      const items = e.clipboardData?.items;
      if (!items) return;

      const hasImages = Array.from(items).some((item) =>
        item.type.startsWith("image/")
      );

      // If we have images, prevent default text pasting and process images
      if (hasImages) {
        e.preventDefault();

        const processedFiles: File[] = [];

        Array.from(items).forEach((item) => {
          if (
            item.type.startsWith("image/") &&
            state.attachedFiles.length + processedFiles.length < MAX_FILES
          ) {
            const file = item.getAsFile();
            if (file) {
              processedFiles.push(file);
            }
          }
        });

        // Process all files
        await Promise.all(processedFiles.map((file) => addFile(file)));
      }
    },
    [state.attachedFiles.length, addFile]
  );

  // This conversation's own lines: what the overlay shows. meetingTranscript
  // is every meeting since launch.
  const currentMeetingTranscript = useMemo(
    () => meetingTranscript.slice(conversationTranscriptStart),
    [meetingTranscript, conversationTranscriptStart]
  );

  // Check if meeting transcript should trigger popover
  const hasMeetingTranscript =
    meetingAssistMode &&
    currentMeetingTranscript.length > 0 &&
    !meetingTranscriptHidden;

  // Popover opens when there's content to show
  const isPopoverOpen =
    toolbarOpen &&
    (state.isLoading ||
      (!meetingPanelHidden &&
        (state.response !== "" ||
          state.error !== null ||
          keepEngaged ||
          hasMeetingTranscript)));

  useEffect(() => {
    if (state.isLoading) setMeetingPanelHidden(false);
  }, [state.isLoading]);

  useEffect(() => {
    // targetCount is read but not otherwise used below: the "Logging to"
    // section's height is CONTENT-driven, not flag-driven like every other
    // entry in this OR list - adding or removing a target inside an
    // already-open picker never toggles isContactPickerOpen, so without this
    // dependency the effect would never re-run and the window would never be
    // asked to re-apply around the new row. See the doc comment at
    // targetCount's declaration above.
    void targetCount;
    // calendarBlockPresent is read but not otherwise used below, for the same
    // reason as targetCount just above: `blockPresent` can flip while the
    // picker is already open (a status-read failing or recovering, the
    // contact cache becoming ready) - a content-driven height change that
    // toggles no flag in the OR list below, so without this dependency the
    // effect would never re-run and the window would never be asked to
    // re-apply around the block. It is deliberately NOT added to the OR
    // itself: the block only ever renders inside the already-open picker, and
    // ORing it in would grow the 54px bar for a picker that is not even open.
    void calendarBlockPresent;
    resizeWindow(
      toolbarOpen &&
        (isPopoverOpen ||
          messageHistoryOpen ||
          isFilesPopoverOpen ||
          isContactPickerOpen)
    );
  }, [
    toolbarOpen,
    isPopoverOpen,
    messageHistoryOpen,
    resizeWindow,
    isFilesPopoverOpen,
    isContactPickerOpen,
    targetCount,
    calendarBlockPresent,
  ]);

  // Follow a streaming answer only while the reader is at its bottom; scrolled
  // up to read, they keep their place. Judged against the height at the last
  // chunk (this one has already grown it), and instant: a smooth scroll still
  // in flight would read as "scrolled up". A new answer, or a scroll area that
  // just mounted, starts at the bottom.
  const answerFollowRef = useRef<{ el: Element | null; height: number }>({
    el: null,
    height: 0,
  });
  useEffect(() => {
    const el =
      scrollAreaRef.current?.querySelector("[data-radix-scroll-area-viewport]") ?? null;
    const last = answerFollowRef.current;
    answerFollowRef.current = {
      el: state.response ? el : null,
      height: el?.scrollHeight ?? 0,
    };
    if (keepEngaged || !state.response || !el || !getResponseSettings().autoScroll) {
      return;
    }
    if (last.el !== el || last.height - el.scrollTop - el.clientHeight <= 8) {
      el.scrollTop = el.scrollHeight;
    }
  }, [state.response, keepEngaged]);

  // Keyboard arrow key support for scrolling
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isPopoverOpen) return;

      const activeScrollRef = scrollAreaRef.current || scrollAreaRef.current;
      const scrollElement = activeScrollRef?.querySelector(
        "[data-radix-scroll-area-viewport]"
      ) as HTMLElement;

      if (!scrollElement) return;

      const scrollAmount = 100; // pixels to scroll

      if (e.key === "ArrowDown") {
        e.preventDefault();
        scrollElement.scrollBy({ top: scrollAmount, behavior: "smooth" });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        scrollElement.scrollBy({ top: -scrollAmount, behavior: "smooth" });
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isPopoverOpen, scrollAreaRef]);

  // Keyboard shortcut for toggling keep engaged mode (Cmd+K / Ctrl+K)
  useEffect(() => {
    const handleToggleShortcut = (e: KeyboardEvent) => {
      // Only trigger when popover is open
      if (!isPopoverOpen) return;

      // Check for Cmd+K (Mac) or Ctrl+K (Windows/Linux)
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setKeepEngaged((prev) => !prev);
        // Focus the input after toggle (with delay to ensure DOM is ready)
        setTimeout(() => {
          inputRef.current?.focus();
        }, 100);
      }
    };

    window.addEventListener("keydown", handleToggleShortcut);
    return () => window.removeEventListener("keydown", handleToggleShortcut);
  }, [isPopoverOpen]);

  const captureScreenshot = useCallback(async () => {
    if (!handleScreenshotSubmit) return;
    openToolbar();

    const config = screenshotConfigRef.current;
    screenshotInitiatedByThisContext.current = true;
    setIsScreenshotLoading(true);

    try {
      // Check screen recording permission on macOS
      const platform = navigator.platform.toLowerCase();
      if (platform.includes("mac") && !hasCheckedPermissionRef.current) {
        const {
          checkScreenRecordingPermission,
          requestScreenRecordingPermission,
        } = await import("tauri-plugin-macos-permissions-api");

        const hasPermission = await checkScreenRecordingPermission();

        if (!hasPermission) {
          // Request permission
          await requestScreenRecordingPermission();

          // Wait a moment and check again
          await new Promise((resolve) => setTimeout(resolve, 2000));

          const hasPermissionNow = await checkScreenRecordingPermission();

          if (!hasPermissionNow) {
            setState((prev) => ({
              ...prev,
              error:
                "Screen Recording permission required. Please enable it by going to System Settings > Privacy & Security > Screen & System Audio Recording. If you don't see Meetwings in the list, click the '+' button to add it. If it's already listed, make sure it's enabled. Then restart the app.",
            }));
            setIsScreenshotLoading(false);
            screenshotInitiatedByThisContext.current = false;
            return;
          }
        }
        hasCheckedPermissionRef.current = true;
      }

      if (config.enabled) {
        const base64 = await invoke("capture_to_base64");

        if (config.mode === "auto") {
          // Auto mode: Submit directly to AI with the configured prompt
          await handleScreenshotSubmit(base64 as string, config.autoPrompt);
        } else if (config.mode === "manual") {
          // Manual mode: Add to attached files without prompt
          await handleScreenshotSubmit(base64 as string);
        }
        screenshotInitiatedByThisContext.current = false;
      } else {
        // Selection Mode: Open overlay to select an area
        isProcessingScreenshotRef.current = false;
        await invoke("start_screen_capture");
      }
    } catch (error) {
      setState((prev) => ({
        ...prev,
        error: "Failed to capture screenshot. Please try again.",
      }));
      isProcessingScreenshotRef.current = false;
      screenshotInitiatedByThisContext.current = false;
    } finally {
      if (config.enabled) {
        setIsScreenshotLoading(false);
      }
    }
  }, [handleScreenshotSubmit]);

  useEffect(() => {
    let unlisten: any;

    const setupListener = async () => {
      unlisten = await listen("captured-selection", async (event: any) => {
        if (!screenshotInitiatedByThisContext.current) {
          return;
        }

        if (isProcessingScreenshotRef.current) {
          return;
        }

        isProcessingScreenshotRef.current = true;
        const base64 = event.payload;
        const config = screenshotConfigRef.current;

        try {
          if (config.mode === "auto") {
            // Auto mode: Submit directly to AI with the configured prompt
            await handleScreenshotSubmit(base64 as string, config.autoPrompt);
          } else if (config.mode === "manual") {
            // Manual mode: Add to attached files without prompt
            await handleScreenshotSubmit(base64 as string);
          }
        } catch (error) {
          console.error("Error processing selection:", error);
        } finally {
          setIsScreenshotLoading(false);
          screenshotInitiatedByThisContext.current = false;
          setTimeout(() => {
            isProcessingScreenshotRef.current = false;
          }, 100);
        }
      });
    };

    setupListener();

    return () => {
      if (unlisten) {
        unlisten();
      }
    };
  }, [handleScreenshotSubmit]);

  useEffect(() => {
    const unlisten = listen("capture-closed", () => {
      setIsScreenshotLoading(false);
      isProcessingScreenshotRef.current = false;
      screenshotInitiatedByThisContext.current = false;
    });

    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  const toggleRecording = useCallback(() => {
    // DO NOT convert this to setEnableVAD(v => !v), however much
    // react-hooks/exhaustive-deps wants you to given the [enableVAD]
    // deps below. Reading the render-time value is load-bearing: auto-record
    // (useMeetingAutoRecord) owns the mic while enableVAD is true, and a stale
    // updater would apply on top of auto-record's pending `true`, yield false,
    // close the mic mid-call and strip ownership. Reading the render-time value
    // can only ever write the value that is already committed - for a boolean,
    // either the stale value equals the committed one (the toggle is genuine) or
    // it differs and `!stale` IS the committed one - so ownership survives.
    // Start direction only: without a speech provider nothing could transcribe,
    // and the headless Audio no longer shows its configuration popover.
    if (!enableVAD && !(meetwingsApiEnabled || selectedSttProvider?.provider)) {
      openToolbar();
      setState((prev) => ({ ...prev, error: "Configure speech provider first" }));
      return;
    }
    setEnableVAD(!enableVAD);
  }, [enableVAD, meetwingsApiEnabled, selectedSttProvider?.provider]);

  // Not a cleanup on the capture-edge effect: its deps can change mid-recording
  // and the re-run returns early on wasActive, which would leave the clock blank.
  useEffect(() => () => setManualStartedAt(null), []);

  // Cleanup abort controller on unmount
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      currentRequestIdRef.current = null;
    };
  }, []);

  // Listen for API usage events and save to database
  useEffect(() => {
    const handleUsageCaptured = async (event: Event) => {
      console.log("[Cost Tracking] Received api-usage-captured event");
      const customEvent = event as CustomEvent<{
        usage: UsageData;
        provider: string;
        model: string;
        /** The model the provider says answered, when it reported one */
        respondedModel?: string;
      }>;

      const {
        usage,
        provider,
        model,
        respondedModel: answeredModel,
      } = customEvent.detail;
      console.log("[Cost Tracking] Event detail:", { usage, provider, model });

      // Use ref for conversation ID (more reliable than state during async operations)
      // If no conversation ID, use a system ID for tracking uncategorized usage (like translations)
      const conversationId = currentConversationIdRef.current || "system-uncategorized";
      console.log("[Cost Tracking] Current conversation ID from ref:", conversationId);

      try {
        // Priced by the requested model, since the pricing table's substring
        // match can mistake a router's free pick for a paid model. Recorded
        // under the model that answered, unless that is a snapshot of the
        // requested one.
        const cost = calculateCost(usage, provider, model);
        console.log("[Cost Tracking] Calculated cost:", cost);

        const record = {
          id: crypto.randomUUID(),
          conversationId,
          provider,
          model:
            answeredModel && !isSameModel(model, answeredModel)
              ? answeredModel
              : model,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          totalTokens: usage.totalTokens,
          estimatedCost: cost,
          timestamp: Date.now(),
        };
        console.log("[Cost Tracking] Creating usage record:", record);

        await createUsageRecord(record);
        console.log("[Cost Tracking] Usage record saved successfully!");
      } catch (error) {
        console.error("[Cost Tracking] Failed to save API usage record:", error);
      }
    };

    console.log("[Cost Tracking] Setting up api-usage-captured event listener");
    window.addEventListener("api-usage-captured", handleUsageCaptured);
    return () => {
      console.log("[Cost Tracking] Removing api-usage-captured event listener");
      window.removeEventListener("api-usage-captured", handleUsageCaptured);
    };
  }, []);

  // Listen for STT usage events and save to database
  useEffect(() => {
    const handleSTTUsageCaptured = async (event: Event) => {
      console.log("[Cost Tracking STT] Received stt-usage-captured event");
      const customEvent = event as CustomEvent<{
        provider: string;
        model: string;
        audioSeconds: number;
      }>;

      const { provider, model, audioSeconds } = customEvent.detail;
      console.log("[Cost Tracking STT] Event detail:", { provider, model, audioSeconds });

      // Use ref for conversation ID (more reliable than state during async operations)
      // If no conversation ID, use a system ID for tracking uncategorized usage
      const conversationId = currentConversationIdRef.current || "system-uncategorized";
      console.log("[Cost Tracking STT] Current conversation ID from ref:", conversationId);

      try {
        const cost = calculateSTTCost(audioSeconds, provider, model);
        console.log("[Cost Tracking STT] Calculated cost:", cost);

        await createUsageRecord({
          id: crypto.randomUUID(),
          conversationId,
          provider: `${provider}-stt`, // Mark as STT usage
          model,
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          audioSeconds,
          estimatedCost: cost,
          timestamp: Date.now(),
        });
        console.log("[Cost Tracking STT] STT usage record saved successfully!");
      } catch (error) {
        console.error("[Cost Tracking STT] Failed to save STT usage record:", error);
      }
    };

    window.addEventListener("stt-usage-captured", handleSTTUsageCaptured);
    return () => {
      window.removeEventListener("stt-usage-captured", handleSTTUsageCaptured);
    };
  }, []);

  // The input mounts only while the Ask box is expanded, so it registers
  // itself as a callback ref (null on unmount: the shortcut never holds a
  // detached node). Stable identity: a new function each render would make
  // React re-run it with null then the element on every render.
  const registerInputRef = globalShortcuts.registerInputRef;
  const attachInput = useCallback(
    (el: HTMLInputElement | null) => {
      inputRef.current = el;
      registerInputRef(el);
    },
    [registerInputRef]
  );

  // register callbacks for global shortcuts
  useEffect(() => {
    globalShortcuts.registerAudioCallback(toggleRecording);
    globalShortcuts.registerScreenshotCallback(captureScreenshot);
  }, [
    globalShortcuts.registerAudioCallback,
    globalShortcuts.registerScreenshotCallback,
    toggleRecording,
    captureScreenshot,
  ]);

  return {
    input: state.input,
    setInput,
    response: state.response,
    setResponse,
    isLoading: state.isLoading,
    error: state.error,
    attachedFiles: state.attachedFiles,
    addFile,
    removeFile,
    clearFiles,
    submit,
    cancel,
    reset,
    setState,
    enableVAD,
    setEnableVAD,
    currentConversationId: state.currentConversationId,
    conversationHistory: state.conversationHistory,
    loadConversation,
    startNewConversation,
    getMeetingGap,
    mergeIntoConversation,
    messageHistoryOpen,
    setMessageHistoryOpen,
    screenshotConfiguration,
    setScreenshotConfiguration,
    handleScreenshotSubmit,
    handleFileSelect,
    handleKeyPress,
    handlePaste,
    isPopoverOpen,
    scrollAreaRef,
    resizeWindow,
    isFilesPopoverOpen,
    setIsFilesPopoverOpen,
    isContactPickerOpen,
    setIsContactPickerOpen,
    targetCount,
    setTargetCount,
    calendarBlockPresent,
    setCalendarBlockPresent,
    onRemoveAllFiles,
    inputRef,
    attachInput,
    captureScreenshot,
    isScreenshotLoading,
    keepEngaged,
    setKeepEngaged,
    setMeetingPanelHidden,
    recording: meetingCaptureActive,
    toggleRecording,
    meetingTranscriptHidden,
    setMeetingTranscriptHidden,
    // Meeting Assist Mode
    meetingAssistMode,
    meetingTranscript,
    currentMeetingTranscript,
    addMeetingTranscript,
    addMeetingTranscriptEntries,
    addSystemAudioTranscript,
    updateTranscriptTranslation,
    clearMeetingTranscript,
    flushUnsavedMeetingTranscript,
    submitWithMeetingContext,
    // Speaker Diarization
    sessionSpeakerMap,
    assignSpeaker,
    updateEntrySpeaker,
    // Model attribution
    respondedModel,
  };
};
