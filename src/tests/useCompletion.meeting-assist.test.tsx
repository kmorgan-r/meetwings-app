import { PropsWithChildren, StrictMode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { useCompletion } from "@/hooks/useCompletion";
import { openToolbar } from "@/hooks/useWindow";
import { resetOverlayCapsuleForTests } from "@/lib/overlay-capsule.store";
import { NEW_CONVERSATION_GAP_MS, STORAGE_KEYS } from "@/config/constants";
import {
  appendMessagesToConversation,
  conversationExists,
  countConversationRows,
  createConversation,
  deleteConversation,
  fetchAIResponse,
  generateConversationId,
  generateConversationTitle,
  getConversationById,
  getResponseSettings,
  moveConversationRows,
  saveConversation,
  setActiveConversationId,
  shouldUseMeetwingsAPI,
} from "@/lib";
import type {
  ChatConversation,
  ChatMessage,
  MergeUndo,
  SplitSnapshot,
  TargetsSnapshot,
} from "@/types";
import {
  autoRecordingStarted,
  autoRecordingStopped,
  resetMeetingCardsForTests,
} from "@/lib/meeting-cards.store";
// Leaf path, not the barrel above: @/lib is replaced wholesale by the
// vi.mock("@/lib", ...) factory in this suite, so a barrel import here would
// resolve to undefined and every key comparison in the listener under test
// would short-circuit regardless of what the hook does. This module is not
// mocked, so both the test and the hook resolve the same real constant.
import { CONVERSATION_RENAMED_KEY } from "@/lib/chat-constants";
import { ensureMeetingSummary } from "@/lib/functions/meeting-summarizer";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

// Hoisted to a stable module-scope object: a factory that returns a fresh
// object per render makes selectedAIProvider change identity on every render,
// which rebuilds `submit` every time and makes it impossible for a stale
// closure to ever form - exactly the defect this suite needs to reproduce.
const APP_CONTEXT = {
  selectedAIProvider: { provider: null },
  allAiProviders: [],
  systemPrompt: "",
  screenshotConfiguration: { enabled: false, mode: "manual" },
  setScreenshotConfiguration: vi.fn(),
  selectedSttProvider: { provider: "openai" },
  meetwingsApiEnabled: false,
};
vi.mock("@/contexts", () => ({ useApp: () => APP_CONTEXT }));

vi.mock("@/hooks", () => ({
  useGlobalShortcuts: () => ({
    registerAudioCallback: vi.fn(),
    registerInputRef: vi.fn(),
    registerScreenshotCallback: vi.fn(),
  }),
}));

// `vi.hoisted`, not a plain module-scope const returned fresh from the
// factory: useCompletion calls useWindowResize() on every render, and a
// factory that returns `{ resizeWindow: vi.fn() }` mints a NEW mock function
// each call, so any assertion on calls made before the render that produced
// the currently-held `resizeWindow` reference would silently see nothing.
// One stable instance is required to assert on it at all.
const resizeWindow = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/hooks/useWindow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useWindow")>()),
  useWindowResize: () => ({ resizeWindow }),
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main", setFocus: vi.fn(async () => {}) }),
}));

vi.mock("@/lib", () => {
  // The real generateMessageId appends a monotonic counter precisely so "no two
  // messages can share an ID regardless of creation timing" — segments minted
  // inside the same millisecond still differ. A mock keyed on role+timestamp
  // alone breaks that guarantee, and since the autosave selects unwritten
  // messages by id, colliding ids make it skip a real append. That surfaces as
  // a machine-speed-dependent flake, not a clear failure, so keep the counter.
  let messageIdSequence = 0;

  // Hoisted so `ensureConversationId` below delegates to the SAME vi.fn as
  // `generateConversationId`, meaning a test's `mockReturnValueOnce` on
  // `generateConversationId` still drives what ensureConversationId mints.
  const mockGenerateConversationId = vi.fn(() => "conversation-1");

  return {
    fetchAIResponse: vi.fn(),
    saveConversation: vi.fn(),
    appendMessagesToConversation: vi.fn(),
    getConversationById: vi.fn(),
    moveConversationRows: vi.fn(),
    countConversationRows: vi.fn(),
    deleteConversation: vi.fn(),
    conversationExists: vi.fn(),
    createConversation: vi.fn(),
    generateConversationTitle: vi.fn((message: string) => message),
    shouldUseMeetwingsAPI: vi.fn().mockResolvedValue(false),
    MESSAGE_ID_OFFSET: 1,
    generateConversationId: mockGenerateConversationId,
    ensureConversationId: vi.fn((ref: { current: string | null }) => {
      ref.current ??= mockGenerateConversationId();
      return ref.current;
    }),
    generateMessageId: vi.fn(
      (role: string, timestamp: number) =>
        `${role}-${timestamp}-${(messageIdSequence += 1)}`
    ),
    generateRequestId: vi.fn(() => "request-1"),
    getResponseSettings: vi.fn(() => ({ autoScroll: false })),
    createUsageRecord: vi.fn(),
    calculateCost: vi.fn(() => 0),
    calculateSTTCost: vi.fn(() => 0),
    setActiveConversationId: vi.fn(),
    clearActiveConversationId: vi.fn(),
  };
});

vi.mock("@/lib/functions/meeting-summarizer", () => ({
  ensureMeetingSummary: vi.fn(async () => null),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(vi.fn()),
}));

const strictModeWrapper = ({ children }: PropsWithChildren) => (
  <StrictMode>{children}</StrictMode>
);

const EXISTING_CONVERSATION = {
  id: "conversation-1",
  title: "Standup with Dana",
  messages: [],
  createdAt: 1000,
  updatedAt: 1000,
};

// The save block at useCompletion.ts:1022 only runs when the stream produced
// text, so fetchAIResponse must be an async iterable that yields at least once.
function mockStreamedResponse(text: string) {
  vi.mocked(fetchAIResponse).mockImplementation(async function* () {
    yield text;
  } as never);
}

// useApp is mocked with `provider: null`, so the gate at useCompletion.ts:948
// returns early unless the Meetwings API path is enabled.
function enableProviderGate() {
  vi.mocked(shouldUseMeetwingsAPI).mockResolvedValue(true);
}

/** The two window events the capture edge can fire, in arrival order. */
function recordCaptureEvents() {
  const seen: string[] = [];
  const onNew = () => seen.push("newConversationStarted");
  const onCapture = () => seen.push("meetingCaptureStarted");
  window.addEventListener("newConversationStarted", onNew);
  window.addEventListener("meetingCaptureStarted", onCapture);
  return {
    seen,
    stop() {
      window.removeEventListener("newConversationStarted", onNew);
      window.removeEventListener("meetingCaptureStarted", onCapture);
    },
  };
}

