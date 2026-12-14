import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import {
  getToolbarOpen,
  resetOverlayCapsuleForTests,
  setManualStartedAt,
} from "@/lib/overlay-capsule.store";
import { getMinimized, setMinimized } from "@/lib/overlay-minimize.store";
import App from "@/pages/app";

// The real page, Completion, Input, Audio and capsule controls over a stateful
// useCompletion stand-in. Only the data hooks and Tauri are faked.
const k = vi.hoisted(() => ({
  setup: { isComplete: true, isLoading: false, aiConfigured: true, sttConfigured: true },
  log: { holding: false, heldContactName: null as string | null, undoBlockedMessage: null },
  rustMinimized: false,
  sttProvider: "whisper",
  enableVadInitial: false,
  mic: { mounts: 0, unmounts: 0 },
  toggleRecording: vi.fn(),
  setEnableVAD: vi.fn(),
  responseInit: "",
  card: null as unknown,
  autoRecord: null as null | { setEnableVAD: (v: boolean) => void },
  eventHandlers: new Map<string, () => void>(),
  focusHandlers: [] as ((e: { payload: boolean }) => void)[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => (cmd === "is_overlay_minimized" ? k.rustMinimized : undefined)),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: () => void) => {
    k.eventHandlers.set(name, cb);
    return () => {};
  }),
  emit: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    setFocus: async () => {},
    onFocusChanged: async (cb: (e: { payload: boolean }) => void) => {
      k.focusHandlers.push(cb);
      return () => {};
    },
  }),
}));
vi.mock("@ricky0123/vad-react", async () => {
  const { useEffect } = await import("react");
  return {
    useMicVAD: () => {
      useEffect(() => {
        k.mic.mounts += 1;
        return () => {
          k.mic.unmounts += 1;
        };
      }, []);
      return { listening: true, errored: false, start: vi.fn(), pause: vi.fn(), loading: false };
    },
  };
});

