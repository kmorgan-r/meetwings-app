import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCompletion } from "@/hooks/useCompletion";
import { closeToolbar, openToolbar } from "@/hooks/useWindow";
import {
  getManualStartedAt,
  getToolbarOpen,
  resetOverlayCapsuleForTests,
} from "@/lib/overlay-capsule.store";
import {
  __resetActivityForTests,
  getActivitySnapshot,
} from "@/lib/updater/recording-activity.store";
import { fetchAIResponse, getConversationById, saveConversation } from "@/lib";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

// Stable identity, mutated per test (the STT fields drive the no-provider guard).
const APP_CONTEXT = {
  selectedAIProvider: {
    provider: "openrouter",
    variables: { api_key: "sk-or-test", model: "openrouter/free" },
  },
  allAiProviders: [{ id: "openrouter", curl: "", streaming: true }],
  systemPrompt: "",
  screenshotConfiguration: { enabled: false, mode: "manual" },
  setScreenshotConfiguration: vi.fn(),
  selectedSttProvider: { provider: "openai" },
  meetwingsApiEnabled: false,
};
vi.mock("@/contexts", () => ({ useApp: () => APP_CONTEXT }));

// The audio_recording shortcut reaches toggleRecording through this
// registration, so the tests do the same.
const audio = vi.hoisted(() => ({ toggle: (() => {}) as () => void }));
vi.mock("@/hooks", () => ({
  useGlobalShortcuts: () => ({
    registerAudioCallback: (cb: () => void) => {
      audio.toggle = cb;
    },
    registerInputRef: vi.fn(),
    registerScreenshotCallback: vi.fn(),
  }),
}));

// The real useWindow stays: the resize invokes are what these tests read.
const invokeMock = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));
const setFocus = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: unknown) => invokeMock(cmd, args),
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main", setFocus }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(vi.fn()),
}));

