import { StrictMode, type ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ASK_COLLAPSE_DEBOUNCE_MS,
  Input,
} from "@/pages/app/components/completion/Input";
import { resetOverlayCapsuleForTests, setFileDialogOpen } from "@/lib/overlay-capsule.store";
import { Files } from "@/pages/app/components/completion/Files";
import { Screenshot } from "@/pages/app/components/completion/Screenshot";

vi.mock("@/contexts", () => ({ useApp: () => ({ sttTranslationEnabled: false }) }));
vi.mock("@/pages/app/components/completion/MessageHistory", () => ({
  MessageHistory: () => <div data-testid="message-history" />,
}));
vi.mock("@/pages/app/components/completion/QuickActions", () => ({
  QuickActions: () => <div data-testid="quick-actions" />,
}));
vi.mock("@/pages/app/components/completion/MeetingTranscriptPanel", () => ({
  MeetingTranscriptPanel: () => <div data-testid="meeting-transcript-panel" />,
}));
vi.mock("@/pages/app/components/completion/ActiveModels", () => ({
  ActiveModels: () => <div data-testid="active-models" />,
}));

function makeProps(overrides: Record<string, unknown> = {}) {
  const inputRef: { current: HTMLInputElement | null } = { current: null };
  return {
    isPopoverOpen: true,
    isLoading: false,
    reset: vi.fn(),
    input: "",
    setInput: vi.fn(),
    handleKeyPress: vi.fn(),
    handlePaste: vi.fn(),
    currentConversationId: null,
    conversationHistory: [],
    startNewConversation: vi.fn(),
    messageHistoryOpen: false,
    setMessageHistoryOpen: vi.fn(),
    isContactPickerOpen: false,
    isFilesPopoverOpen: false,
    error: null,
    response: "",
    setResponse: vi.fn(),
    cancel: vi.fn(),
    scrollAreaRef: { current: null },
    inputRef,
    attachInput: vi.fn((el: HTMLInputElement | null) => {
      inputRef.current = el;
    }),
    askExpanded: true,
    onAskExpand: vi.fn(),
    onAskCollapse: vi.fn(),
    onEscapeStep: vi.fn(),
    isHidden: false,
    keepEngaged: false,
    setKeepEngaged: vi.fn(),
    setMeetingPanelHidden: vi.fn(),
    meetingTranscriptHidden: false,
    setMeetingTranscriptHidden: vi.fn(),
    enableVAD: false,
    meetingAssistMode: true,
    meetingTranscript: [
      { original: "hello", timestamp: 1000, audioSource: "microphone" },
    ],
    currentMeetingTranscript: [
      { original: "hello", timestamp: 1000, audioSource: "microphone" },
    ],
    clearMeetingTranscript: vi.fn(),
    assignSpeaker: vi.fn(),
    respondedModel: null,
    ...overrides,
  };
}

// The partial props object is deliberate: Input reads a small slice of
// UseCompletionReturn.
const asInputProps = (p: object) => p as unknown as Parameters<typeof Input>[0];

function renderInput(overrides: Record<string, unknown> = {}) {
  const props = makeProps(overrides);
  const utils = render(<Input {...asInputProps(props)} />);
  const rerenderWith = (o: Record<string, unknown>) =>
    utils.rerender(<Input {...asInputProps({ ...props, ...o })} />);
  return { props, rerenderWith, ...utils };
}

describe("the ask box transcript panel", () => {
  it("a hidden transcript stays hidden while an error holds the popover open", () => {
    renderInput({ error: "boom", meetingTranscriptHidden: true });
    expect(screen.queryByTestId("meeting-transcript-panel")).toBeNull();
  });

  it("the panel renders when the transcript is not hidden", () => {
    renderInput({ error: "boom", meetingTranscriptHidden: false });
    expect(screen.getByTestId("meeting-transcript-panel")).toBeTruthy();
  });
});

