import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Speech clips reach the meeting-audio hook as raw WAV bytes on a Channel that
// it hands to start_system_audio_capture, not as base64 inside a global
// `speech-detected` event (#114). The event copied each 30 s clip several
// times over in Meetwings' main process: as base64, as the event's JSON, and
// as the script Tauri builds to deliver that JSON to the webview.

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  fetchSTT: vi.fn(),
  listen: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", async () => ({
  invoke: mocks.invoke,
  Channel: (await import("./helpers/tauri-channel")).FakeChannel,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("@/lib/functions/stt.function", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchSTT: mocks.fetchSTT,
}));

import { useMeetingAudio } from "@/hooks/useMeetingAudio";
import { blobText, clipBytes, lastClipChannel } from "./helpers/tauri-channel";

type Props = Parameters<typeof useMeetingAudio>[0];

const makeProps = (overrides: Partial<Props> = {}): Props => ({
  enabled: true,
  onSystemAudioTranscript: vi.fn(),
  onError: vi.fn(),
  selectedSttProvider: { provider: "openai", variables: {} },
  sttLanguage: "en",
  ...overrides,
});

const mount = (props: Props) =>
  renderHook((p: Props) => useMeetingAudio(p), { initialProps: props });

const startCalls = () =>
  mocks.invoke.mock.calls.filter(([c]) => c === "start_system_audio_capture");

const waitForStart = (n = 1) =>
  waitFor(() => expect(startCalls()).toHaveLength(n));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.invoke.mockReset().mockResolvedValue(undefined);
  mocks.listen.mockReset().mockResolvedValue(() => {});
  mocks.fetchSTT.mockReset().mockResolvedValue("Hello from the other side.");
});

describe("useMeetingAudio - speech clips arrive as raw bytes on a channel", () => {
  it("transcribes the WAV bytes Rust sends on the channel it started capture with", async () => {
    const onSystemAudioTranscript = vi.fn();
    mount(makeProps({ onSystemAudioTranscript }));
    await waitForStart();

    await act(async () => {
      lastClipChannel(mocks.invoke).onmessage(clipBytes("RIFF clip one"));
    });

    await waitFor(() => expect(onSystemAudioTranscript).toHaveBeenCalledTimes(1));
    const audio: Blob = mocks.fetchSTT.mock.calls[0][0].audio;
    expect(audio.type).toBe("audio/wav");
    expect(await blobText(audio)).toBe("RIFF clip one");
  });

  it("no longer listens for the base64 speech-detected event", async () => {
    mount(makeProps());
    await waitForStart();
    expect(mocks.listen).not.toHaveBeenCalledWith(
      "speech-detected",
      expect.anything()
    );
  });

  it("ignores a clip that arrives on the channel of a capture it has stopped", async () => {
    const props = makeProps({ outputDeviceId: "speakers" });
    const view = mount(props);
    await waitForStart();
    const oldChannel = lastClipChannel(mocks.invoke);

    // A device change stops this capture and starts another on a new channel.
    view.rerender({ ...props, outputDeviceId: "headphones" });
    await waitForStart(2);
    expect(lastClipChannel(mocks.invoke)).not.toBe(oldChannel);

    await act(async () => {
      oldChannel.onmessage(clipBytes("late clip from the old capture"));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.fetchSTT).not.toHaveBeenCalled();
  });
});
