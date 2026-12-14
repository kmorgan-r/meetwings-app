import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMeetingCardsForTests } from "@/lib/meeting-cards.store";
import { resetOverlayCapsuleForTests, setManualStartedAt } from "@/lib/overlay-capsule.store";
import { RecordingClock } from "@/pages/app/components/RecordingClock";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  resetMeetingCardsForTests();
  resetOverlayCapsuleForTests();
});
afterEach(() => {
  cleanup();
  resetMeetingCardsForTests();
  resetOverlayCapsuleForTests();
  vi.useRealTimers();
});

describe("RecordingClock", () => {
  it("ticks each second and renders nothing without a start", () => {
    const { container, unmount } = render(<RecordingClock />);
    expect(container).toBeEmptyDOMElement();
    unmount();
    setManualStartedAt(Date.now());
    render(<RecordingClock />);
    expect(screen.getByTestId("recording-clock").textContent).toBe("0:00");
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId("recording-clock").textContent).toBe("0:01");
  });

  it("shows a start set after mount with no tick", () => {
    render(<RecordingClock />);
    act(() => setManualStartedAt(Date.now()));
    expect(screen.getByTestId("recording-clock").textContent).toBe("0:00");
  });

  it("two clocks mounted 400ms apart agree", () => {
    setManualStartedAt(Date.now());
    render(<RecordingClock />);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    render(<RecordingClock />);
    for (let i = 0; i < 3; i++) {
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      const [a, b] = screen.getAllByTestId("recording-clock");
      expect(a.textContent).toBe(b.textContent);
    }
  });

  it("disappears when the start clears", () => {
    setManualStartedAt(Date.now());
    render(<RecordingClock />);
    act(() => setManualStartedAt(null));
    expect(screen.queryByTestId("recording-clock")).toBeNull();
  });
});