describe("the Ask box fold", () => {
  const box = () => screen.queryByPlaceholderText("Ask me anything...");
  const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
  const blur = () => {
    act(() => (box() as HTMLInputElement).blur());
  };

  it("collapsed shows the Ask icon and no text box", () => {
    renderInput({ askExpanded: false });
    expect(screen.getByRole("button", { name: "Ask" })).toBeTruthy();
    expect(box()).toBeNull();
    expect(screen.queryByTestId("message-history")).toBeNull();
  });

  it("clicking the icon expands and clears both hides", () => {
    const { props } = renderInput({ askExpanded: false });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    expect(props.setMeetingPanelHidden).toHaveBeenCalledWith(false);
    expect(props.setMeetingTranscriptHidden).toHaveBeenCalledWith(false);
    expect(props.onAskExpand).toHaveBeenCalledTimes(1);
  });

  it("expanded focuses the text box", () => {
    renderInput();
    expect(document.activeElement).toBe(box());
  });

  it("empty and blurred collapses after the debounce, not before", async () => {
    const { props } = renderInput();
    // Focused and empty: stays open well past a mount-started timer.
    await sleep(ASK_COLLAPSE_DEBOUNCE_MS * 1.5);
    expect(props.onAskCollapse).not.toHaveBeenCalled();
    blur();
    await sleep(ASK_COLLAPSE_DEBOUNCE_MS / 3);
    expect(props.onAskCollapse).not.toHaveBeenCalled();
    await waitFor(() => expect(props.onAskCollapse).toHaveBeenCalledTimes(1));
  });

  it("the fire-time re-check: a React blur while the input still has DOM focus does not collapse", async () => {
    const { props } = renderInput();
    // onBlur clears `focused`, but document.activeElement stays the input.
    fireEvent.blur(box()!);
    expect(document.activeElement).toBe(box());
    await sleep(ASK_COLLAPSE_DEBOUNCE_MS * 1.5);
    expect(props.onAskCollapse).not.toHaveBeenCalled();
  });

  it("typed text keeps it open", async () => {
    const { props } = renderInput({ input: "hi" });
    blur();
    await sleep(ASK_COLLAPSE_DEBOUNCE_MS * 1.5);
    expect(props.onAskCollapse).not.toHaveBeenCalled();
  });

  it("loading keeps it open", async () => {
    const { props } = renderInput({ isLoading: true });
    blur();
    await sleep(ASK_COLLAPSE_DEBOUNCE_MS * 1.5);
    expect(props.onAskCollapse).not.toHaveBeenCalled();
  });

  it("open message history keeps it open", async () => {
    const { props } = renderInput({ messageHistoryOpen: true });
    blur();
    await sleep(ASK_COLLAPSE_DEBOUNCE_MS * 1.5);
    expect(props.onAskCollapse).not.toHaveBeenCalled();
  });

  it("refocus inside the debounce cancels the collapse", async () => {
    const { props } = renderInput();
    blur();
    await sleep(ASK_COLLAPSE_DEBOUNCE_MS / 3);
    act(() => (box() as HTMLInputElement).focus());
    await sleep(ASK_COLLAPSE_DEBOUNCE_MS * 1.5);
    expect(props.onAskCollapse).not.toHaveBeenCalled();
  });

  it("attachInput gets the element on mount and null on unmount, and is not re-run by a re-render", () => {
    const { props, rerenderWith, unmount } = renderInput();
    expect(props.attachInput).toHaveBeenCalledTimes(1);
    expect(props.attachInput.mock.lastCall?.[0]).toBe(box());
    rerenderWith({ input: "x" });
    expect(props.attachInput).toHaveBeenCalledTimes(1);
    unmount();
    expect(props.attachInput).toHaveBeenCalledTimes(2);
    expect(props.attachInput.mock.lastCall?.[0]).toBeNull();
  });
});

describe("Ask tools inside the field", () => {
  const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
  const toolProps = (o: Record<string, unknown> = {}) => ({
    screenshotConfiguration: { enabled: true, mode: "manual" },
    attachedFiles: [],
    captureScreenshot: vi.fn(),
    handleFileSelect: vi.fn(),
    removeFile: vi.fn(),
    onRemoveAllFiles: vi.fn(),
    setIsFilesPopoverOpen: vi.fn(),
    ...o,
  });
  function renderWithTools(overrides: Record<string, unknown> = {}) {
    const tools = toolProps(overrides);
    const props = makeProps(overrides);
    const askTools = (
      <>
        <Screenshot {...asInputProps({ ...props, ...tools })} />
        <Files {...asInputProps({ ...props, ...tools })} />
      </>
    );
    const utils = render(<Input {...asInputProps({ ...props, askTools })} />);
    return { props, tools, ...utils };
  }
  const field = () => screen.getByPlaceholderText("Ask me anything...").parentElement!.parentElement!;

  beforeEach(() => resetOverlayCapsuleForTests());

  it("renders the screenshot and attach buttons inside the expanded field", () => {
    renderWithTools();
    expect(field().contains(screen.getByTitle("Attach images"))).toBe(true);
    expect(field().contains(screen.getByTitle(/^Screenshot mode/))).toBe(true);
  });

  it("clicking a tool does not fold Ask (focus stays within the field)", async () => {
    const { props } = renderWithTools();
    const shot = screen.getByTitle(/^Screenshot mode/);
    act(() => shot.focus());
    await sleep(ASK_COLLAPSE_DEBOUNCE_MS * 1.5);
    expect(props.onAskCollapse).not.toHaveBeenCalled();
  });

  it("does not fold while a screenshot is loading", async () => {
    const { props } = renderWithTools({ isScreenshotLoading: true });
    act(() => (screen.getByPlaceholderText("Ask me anything...") as HTMLInputElement).blur());
    await sleep(ASK_COLLAPSE_DEBOUNCE_MS * 1.5);
    expect(props.onAskCollapse).not.toHaveBeenCalled();
  });

  it("attach with no files: a blurred window with the file dialog open keeps Ask and the same file input", async () => {
    const { props, container } = renderWithTools();
    const fileInput = container.querySelector('input[type="file"]');
    fireEvent.click(screen.getByTitle("Attach images"));
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await sleep(ASK_COLLAPSE_DEBOUNCE_MS * 1.5);
    expect(props.onAskCollapse).not.toHaveBeenCalled();
    expect(container.querySelector('input[type="file"]')).toBe(fileInput);
  });

  it("folds once the file dialog is over", async () => {
    const { props } = renderWithTools();
    act(() => setFileDialogOpen(true));
    act(() => (screen.getByPlaceholderText("Ask me anything...") as HTMLInputElement).blur());
    await sleep(ASK_COLLAPSE_DEBOUNCE_MS * 1.5);
    expect(props.onAskCollapse).not.toHaveBeenCalled();
    act(() => setFileDialogOpen(false));
    await waitFor(() => expect(props.onAskCollapse).toHaveBeenCalledTimes(1));
  });
});

