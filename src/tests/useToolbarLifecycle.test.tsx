import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/overlay-minimize.store", () => ({ getMinimized: () => false }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve() }));

let focusHandler: ((e: { payload: boolean }) => void) | null = null;
const onFocusChanged = vi.fn((cb: (e: { payload: boolean }) => void) => {
  focusHandler = cb;
  return Promise.resolve(() => {});
});
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    label: "main",
    setFocus: () => Promise.resolve(),
    onFocusChanged,
  }),
}));

import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { closeToolbar, openToolbar } from "@/hooks/useWindow";
import {
  IDLE_LIFECYCLE_INPUT,
  useToolbarLifecycle,
  type ToolbarLifecycleInput,
} from "@/hooks/useToolbarLifecycle";
import {
  getFileDialogOpen,
  getToolbarOpen,
  resetOverlayCapsuleForTests,
  setFileDialogOpen,
} from "@/lib/overlay-capsule.store";
import { Files } from "@/pages/app/components/completion/Files";

const mkInput = (over: Partial<ToolbarLifecycleInput> = {}): ToolbarLifecycleInput => ({
  askExpanded: false,
  collapseAsk: vi.fn(),
  input: "",
  isLoading: false,
  isScreenshotLoading: false,
  recording: false,
  messageHistoryOpen: false,
  setMessageHistoryOpen: vi.fn(),
  isContactPickerOpen: false,
  isFilesPopoverOpen: false,
  setIsContactPickerOpen: vi.fn(),
  setIsFilesPopoverOpen: vi.fn(),
  setMeetingPanelHidden: vi.fn(),
  setMeetingTranscriptHidden: vi.fn(),
  ...over,
});

const setup = async (over: Partial<ToolbarLifecycleInput> = {}) => {
  const props = { current: mkInput(over) };
  const hook = renderHook(() => useToolbarLifecycle(props.current));
  await act(async () => {});
  return { props, ...hook };
};
const blur = () => act(() => focusHandler!({ payload: false }));
const focus = () => act(() => focusHandler!({ payload: true }));
const esc = () => {
  const ev = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  act(() => {
    window.dispatchEvent(ev);
  });
  return ev;
};

beforeEach(() => {
  resetOverlayCapsuleForTests();
  focusHandler = null;
  onFocusChanged.mockClear();
});
afterEach(() => {
  act(() => closeToolbar());
});

describe("Esc layers", () => {
  it("collapses Ask first, then closes", async () => {
    const { props, rerender } = await setup({ askExpanded: true });
    act(() => openToolbar());
    esc();
    expect(props.current.collapseAsk).toHaveBeenCalledTimes(1);
    expect(getToolbarOpen()).toBe(true);
    props.current = { ...props.current, askExpanded: false };
    rerender();
    esc();
    expect(getToolbarOpen()).toBe(false);
  });

  it.each([
    ["isContactPickerOpen"],
    ["isFilesPopoverOpen"],
    ["messageHistoryOpen"],
  ] as const)("does nothing with %s", async (flag) => {
    await setup({ [flag]: true });
    act(() => openToolbar());
    esc();
    expect(getToolbarOpen()).toBe(true);
  });

  it("ignores a defaultPrevented Esc", async () => {
    await setup();
    act(() => openToolbar());
    const ev = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    ev.preventDefault();
    act(() => {
      window.dispatchEvent(ev);
    });
    expect(getToolbarOpen()).toBe(true);
  });

  it("closed toolbar keeps a held Ask draft", async () => {
    const { props, result } = await setup({ askExpanded: true });
    esc();
    act(() => result.current.escStep());
    expect(props.current.collapseAsk).not.toHaveBeenCalled();
  });

  it("escStep one layer at a time", async () => {
    const { props, result, rerender } = await setup({ askExpanded: true });
    act(() => openToolbar());
    act(() => result.current.escStep());
    expect(props.current.collapseAsk).toHaveBeenCalledTimes(1);
    expect(getToolbarOpen()).toBe(true);
    props.current = { ...props.current, askExpanded: false };
    rerender();
    act(() => result.current.escStep());
    expect(getToolbarOpen()).toBe(false);
  });
});

