import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  useCalendarProposal,
  useCalendarAutoSelect,
  useCompletion,
  useGoogleMeetingCapture,
  useMeetingAutoRecord,
  useMeetingLog,
  useNotionPick,
  useOdooTarget,
  usePillRecordAction,
  useQuickActions,
  useToolbarLifecycle,
  type MeetingAutoRecordAudio,
} from "@/hooks";
import { useNotionConfigured, useOdooSetupState } from "@/hooks/useNotionConfigured";
import { useApp } from "@/contexts";
import { shouldUseMeetwingsAPI } from "@/lib";
import { openToolbar } from "@/hooks/useWindow";
import { getToolbarOpen, subscribeToToolbarOpen } from "@/lib/overlay-capsule.store";
import { getMinimized, setPillData } from "@/lib/overlay-minimize.store";
import { cn } from "@/lib/utils";
import type { TargetsSnapshot } from "@/types/completion";
import { RecordSlot, StopButton, ToolbarToggle } from "../capsule";
import { Screenshot } from "./Screenshot";
import { Files } from "./Files";
import { Audio } from "./Audio";
import { Input } from "./Input";
import { ContactPicker } from "./ContactPicker";
import { MeetingLogStrip } from "./MeetingLogStrip";

export const Completion = ({
  isHidden,
  systemAudio,
}: {
  isHidden: boolean;
  systemAudio: MeetingAutoRecordAudio;
}) => {
  const completion = useCompletion();
  const quickActions = useQuickActions();

  // useMeetingAutoRecord mounts before useOdooTarget and useNotionPick, so it
  // reads their state through this getter, filled once they have mounted.
  const targetsSnapshotRef = useRef<(() => TargetsSnapshot) | null>(null);
  const getTargetsSnapshot = useCallback(() => targetsSnapshotRef.current?.() ?? null, []);

  // Mounted HERE, not in the app page: it needs enableVAD and meetingAssistMode,
  // which useCompletion owns. See the hook's doc comment.
  useMeetingAutoRecord({
    systemAudio,
    enableVAD: completion.enableVAD,
    setEnableVAD: completion.setEnableVAD,
    meetingAssistMode: completion.meetingAssistMode,
    flushUnsavedMeetingTranscript: completion.flushUnsavedMeetingTranscript,
    meetingTranscript: completion.meetingTranscript,
    startNewConversation: completion.startNewConversation,
    getMeetingGap: completion.getMeetingGap,
    getTargetsSnapshot,
    mergeIntoConversation: completion.mergeIntoConversation,
  });

  // Mounted HERE, beside useMeetingAutoRecord, because slice 2's useMeetingLog
  // reads targetRef from the same component.
  //
  // isContactPickerOpen/setIsContactPickerOpen come from useCompletion, not
  // from this hook - they are threaded through so useCompletion's resize
  // effect can see the picker open, exactly like isFilesPopoverOpen already
  // does for Files.tsx. The main window is 600x54 and non-resizable; without
  // this the popover has no way to make the window grow around it.
  const notionPick = useNotionPick();
  const notionConfigured = useNotionConfigured();
  const odooSetup = useOdooSetupState();
  const notionAvailable =
    notionConfigured === true && (odooSetup === "complete" || odooSetup === "incomplete");
  // Notion alone: nothing to pick. A null (still loading) keeps today's picker.
  const hidePicker = notionConfigured === true && odooSetup === "absent";
  const toggleNotionPick = notionPick.toggle;
  const onToggleNotion = useCallback(() => toggleNotionPick(), [toggleNotionPick]);
  const restoreNotionPick = notionPick.restore;
  const onTargetsRestored = useCallback(
    (n: TargetsSnapshot["notion"]) => restoreNotionPick(n.picked, n.source),
    [restoreNotionPick]
  );
  const odoo = useOdooTarget({
    // Meeting mode is always on now, so the app-start sync's "skip while in a
    // meeting" rule keys on an actual recording, not the constant.
    meetingAssistMode: completion.recording,
    isPickerOpen: completion.isContactPickerOpen,
    setIsPickerOpen: completion.setIsContactPickerOpen,
    // Task 12: permanent wiring, not a bridge to remove later - useCompletion
    // owns targetCount/setTargetCount for its own resize effect (it cannot
    // read targets off this hook, which mounts after it), and this is the
    // only production call site. The brief's own Files list omitted this
    // file even though useOdooTarget's param list gained a new required
    // field; without this the call here would not compile.
    setTargetCount: completion.setTargetCount,
    // The Notion pick is per meeting: it clears wherever the targets do.
    onTargetsCleared: notionPick.clear,
    // ...and comes back with them when a merge restores A's.
    onTargetsRestored,
  });
  useLayoutEffect(() => {
    targetsSnapshotRef.current = () => ({
      targets: [...odoo.targetsRef.current],
      notion: { picked: notionPick.pickedRef.current, source: notionPick.sourceRef.current },
    });
  });

  // Mounted HERE, not inside ContactPicker: a hook there would re-run on every
  // keystroke in the search box, and could not survive the popover's lifecycle
  // rules. `cache` comes from useOdooTarget rather than a second listContacts
  // read, so the matcher and the picker can never disagree about which
  // contacts exist.
  const calendar = useCalendarProposal({
    isPickerOpen: completion.isContactPickerOpen,
    // Narrowed HERE, not inside the hook: the hook takes contacts, not the
    // cache variant, so it never has to import a page's type. `null` while the
    // cache is not ready.
    contacts:
      odoo.pickerProps.cache.kind === "ready" ? odoo.pickerProps.cache.contacts : null,
    setCalendarBlockPresent: completion.setCalendarBlockPresent,
  });

  // Beside useCalendarProposal, on the same cache rows, and writing through
  // the picker's own handlers so the picker and "Logging to" stay in step.
  // Runs once per fresh meeting capture - see useCompletion's capture edge.
  useCalendarAutoSelect({
    contacts:
      odoo.pickerProps.cache.kind === "ready" ? odoo.pickerProps.cache.contacts : null,
    recording: completion.recording,
    targetsRef: odoo.targetsRef,
    addTarget: odoo.addTarget,
    onCreateContact: odoo.onCreateContact,
  });

  // One Google read at capture start, saved as the conversation's snapshot.
  useGoogleMeetingCapture({
    currentConversationId: completion.currentConversationId,
    tickEnabled: notionAvailable,
    notionPick,
  });

  /**
   * MEMOIZED, not an inline literal at the call site.
   *
   * `ContactPicker` is `React.memo`'d with ~30 props, and `<Completion />`
   * re-renders on every streamed AI token (`completion.state.response`). A
   * fresh `{ state, onPickCandidate, onRetry }` object each render makes
   * memo's shallow compare see a changed prop every single time, defeating the
   * memo for as long as the feature is active - popover closed included. With
   * the picker open during a stream that means re-diffing the contact list (up
   * to MAX_RENDERED_ROWS = 100) once per token.
   */
  const calendarProps = useMemo(
    () =>
      calendar.present
        ? {
            state: calendar.state,
            onPickCandidate: calendar.onPickCandidate,
            onRetry: calendar.onRetry,
          }
        : undefined,
    [calendar.present, calendar.state, calendar.onPickCandidate, calendar.onRetry]
  );

  // The AI provider, built exactly as useCompletion.ts:1313-1324 does it.
  //
  // NOT optional in practice: fetchAIResponse needs { provider,
  // selectedProvider }, and ensureMeetingSummary returns null without one
  // whenever the Meetwings API is off - so every BYO-provider user would get
  // the "Summarization failed" fallback body on EVERY meeting, silently.
  // `useApp` here is the CONTEXT one, not the unrelated hook of the same name
  // in @/hooks (which instantiates useSystemAudio and useTitles).
  const {
    allAiProviders,
    selectedAIProvider,
    meetwingsApiEnabled,
    selectedSttProvider,
  } = useApp();
  const [useMeetwingsAPI, setUseMeetwingsAPI] = useState(false);
  // Keyed on the context flag, not `[]`. Every other caller in this repo
  // re-reads shouldUseMeetwingsAPI per use (useCompletion.ts:910, :1089,
  // :1314) because the dashboard window can flip it mid-session; frozen at
  // mount, a user who turns the Meetwings API off would get `providerConfig`
  // stuck at undefined and the "Summarization failed" body on every meeting
  // thereafter.
  useEffect(() => {
    // shouldUseMeetwingsAPI does a Tauri round-trip (check_license_status), so
    // two toggles in quick succession can resolve out of order without this -
    // the same reason useMeetingLog.ts:349-350 and :423-425 guard their own
    // async effects.
    let cancelled = false;
    void shouldUseMeetwingsAPI().then((value) => {
      if (!cancelled) setUseMeetwingsAPI(value);
    });
    return () => {
      cancelled = true;
    };
  }, [meetwingsApiEnabled]);
  const providerConfig = useMemo(() => {
    if (useMeetwingsAPI) return undefined;
    const provider = allAiProviders.find((p) => p.id === selectedAIProvider.provider);
    return provider ? { provider, selectedProvider: selectedAIProvider } : undefined;
  }, [useMeetwingsAPI, allAiProviders, selectedAIProvider]);

  // Slice 2. Mounted beside useOdooTarget because it reads its `targetsRef`,
  // and beside useMeetingAutoRecord because it owns the other half of the
  // meeting lifecycle. It registers its own meeting-ended listener rather than
  // hooking handleStop - see the hook's doc comment.
  const meetingLog = useMeetingLog({
    // Task 14: the flat multi-target list, not the single-select flow's own
    // ref - see useOdooTarget.ts's UseOdooTargetReturn.targetsRef doc comment.
    targetRef: odoo.targetsRef,
    notionPickedRef: notionPick.pickedRef,
    notionSourceRef: notionPick.sourceRef,
    meetingTranscript: completion.meetingTranscript,
    currentConversationId: completion.currentConversationId,
    recording: completion.recording,
    // Snapshotted with the targets, so the strip names the held row's contact.
    contactName: odoo.pickerProps.contactName,
    providerConfig,
  });

  // The picker's popover is CONTROLLED by useCompletion's isContactPickerOpen,
  // and Radix does not fire onOpenChange when the tree unmounts. Swapping the
  // trigger out while the popover is open would therefore strand that flag at
  // `true`: useCompletion's resize effect would expand the 54px bar to 600px
  // with nothing in it on its next dep change, and when the hold ends and
  // <ContactPicker> remounts with open={true} the popover would spring open
  // unbidden. Closing it as the hold begins is the whole fix.
  //
  // useLayoutEffect, not useEffect: `completion = useCompletion()` runs first
  // in this component, so useCompletion's own resize effect is registered in
  // this fiber BEFORE this one, and React flushes passive effects in
  // registration order. On the commit where `holding` flips true, a passive
  // effect here would run AFTER the resize effect already read the stale
  // `true` and expanded the window - a transient version of the exact bug
  // this effect exists to prevent. A layout effect flushes before every
  // passive effect in the same commit, so the flag is cleared strictly before
  // the resize effect can observe it. Same convention as useCompletion.ts:444
  // and useMeetingLog.ts:105.
  useLayoutEffect(() => {
    if (meetingLog.holding) completion.setIsContactPickerOpen(false);
  }, [meetingLog.holding, completion.setIsContactPickerOpen]);

  // The minimized pill's data feed. The pill is a SIBLING of the Card (see the
  // spec's "Hide, do not swap"), so this data cannot flow through props or
  // context — it is pushed up into the module store the resize gate reads.
  // Three scalars, one-way, written from one place; the transcript itself is
  // never duplicated into the store. Keyed on the transcript AND recording:
  // capture can start/stop while minimized, which changes no transcript entry
  // but must still update the pill's recording state.
  useEffect(() => {
    // This conversation's lines, like the panel, not every meeting since launch.
    const lines = completion.currentMeetingTranscript;
    const lastEntry = lines[lines.length - 1];
    setPillData({
      segmentCount: lines.length,
      lastLine: lastEntry?.original ?? "",
      recording: completion.recording,
    });
  }, [completion.currentMeetingTranscript, completion.recording]);

  // The pill's outbound half: start/stop a meeting without expanding first.
  // Mounted HERE for the same reason useMeetingAutoRecord is - it needs
  // meetingAssistMode and enableVAD, which useCompletion owns.
  //
  // canRecord mirrors toggleRecording's start guard (a speech provider or the
  // Meetwings API), repeated rather than lifted: the two must agree, and the
  // condition is one boolean. Opening the mic without a provider that can transcribe turns the
  // pill red and collects nothing.
  const canRecord = Boolean(meetwingsApiEnabled || selectedSttProvider.provider);
  usePillRecordAction({
    recording: completion.recording,
    setEnableVAD: completion.setEnableVAD,
    canRecord,
  });

  // Use meeting-aware quick action handler when in Meeting Assist Mode
  const handleQuickAction = (action: string) => {
    if (completion.meetingAssistMode) {
      // In Meeting Assist Mode, use the context-aware submit
      completion.submitWithMeetingContext(action);
    } else {
      // Normal mode: just submit the action
      completion.submit(action);
    }
  };

  // The Ask box is an icon until clicked or the focus shortcut fires. While
  // expanded it takes the room of the picker, screenshot and files buttons.
  const [askExpanded, setAskExpanded] = useState(false);
  const { setIsContactPickerOpen, setIsFilesPopoverOpen } = completion;
  const expandAsk = useCallback(() => {
    // Their popovers are controlled flags; unmounting the triggers would
    // strand them open (same reasoning as the holding effect above).
    setIsContactPickerOpen(false);
    setIsFilesPopoverOpen(false);
    setAskExpanded(true);
  }, [setIsContactPickerOpen, setIsFilesPopoverOpen]);
  // The pickers' triggers unmount with the capsule row's layout change; clear
  // their controlled flags first so neither is stranded open.
  const collapseAsk = useCallback(() => {
    setIsContactPickerOpen(false);
    setIsFilesPopoverOpen(false);
    setAskExpanded(false);
  }, [setIsContactPickerOpen, setIsFilesPopoverOpen]);
  const { escStep } = useToolbarLifecycle({ ...completion, askExpanded, collapseAsk });
  const toolbarOpen = useSyncExternalStore(subscribeToToolbarOpen, getToolbarOpen);
  const expandAskRef = useRef(expandAsk);
  useEffect(() => {
    expandAskRef.current = expandAsk;
  }, [expandAsk]);

  // Cancelled flag: listen() is async, so under StrictMode the first mount's
  // promise resolves after cleanup and would leak a second handler.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    listen("focus-text-input", () => {
      // The pill stays a pill; the restored overlay comes back as a closed capsule.
      if (getMinimized()) return;
      openToolbar();
      expandAskRef.current();
    })
      .then((un) => {
        if (cancelled) un();
        else unlisten = un;
      })
      .catch((error) => {
        console.error("Failed to subscribe to focus-text-input:", error);
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  return (
    <>
      <RecordSlot
        recording={completion.recording}
        onToggle={completion.toggleRecording}
        disabledReason={canRecord ? undefined : "Configure speech provider first"}
      />
      {meetingLog.holding || meetingLog.undoBlockedMessage ? (
        <MeetingLogStrip
          holding={meetingLog.holding}
          contactName={meetingLog.heldContactName}
          onUndo={meetingLog.onUndo}
          undoBlockedMessage={meetingLog.undoBlockedMessage}
        />
      ) : hidePicker || askExpanded ? null : (
        <div className="min-w-0 flex">
          <ContactPicker
            {...odoo.pickerProps}
            calendar={calendarProps}
            notionAvailable={notionAvailable}
            notionSelected={notionPick.picked}
            onToggleNotion={onToggleNotion}
          />
        </div>
      )}
      {completion.recording && <StopButton onStop={completion.toggleRecording} />}
      <ToolbarToggle />
      {/* Headless, and at this fixed position in every state: moving it would remount the mic. */}
      <Audio {...completion} />
      <div className={cn("flex flex-row items-center gap-1", askExpanded && "flex-1 min-w-0", !toolbarOpen && "hidden")}>
        <Input
          {...completion}
          isHidden={isHidden}
          askExpanded={askExpanded}
          onAskExpand={expandAsk}
          onAskCollapse={collapseAsk}
          onEscapeStep={escStep}
          askTools={
            <>
              <Screenshot {...completion} />
              <Files {...completion} />
            </>
          }
          quickActions={quickActions}
          onQuickActionClick={handleQuickAction}
          cloudMode={useMeetwingsAPI}
        />
        {!askExpanded && <Screenshot {...completion} />}
        {!askExpanded && <Files {...completion} />}
      </div>
    </>
  );
};