vi.mock("@/hooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks")>();
  const React = await import("react");
  const store = await import("@/lib/overlay-capsule.store");
  const noop = () => {};
  return {
    ...actual,
    useApp: () => ({ isHidden: false, systemAudio: { capturing: false } }),
    useSetupStatus: () => k.setup,
    useMeetingDetection: noop,
    useTeamSync: noop,
    useMeetingCardHost: () => k.card,
    useAutoRecordOffer: noop,
    usePillRecordAction: noop,
    useQuickActions: () => ({}),
    useMeetingAutoRecord: (args: { setEnableVAD: (v: boolean) => void }) => {
      k.autoRecord = args;
    },
    useNotionPick: () => ({
      picked: false,
      pickedRef: { current: false },
      sourceRef: { current: "hand" },
      toggle: noop,
      clear: noop,
    }),
    useOdooTarget: () => ({
      targetsRef: { current: [] },
      addTarget: noop,
      onCreateContact: noop,
      pickerProps: { contactName: null, cache: { kind: "never-synced" }, targets: [] },
    }),
    useCalendarProposal: () => ({ present: false }),
    useCalendarAutoSelect: noop,
    useGoogleMeetingCapture: noop,
    useMeetingLog: () => ({ ...k.log, onUndo: noop }),
    useMeetingAudio: noop,
    useSpeakerDiarization: () => ({ createAudioBuffer: () => null }),
    useTranslation: () => ({ translate: async () => ({}), isEnabled: false }),
    useCompletion: () => {
      const [enableVAD, setEnableVADState] = React.useState(k.enableVadInitial);
      const [input, setInput] = React.useState("");
      const open = React.useSyncExternalStore(store.subscribeToToolbarOpen, store.getToolbarOpen);
      const setEnableVAD = React.useCallback((v: boolean) => {
        k.setEnableVAD(v);
        setEnableVADState(v);
      }, []);
      const toggleRecording = React.useCallback(() => {
        k.toggleRecording();
        setEnableVAD(!enableVAD);
      }, [enableVAD, setEnableVAD]);
      const stable = React.useRef({
        setIsContactPickerOpen: vi.fn(),
        setIsFilesPopoverOpen: vi.fn(),
        inputRef: { current: null as HTMLInputElement | null },
      }).current;
      return {
        ...stable,
        input,
        setInput,
        handleKeyPress: noop,
        handlePaste: noop,
        response: k.responseInit,
        setResponse: noop,
        isLoading: false,
        error: null,
        attachedFiles: [],
        screenshotConfiguration: { enabled: true, mode: "manual" },
        captureScreenshot: noop,
        isScreenshotLoading: false,
        handleFileSelect: noop,
        removeFile: noop,
        onRemoveAllFiles: noop,
        attachInput: (el: HTMLInputElement | null) => {
          stable.inputRef.current = el;
        },
        enableVAD,
        setEnableVAD,
        recording: enableVAD,
        toggleRecording,
        isPopoverOpen: open && Boolean(k.responseInit),
        isContactPickerOpen: false,
        isFilesPopoverOpen: false,
        messageHistoryOpen: false,
        setMessageHistoryOpen: noop,
        conversationHistory: [],
        currentConversationId: null,
        startNewConversation: noop,
        reset: noop,
        cancel: noop,
        submit: noop,
        setState: noop,
        keepEngaged: false,
        setKeepEngaged: noop,
        setMeetingPanelHidden: noop,
        meetingTranscriptHidden: false,
        setMeetingTranscriptHidden: noop,
        meetingAssistMode: true,
        meetingTranscript: [],
        currentMeetingTranscript: [],
        clearMeetingTranscript: noop,
        assignSpeaker: noop,
        addMeetingTranscript: noop,
        addSystemAudioTranscript: noop,
        updateTranscriptTranslation: noop,
        updateEntrySpeaker: noop,
        flushUnsavedMeetingTranscript: noop,
        submitWithMeetingContext: noop,
        setTargetCount: noop,
        setCalendarBlockPresent: noop,
        scrollAreaRef: { current: null },
        respondedModel: null,
      };
    },
  };
});
vi.mock("@/hooks/useNotionConfigured", () => ({
  useNotionConfigured: () => false,
  useOdooSetupState: () => "complete",
}));
vi.mock("@/contexts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useApp: () => ({
    customizable: { cursor: { type: "default" }, overlayPill: { style: "status-count" } },
    setOverlayPillStyle: () => {},
    allAiProviders: [{ id: "openai" }],
    selectedAIProvider: { provider: "openai", variables: {} },
    allSttProviders: [],
    selectedSttProvider: { provider: k.sttProvider, variables: {} },
    meetwingsApiEnabled: false,
    selectedAudioDevices: { input: "mic", output: "out" },
    sttLanguage: "en",
    sttTranslationEnabled: false,
  }),
}));
vi.mock("@/lib", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  shouldUseMeetwingsAPI: async () => false,
  secureGet: async () => "",
  migrateFromLocalStorage: async () => {},
}));
vi.mock("@/lib/functions/meetwings.api", () => ({ shouldUseMeetwingsAPI: async () => false }));
vi.mock("@/components/updater", () => ({ Updater: () => null }));
vi.mock("@/components/Markdown", () => ({ Markdown: ({ children }: any) => <div>{children}</div> }));
vi.mock("@/layouts", () => ({ ErrorLayout: () => null }));
vi.mock("@/pages/app/components/completion/MessageHistory", () => ({ MessageHistory: () => null }));
vi.mock("@/pages/app/components/completion/QuickActions", () => ({ QuickActions: () => null }));
vi.mock("@/pages/app/components/completion/MeetingTranscriptPanel", () => ({
  MeetingTranscriptPanel: () => null,
}));
vi.mock("@/pages/app/components/completion/ActiveModels", () => ({ ActiveModels: () => null }));
// The picker stub must be a visible chip; the others render nothing useful.
vi.mock("@/pages/app/components/completion/ContactPicker", () => ({
  ContactPicker: () => <div data-testid="contact-chip">Contact</div>,
}));

const mockedInvoke = async () => (await import("@tauri-apps/api/core")).invoke as ReturnType<typeof vi.fn>;
const sizeCalls = async () =>
  (await mockedInvoke()).mock.calls.filter(([cmd]) => cmd === "set_window_size").map(([, a]) => a as any);
const lastSize = async () => (await sizeCalls()).at(-1);