describe("focus loss", () => {
  it.each([
    ["input", { input: "draft" }],
    ["isLoading", { isLoading: true }],
    ["isScreenshotLoading", { isScreenshotLoading: true }],
    ["messageHistoryOpen", { messageHistoryOpen: true }],
    ["isContactPickerOpen", { isContactPickerOpen: true }],
    ["isFilesPopoverOpen", { isFilesPopoverOpen: true }],
  ] as const)("holds open with %s", async (_n, over) => {
    await setup(over);
    act(() => openToolbar());
    blur();
    expect(getToolbarOpen()).toBe(true);
  });

  it("holds open while the file dialog is open", async () => {
    await setup();
    act(() => openToolbar());
    setFileDialogOpen(true);
    blur();
    expect(getToolbarOpen()).toBe(true);
  });

  it("closes when only recording", async () => {
    await setup({ recording: true });
    act(() => openToolbar());
    blur();
    expect(getToolbarOpen()).toBe(false);
  });

  it("does not re-subscribe on input change", async () => {
    const { props, rerender } = await setup();
    props.current = { ...props.current, input: "a" };
    rerender();
    props.current = { ...props.current, input: "ab" };
    rerender();
    expect(onFocusChanged).toHaveBeenCalledTimes(1);
  });

  it("focus gained clears the file-dialog flag", async () => {
    await setup();
    setFileDialogOpen(true);
    focus();
    expect(getFileDialogOpen()).toBe(false);
  });

  it("IDLE input: Esc and blur close", async () => {
    renderHook(() => useToolbarLifecycle(IDLE_LIFECYCLE_INPUT));
    await act(async () => {});
    act(() => openToolbar());
    esc();
    expect(getToolbarOpen()).toBe(false);
    act(() => openToolbar());
    blur();
    expect(getToolbarOpen()).toBe(false);
  });
});

describe("Files.tsx file dialog flag", () => {
  const files = (n: number) =>
    ({
      attachedFiles: Array.from({ length: n }, (_, i) => ({
        id: String(i), name: "a.png", type: "image/png", base64: "", size: 1,
      })),
      handleFileSelect: vi.fn(),
      removeFile: vi.fn(),
      onRemoveAllFiles: vi.fn(),
      isLoading: false,
      isFilesPopoverOpen: n > 0,
      setIsFilesPopoverOpen: vi.fn(),
    }) as never;

  it("Attach sets, change and cancel clear", () => {
    const { container } = render(<Files {...files(0)} />);
    const input = container.querySelector("input")!;
    input.click = vi.fn();
    fireEvent.click(screen.getByTitle("Attach images"));
    expect(getFileDialogOpen()).toBe(true);
    fireEvent.change(input);
    expect(getFileDialogOpen()).toBe(false);
    fireEvent.click(screen.getByTitle("Attach images"));
    expect(getFileDialogOpen()).toBe(true);
    fireEvent(input, new Event("cancel"));
    expect(getFileDialogOpen()).toBe(false);
  });

  it("Add more sets", () => {
    const { container } = render(<Files {...files(1)} />);
    container.querySelector("input")!.click = vi.fn();
    fireEvent.click(screen.getByText(/Add More Images/));
    expect(getFileDialogOpen()).toBe(true);
  });
});

describe("close handler", () => {
  it("sets picker, files, history false", async () => {
    const { props } = await setup({
      isContactPickerOpen: true, isFilesPopoverOpen: true, messageHistoryOpen: true,
    });
    act(() => openToolbar());
    act(() => closeToolbar());
    expect(props.current.setIsContactPickerOpen).toHaveBeenCalledWith(false);
    expect(props.current.setIsFilesPopoverOpen).toHaveBeenCalledWith(false);
    expect(props.current.setMessageHistoryOpen).toHaveBeenCalledWith(false);
  });

  it("collapses empty Ask only", async () => {
    const a = await setup({ askExpanded: true });
    act(() => openToolbar());
    act(() => closeToolbar());
    expect(a.props.current.collapseAsk).toHaveBeenCalledTimes(1);
    a.unmount();
    for (const over of [{ input: "text" }, { isLoading: true }]) {
      const b = await setup({ askExpanded: true, ...over });
      act(() => openToolbar());
      act(() => closeToolbar());
      expect(b.props.current.collapseAsk).not.toHaveBeenCalled();
      expect(b.props.current.input).toBe(over.input ?? "");
      b.unmount();
    }
  });
});

describe("open edge", () => {
  it("resets panel; transcript only when recording", async () => {
    const a = await setup({ recording: false });
    act(() => openToolbar());
    expect(a.props.current.setMeetingPanelHidden).toHaveBeenCalledWith(false);
    expect(a.props.current.setMeetingTranscriptHidden).not.toHaveBeenCalled();
    a.unmount();
    act(() => closeToolbar());
    const b = await setup({ recording: true });
    act(() => openToolbar());
    expect(b.props.current.setMeetingTranscriptHidden).toHaveBeenCalledWith(false);
  });

  it("no second call when already open", async () => {
    const { props } = await setup();
    act(() => openToolbar());
    act(() => openToolbar());
    expect(props.current.setMeetingPanelHidden).toHaveBeenCalledTimes(1);
  });
});