vi.mock("@/lib", () => {
  let messageIdSequence = 0;
  return {
    fetchAIResponse: vi.fn(),
    saveConversation: vi.fn(),
    appendMessagesToConversation: vi.fn(),
    getConversationById: vi.fn(),
    generateConversationTitle: vi.fn((message: string) => message),
    shouldUseMeetwingsAPI: vi.fn().mockResolvedValue(false),
    MESSAGE_ID_OFFSET: 1,
    generateConversationId: vi.fn(() => "conversation-1"),
    ensureConversationId: vi.fn((ref: { current: string | null }) => {
      ref.current ??= "conversation-1";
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

const lastSize = () =>
  invokeMock.mock.calls.filter((c) => c[0] === "set_window_size").at(-1)![1];
const size = (width: number, height: number) =>
  expect.objectContaining({ width, height });

function rejectRequests() {
  vi.mocked(fetchAIResponse).mockImplementation(async function* () {
    throw new Error("boom");
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  resetOverlayCapsuleForTests();
  __resetActivityForTests();
  APP_CONTEXT.selectedSttProvider = { provider: "openai" };
  APP_CONTEXT.meetwingsApiEnabled = false;
  vi.mocked(localStorage.getItem).mockReturnValue(null);
  vi.mocked(getConversationById).mockResolvedValue(null);
  vi.mocked(saveConversation).mockResolvedValue({
    id: "conversation-1",
    title: "hi",
    messages: [],
    createdAt: 1,
    updatedAt: 1,
  });
  vi.mocked(fetchAIResponse).mockImplementation(async function* () {} as never);
});
afterEach(cleanup);

describe("useCompletion capsule sizing", () => {
  it("closed with transcript lines: panel closed, window stays a capsule", () => {
    const { result } = renderHook(() => useCompletion());
    act(() => result.current.setEnableVAD(true));
    act(() => result.current.addMeetingTranscript("Hello", undefined, "microphone"));
    expect(result.current.isPopoverOpen).toBe(false);
    expect(lastSize()).toEqual(size(320, 54));
  });

  it("opening shows the panel at 500x600; closing returns to the capsule", () => {
    const { result } = renderHook(() => useCompletion());
    act(() => result.current.setEnableVAD(true));
    act(() => result.current.addMeetingTranscript("Hello", undefined, "microphone"));
    act(() => openToolbar());
    expect(result.current.isPopoverOpen).toBe(true);
    expect(lastSize()).toEqual(size(500, 600));
    act(() => closeToolbar());
    expect(lastSize()).toEqual(size(320, 54));
  });

  it("closed with an error or keepEngaged: still a capsule", () => {
    const { result } = renderHook(() => useCompletion());
    act(() => result.current.setKeepEngaged(true));
    expect(lastSize()).toEqual(size(320, 54));
    act(() => result.current.setState((p) => ({ ...p, error: "bad" })));
    expect(lastSize()).toEqual(size(320, 54));
    expect(result.current.isPopoverOpen).toBe(false);
  });

  it("closing keeps the response; reopening shows it again", () => {
    const { result } = renderHook(() => useCompletion());
    act(() => openToolbar());
    act(() => result.current.setResponse("streamed answer"));
    expect(result.current.isPopoverOpen).toBe(true);
    act(() => closeToolbar());
    expect(result.current.response).toBe("streamed answer");
    expect(result.current.isPopoverOpen).toBe(false);
    act(() => openToolbar());
    expect(result.current.isPopoverOpen).toBe(true);
  });

  it("toggleRecording while closed never sizes the window past the capsule", () => {
    const { result } = renderHook(() => useCompletion());
    act(() => audio.toggle());
    expect(result.current.enableVAD).toBe(true);
    expect(lastSize()).toEqual(size(320, 54));
    act(() => openToolbar());
    act(() => closeToolbar());
    expect(lastSize()).toEqual(size(320, 54));
  });

  it("auto-record start then toggleRecording Stop leaves no capture reported", () => {
    const { result } = renderHook(() => useCompletion());
    act(() => result.current.setEnableVAD(true)); // as auto-record does
    act(() => audio.toggle());
    expect(result.current.enableVAD).toBe(false);
    expect(getActivitySnapshot().capturing).toBe(false);
  });

  it("opening the contact picker opens the toolbar before the next render", () => {
    const { result } = renderHook(() => useCompletion());
    const setter = result.current.setIsContactPickerOpen;
    act(() => {
      result.current.setIsContactPickerOpen(true);
      expect(getToolbarOpen()).toBe(true);
    });
    expect(lastSize()).toEqual(size(500, 600));
    expect(result.current.setIsContactPickerOpen).toBe(setter);
    expect(result.current.setIsFilesPopoverOpen).toBe(
      result.current.setIsFilesPopoverOpen
    );
  });

  it("opening the files popover opens the toolbar; closing it does not close it", () => {
    const { result } = renderHook(() => useCompletion());
    act(() => result.current.setIsFilesPopoverOpen(true));
    expect(getToolbarOpen()).toBe(true);
    act(() => result.current.setIsFilesPopoverOpen(false));
    expect(getToolbarOpen()).toBe(true);
  });
});

describe("useCompletion user requests open the toolbar", () => {
  it("submit opens it and focuses the window", async () => {
    const { result } = renderHook(() => useCompletion());
    await act(async () => {
      await result.current.submit("hi");
    });
    expect(getToolbarOpen()).toBe(true);
    expect(setFocus).toHaveBeenCalled();
  });

  it("a rejected request reopens a toolbar the user closed meanwhile", async () => {
    let fail!: () => void;
    const gate = new Promise<void>((_, rej) => {
      fail = () => rej(new Error("boom"));
    });
    vi.mocked(fetchAIResponse).mockImplementation(async function* () {
      await gate;
      yield "never";
    } as never);
    const { result } = renderHook(() => useCompletion());
    let p!: Promise<void>;
    act(() => {
      p = result.current.submit("hi");
    });
    act(() => closeToolbar());
    expect(getToolbarOpen()).toBe(false);
    await act(async () => {
      fail();
      await p;
    });
    expect(getToolbarOpen()).toBe(true);
    expect(result.current.error).toBe("boom");
  });

  it("submitWithMeetingContext opens it", async () => {
    const { result } = renderHook(() => useCompletion());
    await act(async () => {
      await result.current.submitWithMeetingContext("Summarize");
    });
    expect(getToolbarOpen()).toBe(true);
  });

  it("a rejected submitWithMeetingContext reopens it", async () => {
    rejectRequests();
    const { result } = renderHook(() => useCompletion());
    act(() => result.current.addMeetingTranscript("Dana: hi", undefined, "microphone"));
    const p = act(async () => {
      const run = result.current.submitWithMeetingContext("Summarize");
      closeToolbar();
      await run;
    });
    await p;
    expect(getToolbarOpen()).toBe(true);
  });

  it("captureScreenshot opens it", async () => {
    const { result } = renderHook(() => useCompletion());
    await act(async () => {
      await result.current.captureScreenshot();
    });
    expect(getToolbarOpen()).toBe(true);
  });

  it("a handleScreenshotSubmit error opens it", async () => {
    rejectRequests();
    const { result } = renderHook(() => useCompletion());
    await act(async () => {
      await result.current.handleScreenshotSubmit("b64", "describe");
    });
    expect(result.current.error).toBe("boom");
    expect(getToolbarOpen()).toBe(true);
  });
});

describe("useCompletion toggleRecording without a speech provider", () => {
  it("does not start; opens the toolbar and explains", () => {
    APP_CONTEXT.selectedSttProvider = { provider: "" };
    const { result } = renderHook(() => useCompletion());
    act(() => audio.toggle());
    expect(result.current.enableVAD).toBe(false);
    expect(getManualStartedAt()).toBeNull();
    expect(getToolbarOpen()).toBe(true);
    expect(result.current.error).toBe("Configure speech provider first");
  });

  it("starts with a provider, and stopping is never blocked", () => {
    const { result } = renderHook(() => useCompletion());
    act(() => audio.toggle());
    expect(result.current.enableVAD).toBe(true);
    APP_CONTEXT.selectedSttProvider = { provider: "" };
    act(() => audio.toggle());
    expect(result.current.enableVAD).toBe(false);
  });

  it("the Meetwings API counts as a provider", () => {
    APP_CONTEXT.selectedSttProvider = { provider: "" };
    APP_CONTEXT.meetwingsApiEnabled = true;
    const { result } = renderHook(() => useCompletion());
    act(() => audio.toggle());
    expect(result.current.enableVAD).toBe(true);
  });
});

describe("useCompletion manual recording start", () => {
  it("is set when capture starts and cleared when it stops", () => {
    const { result } = renderHook(() => useCompletion());
    act(() => result.current.setEnableVAD(true));
    expect(typeof getManualStartedAt()).toBe("number");
    act(() => result.current.setEnableVAD(false));
    expect(getManualStartedAt()).toBeNull();
  });

  it("is cleared on unmount while capturing", () => {
    const { result, unmount } = renderHook(() => useCompletion());
    act(() => result.current.setEnableVAD(true));
    expect(getManualStartedAt()).not.toBeNull();
    unmount();
    expect(getManualStartedAt()).toBeNull();
  });
});