const renderPage = async () => {
  const utils = render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
  await act(async () => {});
  return utils;
};
const fire = async (name: string) => {
  await act(async () => k.eventHandlers.get(name)?.());
};
const click = (el: HTMLElement) => act(() => void fireEvent.click(el));
const moreTools = () => screen.getByRole("button", { name: "More tools" });
const attachBtn = () => screen.queryAllByTitle("Attach images");
const shotBtn = () => screen.queryAllByTitle(/^(Screenshot|Selection) mode/);
const hiddenAncestor = (el: HTMLElement) => el.closest(".hidden");

beforeEach(async () => {
  k.setup = { isComplete: true, isLoading: false, aiConfigured: true, sttConfigured: true };
  k.log = { holding: false, heldContactName: null, undoBlockedMessage: null };
  k.rustMinimized = false;
  k.sttProvider = "whisper";
  k.enableVadInitial = false;
  k.responseInit = "";
  k.card = null;
  k.mic.mounts = 0;
  k.mic.unmounts = 0;
  k.autoRecord = null;
  k.eventHandlers.clear();
  k.focusHandlers.length = 0;
  k.toggleRecording.mockReset();
  k.setEnableVAD.mockReset();
  (await mockedInvoke()).mockClear();
  resetOverlayCapsuleForTests();
  setMinimized(false);
});
afterEach(() => {
  cleanup();
  resetOverlayCapsuleForTests();
});

describe("capsule states", () => {
  it("setup incomplete: Record disabled with the setup title, Open setup visible", async () => {
    k.setup = { isComplete: false, isLoading: false, aiConfigured: false, sttConfigured: true };
    await renderPage();
    const record = screen.getByRole("button", { name: "Start recording" }) as HTMLButtonElement;
    expect(record.disabled).toBe(true);
    expect(record.title).toBe("Configure & verify AI provider");
    expect(screen.getByRole("button", { name: /open setup/i })).toBeTruthy();
  });

  it("idle: capsule slots visible, toolbar-only controls hidden", async () => {
    await renderPage();
    expect(screen.getByRole("button", { name: "Start recording" })).toBeTruthy();
    expect(screen.getByTestId("contact-chip")).toBeTruthy();
    expect(moreTools()).toBeTruthy();
    expect(hiddenAncestor(screen.getByRole("button", { name: "Ask" }))).not.toBeNull();
    expect(hiddenAncestor(shotBtn()[0])).not.toBeNull();
    expect(hiddenAncestor(attachBtn()[0])).not.toBeNull();
    expect(hiddenAncestor(screen.getByTitle("Open Settings"))).not.toBeNull();
    expect(hiddenAncestor(screen.getByRole("button", { name: "Minimize overlay" }))).not.toBeNull();
    expect(hiddenAncestor(moreTools())).toBeNull();
  });

  it("recording: clock and Stop visible, Start absent, no mic icon", async () => {
    k.enableVadInitial = true;
    setManualStartedAt(Date.now() - 65_000);
    const { container } = await renderPage();
    expect(screen.getByTestId("recording-clock")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop recording" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start recording" })).toBeNull();
    expect(container.querySelector(".lucide-mic, .lucide-mic-off")).toBeNull();
  });

  it("a recording card adds no second Stop", async () => {
    k.enableVadInitial = true;
    setManualStartedAt(Date.now() - 65_000);
    k.card = { kind: "recording", recordingId: 1, app: "google-meet", startedAt: Date.now(), event: null };
    await renderPage();
    expect(screen.getByTestId("meeting-card")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Stop/ })).toHaveLength(1);
  });

  it("log hold: strip and Record are both visible", async () => {
    k.log = { holding: true, heldContactName: "Ada", undoBlockedMessage: null };
    await renderPage();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start recording" })).toBeTruthy();
  });

  it("log hold with a new recording: strip, clock and Stop are all visible", async () => {
    k.log = { holding: true, heldContactName: "Ada", undoBlockedMessage: null };
    k.enableVadInitial = true;
    setManualStartedAt(Date.now());
    await renderPage();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(screen.getByTestId("recording-clock")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop recording" })).toBeTruthy();
  });

  it("focus-text-input opens the toolbar and focuses an Ask field holding both tools", async () => {
    await renderPage();
    await fire("focus-text-input");
    expect(getToolbarOpen()).toBe(true);
    const input = screen.getByPlaceholderText("Ask me anything...");
    await waitFor(() => expect(document.activeElement).toBe(input));
    const field = input.parentElement!.parentElement!;
    expect(within(field).getByTitle("Attach images")).toBeTruthy();
    expect(within(field).getAllByTitle(/^(Screenshot|Selection) mode/)).toHaveLength(1);
  });

  it("setup incomplete, opened: Esc closes it; focus lost closes it", async () => {
    k.setup = { isComplete: false, isLoading: false, aiConfigured: true, sttConfigured: false };
    await renderPage();
    await click(moreTools());
    expect(getToolbarOpen()).toBe(true);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(getToolbarOpen()).toBe(false);
    await click(moreTools());
    expect(getToolbarOpen()).toBe(true);
    await act(async () => k.focusHandlers.forEach((cb) => cb({ payload: false })));
    expect(getToolbarOpen()).toBe(false);
  });
});