describe("<Completion /> and the Ask box fold", () => {
  beforeEach(() => vi.clearAllMocks());

  async function renderCompletion(
    opts: {
      holding?: boolean;
      strict?: boolean;
      heldContactName?: string | null;
      pickerContactName?: string | null;
    } = {}
  ) {
    vi.resetModules();
    const inputProps: { current: any } = { current: null };
    const completion = {
      enableVAD: false,
      recording: false,
      toggleRecording: vi.fn(),
      setMeetingPanelHidden: vi.fn(),
      setMeetingTranscriptHidden: vi.fn(),
      setMessageHistoryOpen: vi.fn(),
      setEnableVAD: vi.fn(),
      meetingAssistMode: true,
      meetingTranscript: [],
      currentMeetingTranscript: [],
      currentConversationId: null,
      submit: vi.fn(),
      submitWithMeetingContext: vi.fn(),
      flushUnsavedMeetingTranscript: vi.fn(),
      startNewConversation: vi.fn(),
      isContactPickerOpen: false,
      setIsContactPickerOpen: vi.fn(),
      setIsFilesPopoverOpen: vi.fn(),
      setTargetCount: vi.fn(),
      setCalendarBlockPresent: vi.fn(),
    };
    const unlisten = vi.fn();
    let focusHandler: (() => void) | null = null;
    const listen = vi.fn(async (_event: string, cb: () => void) => {
      focusHandler = cb;
      return unlisten;
    });
    vi.doMock("@tauri-apps/api/event", () => ({ listen }));
    vi.doMock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => {}) }));
    vi.doMock("@tauri-apps/api/webviewWindow", () => ({
      getCurrentWebviewWindow: () => ({
        setFocus: async () => {},
        onFocusChanged: async () => () => {},
      }),
    }));
    vi.doMock("@/hooks", async (importOriginal) => ({
      ...(await importOriginal<object>()),
      useCompletion: () => completion,
      useQuickActions: () => ({}),
      usePillRecordAction: vi.fn(),
      useMeetingAutoRecord: vi.fn(),
      useNotionPick: () => ({
        picked: false,
        pickedRef: { current: false },
        sourceRef: { current: "hand" },
        toggle: vi.fn(),
        clear: vi.fn(),
      }),
      useOdooTarget: () => ({
        targetsRef: { current: [] },
        addTarget: vi.fn(),
        onCreateContact: vi.fn(),
        pickerProps: {
          contactName: opts.pickerContactName ?? null,
          cache: { kind: "never-synced" },
          targets: [],
        },
      }),
      useCalendarProposal: () => ({ present: false }),
      useCalendarAutoSelect: vi.fn(),
      useGoogleMeetingCapture: vi.fn(),
      useMeetingLog: () => ({
        holding: !!opts.holding,
        heldContactName: opts.heldContactName ?? null,
        onUndo: vi.fn(),
        undoBlockedMessage: null,
      }),
    }));
    vi.doMock("@/hooks/useNotionConfigured", () => ({
      useNotionConfigured: () => false,
      useOdooSetupState: () => "complete",
    }));
    vi.doMock("@/contexts", () => ({
      useApp: () => ({
        allAiProviders: [{ id: "openai" }],
        selectedAIProvider: { provider: "openai", variables: {} },
        selectedSttProvider: { provider: "", variables: {} },
      }),
    }));
    vi.doMock("@/lib", () => ({
      getPlatform: () => "windows",
      shouldUseMeetwingsAPI: vi.fn(async () => false),
    }));
    for (const name of ["Audio", "Screenshot", "Files", "ContactPicker", "MeetingLogStrip"]) {
      vi.doMock(`@/pages/app/components/completion/${name}`, () => ({
        [name]: (p: { contactName?: string | null }) => (
          <div data-testid={name} data-contact={p.contactName ?? undefined} />
        ),
      }));
    }
    vi.doMock("@/pages/app/components/completion/Input", () => ({
      Input: (p: { askExpanded: boolean; askTools: ReactNode }) => {
        inputProps.current = p;
        return <div data-testid="Input">{p.askExpanded && p.askTools}</div>;
      },
    }));

    const { Completion } = await import("@/pages/app/components/completion");
    const tree = <Completion isHidden={false} systemAudio={{ capturing: false } as any} />;
    const utils = render(opts.strict ? <StrictMode>{tree}</StrictMode> : tree);
    await act(async () => {});
    const expand = () => act(() => inputProps.current.onAskExpand());
    return { ...utils, completion, listen, unlisten, inputProps, expand, fire: () => focusHandler };
  }

  const has = (id: string) => screen.queryByTestId(id) !== null;

  it("collapsed renders picker, screenshot and files", async () => {
    await renderCompletion();
    expect(has("ContactPicker") && has("Screenshot") && has("Files")).toBe(true);
  });

  it("expanded drops the picker, shows each tool once inside Input, keeps Audio", async () => {
    const { expand } = await renderCompletion();
    await expand();
    expect(has("ContactPicker")).toBe(false);
    expect(screen.getAllByTestId("Screenshot")).toHaveLength(1);
    expect(screen.getAllByTestId("Files")).toHaveLength(1);
    expect(screen.getByTestId("Input").contains(screen.getByTestId("Files"))).toBe(true);
    expect(has("Audio")).toBe(true);
  });

  it("expanded keeps the meeting-log Undo strip during a hold", async () => {
    const { expand } = await renderCompletion({ holding: true });
    await expand();
    expect(has("MeetingLogStrip")).toBe(true);
  });

  it("the Undo strip names the held row's contact, not the live picker's", async () => {
    // A new-call reset can clear or re-pick the targets mid-hold.
    await renderCompletion({
      holding: true,
      heldContactName: "Ada Lovelace",
      pickerContactName: "Bob Builder",
    });
    expect(screen.getByTestId("MeetingLogStrip").dataset.contact).toBe("Ada Lovelace");
  });

  it("expanding closes the picker and files popovers first", async () => {
    const { expand, completion, inputProps } = await renderCompletion();
    await expand();
    expect(completion.setIsContactPickerOpen).toHaveBeenCalledWith(false);
    expect(completion.setIsFilesPopoverOpen).toHaveBeenCalledWith(false);
    expect(inputProps.current.askExpanded).toBe(true);
  });

  it("collapsing brings the buttons back and leaves both popover flags false", async () => {
    const { expand, inputProps, completion } = await renderCompletion();
    await expand();
    completion.setIsContactPickerOpen.mockClear();
    completion.setIsFilesPopoverOpen.mockClear();
    await act(async () => inputProps.current.onAskCollapse());
    expect(has("Screenshot")).toBe(true);
    expect(inputProps.current.askExpanded).toBe(false);
    expect(completion.setIsContactPickerOpen).toHaveBeenLastCalledWith(false);
    expect(completion.setIsFilesPopoverOpen).toHaveBeenLastCalledWith(false);
  });

  it("focus-text-input expands", async () => {
    const { listen, fire, inputProps } = await renderCompletion();
    expect(listen).toHaveBeenCalledWith("focus-text-input", expect.any(Function));
    await act(async () => fire()!());
    expect(inputProps.current.askExpanded).toBe(true);
    expect(screen.getAllByTestId("Screenshot")).toHaveLength(1);
  });

  it("the listener is removed on unmount", async () => {
    const { unmount, unlisten } = await renderCompletion();
    unmount();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("StrictMode registers one listener", async () => {
    const { unmount, listen, unlisten } = await renderCompletion({ strict: true });
    // Two registrations, but the first (cancelled) one is released at once.
    expect(listen).toHaveBeenCalledTimes(2);
    expect(unlisten).toHaveBeenCalledTimes(1);
    unmount();
    expect(unlisten).toHaveBeenCalledTimes(2);
  });
});