describe("useCompletion meeting assist mode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(localStorage.getItem).mockReturnValue(null);
    vi.mocked(getConversationById).mockResolvedValue(null);
    vi.mocked(saveConversation).mockResolvedValue({
      id: "conversation-1",
      title: "First segment",
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    });
    // vi.clearAllMocks() clears call records but PRESERVES implementations,
    // including any set inside a previous test body. Re-establish both of
    // these every test so one test's override cannot leak into the next.
    vi.mocked(shouldUseMeetwingsAPI).mockResolvedValue(false);
    vi.mocked(fetchAIResponse).mockImplementation(
      async function* () {} as never
    );
    // vi.clearAllMocks() clears call records but not queued one-shot
    // behaviours (mockReturnValueOnce). A test that deliberately leaves a
    // second queued id unconsumed would otherwise leak it into the next
    // test, where it gets picked up by the first mint and breaks every
    // "conversation-1" pin. mockReset() restores the factory's default
    // `vi.fn(() => "conversation-1")` implementation.
    vi.mocked(generateConversationId).mockReset();
    vi.mocked(moveConversationRows).mockResolvedValue(undefined);
    vi.mocked(deleteConversation).mockResolvedValue(undefined as never);
    vi.mocked(appendMessagesToConversation).mockResolvedValue(undefined);
    vi.mocked(countConversationRows).mockResolvedValue(0);
    vi.mocked(conversationExists).mockResolvedValue(false);
    vi.mocked(createConversation).mockImplementation(async (c) => c);
  });

  it('meeting mode is on at first render even when storage says "false"', () => {
    vi.mocked(localStorage.getItem).mockReturnValue("false");
    const { result } = renderHook(() => useCompletion());
    expect(result.current.meetingAssistMode).toBe(true);
  });

  it("a transcript line does not open the panel while the toolbar is closed", () => {
    resetOverlayCapsuleForTests();
    const { result } = renderHook(() => useCompletion());
    act(() => {
      result.current.addMeetingTranscript("First segment");
    });
    expect(result.current.meetingTranscript).toHaveLength(1);
    expect(result.current.isPopoverOpen).toBe(false);
    act(() => openToolbar());
    expect(result.current.isPopoverOpen).toBe(true);
    resetOverlayCapsuleForTests();
  });

  it("returns no meeting-mode setter", () => {
    const { result } = renderHook(() => useCompletion());
    expect((result.current as Record<string, unknown>).setMeetingAssistMode).toBeUndefined();
  });

  it("nothing writes meeting_assist_mode_enabled across mount and mic toggles", () => {
    const { result } = renderHook(() => useCompletion());
    act(() => result.current.setEnableVAD(true));
    act(() => result.current.setEnableVAD(false));
    const keys = vi.mocked(localStorage.setItem).mock.calls.map((c) => c[0]);
    expect(keys).not.toContain(STORAGE_KEYS.MEETING_ASSIST_MODE_ENABLED);
  });

  it("queues one transcript flush when StrictMode closes the mic", async () => {
    const { result } = renderHook(() => useCompletion(), {
      wrapper: strictModeWrapper,
    });

    act(() => {
      result.current.setEnableVAD(true);
    });
    expect(result.current.meetingAssistMode).toBe(true);
    expect(result.current.recording).toBe(true);

    act(() => {
      result.current.addMeetingTranscript("First segment");
    });
    expect(result.current.meetingTranscript).toHaveLength(1);

    act(() => {
      result.current.setEnableVAD(false);
    });

    await waitFor(() => {
      expect(saveConversation).toHaveBeenCalledTimes(1);
      expect(setActiveConversationId).toHaveBeenCalledTimes(1);
    });
  });

  it("exposes flushUnsavedMeetingTranscript and it persists the unsaved tail", async () => {
    const { result } = renderHook(() => useCompletion(), {
      wrapper: strictModeWrapper,
    });


    // Fewer than MEETING_TRANSCRIPT_AUTOSAVE_INTERVAL (4, config/constants.ts:128),
    // so the periodic autosave effect never fires and any save observed below
    // came from the explicit flush.
    act(() => {
      result.current.addMeetingTranscript("First segment");
      result.current.addMeetingTranscript("Second segment");
    });
    expect(result.current.meetingTranscript).toHaveLength(2);

    // Splitting the add and the flush into separate `act` calls is load-bearing:
    // a combined async act leaves the commit un-flushed, so
    // meetingTranscriptLengthRef lags and the flush becomes a no-op.
    await act(async () => {
      await result.current.flushUnsavedMeetingTranscript();
    });

    expect(vi.mocked(saveConversation)).toHaveBeenCalledTimes(1);
  });

  it("keeps the existing conversation title when a quick action runs", async () => {
    enableProviderGate();
    vi.mocked(getConversationById).mockResolvedValue(EXISTING_CONVERSATION);
    mockStreamedResponse("Here is your summary.");

    const { result } = renderHook(() => useCompletion(), {
      wrapper: strictModeWrapper,
    });

    act(() => {
      result.current.addMeetingTranscript("Dana: let's review the roadmap");
    });

    await act(async () => {
      await result.current.submitWithMeetingContext("Summarize");
    });

    expect(saveConversation).toHaveBeenCalledTimes(1);
    expect(saveConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "conversation-1",
        title: "Standup with Dana",
        createdAt: 1000,
      })
    );
    // An existing title must short-circuit the `||`, not merely tie with it.
    expect(generateConversationTitle).not.toHaveBeenCalled();
    // Pin WHICH row is read. mockResolvedValue ignores arguments, so without
    // this an implementation that reads an incorrect or undefined identifier
    // would still receive EXISTING_CONVERSATION and incorrectly pass the test.
    expect(getConversationById).toHaveBeenCalledWith("conversation-1");
    // updatedAt must still advance. Symmetrically "preserving" it would freeze
    // the row's updated_at, which is what the chats list sorts on
    // (chat-history.action.ts:215,241 ORDER BY updated_at DESC), so the
    // conversation would stop rising to the top after a quick action.
    expect(
      vi.mocked(saveConversation).mock.calls[0][0].updatedAt
    ).toBeGreaterThan(1000);
  });

  it("names a brand-new conversation after the quick action", async () => {
    enableProviderGate();
    vi.mocked(getConversationById).mockResolvedValue(null);
    mockStreamedResponse("Here is your summary.");

    const { result } = renderHook(() => useCompletion(), {
      wrapper: strictModeWrapper,
    });

    act(() => {
      result.current.addMeetingTranscript("Dana: let's review the roadmap");
    });

    await act(async () => {
      await result.current.submitWithMeetingContext("Summarize");
    });

    expect(saveConversation).toHaveBeenCalledTimes(1);
    expect(saveConversation).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Summarize" })
    );
  });

  it("names a conversation whose stored title is empty", async () => {
    enableProviderGate();
    vi.mocked(getConversationById).mockResolvedValue({
      ...EXISTING_CONVERSATION,
      title: "",
    });
    mockStreamedResponse("Here is your summary.");

    const { result } = renderHook(() => useCompletion(), {
      wrapper: strictModeWrapper,
    });

    act(() => {
      result.current.addMeetingTranscript("Dana: let's review the roadmap");
    });

    await act(async () => {
      await result.current.submitWithMeetingContext("Summarize");
    });

    // `||` not `??` — a blank stored title must fall through to the action
    // label, while createdAt is still preserved.
    expect(saveConversation).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Summarize", createdAt: 1000 })
    );
  });

  it("still saves the conversation when the existing-row read fails", async () => {
    enableProviderGate();
    vi.mocked(getConversationById).mockRejectedValue(
      new Error("db unavailable")
    );
    mockStreamedResponse("Here is your summary.");

    const { result } = renderHook(() => useCompletion(), {
      wrapper: strictModeWrapper,
    });

    act(() => {
      result.current.addMeetingTranscript("Dana: let's review the roadmap");
    });

    await act(async () => {
      await result.current.submitWithMeetingContext("Summarize");
    });

    // Without the try/catch the rejection reaches the outer catch at
    // useCompletion.ts:1083-1091, which skips the save entirely and shows a
    // completion error even though the AI response succeeded.
    expect(saveConversation).toHaveBeenCalledTimes(1);
    expect(saveConversation).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Summarize" })
    );
    expect(result.current.error).toBeNull();
  });

  describe("a quick action after the conversation rolled over", () => {
    // meetingTranscript is session-wide, so the earlier meeting is still in it.
    async function recordEarlierMeetingThenRollOver() {
      enableProviderGate();
      mockStreamedResponse("ok");
      const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });
      act(() => {
        result.current.addMeetingTranscript("Earlier meeting line", undefined, "system");
      });
      await act(async () => {
        await result.current.startNewConversation();
      });
      expect(result.current.meetingTranscript).toHaveLength(1);
      return result;
    }

    const sentUserMessages = () =>
      vi.mocked(fetchAIResponse).mock.calls.map(([params]) => params.userMessage);

    it("sends only the current conversation's lines", async () => {
      const result = await recordEarlierMeetingThenRollOver();
      act(() => {
        result.current.addMeetingTranscript("Current meeting line", undefined, "system");
      });

      await act(async () => {
        await result.current.submitWithMeetingContext("Summarize");
      });

      const prompt = sentUserMessages().find((m) => m.includes("## Your Request: Summarize"));
      expect(prompt).toContain("Guest: Current meeting line");
      expect(prompt).not.toContain("Earlier meeting line");
    });

    it("sends the bare action when the new conversation has no lines yet", async () => {
      const result = await recordEarlierMeetingThenRollOver();

      await act(async () => {
        await result.current.submitWithMeetingContext("Summarize");
      });

      expect(sentUserMessages()).toEqual(["Summarize"]);
    });
  });

  it("reports transcript loss once the unsaved tail stops shrinking", async () => {
    const writeFailure = new Error("SQLITE_BUSY");
    vi.mocked(saveConversation).mockRejectedValue(writeFailure);
    vi.mocked(appendMessagesToConversation).mockRejectedValue(writeFailure);

    const { result } = renderHook(() => useCompletion(), {
      wrapper: strictModeWrapper,
    });

    // useCompletion.ts's AUTOSAVE_FAILURE_REPORT_THRESHOLD is 3 consecutive
    // autosave failures. One extra attempt beyond that confirms the report
    // fires exactly once, not on every failure past the threshold.
    for (let i = 0; i < 4; i++) {
      act(() => {
        result.current.addMeetingTranscript(`Segment ${i + 1}`);
      });
      // Splitting the add and the flush into separate `act` calls is
      // load-bearing (Task 1): a combined async act leaves the commit
      // un-flushed, so meetingTranscriptLengthRef lags and the flush is a
      // no-op — the failure counter would never reach the threshold.
      await act(async () => {
        await result.current.flushUnsavedMeetingTranscript();
      });
    }

    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("does not spend the report on a failure that repairs itself", async () => {
    const writeFailure = new Error("SQLITE_BUSY");
    const savedConversation = {
      id: "conversation-1",
      title: "Segment 3",
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    };

    // Reject, reject, resolve, reject, reject — queued on BOTH mocks. The
    // write arm switches from saveConversation to appendMessagesToConversation
    // the moment persistedMessageCountRef advances past 0 (useCompletion.ts:340),
    // which happens on the first success here (the 3rd call overall). Queueing
    // this sequence on saveConversation alone would let calls 4-5 land on a
    // freely-resolving appendMessagesToConversation, making this case pass
    // even with the re-arm deleted.
    for (const mockFn of [saveConversation, appendMessagesToConversation]) {
      const mocked = vi.mocked(mockFn);
      mocked.mockRejectedValueOnce(writeFailure);
      mocked.mockRejectedValueOnce(writeFailure);
      mocked.mockResolvedValueOnce(savedConversation as never);
      mocked.mockRejectedValueOnce(writeFailure);
      mocked.mockRejectedValueOnce(writeFailure);
    }

    const { result } = renderHook(() => useCompletion(), {
      wrapper: strictModeWrapper,
    });

    // 5 add+flush cycles walk the mocked sequence exactly as measured:
    // save#1 (reject), save#2 (reject), save#3 (resolve — arm switches),
    // append#1 (reject), append#2 (reject). Only 2 consecutive failures
    // accrue after the mid-sequence success resets the counter — short of
    // the threshold of 3.
    for (let i = 0; i < 5; i++) {
      act(() => {
        result.current.addMeetingTranscript(`Segment ${i + 1}`);
      });
      await act(async () => {
        await result.current.flushUnsavedMeetingTranscript();
      });
    }

    expect(saveConversation).toHaveBeenCalledTimes(3);
    expect(appendMessagesToConversation).toHaveBeenCalledTimes(2);
    expect(toast.error).not.toHaveBeenCalled();
  });

  // Every case above drives addMeetingTranscript (the microphone half) and
  // flushes by hand. Production does neither: guest audio arrives through
  // addSystemAudioTranscript and is persisted by the PERIODIC autosave effect,
  // which no case exercises. That is the exact asymmetry a real call showed -
  // four microphone messages persisted, fifty-seven guest segments did not.
  it("persists guest segments through the periodic autosave", async () => {
    // vi.clearAllMocks() clears call records but NOT queued one-shot
    // behaviours, and the case above leaves unconsumed mockRejectedValueOnce
    // entries on both write mocks. Without this the first autosave here
    // rejects with that leaked SQLITE_BUSY and the case passes on a later
    // write instead of the one it means to observe.
    vi.mocked(saveConversation).mockReset().mockResolvedValue({
      id: "conversation-1",
      title: "Guest line 1",
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    });
    vi.mocked(appendMessagesToConversation).mockReset().mockResolvedValue();

    const { result } = renderHook(() => useCompletion(), {
      wrapper: strictModeWrapper,
    });


    // Two full autosave intervals' worth, with monotonic timestamps the way
    // useMeetingAudio mints them (Date.now() once fetchSTT resolves). No
    // manual flush anywhere - the periodic effect is the subject.
    for (let i = 0; i < 2 * 4; i++) {
      act(() => {
        result.current.addSystemAudioTranscript(`Guest line ${i + 1}`, 5_000 + i);
      });
    }

    await waitFor(() => {
      const writes =
        vi.mocked(saveConversation).mock.calls.length +
        vi.mocked(appendMessagesToConversation).mock.calls.length;
      expect(writes).toBeGreaterThan(0);
    });

    const persisted = [
      ...vi.mocked(saveConversation).mock.calls.flatMap(
        ([conversation]) => conversation.messages
      ),
      ...vi.mocked(appendMessagesToConversation).mock.calls.flatMap(
        ([, , , messages]) => messages
      ),
    ].map((m) => m.content);

    expect(persisted).toContain("Guest line 1");
    expect(persisted).toContain("Guest line 8");
  });

  it("persists new segments when the message list has been reordered newest-first", async () => {
    vi.mocked(saveConversation).mockReset().mockResolvedValue({
      id: "conversation-1",
      title: "Guest line 1",
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    });
    vi.mocked(appendMessagesToConversation).mockReset().mockResolvedValue();

    const { result } = renderHook(() => useCompletion(), {
      wrapper: strictModeWrapper,
    });


    // MessageHistory and Input both render `conversationHistory.sort(...)`,
    // and Array.prototype.sort reorders in place - so displaying the message
    // list rewrites the very array the autosave reads, newest segment first.
    // Reproduce that here after every segment, which is when a re-render would
    // do it in the app.
    const reorderTheWayTheRenderDoes = () =>
      result.current.conversationHistory.sort(
        (a, b) => b.timestamp - a.timestamp
      );

    const addSegments = async (from: number) => {
      for (let i = from; i < from + 4; i++) {
        act(() => {
          result.current.addSystemAudioTranscript(
            `Guest line ${i + 1}`,
            5_000 + i
          );
        });
        reorderTheWayTheRenderDoes();
      }
    };

    // The first save creates the row and writes whatever exists, so it is
    // immune to ordering. Let it settle before the second batch - the append
    // that follows is the one that slices, and the one that loses segments.
    await addSegments(0);
    await waitFor(() => {
      expect(vi.mocked(saveConversation)).toHaveBeenCalled();
    });

    await addSegments(4);
    await waitFor(() => {
      expect(vi.mocked(appendMessagesToConversation)).toHaveBeenCalled();
    });

    const appended = vi
      .mocked(appendMessagesToConversation)
      .mock.calls.flatMap(([, , , messages]) => messages.map((m) => m.content));

    // Slicing by position hands back the already-persisted head instead of the
    // new tail, and INSERT OR IGNORE then discards it without a word.
    expect(appended).toEqual(
      expect.arrayContaining([
        "Guest line 5",
        "Guest line 6",
        "Guest line 7",
        "Guest line 8",
      ])
    );
  });

  // Finding 1 (odoo-contact-picker review): the main window is 600x54 and
  // non-resizable (src-tauri/tauri.conf.json), and grows ONLY through this
  // effect - resizeWindow is never called with `true` from anywhere else in
  // the overlay. ContactPicker's popover used to own its own `open` state,
  // invisible to this effect, so opening it never grew the window around it.
  // isContactPickerOpen is threaded to useOdooTarget/ContactPicker in
  // src/pages/app/components/completion/index.tsx; this test only proves
  // useCompletion's OWN half of that wiring - that flipping the flag this
  // hook exposes actually calls resizeWindow(true), the same way
  // isFilesPopoverOpen already does for Files.tsx. It cannot prove
  // ContactPicker calls setIsContactPickerOpen correctly (pinned separately
  // in odoo-contact-picker.test.tsx) or that the resized window is actually
  // visible on screen - jsdom has no window bounds.
  it("grows the window when the Odoo contact picker opens", () => {
    const { result } = renderHook(() => useCompletion());

    act(() => {
      result.current.setIsContactPickerOpen(true);
    });
    expect(resizeWindow).toHaveBeenCalledWith(true);

    act(() => {
      result.current.setIsContactPickerOpen(false);
    });
    expect(resizeWindow).toHaveBeenLastCalledWith(false);
  });

  // Task 12: the "Logging to" section's height is CONTENT-driven, not
  // flag-driven like every other entry in the resize effect's OR list -
  // adding or removing a target inside an already-open picker never toggles
  // isContactPickerOpen, so without targetCount in the dependency array the
  // window would never be asked to re-apply around the new row. useOdooTarget
  // pushes the count in via setTargetCount (see its own test coverage in
  // useOdooTarget.test.tsx, "Task 12: setTargetCount") - this test only pins
  // useCompletion's own half: that the effect actually re-fires when the
  // count it owns changes, mirroring "grows the window..." above exactly.
  it("re-runs the resize effect when a target is added while the picker is open", () => {
    const { result } = renderHook(() => useCompletion());

    act(() => {
      result.current.setIsContactPickerOpen(true);
    });
    resizeWindow.mockClear();

    act(() => {
      result.current.setTargetCount(2);
    });
    expect(resizeWindow).toHaveBeenCalled();
  });

  it("reuses the established conversation id when a turn is saved", async () => {
    vi.mocked(generateConversationId)
      .mockReturnValueOnce("chat-a")
      .mockReturnValueOnce("chat-b");
    enableProviderGate();
    mockStreamedResponse("ok");

    const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });

    // Capture submit BEFORE the render that establishes the id. Comparing it to
    // itself afterwards would be tautological - the point is that it survives the
    // state change.
    const submitBefore = result.current.submit;

    // Establish an id through a ref-writing path that does not touch submit's deps.
    await act(async () => {
      result.current.addMeetingTranscript("Opening line", undefined, "microphone");
    });
    const established = result.current.currentConversationId;
    expect(established).toBe("chat-a");

    // THE PRECONDITION. The defect only reproduces if submit's useCallback
    // identity survived the render that set the id - otherwise the closure is
    // fresh, it reads the current state, and this degrades into a same-tick test
    // that passes against unfixed code. With APP_CONTEXT hoisted (Step 2a) and
    // addMeetingTranscript touching none of submit's five deps, this holds for
    // the right reason.
    expect(result.current.submit).toBe(submitBefore);

    await act(async () => {
      await result.current.submit("What should I say?");
    });

    // A saved turn must land on the established conversation, not mint "chat-b".
    const savedIds = vi.mocked(saveConversation).mock.calls.map(([c]) => c.id);
    expect(savedIds).not.toContain("chat-b");
    expect(savedIds.at(-1)).toBe("chat-a");
    expect(result.current.currentConversationId).toBe("chat-a");

    // The ref is private, so observe it through a following ref-reading path.
    await act(async () => {
      result.current.addMeetingTranscript("Later line", undefined, "microphone");
    });
    expect(result.current.currentConversationId).toBe("chat-a");
  });

  it("pins the meeting-context mint site to the established id", async () => {
    // NOT a red-then-green test, and the plan should not pretend otherwise:
    // submitWithMeetingContext lists state.currentConversationId in its own deps
    // (:1253), so it re-forms on every id change and its closure is never stale.
    // It also never calls saveCurrentConversation - it has its own inline save at
    // :1218. So it cannot reproduce either defect (a) or (b). This pins the :1080
    // substitution from Task 2 against regression; expect it green from the start.
    vi.mocked(generateConversationId).mockReturnValueOnce("chat-a").mockReturnValueOnce("chat-b");
    enableProviderGate();
    mockStreamedResponse("ok");
    const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });

    await act(async () => {
      result.current.addMeetingTranscript("Opening", undefined, "microphone");
    });
    await act(async () => {
      await result.current.submitWithMeetingContext("summarise");
    });

    expect(result.current.currentConversationId).toBe("chat-a");
  });

  it("mints a fresh id after the conversation is reset", async () => {
    // The guard against a ??= regression pinning the app to one conversation.
    vi.mocked(generateConversationId).mockReturnValueOnce("chat-a").mockReturnValueOnce("chat-b");
    const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });

    await act(async () => {
      result.current.addMeetingTranscript("First meeting", undefined, "microphone");
    });
    expect(result.current.currentConversationId).toBe("chat-a");

    await act(async () => {
      await result.current.startNewConversation();
    });
    await act(async () => {
      result.current.addMeetingTranscript("Second meeting", undefined, "microphone");
    });

    expect(result.current.currentConversationId).toBe("chat-b");
  });

  it("announces a fresh meeting capture, even with an empty conversation", async () => {
    const events = recordCaptureEvents();
    const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });

    await act(async () => {
      result.current.setEnableVAD(true);
    });

    await waitFor(() => expect(events.seen).toEqual(["meetingCaptureStarted"]));
    events.stop();
  });

  describe("a meeting capture that opens long after the last line", () => {
    // Only Date is faked: waitFor and the save queue still need real timers.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 9, 2, 12, 0));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    async function recordOneMeetingThenReopenAfter(gapMs: number) {
      vi.mocked(generateConversationId).mockReturnValueOnce("chat-a").mockReturnValueOnce("chat-b");
      const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });

      act(() => {
        result.current.setEnableVAD(true);
      });
      act(() => {
        result.current.addMeetingTranscript("First meeting", undefined, "microphone");
      });
      expect(result.current.currentConversationId).toBe("chat-a");
      act(() => {
        result.current.setEnableVAD(false);
      });

      vi.setSystemTime(Date.now() + gapMs);
      await act(async () => {
        result.current.setEnableVAD(true);
      });
      act(() => {
        result.current.addMeetingTranscript("Next line", undefined, "microphone");
      });
      return result;
    }

    it("starts a new conversation, so one conversation never spans two meetings", async () => {
      // The incident: a meeting on Fri 12:41, the app left open, and Monday's
      // call appended to Friday's conversation - inheriting its title,
      // summary and transcript download.
      const result = await recordOneMeetingThenReopenAfter(NEW_CONVERSATION_GAP_MS + 60_000);
      expect(result.current.currentConversationId).toBe("chat-b");
      expect(result.current.conversationHistory.map((m) => m.content)).toEqual(["Next line"]);
    });

    it("keeps the conversation when the capture reopens within the gap", async () => {
      // Meeting detection flaps (meeting-ended, then meeting-detected again
      // minutes later) and users pause the mic: both are the same meeting.
      const result = await recordOneMeetingThenReopenAfter(NEW_CONVERSATION_GAP_MS / 2);
      expect(result.current.currentConversationId).toBe("chat-a");
      expect(result.current.conversationHistory).toHaveLength(2);
    });

    it("starts a new conversation for a call that opens two minutes after the last line", async () => {
      // 2026-11-16: an 8:00 call ended 8:40, the next call opened 9:03, and it
      // joined the first call's conversation - and its Odoo contact.
      const result = await recordOneMeetingThenReopenAfter(2 * 60_000);
      expect(result.current.currentConversationId).toBe("chat-b");
      expect(result.current.conversationHistory.map((m) => m.content)).toEqual(["Next line"]);
    });

    it("keeps the conversation when the capture reopens 30 seconds after the last line", async () => {
      const result = await recordOneMeetingThenReopenAfter(30_000);
      expect(result.current.currentConversationId).toBe("chat-a");
      expect(result.current.conversationHistory).toHaveLength(2);
    });

    it("measures the gap from the last meeting line, not a later question to the AI", async () => {
      // A follow-up question after the meeting is stored role "user" too, with
      // its own timestamp. Counting it would keep the next meeting in this one.
      vi.mocked(generateConversationId).mockReturnValueOnce("chat-a").mockReturnValueOnce("chat-b");
      enableProviderGate();
      mockStreamedResponse("ok");
      const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });
      const meetingEndedAt = Date.now();

      act(() => {
        result.current.setEnableVAD(true);
      });
      act(() => {
        result.current.addMeetingTranscript("First meeting", undefined, "microphone");
      });
      act(() => {
        result.current.setEnableVAD(false);
      });

      // Asked inside the gap, so the reopen below is under the gap from the
      // question but over it from the meeting line.
      vi.setSystemTime(meetingEndedAt + NEW_CONVERSATION_GAP_MS - 10_000);
      await act(async () => {
        await result.current.submit("What did we agree on?");
      });
      expect(result.current.currentConversationId).toBe("chat-a");

      vi.setSystemTime(meetingEndedAt + NEW_CONVERSATION_GAP_MS + 10_000);
      await act(async () => {
        result.current.setEnableVAD(true);
      });
      act(() => {
        result.current.addMeetingTranscript("Next line", undefined, "microphone");
      });

      expect(result.current.currentConversationId).toBe("chat-b");
      expect(result.current.conversationHistory.map((m) => m.content)).toEqual(["Next line"]);
    });

    it("starts a new conversation after a chat that had no meeting in it", async () => {
      vi.mocked(generateConversationId).mockReturnValueOnce("chat-a").mockReturnValueOnce("chat-b");
      enableProviderGate();
      mockStreamedResponse("ok");
      const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });

      await act(async () => {
        await result.current.submit("Draft a LinkedIn post");
      });
      expect(result.current.currentConversationId).toBe("chat-a");

      vi.setSystemTime(Date.now() + NEW_CONVERSATION_GAP_MS + 60_000);
      await act(async () => {
        result.current.setEnableVAD(true);
      });
      act(() => {
        result.current.addMeetingTranscript("Next line", undefined, "microphone");
      });

      expect(result.current.currentConversationId).toBe("chat-b");
    });

    it("a chat with no meeting line still splits on its last message's age", async () => {
      enableProviderGate();
      mockStreamedResponse("ok");
      const events = recordCaptureEvents();
      const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });
      const askedAt = Date.now();

      await act(async () => {
        await result.current.submit("Draft a LinkedIn post");
      });

      vi.setSystemTime(askedAt + NEW_CONVERSATION_GAP_MS + 1_000);
      await act(async () => {
        result.current.setEnableVAD(true);
      });

      await waitFor(() => expect(events.seen).toContain("meetingCaptureStarted"));
      expect(events.seen.filter((e) => e === "newConversationStarted")).toHaveLength(1);
      events.stop();
    });

    it("announces the next meeting only after the rollover has started its conversation", async () => {
      const events = recordCaptureEvents();
      const result = await recordOneMeetingThenReopenAfter(NEW_CONVERSATION_GAP_MS + 60_000);

      await waitFor(() =>
        expect(events.seen).toEqual([
          "meetingCaptureStarted",
          "newConversationStarted",
          "meetingCaptureStarted",
        ])
      );
      // The session-wide transcript still holds the first meeting. It must not
      // block the announcement (spec, "When it runs", condition 3).
      expect(result.current.meetingTranscript.length).toBeGreaterThan(0);
      events.stop();
    });

    // 2026-11-19: the panel showed 960 segments, every meeting since launch,
    // for a conversation of 78 lines.
    it("shows only the new meeting's lines once it rolls over", async () => {
      const result = await recordOneMeetingThenReopenAfter(NEW_CONVERSATION_GAP_MS + 60_000);
      expect(result.current.meetingTranscript).toHaveLength(2);
      expect(result.current.currentMeetingTranscript.map((e) => e.original)).toEqual([
        "Next line",
      ]);
    });

    it("shows both halves of a meeting that resumes within the gap", async () => {
      const result = await recordOneMeetingThenReopenAfter(NEW_CONVERSATION_GAP_MS / 2);
      expect(result.current.currentMeetingTranscript.map((e) => e.original)).toEqual([
        "First meeting",
        "Next line",
      ]);
    });

    it("does not reopen the panel on the last meeting before the next one says anything", async () => {
      vi.mocked(generateConversationId).mockReturnValueOnce("chat-a").mockReturnValueOnce("chat-b");
      const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });
      act(() => {
        result.current.setEnableVAD(true);
      });
      act(() => {
        result.current.addMeetingTranscript("First meeting", undefined, "microphone");
      });
      act(() => {
        result.current.setEnableVAD(false);
      });

      vi.setSystemTime(Date.now() + NEW_CONVERSATION_GAP_MS + 60_000);
      await act(async () => {
        result.current.setEnableVAD(true);
      });
      await waitFor(() => expect(result.current.currentConversationId).toBeNull());

      expect(result.current.isPopoverOpen).toBe(false);
    });

    it("does not announce a capture that resumes the same meeting", async () => {
      const events = recordCaptureEvents();
      await recordOneMeetingThenReopenAfter(NEW_CONVERSATION_GAP_MS / 2);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(events.seen).toEqual(["meetingCaptureStarted"]);
      events.stop();
    });
  });

  it("keeps state.currentConversationId populated after a chat-only turn", async () => {
    // The setState mirror at :882/:1080. If it stops firing, every enqueue falls to
    // useMeetingLog's getActiveConversationId() recovery and writes the
    // conversation_id IS NULL rows the merged page then has to render.
    //
    // Deliberately NO mockStreamedResponse: beforeEach installs an empty generator,
    // so fullResponse is empty, the save block at :1000 is skipped, and
    // saveCurrentConversation never runs. That leaves the :882 mirror as the ONLY
    // writer of state.currentConversationId - so deleting the mirror fails this
    // test. With a streamed response, :1495 would set it and the test would pass
    // with the mirror gone.
    enableProviderGate();
    const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });

    await act(async () => {
      await result.current.submit("hello");
    });

    expect(result.current.currentConversationId).toBe("conversation-1");
  });

  it("mints a fresh id after the delete fallback resets the conversation", async () => {
    // The other reset path (:1570-1583): the conversationDeleted listener clears
    // the refs and calls startNewConversation. Its detail is a BARE ID STRING,
    // not { id } - see useHistory.ts:167-171.
    vi.mocked(generateConversationId).mockReturnValueOnce("chat-a").mockReturnValueOnce("chat-b");
    const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });

    await act(async () => {
      result.current.addMeetingTranscript("First meeting", undefined, "microphone");
    });
    expect(result.current.currentConversationId).toBe("chat-a");

    await act(async () => {
      window.dispatchEvent(new CustomEvent("conversationDeleted", { detail: "chat-a" }));
    });
    await act(async () => {
      result.current.addMeetingTranscript("After the delete", undefined, "microphone");
    });

    expect(result.current.currentConversationId).toBe("chat-b");
  });

  it("announces conversationLoaded when another conversation is opened, not the same one", async () => {
    // useGoogleMeetingCapture drops an in-flight snapshot on this event; without
    // it the result flushes onto whichever conversation was just opened.
    const seen: string[] = [];
    const onLoaded = () => seen.push(String(result.current.currentConversationId));
    window.addEventListener("conversationLoaded", onLoaded);
    const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });
    try {
      await act(async () => {
        await result.current.loadConversation({ ...EXISTING_CONVERSATION, id: "chat-b" });
      });
      // Fired before the new id commits, so a listener still sees the old one.
      expect(seen).toEqual(["null"]);
      await act(async () => {
        await result.current.loadConversation({ ...EXISTING_CONVERSATION, id: "chat-b" });
      });
      expect(seen).toEqual(["null"]);
    } finally {
      window.removeEventListener("conversationLoaded", onLoaded);
    }
  });

  it("carries speaker and audioSource onto diarized batch messages", async () => {
    const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });

    await act(async () => {
      result.current.addMeetingTranscriptEntries([
        { original: "Guest line", timestamp: 1, audioSource: "system", speaker: { speakerId: "diarization_A", speakerLabel: "Sarah Chen" } },
        { original: "My line", timestamp: 2, audioSource: "microphone" },
      ]);
    });

    const history = result.current.conversationHistory;
    expect(history.at(-2)).toMatchObject({ audioSource: "system", speaker: { speakerId: "diarization_A", speakerLabel: "Sarah Chen" } });
    expect(history.at(-1)).toMatchObject({ audioSource: "microphone" });
  });

  it("patches the cached title when the other window renames a conversation", async () => {
    // No enableProviderGate/mockStreamedResponse: submit is never called here, and
    // enableProviderGate mutates a mock the beforeEach comment (:129-135) keeps clean.
    const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });

    // The meta cache is only populated by a successful save, so do one first.
    await act(async () => {
      result.current.addMeetingTranscript("Opening", undefined, "microphone");
    });
    await act(async () => {
      await result.current.flushUnsavedMeetingTranscript();
    });
    const id = result.current.currentConversationId!;

    await act(async () => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: CONVERSATION_RENAMED_KEY,
          newValue: JSON.stringify({ id, title: "Renamed by hand", timestamp: Date.now() }),
        })
      );
    });

    // The next append must carry the new title, not the cached old one.
    await act(async () => {
      result.current.addMeetingTranscript("Another line", undefined, "microphone");
    });
    await act(async () => {
      await result.current.flushUnsavedMeetingTranscript();
    });

    // appendMessagesToConversation(conversationId, title, updatedAt, newMessages)
    // is positional - the title is [1], not a `.title` property.
    const lastAppend = vi.mocked(appendMessagesToConversation).mock.calls.at(-1);
    expect(lastAppend?.[1]).toBe("Renamed by hand");
  });

  it("ignores a rename for a different conversation", async () => {
    // A rename of conversation B must not disturb the overlay's cache for A.
    // Nulling it here would send the next autosave into the re-read branch, where
    // getConversationById cannot distinguish a failed read from a missing row.
    const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });

    await act(async () => {
      result.current.addMeetingTranscript("Opening", undefined, "microphone");
    });
    await act(async () => {
      await result.current.flushUnsavedMeetingTranscript();
    });
    const originalTitle = vi.mocked(saveConversation).mock.calls.at(-1)?.[0].title;

    await act(async () => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: CONVERSATION_RENAMED_KEY,
          newValue: JSON.stringify({ id: "some-other-conversation", title: "Not mine", timestamp: Date.now() }),
        })
      );
    });

    await act(async () => {
      result.current.addMeetingTranscript("Another line", undefined, "microphone");
    });
    await act(async () => {
      await result.current.flushUnsavedMeetingTranscript();
    });

    const lastAppend = vi.mocked(appendMessagesToConversation).mock.calls.at(-1);
    expect(lastAppend?.[1]).toBe(originalTitle);
  });

  it("does not throw when the renamed-elsewhere payload is the literal string \"null\"", async () => {
    // JSON.parse("null") succeeds and returns JS null - a legitimate localStorage
    // value, not a parse failure - so the try/catch around JSON.parse alone
    // does not guard the destructure that follows it. Pin that the handler
    // survives this and leaves the cached title untouched.
    const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });

    await act(async () => {
      result.current.addMeetingTranscript("Opening", undefined, "microphone");
    });
    await act(async () => {
      await result.current.flushUnsavedMeetingTranscript();
    });
    const originalTitle = vi.mocked(saveConversation).mock.calls.at(-1)?.[0].title;

    expect(() => {
      act(() => {
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: CONVERSATION_RENAMED_KEY,
            newValue: "null",
          })
        );
      });
    }).not.toThrow();

    await act(async () => {
      result.current.addMeetingTranscript("Another line", undefined, "microphone");
    });
    await act(async () => {
      await result.current.flushUnsavedMeetingTranscript();
    });

    const lastAppend = vi.mocked(appendMessagesToConversation).mock.calls.at(-1);
    expect(lastAppend?.[1]).toBe(originalTitle);
  });

  describe("the recording stop", () => {
    function micOn() {
      const hook = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });
      act(() => {
        hook.result.current.setEnableVAD(true);
      });
      return hook;
    }

    it("closing the mic flushes the unsaved transcript once", async () => {
      const { result } = micOn();
      act(() => {
        result.current.addMeetingTranscript("One line", undefined, "microphone");
      });
      expect(saveConversation).not.toHaveBeenCalled();

      act(() => {
        result.current.setEnableVAD(false);
      });

      await waitFor(() => expect(saveConversation).toHaveBeenCalledTimes(1));
    });

    it("mount is no edge", async () => {
      const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });
      await act(async () => {});
      expect(saveConversation).not.toHaveBeenCalled();
      expect(result.current.meetingTranscriptHidden).toBe(false);
    });

    it("a stop and a start in one commit is no edge", async () => {
      const { result } = micOn();
      act(() => {
        result.current.addMeetingTranscript("One line", undefined, "microphone");
      });

      act(() => {
        result.current.setEnableVAD(false);
        result.current.setEnableVAD(true);
      });
      await act(async () => {});

      expect(saveConversation).not.toHaveBeenCalled();
      expect(result.current.meetingTranscriptHidden).toBe(false);
    });

    it("the stop hides the transcript only", async () => {
      const { result } = micOn();
      act(() => {
        result.current.addMeetingTranscript("One line", undefined, "microphone");
      });
      expect(result.current.isPopoverOpen).toBe(true);

      act(() => {
        result.current.setEnableVAD(false);
      });

      expect(result.current.isPopoverOpen).toBe(false);
      expect(result.current.meetingTranscriptHidden).toBe(true);
      await waitFor(() => expect(saveConversation).toHaveBeenCalledTimes(1));
    });

    it("an answer being read survives a stop", async () => {
      const { result } = micOn();
      act(() => {
        result.current.addMeetingTranscript("One line", undefined, "microphone");
        result.current.setResponse("answer");
      });
      expect(result.current.isPopoverOpen).toBe(true);

      act(() => {
        result.current.setEnableVAD(false);
      });

      expect(result.current.isPopoverOpen).toBe(true);
      await waitFor(() => expect(saveConversation).toHaveBeenCalledTimes(1));
    });

    it("a trailing line after the stop does not reopen the panel", async () => {
      const { result } = micOn();
      act(() => {
        result.current.addMeetingTranscript("One line", undefined, "microphone");
      });
      act(() => {
        result.current.setEnableVAD(false);
      });

      act(() => {
        result.current.addMeetingTranscript("Trailing", undefined, "microphone");
      });

      expect(result.current.isPopoverOpen).toBe(false);
      await waitFor(() => expect(saveConversation).toHaveBeenCalled());
    });

    it("starting again clears the hide", async () => {
      const { result } = micOn();
      act(() => {
        result.current.addMeetingTranscript("One line", undefined, "microphone");
      });
      act(() => {
        result.current.setEnableVAD(false);
      });
      expect(result.current.meetingTranscriptHidden).toBe(true);

      await act(async () => {
        result.current.setEnableVAD(true);
      });

      expect(result.current.meetingTranscriptHidden).toBe(false);
      expect(result.current.isPopoverOpen).toBe(true);
    });

    it("a stop starts no conversation", async () => {
      const { result } = micOn();
      act(() => {
        result.current.addMeetingTranscript("One line", undefined, "microphone");
      });
      const id = result.current.currentConversationId;
      const events = recordCaptureEvents();

      act(() => {
        result.current.setEnableVAD(false);
      });
      await waitFor(() => expect(saveConversation).toHaveBeenCalledTimes(1));

      expect(events.seen).not.toContain("newConversationStarted");
      expect(result.current.currentConversationId).toBe(id);
      events.stop();
    });

    // "meetingOver" clears the Odoo contact (useOdooTarget). Same test as the
    // rollover: more than NEW_CONVERSATION_GAP_MS since the last meeting line.
    describe("the meeting is over", () => {
      beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        vi.setSystemTime(new Date(2026, 10, 19, 10, 11));
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      function countMeetingOver() {
        let n = 0;
        const on = () => (n += 1);
        window.addEventListener("meetingOver", on);
        return {
          count: () => n,
          stop: () => window.removeEventListener("meetingOver", on),
        };
      }
      const after = (ms: number) =>
        act(async () => {
          vi.advanceTimersByTime(ms);
        });

      it("is announced once the mic has stayed closed past the gap", async () => {
        const seen = countMeetingOver();
        const { result } = micOn();
        act(() => {
          result.current.addMeetingTranscript("Take care. Bye.", undefined, "microphone");
        });
        act(() => {
          result.current.setEnableVAD(false);
        });

        await after(NEW_CONVERSATION_GAP_MS - 1000);
        expect(seen.count()).toBe(0);
        await after(2000);
        expect(seen.count()).toBe(1);
        // The conversation stays, for a recap.
        expect(result.current.currentMeetingTranscript).toHaveLength(1);
        seen.stop();
      });

      it("is not announced when the mic reopens within the gap", async () => {
        const seen = countMeetingOver();
        const { result } = micOn();
        act(() => {
          result.current.addMeetingTranscript("One line", undefined, "microphone");
        });
        act(() => {
          result.current.setEnableVAD(false);
        });
        await after(NEW_CONVERSATION_GAP_MS / 2);
        act(() => {
          result.current.setEnableVAD(true);
        });

        await after(NEW_CONVERSATION_GAP_MS * 2);
        expect(seen.count()).toBe(0);
        seen.stop();
      });

      it("is not announced for a capture that recorded nothing", async () => {
        const seen = countMeetingOver();
        const { result } = micOn();
        act(() => {
          result.current.setEnableVAD(false);
        });

        await after(NEW_CONVERSATION_GAP_MS * 2);
        expect(seen.count()).toBe(0);
        seen.stop();
      });

      it("waits out the gap from a line that lands after the stop", async () => {
        const seen = countMeetingOver();
        const { result } = micOn();
        act(() => {
          result.current.addMeetingTranscript("One line", undefined, "microphone");
        });
        act(() => {
          result.current.setEnableVAD(false);
        });
        await after(10_000);
        act(() => {
          result.current.addMeetingTranscript("Trailing", undefined, "microphone");
        });

        await after(NEW_CONVERSATION_GAP_MS - 9_000); // 61 s after the stop
        expect(seen.count()).toBe(0);
        await after(10_000);
        expect(seen.count()).toBe(1);
        seen.stop();
      });

      it("is not announced at launch, before any capture", async () => {
        const seen = countMeetingOver();
        const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });
        await act(async () => {
          await result.current.loadConversation({
            id: "old-meeting",
            title: "Old meeting",
            messages: [
              {
                id: "m1",
                role: "user",
                content: "Last week",
                timestamp: Date.now() - 7 * 86_400_000,
                audioSource: "microphone",
              },
            ],
            createdAt: 1,
            updatedAt: 1,
          });
        });

        await after(NEW_CONVERSATION_GAP_MS * 2);
        expect(seen.count()).toBe(0);
        seen.stop();
      });
    });

    // meeting_conversation_id: the Meetings page refuses a send for the
    // conversation it names, so it must name the conversation while a meeting
    // can still add lines to it, and nothing otherwise.
    describe("the meeting key", () => {
      let store: Map<string, string>;
      beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        vi.setSystemTime(new Date(2026, 10, 19, 10, 11));
        store = new Map();
        vi.mocked(localStorage.setItem).mockImplementation((k, v) => {
          store.set(k, v);
        });
        vi.mocked(localStorage.removeItem).mockImplementation((k) => {
          store.delete(k);
        });
        vi.mocked(localStorage.getItem).mockImplementation((k) => store.get(k) ?? null);
      });
      afterEach(() => {
        vi.mocked(localStorage.setItem).mockReset();
        vi.mocked(localStorage.removeItem).mockReset();
        vi.mocked(localStorage.getItem).mockReset();
        // A failed test can leave a queued deferred unconsumed.
        vi.mocked(appendMessagesToConversation).mockReset();
        vi.useRealTimers();
      });

      const G = NEW_CONVERSATION_GAP_MS;
      const key = () => store.get(STORAGE_KEYS.MEETING_CONVERSATION_ID) ?? null;
      const after = (ms: number) =>
        act(async () => {
          vi.advanceTimersByTime(ms);
        });
      const settle = () =>
        act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
      const line = (
        result: { current: ReturnType<typeof useCompletion> },
        text = "A line"
      ) =>
        act(() => {
          result.current.addMeetingTranscript(text, undefined, "microphone");
        });
      const stop = (result: { current: ReturnType<typeof useCompletion> }) =>
        act(() => {
          result.current.setEnableVAD(false);
        });
      function deferred() {
        let resolve!: () => void;
        const promise = new Promise<void>((r) => (resolve = r));
        return { promise, resolve };
      }

      it("keys the conversation while capturing and through the stop", async () => {
        const { result } = micOn();
        expect(key()).toBeNull();
        line(result);
        expect(key()).toBe("conversation-1");
        stop(result);
        expect(key()).toBe("conversation-1");
        await after(G - 1000);
        expect(key()).toBe("conversation-1");
      });

      it("releases the key at the over point", async () => {
        const { result } = micOn();
        line(result);
        stop(result);
        expect(key()).toBe("conversation-1");
        await after(G + 1000);
        await settle();
        expect(key()).toBeNull();
        expect(saveConversation).toHaveBeenCalled();
      });

      it("holds the key until the over-point save lands", async () => {
        const { result } = micOn();
        line(result, "One line");
        stop(result);
        await settle();
        await after(10_000);
        const save = deferred();
        vi.mocked(appendMessagesToConversation).mockReturnValueOnce(save.promise);
        line(result, "Trailing");
        await after(G + 1000);
        await settle();
        expect(appendMessagesToConversation).toHaveBeenCalledTimes(1);
        expect(key()).toBe("conversation-1");

        await act(async () => save.resolve());
        await settle();
        expect(key()).toBeNull();
        expect(vi.mocked(appendMessagesToConversation).mock.calls[0][3]).toEqual([
          expect.objectContaining({ content: "Trailing" }),
        ]);
      });

      it("a line during the over-point save re-arms the check", async () => {
        const { result } = micOn();
        line(result, "One line");
        stop(result);
        await settle();
        await after(10_000);
        const save = deferred();
        vi.mocked(appendMessagesToConversation).mockReturnValueOnce(save.promise);
        line(result, "Trailing");
        await after(G + 1000);
        await settle();
        expect(appendMessagesToConversation).toHaveBeenCalledTimes(1);

        line(result, "Late");
        expect(key()).toBe("conversation-1");
        await act(async () => save.resolve());
        await settle();
        // "Late" is still unsaved, so the check runs again rather than release.
        expect(key()).toBe("conversation-1");

        await after(G + 1000);
        await settle();
        expect(key()).toBeNull();
      });

      it("keys an id first assigned by a line appended after the stop", async () => {
        const { result } = micOn();
        stop(result);
        await after(2_000);
        line(result);
        expect(key()).toBe("conversation-1");
      });

      it("follows the id to a loaded conversation during capture", async () => {
        const { result } = micOn();
        line(result);
        await act(async () => {
          await result.current.loadConversation({
            id: "loaded",
            title: "Loaded",
            messages: [],
            createdAt: 1,
            updatedAt: 1,
          });
        });
        expect(key()).toBe("loaded");
      });

      it("keeps the key when the over-point save fails", async () => {
        vi.mocked(saveConversation).mockRejectedValue(new Error("disk"));
        const { result } = micOn();
        line(result);
        stop(result);
        await after(G + 1000);
        await settle();
        // The stop flush and the over-point flush both tried and failed.
        expect(saveConversation).toHaveBeenCalledTimes(2);
        expect(key()).toBe("conversation-1");
      });

      it("releases a chat that was open during a silent capture", async () => {
        // One hook: micOn() would render a second one without the loaded chat.
        const { result } = renderHook(() => useCompletion(), { wrapper: strictModeWrapper });
        await act(async () => {
          await result.current.loadConversation({
            id: "chat-1",
            title: "Chat",
            messages: [
              { id: "typed", role: "user", content: "A typed question", timestamp: Date.now() },
            ],
            createdAt: 1,
            updatedAt: 1,
          });
        });
        act(() => {
          result.current.setEnableVAD(true);
        });
        expect(key()).toBe("chat-1");

        stop(result);
        await after(G + 1000);
        await settle();
        expect(key()).toBeNull();
      });

      it("a new conversation after the stop releases the key", async () => {
        const { result } = micOn();
        line(result);
        stop(result);
        expect(key()).toBe("conversation-1");
        await act(() => result.current.startNewConversation());
        expect(key()).toBeNull();
      });

      it("loading another conversation after the stop releases the key", async () => {
        const { result } = micOn();
        line(result);
        stop(result);
        expect(key()).toBe("conversation-1");
        await act(async () => {
          await result.current.loadConversation({
            id: "other",
            title: "Other",
            messages: [],
            createdAt: 1,
            updatedAt: 1,
          });
        });
        expect(key()).toBeNull();
        await after(G * 2);
        await settle();
        expect(key()).toBeNull();
      });

      it("follows the id to a new conversation during capture", async () => {
        const { result } = micOn();
        line(result);
        expect(key()).toBe("conversation-1");
        await act(() => result.current.startNewConversation());
        expect(key()).toBeNull();
        vi.mocked(generateConversationId).mockReturnValueOnce("conversation-2");
        line(result);
        expect(key()).toBe("conversation-2");
      });

      it("the rollover releases the old conversation", async () => {
        const { result } = micOn();
        line(result);
        await after(30_000);
        stop(result);
        await after(31_000);
        expect(key()).toBe("conversation-1");
        act(() => {
          result.current.setEnableVAD(true);
        });
        await settle();
        expect(key()).toBeNull();
        vi.mocked(generateConversationId).mockReturnValueOnce("conversation-2");
        line(result);
        expect(key()).toBe("conversation-2");
      });

      it("keeps the key through a long silence while capturing", async () => {
        const { result } = micOn();
        line(result);
        await after(G * 3);
        await settle();
        expect(key()).toBe("conversation-1");
      });

      it("a line after the over point re-keys and re-arms the check", async () => {
        const { result } = micOn();
        line(result);
        stop(result);
        await after(G + 1000);
        await settle();
        expect(key()).toBeNull();

        line(result, "Afterthought");
        expect(key()).toBe("conversation-1");
        await after(G + 1000);
        await settle();
        expect(key()).toBeNull();
      });

      it("a capture restart during the over-point flush keeps the new meeting keyed", async () => {
        const { result } = micOn();
        line(result, "One line");
        stop(result);
        await settle();
        await after(10_000);
        const save = deferred();
        vi.mocked(appendMessagesToConversation).mockReturnValueOnce(save.promise);
        line(result, "Trailing");
        await after(G + 1000);
        expect(appendMessagesToConversation).toHaveBeenCalledTimes(1);
        expect(key()).toBe("conversation-1");

        act(() => {
          result.current.setEnableVAD(true);
        });
        await act(async () => save.resolve());
        await settle();
        vi.mocked(generateConversationId).mockReturnValueOnce("conversation-2");
        line(result);
        expect(key()).toBe("conversation-2");
      });

      it("clears a stale key on mount", () => {
        store.set(STORAGE_KEYS.MEETING_CONVERSATION_ID, "stale");
        renderHook(() => useCompletion(), { wrapper: strictModeWrapper });
        expect(key()).toBeNull();
      });
    });
  });

  describe("the answer scroll", () => {
    it("follows a streaming answer only while the reader is at its bottom", () => {
      vi.mocked(getResponseSettings).mockReturnValue({ autoScroll: true } as never);
      try {
        const geom = { scrollTop: 0, scrollHeight: 1000, clientHeight: 300 };
        const set = (v: number) => {
          geom.scrollTop = Math.max(0, Math.min(v, geom.scrollHeight - geom.clientHeight));
        };
        const root = document.createElement("div");
        const viewport = document.createElement("div");
        viewport.setAttribute("data-radix-scroll-area-viewport", "");
        root.appendChild(viewport);
        Object.defineProperties(viewport, {
          scrollTop: { get: () => geom.scrollTop, set },
          scrollHeight: { get: () => geom.scrollHeight },
          clientHeight: { get: () => geom.clientHeight },
        });
        viewport.scrollTo = ((o: ScrollToOptions) => set(o.top ?? 0)) as typeof viewport.scrollTo;

        const { result } = renderHook(() => useCompletion());
        result.current.scrollAreaRef.current = root;

        act(() => result.current.setResponse("one"));
        expect(geom.scrollTop).toBe(700);

        geom.scrollHeight = 1100;
        act(() => result.current.setResponse("one two"));
        expect(geom.scrollTop).toBe(800);

        geom.scrollTop = 200; // the reader scrolls up to the start
        geom.scrollHeight = 1200;
        act(() => result.current.setResponse("one two three"));
        expect(geom.scrollTop).toBe(200);

        // The next answer starts at its newest text again.
        act(() => result.current.setResponse(""));
        geom.scrollTop = 0;
        geom.scrollHeight = 900;
        act(() => result.current.setResponse("next"));
        expect(geom.scrollTop).toBe(600);
      } finally {
        vi.mocked(getResponseSettings).mockReturnValue({ autoScroll: false } as never);
      }
    });
  });

  describe("split and stale saves", () => {
    function deferred<T = void>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((r) => (resolve = r));
      return { promise, resolve };
    }
    type Hook = { current: ReturnType<typeof useCompletion> };
    const render = () => renderHook(() => useCompletion(), { wrapper: strictModeWrapper });
    const line = (result: Hook, text: string) =>
      act(() => {
        result.current.addMeetingTranscript(text, undefined, "system");
      });
    const flush = (result: Hook) =>
      act(async () => {
        await result.current.flushUnsavedMeetingTranscript();
      });
    const split = async (result: Hook) => {
      let snapshot!: SplitSnapshot;
      await act(async () => {
        snapshot = await result.current.startNewConversation();
      });
      return snapshot;
    };
    // A1 saved, A2 not: the split's flush takes the append path.
    async function oneSavedOneNot() {
      const hook = render();
      line(hook.result, "A1");
      await flush(hook.result);
      line(hook.result, "A2");
      return hook.result;
    }
    const contents = (messages: { content: string }[]) => messages.map((m) => m.content);

    it("resolves to A's state and the next generation", async () => {
      vi.mocked(generateConversationId).mockReturnValueOnce("chat-0").mockReturnValueOnce("chat-a");
      const { result } = render();
      line(result, "Earlier");
      const first = await split(result);
      expect(first.conversationId).toBe("chat-0");

      line(result, "A1");
      const snapshot = await split(result);
      expect(snapshot.conversationId).toBe("chat-a");
      expect(contents(snapshot.messages)).toEqual(["A1"]);
      expect([...snapshot.persistedIds]).toEqual([snapshot.messages[0].id]);
      expect(snapshot.transcriptStart).toBe(1);
      expect(snapshot.generation).toBe(first.generation + 1);
    });

    it("hands back a line that lands while the flush is in flight", async () => {
      const result = await oneSavedOneNot();
      const append = deferred();
      vi.mocked(appendMessagesToConversation).mockReturnValueOnce(append.promise);
      let pending!: Promise<SplitSnapshot>;
      await act(async () => {
        pending = result.current.startNewConversation();
      });
      expect(appendMessagesToConversation).toHaveBeenCalledTimes(1);
      line(result, "A3");

      let snapshot!: SplitSnapshot;
      await act(async () => {
        append.resolve();
        snapshot = await pending;
      });
      expect(contents(snapshot.messages)).toEqual(["A1", "A2", "A3"]);
    });

    it("with requireSaved, a failed flush rejects and leaves A current", async () => {
      const result = await oneSavedOneNot();
      vi.mocked(appendMessagesToConversation).mockRejectedValueOnce(new Error("SQLITE_BUSY"));
      const events = recordCaptureEvents();

      await act(async () => {
        await expect(
          result.current.startNewConversation({ requireSaved: true })
        ).rejects.toThrow("Meeting transcript flush failed");
      });

      expect(result.current.currentConversationId).toBe("conversation-1");
      expect(contents(result.current.conversationHistory)).toEqual(["A1", "A2"]);
      expect(result.current.currentMeetingTranscript.map((e) => e.original)).toEqual(["A1", "A2"]);
      expect(events.seen).not.toContain("newConversationStarted");
      events.stop();
    });

    it("without requireSaved, a failed flush still splits", async () => {
      const result = await oneSavedOneNot();
      vi.mocked(appendMessagesToConversation).mockRejectedValueOnce(new Error("SQLITE_BUSY"));

      await split(result);

      expect(result.current.currentConversationId).toBeNull();
    });

    it("with requireSaved, a line that lands during a flush that works does not fail it", async () => {
      const result = await oneSavedOneNot();
      const append = deferred();
      vi.mocked(appendMessagesToConversation).mockReturnValueOnce(append.promise);
      let pending!: Promise<SplitSnapshot>;
      await act(async () => {
        pending = result.current.startNewConversation({ requireSaved: true });
      });
      expect(appendMessagesToConversation).toHaveBeenCalledTimes(1);
      line(result, "A3");

      await act(async () => {
        append.resolve();
        await pending;
      });
      expect(result.current.currentConversationId).toBeNull();
    });

    describe("getMeetingGap", () => {
      beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date(2026, 11, 21, 10, 0));
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it("gives the last meeting line's time inside the gap, null past it", () => {
        const { result } = render();
        const saidAt = Date.now();
        line(result, "Bye");

        vi.setSystemTime(saidAt + 30_000);
        expect(result.current.getMeetingGap()).toEqual({ endedAt: saidAt });
        vi.setSystemTime(saidAt + 61_000);
        expect(result.current.getMeetingGap()).toBeNull();
      });

      it("is null in a chat with only typed messages", async () => {
        const { result } = render();
        await act(async () => {
          await result.current.loadConversation({
            id: "chat",
            title: "Chat",
            messages: [{ id: "typed", role: "user", content: "Typed", timestamp: Date.now() }],
            createdAt: 1,
            updatedAt: 1,
          });
        });
        expect(result.current.getMeetingGap()).toBeNull();
      });
    });

    describe("an A answer that finishes after the split", () => {
      const pair = [
        expect.objectContaining({ role: "user", content: "Question" }),
        expect.objectContaining({ role: "assistant", content: "Answer" }),
      ];
      const savedIds = () => vi.mocked(saveConversation).mock.calls.map(([c]) => c.id);

      // A has a saved meeting line. Its answer is asked, then the split lands
      // while it streams (or, with holdRead, while its save reads A's title),
      // then B says one line.
      async function answerAcrossSplit({ holdRead = false } = {}) {
        vi.mocked(generateConversationId).mockReturnValueOnce("chat-a").mockReturnValueOnce("chat-b");
        enableProviderGate();
        const { result } = render();
        line(result, "A line");
        await flush(result);
        vi.mocked(saveConversation).mockClear();
        vi.mocked(getConversationById).mockClear();

        const stream = deferred();
        const read = deferred<null>();
        if (holdRead) {
          mockStreamedResponse("Answer");
          vi.mocked(getConversationById).mockReturnValueOnce(read.promise);
        } else {
          vi.mocked(fetchAIResponse).mockImplementation(async function* () {
            await stream.promise;
            yield "Answer";
          } as never);
        }

        let submitted!: Promise<void>;
        await act(async () => {
          submitted = result.current.submit("Question");
        });
        if (holdRead) {
          await waitFor(() => expect(getConversationById).toHaveBeenCalledWith("chat-a"));
        }
        await split(result);
        line(result, "B line");
        await act(async () => {
          stream.resolve();
          read.resolve(null);
          await submitted;
        });
        return result;
      }

      function expectPairAppendedToA(result: Hook) {
        expect(appendMessagesToConversation).toHaveBeenCalledWith(
          "chat-a",
          expect.any(String),
          expect.any(Number),
          pair
        );
        expect(savedIds()).not.toContain("chat-a");
        expect(contents(result.current.conversationHistory)).toEqual(["B line"]);
        expect(result.current.currentConversationId).toBe("chat-b");
      }

      it("appends only the pair to A when the split lands mid-stream", async () => {
        vi.mocked(conversationExists).mockResolvedValue(true);
        const result = await answerAcrossSplit();
        expect(conversationExists).toHaveBeenCalledWith("chat-a");
        expectPairAppendedToA(result);
      });

      it("appends only the pair to A when the split lands during the title read", async () => {
        vi.mocked(conversationExists).mockResolvedValue(true);
        const result = await answerAcrossSplit({ holdRead: true });
        expectPairAppendedToA(result);
      });

      it("creates A with only the pair when A has no row", async () => {
        vi.mocked(conversationExists).mockResolvedValue(false);
        const result = await answerAcrossSplit();
        expect(createConversation).toHaveBeenCalledTimes(1);
        expect(createConversation).toHaveBeenCalledWith(
          expect.objectContaining({ id: "chat-a", messages: pair })
        );
        expect(savedIds()).not.toContain("chat-a");
        expect(contents(result.current.conversationHistory)).toEqual(["B line"]);
        expect(result.current.currentConversationId).toBe("chat-b");
      });

      it("runs the save-failure path and writes nothing for A when the row check fails", async () => {
        vi.mocked(conversationExists).mockRejectedValue(new Error("db unavailable"));
        const result = await answerAcrossSplit();
        expect(result.current.error).toBe("Failed to save conversation. Please try again.");
        expect(appendMessagesToConversation).not.toHaveBeenCalledWith(
          "chat-a",
          expect.anything(),
          expect.anything(),
          expect.anything()
        );
        expect(createConversation).not.toHaveBeenCalled();
        expect(savedIds()).not.toContain("chat-a");
      });
    });

    it("an AI answer's full save in flight across a split does not bring A back", async () => {
      enableProviderGate();
      mockStreamedResponse("Answer");
      const { result } = render();
      const save = deferred<never>();
      vi.mocked(saveConversation).mockReturnValueOnce(save.promise);

      let submitted!: Promise<void>;
      await act(async () => {
        submitted = result.current.submit("Question");
      });
      await waitFor(() =>
        expect(saveConversation).toHaveBeenCalledWith(
          expect.objectContaining({ id: "conversation-1" })
        )
      );
      await split(result);
      vi.mocked(setActiveConversationId).mockClear();
      await act(async () => {
        save.resolve(undefined as never);
        await submitted;
      });

      expect(result.current.currentConversationId).toBeNull();
      expect(result.current.conversationHistory).toEqual([]);
      expect(setActiveConversationId).not.toHaveBeenCalledWith("conversation-1");
    });

    it("a quick action whose save is queued across a split does not bring A back", async () => {
      enableProviderGate();
      mockStreamedResponse("Summary");
      const { result } = render();
      line(result, "A line");
      await flush(result);
      const save = deferred<never>();
      vi.mocked(saveConversation).mockReturnValueOnce(save.promise);

      let submitted!: Promise<void>;
      await act(async () => {
        submitted = result.current.submitWithMeetingContext("Summarize");
      });
      await waitFor(() => expect(saveConversation).toHaveBeenCalledTimes(2));
      await split(result);
      await act(async () => {
        save.resolve(undefined as never);
        await submitted;
      });

      expect(result.current.currentConversationId).toBeNull();
      expect(result.current.conversationHistory).toEqual([]);
    });

    // Submit, then a load lands while the answer's full save is in flight,
    // then the save resolves. The row read for the load predates the pair.
    async function loadDuringAnswerSave(loaded: ChatConversation) {
      enableProviderGate();
      mockStreamedResponse("Answer");
      const { result } = render();
      const save = deferred<never>();
      vi.mocked(saveConversation).mockReturnValueOnce(save.promise);

      let submitted!: Promise<void>;
      await act(async () => {
        submitted = result.current.submit("Question");
      });
      await waitFor(() =>
        expect(saveConversation).toHaveBeenCalledWith(
          expect.objectContaining({ id: "conversation-1" })
        )
      );
      await act(async () => {
        await result.current.loadConversation(loaded);
      });
      await act(async () => {
        save.resolve(undefined as never);
        await submitted;
      });
      return result;
    }

    it("a load of the same conversation during an answer's full save keeps the pair", async () => {
      const result = await loadDuringAnswerSave(EXISTING_CONVERSATION);

      expect(result.current.currentConversationId).toBe("conversation-1");
      expect(contents(result.current.conversationHistory)).toEqual(["Question", "Answer"]);

      mockStreamedResponse("Second answer");
      await act(async () => {
        await result.current.submit("Again");
      });
      const last = vi.mocked(saveConversation).mock.calls.at(-1)![0];
      expect(last.id).toBe("conversation-1");
      expect(contents(last.messages)).toEqual(["Question", "Answer", "Again", "Second answer"]);
    });

    it("a load of another conversation during an answer's full save leaves it out", async () => {
      const result = await loadDuringAnswerSave({
        id: "chat-c",
        title: "Other",
        messages: [{ id: "c1", role: "user", content: "C1", timestamp: 9 }],
        createdAt: 9,
        updatedAt: 9,
      });

      expect(result.current.currentConversationId).toBe("chat-c");
      expect(contents(result.current.conversationHistory)).toEqual(["C1"]);
    });

    it("a normal answer still full-saves and marks its conversation active", async () => {
      enableProviderGate();
      mockStreamedResponse("Answer");
      const { result } = render();
      line(result, "A line");

      await act(async () => {
        await result.current.submit("Question");
      });

      expect(saveConversation).toHaveBeenCalledWith(
        expect.objectContaining({ id: "conversation-1" })
      );
      expect(
        contents(vi.mocked(saveConversation).mock.calls.at(-1)![0].messages)
      ).toEqual(["A line", "Question", "Answer"]);
      expect(setActiveConversationId).toHaveBeenCalledWith("conversation-1");
      expect(result.current.currentConversationId).toBe("conversation-1");
      expect(conversationExists).not.toHaveBeenCalled();
    });

    describe("Same meeting", () => {
      const A_ID = "chat-a";
      const B_ID = "chat-b";
      const A_TITLE = "Call with Dana";
      const TARGETS: TargetsSnapshot = {
        targets: [],
        notion: { picked: true, source: "hand" },
      };
      const MERGE_FAILED = "Couldn't merge into the previous meeting";
      const MERGE_PARTIAL = "Some of this call's lines stayed in a separate meeting";
      const THIRD: ChatConversation = {
        id: "chat-c",
        title: "Other",
        messages: [{ id: "c1", role: "user", content: "C1", timestamp: 9 }],
        createdAt: 9,
        updatedAt: 9,
      };
      const savedIds = () => vi.mocked(saveConversation).mock.calls.map(([c]) => c.id);
      const lastSaved = () => vi.mocked(saveConversation).mock.calls.at(-1)![0];
      const pairOf = (asked: string, answer = "Answer") => [
        expect.objectContaining({ role: "user", content: asked }),
        expect.objectContaining({ role: "assistant", content: answer }),
      ];
      const linesOf = (...texts: string[]) =>
        texts.map((content) => expect.objectContaining({ content }));

      // A has one saved line, A1. Then: 1. a clean card store; 2. B's
      // auto-recording starts; 3. A's read resolves A's row, and only A's;
      // 4. a real split, by default the plain one. Each stale case below
      // changes one thing from a merge that passes.
      async function armMerge(doSplit: (result: Hook) => Promise<SplitSnapshot> = split) {
        vi.mocked(generateConversationId)
          .mockReturnValueOnce(A_ID)
          .mockReturnValueOnce(B_ID);
        const { result } = render();
        line(result, "A1");
        await flush(result);

        resetMeetingCardsForTests();
        const recordingId = autoRecordingStarted({ app: "zoom", gated: false, stop: vi.fn() });
        // What A's rows hold in the database.
        const stored = { messages: [] as ChatMessage[] };
        const aRow = (): ChatConversation => ({
          id: A_ID,
          title: A_TITLE,
          messages: [...stored.messages],
          createdAt: 5,
          updatedAt: 5,
        });
        vi.mocked(getConversationById).mockImplementation(async (id) =>
          id === A_ID ? aRow() : null
        );

        const snapshot = await doSplit(result);
        stored.messages = snapshot.messages.filter((m) => snapshot.persistedIds.has(m.id));
        const undo: MergeUndo = { ...snapshot, targets: TARGETS, recordingId };
        vi.clearAllMocks();
        return { result, undo, stored, aRow };
      }

      const merge = (result: Hook, undo: MergeUndo) =>
        act(async () => {
          await result.current.mergeIntoConversation(undo);
        });

      // Starts the merge with its read of A held, so writes queue behind its job.
      async function mergeWithReadHeld(result: Hook, undo: MergeUndo) {
        const read = deferred<ChatConversation | null>();
        vi.mocked(getConversationById).mockImplementationOnce(() => read.promise);
        let pending!: Promise<void>;
        await act(async () => {
          pending = result.current.mergeIntoConversation(undo);
        });
        expect(getConversationById).toHaveBeenCalledWith(A_ID);
        return { read, pending };
      }

      it("runs its steps in order", async () => {
        const { result, undo } = await armMerge();
        line(result, "B1");
        const order: string[] = [];
        let restored: unknown = null;
        const read = vi.mocked(getConversationById).getMockImplementation()!;
        vi.mocked(getConversationById).mockImplementation(async (id) => {
          order.push(`read ${id}`);
          return read(id);
        });
        vi.mocked(appendMessagesToConversation).mockImplementation(async (id) => {
          order.push(`append ${id}`);
        });
        vi.mocked(moveConversationRows).mockImplementation(async (from, to) => {
          order.push(`move ${from} ${to}`);
        });
        vi.mocked(countConversationRows).mockImplementation(async (id) => {
          order.push(`count ${id}`);
          return 0;
        });
        vi.mocked(deleteConversation).mockImplementation(async (id) => {
          order.push(`delete ${id}`);
          return true;
        });
        const onLoaded = () => order.push("conversationLoaded");
        const onRestored = (e: Event) => {
          order.push("conversationTargetsRestored");
          restored = (e as CustomEvent).detail;
        };
        window.addEventListener("conversationLoaded", onLoaded);
        window.addEventListener("conversationTargetsRestored", onRestored);

        await merge(result, undo);
        window.removeEventListener("conversationLoaded", onLoaded);
        window.removeEventListener("conversationTargetsRestored", onRestored);

        expect(order).toEqual([
          `read ${A_ID}`,
          "conversationLoaded",
          "conversationTargetsRestored",
          `append ${A_ID}`,
          `move ${B_ID} ${A_ID}`,
          `count ${B_ID}`,
          `delete ${B_ID}`,
        ]);
        expect(restored).toEqual(TARGETS);
        expect(appendMessagesToConversation).toHaveBeenCalledWith(
          A_ID,
          A_TITLE,
          expect.any(Number),
          linesOf("B1")
        );
        expect(result.current.currentConversationId).toBe(A_ID);
        expect(contents(result.current.conversationHistory)).toEqual(["A1", "B1"]);
        expect(setActiveConversationId).toHaveBeenLastCalledWith(A_ID);
        expect(toast.error).not.toHaveBeenCalled();
      });

      describe("saves after and during the merge", () => {
        it("files the next transcript autosave under A", async () => {
          const { result, undo } = await armMerge();
          line(result, "B1");
          await merge(result, undo);
          line(result, "B2");
          await flush(result);

          expect(appendMessagesToConversation).toHaveBeenLastCalledWith(
            A_ID,
            A_TITLE,
            expect.any(Number),
            linesOf("B2")
          );
          expect(saveConversation).not.toHaveBeenCalled();
        });

        it.each([
          ["an AI answer", (r: Hook) => r.current.submit("Question"), "Question"],
          [
            "a quick action",
            (r: Hook) => r.current.submitWithMeetingContext("Summarize"),
            "Summarize",
          ],
        ])("%s for B queued during the merge appends its pair to A", async (_, ask, asked) => {
          enableProviderGate();
          mockStreamedResponse("Answer");
          const { result, undo, aRow } = await armMerge();
          line(result, "B1");
          const { read, pending } = await mergeWithReadHeld(result, undo);
          let asking!: Promise<void>;
          await act(async () => {
            asking = ask(result);
          });
          await waitFor(() => expect(getConversationById).toHaveBeenCalledWith(B_ID));
          await act(async () => {
            read.resolve(aRow());
            await pending;
            await asking;
          });

          expect(appendMessagesToConversation).toHaveBeenLastCalledWith(
            A_ID,
            A_TITLE,
            expect.any(Number),
            pairOf(asked)
          );
          expect(savedIds()).not.toContain(B_ID);
          expect(createConversation).not.toHaveBeenCalled();
          expect(result.current.currentConversationId).toBe(A_ID);
          expect(contents(result.current.conversationHistory)).toEqual([
            "A1",
            "B1",
            asked,
            "Answer",
          ]);
        });

        it("keeps a line that lands during the merge and saves it with the next autosave", async () => {
          const { result, undo } = await armMerge();
          line(result, "B1");
          const append = deferred();
          vi.mocked(appendMessagesToConversation).mockReturnValueOnce(append.promise);
          let pending!: Promise<void>;
          await act(async () => {
            pending = result.current.mergeIntoConversation(undo);
          });
          expect(appendMessagesToConversation).toHaveBeenCalledTimes(1);
          line(result, "B2");
          await act(async () => {
            append.resolve();
            await pending;
          });
          expect(contents(result.current.conversationHistory)).toEqual(["A1", "B1", "B2"]);

          await flush(result);
          expect(appendMessagesToConversation).toHaveBeenLastCalledWith(
            A_ID,
            A_TITLE,
            expect.any(Number),
            linesOf("B2")
          );
        });

        it("an answer saved under B just before the switch ends up in A's history", async () => {
          enableProviderGate();
          mockStreamedResponse("Answer");
          const { result, undo } = await armMerge();
          line(result, "B1");
          const save = deferred<never>();
          vi.mocked(saveConversation).mockReturnValueOnce(save.promise);
          let asking!: Promise<void>;
          await act(async () => {
            asking = result.current.submit("Question");
          });
          await waitFor(() =>
            expect(saveConversation).toHaveBeenCalledWith(expect.objectContaining({ id: B_ID }))
          );
          let pending!: Promise<void>;
          await act(async () => {
            pending = result.current.mergeIntoConversation(undo);
          });
          await act(async () => {
            save.resolve(undefined as never);
            await asking;
            await pending;
          });

          expect(contents(result.current.conversationHistory)).toEqual([
            "A1",
            "B1",
            "Question",
            "Answer",
          ]);
          expect(setActiveConversationId).toHaveBeenLastCalledWith(A_ID);
          expect(moveConversationRows).toHaveBeenCalledWith(B_ID, A_ID);
        });

        it("a late line the split's flush saved survives a later full rewrite", async () => {
          enableProviderGate();
          mockStreamedResponse("Answer");
          // A2's save is held; the split's flush queues behind it, and A3
          // lands meanwhile, so that flush reads and saves it.
          const { result, undo } = await armMerge(async (r) => {
            line(r, "A2");
            const held = deferred();
            vi.mocked(appendMessagesToConversation).mockReturnValueOnce(held.promise);
            let earlier!: Promise<void>;
            await act(async () => {
              earlier = r.current.flushUnsavedMeetingTranscript();
            });
            let splitting!: Promise<SplitSnapshot>;
            await act(async () => {
              splitting = r.current.startNewConversation();
            });
            line(r, "A3");
            let snapshot!: SplitSnapshot;
            await act(async () => {
              held.resolve();
              await earlier;
              snapshot = await splitting;
            });
            return snapshot;
          });
          const a3 = undo.messages.find((m) => m.content === "A3");
          expect(a3 && undo.persistedIds.has(a3.id)).toBe(true);

          await merge(result, undo);
          await act(async () => {
            await result.current.submit("Question");
          });

          expect(lastSaved().id).toBe(A_ID);
          expect(contents(lastSaved().messages)).toEqual([
            "A1",
            "A2",
            "A3",
            "Question",
            "Answer",
          ]);
        });

        it("keeps a pair a detached A answer appended after the split", async () => {
          enableProviderGate();
          mockStreamedResponse("Answer");
          const { result, undo, stored } = await armMerge();
          stored.messages = [
            ...stored.messages,
            { id: "late-q", role: "user", content: "Late question", timestamp: 7 },
            { id: "late-a", role: "assistant", content: "Late answer", timestamp: 8 },
          ];
          await merge(result, undo);
          expect(contents(result.current.conversationHistory)).toEqual([
            "A1",
            "Late question",
            "Late answer",
          ]);

          await act(async () => {
            await result.current.submit("Question");
          });
          expect(lastSaved().id).toBe(A_ID);
          expect(contents(lastSaved().messages)).toEqual([
            "A1",
            "Late question",
            "Late answer",
            "Question",
            "Answer",
          ]);
        });

        it("keeps the in-memory copy of an A line, translation and all", async () => {
          const { result, undo } = await armMerge();
          line(result, "B1");
          // The row in the database has no translation column.
          const translated: MergeUndo = {
            ...undo,
            messages: undo.messages.map((m) =>
              m.content === "A1" ? { ...m, translation: "Hola" } : m
            ),
          };
          await merge(result, translated);

          expect(contents(result.current.conversationHistory)).toEqual(["A1", "B1"]);
          expect(result.current.conversationHistory[0].translation).toBe("Hola");
        });

        it("an A answer queued behind the merge joins A's live history", async () => {
          enableProviderGate();
          vi.mocked(conversationExists).mockResolvedValue(true);
          const stream = deferred();
          vi.mocked(fetchAIResponse).mockImplementation(async function* () {
            await stream.promise;
            yield "Answer";
          } as never);
          let asking!: Promise<void>;
          const { result, undo, aRow } = await armMerge(async (r) => {
            await act(async () => {
              asking = r.current.submit("Question");
            });
            return split(r);
          });
          line(result, "B1");
          const { read, pending } = await mergeWithReadHeld(result, undo);
          await act(async () => {
            stream.resolve();
          });
          await waitFor(() => expect(getConversationById).toHaveBeenNthCalledWith(2, A_ID));
          await act(async () => {
            read.resolve(aRow());
            await pending;
            await asking;
          });

          expect(appendMessagesToConversation).toHaveBeenLastCalledWith(
            A_ID,
            expect.any(String),
            expect.any(Number),
            pairOf("Question")
          );
          expect(contents(result.current.conversationHistory)).toEqual([
            "A1",
            "B1",
            "Question",
            "Answer",
          ]);

          mockStreamedResponse("Second answer");
          await act(async () => {
            await result.current.submit("Again");
          });
          expect(lastSaved().id).toBe(A_ID);
          expect(contents(lastSaved().messages)).toEqual([
            "A1",
            "B1",
            "Question",
            "Answer",
            "Again",
            "Second answer",
          ]);
        });
      });

      describe("a reset while the append is in flight", () => {
        // A3 lands during the split's flush, so it is in undo.messages but not
        // in persistedIds. B's autosave then covers it in the watermark, so
        // the merge appends it while nothing counts as unsaved, and a reset
        // mid-append resolves at once.
        it.each([
          [
            "the transcript is cleared",
            (r: Hook) =>
              act(async () => {
                await r.current.clearMeetingTranscript();
              }),
          ],
          ["a new chat is started by hand", (r: Hook) => split(r)],
        ])("when %s, the next conversation saves from scratch", async (_, reset) => {
          const { result, undo } = await armMerge(async (r) => {
            line(r, "A2");
            const held = deferred();
            vi.mocked(appendMessagesToConversation).mockReturnValueOnce(held.promise);
            let splitting!: Promise<SplitSnapshot>;
            await act(async () => {
              splitting = r.current.startNewConversation();
            });
            line(r, "A3");
            let snapshot!: SplitSnapshot;
            await act(async () => {
              held.resolve();
              snapshot = await splitting;
            });
            return snapshot;
          });
          line(result, "B1");
          await flush(result);
          expect(saveConversation).toHaveBeenCalledWith(expect.objectContaining({ id: B_ID }));

          const append = deferred();
          vi.mocked(appendMessagesToConversation).mockReturnValueOnce(append.promise);
          let pending!: Promise<void>;
          await act(async () => {
            pending = result.current.mergeIntoConversation(undo);
          });
          expect(appendMessagesToConversation).toHaveBeenLastCalledWith(
            A_ID,
            A_TITLE,
            expect.any(Number),
            linesOf("A3")
          );
          await reset(result);
          await act(async () => {
            append.resolve();
            await pending;
          });

          line(result, "C1");
          await flush(result);
          expect(saveConversation).toHaveBeenCalledWith(
            expect.objectContaining({ id: "conversation-1", messages: linesOf("C1") })
          );
          expect(appendMessagesToConversation).not.toHaveBeenCalledWith(
            "conversation-1",
            expect.anything(),
            expect.anything(),
            expect.anything()
          );
        });
      });

      describe("B's state at merge time", () => {
        it("still merges once B's first autosave gave it a row", async () => {
          const { result, undo } = await armMerge();
          line(result, "B1");
          await flush(result);
          expect(saveConversation).toHaveBeenCalledWith(expect.objectContaining({ id: B_ID }));

          await merge(result, undo);
          expect(moveConversationRows).toHaveBeenCalledWith(B_ID, A_ID);
          expect(deleteConversation).toHaveBeenCalledWith(B_ID);
          expect(result.current.currentConversationId).toBe(A_ID);
        });

        it("switches to A and touches no row for a B with no line yet", async () => {
          const { result, undo } = await armMerge();
          await merge(result, undo);

          expect(result.current.currentConversationId).toBe(A_ID);
          expect(contents(result.current.conversationHistory)).toEqual(["A1"]);
          expect(moveConversationRows).not.toHaveBeenCalled();
          expect(countConversationRows).not.toHaveBeenCalled();
          expect(deleteConversation).not.toHaveBeenCalled();
          expect(toast.error).not.toHaveBeenCalled();
        });
      });

      describe("a failed append or move", () => {
        it("a failed append still moves, keeps B, and leaves B's lines to the stop flush", async () => {
          const { result, undo } = await armMerge();
          act(() => {
            result.current.setEnableVAD(true);
          });
          line(result, "B1");
          vi.mocked(appendMessagesToConversation).mockRejectedValueOnce(new Error("SQLITE_BUSY"));
          await merge(result, undo);

          expect(moveConversationRows).toHaveBeenCalledWith(B_ID, A_ID);
          expect(deleteConversation).not.toHaveBeenCalled();
          expect(toast.error).toHaveBeenCalledWith(MERGE_PARTIAL);

          // The merge's own failed call has the same arguments.
          vi.mocked(appendMessagesToConversation).mockClear();
          act(() => {
            result.current.setEnableVAD(false);
          });
          await waitFor(() =>
            expect(appendMessagesToConversation).toHaveBeenCalledWith(
              A_ID,
              A_TITLE,
              expect.any(Number),
              linesOf("B1")
            )
          );
        });

        it("a failed move stays on A, and the next answer full-saves the merged history", async () => {
          enableProviderGate();
          mockStreamedResponse("Answer");
          const { result, undo } = await armMerge();
          line(result, "B1");
          vi.mocked(moveConversationRows).mockRejectedValueOnce(new Error("SQLITE_BUSY"));
          await merge(result, undo);

          expect(result.current.currentConversationId).toBe(A_ID);
          expect(deleteConversation).not.toHaveBeenCalled();
          expect(toast.error).toHaveBeenCalledWith(MERGE_PARTIAL);

          await act(async () => {
            await result.current.submit("Question");
          });
          expect(lastSaved().id).toBe(A_ID);
          expect(contents(lastSaved().messages)).toEqual(["A1", "B1", "Question", "Answer"]);
          expect(result.current.error).toBeNull();
          expect(toast.error).toHaveBeenCalledTimes(1);
        });
      });

      describe("the delete", () => {
        it("keeps B while a row is still under it", async () => {
          const { result, undo } = await armMerge();
          line(result, "B1");
          vi.mocked(countConversationRows).mockResolvedValueOnce(1);
          await merge(result, undo);

          expect(deleteConversation).not.toHaveBeenCalled();
          expect(toast.error).toHaveBeenCalledWith(MERGE_PARTIAL);
        });

        it.each([
          ["the row count", () => vi.mocked(countConversationRows).mockRejectedValueOnce(new Error("busy"))],
          ["the delete", () => vi.mocked(deleteConversation).mockRejectedValueOnce(new Error("busy"))],
        ])("resolves with the partial toast when %s fails", async (_, fail) => {
          const { result, undo } = await armMerge();
          line(result, "B1");
          fail();
          await act(async () => {
            await expect(result.current.mergeIntoConversation(undo)).resolves.toBeUndefined();
          });

          expect(toast.error).toHaveBeenCalledWith(MERGE_PARTIAL);
          expect(result.current.currentConversationId).toBe(A_ID);
        });
      });

      it("shows A's and B's lines and leaves the input alone", async () => {
        const { result, undo } = await armMerge();
        line(result, "B1");
        act(() => {
          result.current.setInput("half a thought");
        });
        expect(result.current.currentMeetingTranscript.map((e) => e.original)).toEqual(["B1"]);

        await merge(result, undo);
        expect(result.current.currentMeetingTranscript).toEqual(
          result.current.meetingTranscript.slice(undo.transcriptStart)
        );
        expect(result.current.currentMeetingTranscript.map((e) => e.original)).toEqual([
          "A1",
          "B1",
        ]);
        expect(result.current.input).toBe("half a thought");
      });

      describe("a stale snapshot", () => {
        const expectNoWrite = () => {
          for (const write of [
            appendMessagesToConversation,
            saveConversation,
            moveConversationRows,
            countConversationRows,
            deleteConversation,
            createConversation,
          ]) {
            expect(write).not.toHaveBeenCalled();
          }
          expect(toast.error).not.toHaveBeenCalled();
        };

        it.each([
          ["startNewConversation ran by hand", (r: Hook) => split(r)],
          [
            "the transcript was cleared",
            (r: Hook) =>
              act(async () => {
                await r.current.clearMeetingTranscript();
              }),
          ],
          ["B is no longer the active auto-recording", async () => autoRecordingStopped()],
        ])("does nothing when %s", async (_, makeStale) => {
          const { result, undo } = await armMerge();
          line(result, "B1");
          await makeStale(result);
          const id = result.current.currentConversationId;
          const history = result.current.conversationHistory;
          vi.clearAllMocks();

          await merge(result, undo);
          expect(getConversationById).not.toHaveBeenCalled();
          expectNoWrite();
          expect(result.current.currentConversationId).toBe(id);
          expect(result.current.conversationHistory).toBe(history);
        });

        it("a conversation loaded while A's read is pending wins, with nothing written", async () => {
          const { result, undo, aRow } = await armMerge();
          line(result, "B1");
          await flush(result);
          vi.clearAllMocks();
          const { read, pending } = await mergeWithReadHeld(result, undo);
          await act(async () => {
            await result.current.loadConversation(THIRD);
          });
          await act(async () => {
            read.resolve(aRow());
            await pending;
          });

          expectNoWrite();
          expect(result.current.currentConversationId).toBe(THIRD.id);
          expect(contents(result.current.conversationHistory)).toEqual(["C1"]);
        });

        it.each([
          ["B's recording stops", () => autoRecordingStopped()],
          [
            "another recording starts",
            () => {
              autoRecordingStopped();
              autoRecordingStarted({ app: "teams", gated: false, stop: vi.fn() });
            },
          ],
        ])("does nothing when %s while A's read is pending", async (_, makeStale) => {
          const { result, undo, aRow } = await armMerge();
          line(result, "B1");
          await flush(result);
          vi.clearAllMocks();
          const { read, pending } = await mergeWithReadHeld(result, undo);
          makeStale();
          await act(async () => {
            read.resolve(aRow());
            await pending;
          });

          expectNoWrite();
          expect(result.current.currentConversationId).toBe(B_ID);
          expect(contents(result.current.conversationHistory)).toEqual(["B1"]);
        });

        it("a load whose flush queues behind the merge runs after it", async () => {
          const { result, undo, aRow } = await armMerge();
          line(result, "B1");
          const { read, pending } = await mergeWithReadHeld(result, undo);
          let loading!: Promise<void>;
          await act(async () => {
            loading = result.current.loadConversation(THIRD);
          });
          expect(result.current.currentConversationId).toBe(B_ID);
          await act(async () => {
            read.resolve(aRow());
            await pending;
            await loading;
          });

          expect(appendMessagesToConversation).toHaveBeenCalledWith(
            A_ID,
            A_TITLE,
            expect.any(Number),
            linesOf("B1")
          );
          expect(moveConversationRows).toHaveBeenCalledWith(B_ID, A_ID);
          expect(deleteConversation).toHaveBeenCalledWith(B_ID);
          expect(result.current.currentConversationId).toBe(THIRD.id);
          expect(contents(result.current.conversationHistory)).toEqual(["C1"]);
        });
      });

      it.each([
        ["resolves null", () => vi.mocked(getConversationById).mockResolvedValueOnce(null)],
        [
          "throws",
          () => vi.mocked(getConversationById).mockRejectedValueOnce(new Error("db closed")),
        ],
      ])("a read of A that %s leaves B current and says so", async (_, failRead) => {
        const { result, undo } = await armMerge();
        line(result, "B1");
        failRead();
        await merge(result, undo);

        expect(result.current.currentConversationId).toBe(B_ID);
        expect(contents(result.current.conversationHistory)).toEqual(["B1"]);
        expect(toast.error).toHaveBeenCalledTimes(1);
        expect(toast.error).toHaveBeenCalledWith(MERGE_FAILED);
        expect(appendMessagesToConversation).not.toHaveBeenCalled();
        expect(moveConversationRows).not.toHaveBeenCalled();
      });
    });
  });
});