describe.each([
  ["setup incomplete", () => { k.setup = { isComplete: false, isLoading: false, aiConfigured: false, sttConfigured: false }; }],
  ["idle", () => {}],
  ["recording", () => { k.enableVadInitial = true; setManualStartedAt(Date.now()); }],
  ["log hold", () => { k.log = { holding: true, heldContactName: "Ada", undoBlockedMessage: null }; }],
])("global absences (%s)", (_name, arrange) => {
  it("has no system-audio, guest-audio or wing settings button, and one attach and one screenshot", async () => {
    arrange();
    await renderPage();
    expect(screen.queryByTitle("Start system audio capture")).toBeNull();
    expect(screen.queryByTitle(/guest audio/i)).toBeNull();
    if (!k.setup.isComplete) {
      expect(attachBtn()).toHaveLength(0);
      return;
    }
    expect(screen.getByTitle("Open Settings").querySelector("svg")?.getAttribute("class")).toContain("lucide-settings");
    expect(attachBtn()).toHaveLength(1);
    expect(shotBtn()).toHaveLength(1);
  });
});

describe("Audio mount position", () => {
  it("never mounts the mic with enableVAD off", async () => {
    await renderPage();
    await click(moreTools());
    await fire("focus-text-input");
    expect(k.mic.mounts).toBe(0);
  });

  it("mounts the mic once across idle, open, ask, closed, open again", async () => {
    k.enableVadInitial = true;
    await renderPage();
    await click(moreTools());
    await fire("focus-text-input");
    await click(screen.getByRole("button", { name: "Close tools" }));
    await click(moreTools());
    expect(k.mic.mounts).toBe(1);
    expect(k.mic.unmounts).toBe(0);
  });
});

describe("Esc through the answer", () => {
  it("first Esc collapses Ask with the toolbar open, the second closes the toolbar", async () => {
    k.responseInit = "An answer";
    await renderPage();
    await click(moreTools());
    await fire("focus-text-input");
    const input = screen.getByPlaceholderText("Ask me anything...");
    expect(screen.getByText("An answer")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByPlaceholderText("Ask me anything...")).toBeNull();
    expect(getToolbarOpen()).toBe(true);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(getToolbarOpen()).toBe(false);
  });
});

describe("Stop wiring", () => {
  it("Record then Stop each call toggleRecording", async () => {
    await renderPage();
    await click(screen.getByRole("button", { name: "Start recording" }));
    expect(k.toggleRecording).toHaveBeenCalledTimes(1);
    await click(screen.getByRole("button", { name: "Stop recording" }));
    expect(k.toggleRecording).toHaveBeenCalledTimes(2);
    expect(k.setEnableVAD).toHaveBeenLastCalledWith(false);
  });

  it("Stop ends a recording that auto-record started", async () => {
    await renderPage();
    await act(async () => k.autoRecord!.setEnableVAD(true));
    expect(k.setEnableVAD).toHaveBeenLastCalledWith(true);
    k.setEnableVAD.mockClear();
    await click(screen.getByRole("button", { name: "Stop recording" }));
    expect(k.toggleRecording).toHaveBeenCalledTimes(1);
    expect(k.setEnableVAD).toHaveBeenLastCalledWith(false);
  });
});

