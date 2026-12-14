import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "@/config";
import {
  getToolbarOpen,
  resetOverlayCapsuleForTests,
  setManualStartedAt,
  setMicHealth,
} from "@/lib/overlay-capsule.store";
import { getDefaultShortcutsConfig } from "@/lib/storage/shortcuts.storage";
import { RecordSlot, StopButton, ToolbarToggle } from "@/pages/app/components/capsule";

vi.mock("@/hooks/useWindow", async () => {
  const store = await import("@/lib/overlay-capsule.store");
  return { toggleToolbar: () => store.setToolbarOpenFlag(!store.getToolbarOpen()) };
});

const storeKey = (patch: object) => {
  const cfg = getDefaultShortcutsConfig();
  cfg.bindings.audio_recording = { ...cfg.bindings.audio_recording, ...patch };
  // setup.ts replaces localStorage with bare mocks.
  vi.mocked(localStorage.getItem).mockImplementation((k) =>
    k === STORAGE_KEYS.SHORTCUTS ? JSON.stringify(cfg) : null
  );
};

beforeEach(() => {
  vi.mocked(localStorage.getItem).mockReset();
  resetOverlayCapsuleForTests();
});
afterEach(() => {
  cleanup();
  resetOverlayCapsuleForTests();
});

describe("RecordSlot idle", () => {
  it("shows Record, names the bound key, and toggles", () => {
    storeKey({ key: "ctrl+shift+a", enabled: true });
    const onToggle = vi.fn();
    render(<RecordSlot recording={false} onToggle={onToggle} />);
    const btn = screen.getByRole("button", { name: "Start recording" });
    expect(btn.textContent).toBe("Record");
    expect(btn.title).toBe("Start recording · Ctrl + Shift + A");
    fireEvent.click(btn);
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it("follows a rebound key and drops it when cleared or disabled", () => {
    storeKey({ key: "ctrl+alt+r", enabled: true });
    const { unmount } = render(<RecordSlot recording={false} onToggle={vi.fn()} />);
    expect(screen.getByRole("button").title).toBe("Start recording · Ctrl + Alt + R");
    unmount();
    storeKey({ key: "", enabled: true });
    const second = render(<RecordSlot recording={false} onToggle={vi.fn()} />);
    expect(screen.getByRole("button").title).toBe("Start recording");
    second.unmount();
    storeKey({ key: "ctrl+alt+r", enabled: false });
    render(<RecordSlot recording={false} onToggle={vi.fn()} />);
    expect(screen.getByRole("button").title).toBe("Start recording");
  });

  it("disabledReason disables and becomes the title", () => {
    render(
      <RecordSlot recording={false} onToggle={vi.fn()} disabledReason="Configure & verify Speech-to-Text" />
    );
    const btn = screen.getByRole("button");
    expect(btn).toBeDisabled();
    expect(btn.title).toBe("Configure & verify Speech-to-Text");
    // Button's base disabled:pointer-events-none would swallow the hover title.
    expect(btn.className).toContain("disabled:pointer-events-auto");
    expect(btn.className).not.toContain("disabled:pointer-events-none");
  });
});

describe("RecordSlot recording", () => {
  beforeEach(() => setManualStartedAt(Date.now()));

  it("shows the clock when listening", () => {
    setMicHealth({ listening: true });
    render(<RecordSlot recording onToggle={vi.fn()} />);
    expect(screen.getByTestId("recording-clock").textContent).toBe("0:00");
    expect(screen.queryByText("Record")).toBeNull();
  });

  it("shows Starting… until listening", () => {
    render(<RecordSlot recording onToggle={vi.fn()} />);
    expect(screen.getByText("Starting…")).toBeTruthy();
  });

  it("shows destructive errors", () => {
    render(<RecordSlot recording onToggle={vi.fn()} />);
    act(() => setMicHealth({ errored: true }));
    expect(screen.getByText("Mic error").className).toContain("text-destructive");
    act(() => setMicHealth({ errored: false, listening: true, transcriptError: true }));
    expect(screen.getByText("Transcript error").className).toContain("text-destructive");
  });

  it("announces errors in a live region; the ticking clock is outside any", () => {
    setMicHealth({ listening: true });
    const { container } = render(<RecordSlot recording onToggle={vi.fn()} />);
    expect(container.querySelector('[role="status"]')).toBeNull();
    act(() => setMicHealth({ errored: true }));
    expect(screen.getByText("Mic error").getAttribute("role")).toBe("status");
  });

  it("never renders a mic icon", () => {
    const { container, rerender } = render(<RecordSlot recording={false} onToggle={vi.fn()} />);
    const mic = '.lucide-mic, .lucide-mic-off';
    expect(container.querySelector(mic)).toBeNull();
    rerender(<RecordSlot recording onToggle={vi.fn()} />);
    expect(container.querySelector(mic)).toBeNull();
  });
});

describe("StopButton", () => {
  it("calls onStop", () => {
    const onStop = vi.fn();
    render(<StopButton onStop={onStop} />);
    const btn = screen.getByRole("button", { name: "Stop recording" });
    expect(btn.textContent).toBe("Stop");
    fireEvent.click(btn);
    expect(onStop).toHaveBeenCalledOnce();
  });
});

describe("ToolbarToggle", () => {
  it("toggles label and aria-expanded", () => {
    render(<ToolbarToggle />);
    const closed = screen.getByRole("button", { name: "More tools" });
    expect(closed.getAttribute("aria-expanded")).toBe("false");
    expect(closed.title).toBe("More tools");
    fireEvent.click(screen.getByRole("button"));
    expect(getToolbarOpen()).toBe(true);
    const open = screen.getByRole("button", { name: "Close tools" });
    expect(open.getAttribute("aria-expanded")).toBe("true");
    expect(open.title).toBe("Close tools");
  });
});