describe("drag handle", () => {
  const blurWindow = () =>
    act(async () => k.focusHandlers.forEach((cb) => cb({ payload: false })));
  const pressHandle = (container: HTMLElement) =>
    fireEvent.mouseDown(container.querySelector("[data-tauri-drag-region]")!, { buttons: 1 });

  // Windows: the native drag takes focus from WebView2, which Tauri reports as a
  // window blur. Closing there resized to 320 inside the OS move loop, which kept
  // the 500 px rect: a closed capsule in a wide window.
  it("the blur a drag causes leaves the toolbar open at 500", async () => {
    const { container } = await renderPage();
    await click(moreTools());
    pressHandle(container);
    await blurWindow();
    expect(getToolbarOpen()).toBe(true);
    expect(await lastSize()).toMatchObject({ width: 500 });
  });

  it("once the mouse is released and moves, a click-away closes again", async () => {
    const { container } = await renderPage();
    await click(moreTools());
    pressHandle(container);
    fireEvent.mouseMove(document.body, { buttons: 0 });
    await blurWindow();
    expect(getToolbarOpen()).toBe(false);
    await waitFor(async () => expect(await lastSize()).toMatchObject({ width: 320 }));
  });

  it("only the drag's own blur is ignored", async () => {
    const { container } = await renderPage();
    await click(moreTools());
    pressHandle(container);
    await blurWindow();
    await blurWindow();
    expect(getToolbarOpen()).toBe(false);
  });

  it("the capsule text is not selectable", async () => {
    await renderPage();
    const record = screen.getByRole("button", { name: "Start recording" });
    expect(record.closest(".select-none")).not.toBeNull();
    expect(screen.getByTestId("contact-chip").closest(".select-none")).not.toBeNull();
  });
});

describe("toolbar open and close", () => {
  it("More tools sizes the window to the bar and reveals the toolbar group", async () => {
    await renderPage();
    const ask = screen.getByRole("button", { name: "Ask" });
    expect(hiddenAncestor(ask)).not.toBeNull();
    await click(moreTools());
    await waitFor(async () => expect(await lastSize()).toMatchObject({ width: 500, height: 54 }));
    expect(hiddenAncestor(ask)).toBeNull();
  });

  it("a typed draft survives closing and reopening", async () => {
    await renderPage();
    await click(moreTools());
    await fire("focus-text-input");
    fireEvent.change(screen.getByPlaceholderText("Ask me anything..."), { target: { value: "draft" } });
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(getToolbarOpen()).toBe(false);
    await click(moreTools());
    await click(screen.getByRole("button", { name: "Ask" }));
    expect((screen.getByPlaceholderText("Ask me anything...") as HTMLInputElement).value).toBe("draft");
  });

  it("focus-text-input while minimised changes neither the flag nor Ask", async () => {
    await renderPage();
    act(() => setMinimized(true));
    await fire("focus-text-input");
    expect(getToolbarOpen()).toBe(false);
    expect(screen.queryByPlaceholderText("Ask me anything...")).toBeNull();
  });
});

describe("minimise and reload", () => {
  it("minimise while open, restore: closed capsule at 320", async () => {
    await renderPage();
    await click(moreTools());
    await click(screen.getByRole("button", { name: "Minimize overlay" }));
    expect(getMinimized()).toBe(true);
    expect(getToolbarOpen()).toBe(false);
    await click(screen.getByRole("button", { name: "Expand Meetwings overlay" }));
    await waitFor(() => expect(getMinimized()).toBe(false));
    await waitFor(async () => expect((await lastSize()).width).toBe(320));
  });

  it("rehydrate not minimised: sizes the capsule", async () => {
    await renderPage();
    await waitFor(async () => expect((await lastSize())?.width).toBe(320));
  });

  it("rehydrate minimised: minimize_overlay with pill dims, no set_window_size", async () => {
    k.rustMinimized = true;
    await renderPage();
    await waitFor(async () =>
      expect(await mockedInvoke()).toHaveBeenCalledWith("minimize_overlay", {
        width: 260,
        height: 40,
        restyle: true,
      })
    );
    expect(await sizeCalls()).toHaveLength(0);
  });
});
