import { act, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchSTT: vi.fn(),
  vad: { errored: false as string | false, listening: false, userSpeaking: false },
  onSpeechEnd: undefined as ((a: Float32Array) => Promise<void>) | undefined,
  mounts: 0,
  unmounts: 0,
  app: {
    selectedSttProvider: { provider: "openai", variables: {} },
    allSttProviders: [{ id: "openai" }],
    meetwingsApiEnabled: false,
    selectedAudioDevices: { input: "mic-1", output: "out" },
    sttLanguage: "en",
  },
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("@ricky0123/vad-react", () => ({
  useMicVAD: (options: { onSpeechEnd: (a: Float32Array) => Promise<void> }) => {
    mocks.onSpeechEnd = options.onSpeechEnd;
    useEffect(() => {
      mocks.mounts += 1;
      return () => {
        mocks.unmounts += 1;
      };
    }, []);
    return mocks.vad;
  },
}));
vi.mock("@/contexts", () => ({ useApp: () => mocks.app }));
vi.mock("@/hooks", () => ({
  useTranslation: () => ({ translate: vi.fn(), isEnabled: false }),
  useMeetingAudio: () => ({ isProcessing: false }),
  useSpeakerDiarization: () => ({ createAudioBuffer: vi.fn() }),
}));
vi.mock("@/lib", () => ({
  fetchSTT: mocks.fetchSTT,
  secureGet: vi.fn(async () => ""),
  migrateFromLocalStorage: vi.fn(async () => {}),
}));
vi.mock("@/lib/functions/stt.function", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  fetchSTT: mocks.fetchSTT,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { AutoSpeechVAD } from "@/pages/app/components/completion/AutoSpeechVad";
import { Audio } from "@/pages/app/components/completion/Audio";
import {
  getMicHealth,
  getToolbarOpen,
  resetOverlayCapsuleForTests,
  setMicHealth,
} from "@/lib/overlay-capsule.store";

const baseProps = () => ({
  submit: vi.fn(),
  setState: vi.fn(),
  setEnableVAD: vi.fn(),
  microphoneDeviceId: "mic-1",
});
const meetingProps = () => ({
  ...baseProps(),
  meetingAssistMode: true,
  addMeetingTranscript: vi.fn(() => 1),
});
const speak = () =>
  act(async () => {
    await mocks.onSpeechEnd!(new Float32Array([0.1, 0.2]));
  });

beforeEach(() => {
  vi.clearAllMocks();
  resetOverlayCapsuleForTests();
  Object.assign(mocks.vad, { errored: false, listening: false });
  mocks.mounts = 0;
  mocks.unmounts = 0;
  mocks.app.selectedSttProvider = { provider: "openai", variables: {} };
  mocks.app.allSttProviders = [{ id: "openai" }];
});

describe("AutoSpeechVAD headless", () => {
  it("renders no button", () => {
    render(<AutoSpeechVAD {...baseProps()} />);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("publishes listening and errored, and clears both on unmount", () => {
    mocks.vad.listening = true;
    mocks.vad.errored = "boom";
    const { unmount } = render(<AutoSpeechVAD {...baseProps()} />);
    expect(getMicHealth()).toMatchObject({ listening: true, errored: true });
    unmount();
    expect(getMicHealth()).toEqual({ listening: false, errored: false, transcriptError: false });
  });

  it("mount clears a stale transcript error", () => {
    setMicHealth({ transcriptError: true });
    render(<AutoSpeechVAD {...baseProps()} />);
    expect(getMicHealth().transcriptError).toBe(false);
  });

  it("meeting mode: a throwing STT sets transcriptError and state.error; next good line clears it", async () => {
    const props = meetingProps();
    render(<AutoSpeechVAD {...props} />);
    mocks.fetchSTT.mockRejectedValueOnce(new Error("net"));
    await speak();
    expect(getMicHealth().transcriptError).toBe(true);
    expect(props.setState).toHaveBeenCalledTimes(1);
    expect(getToolbarOpen()).toBe(false);

    mocks.fetchSTT.mockResolvedValueOnce("hello there");
    await speak();
    expect(props.addMeetingTranscript).toHaveBeenCalled();
    expect(getMicHealth().transcriptError).toBe(false);
  });

  it("meeting mode: no provider sets transcriptError", async () => {
    mocks.app.selectedSttProvider = { provider: "", variables: {} };
    const props = meetingProps();
    render(<AutoSpeechVAD {...props} />);
    await speak();
    expect(getMicHealth().transcriptError).toBe(true);
    expect(props.setState).toHaveBeenCalledTimes(1);
  });

  it("meeting mode: provider config not found sets transcriptError", async () => {
    mocks.app.allSttProviders = [];
    render(<AutoSpeechVAD {...meetingProps()} />);
    await speak();
    expect(getMicHealth().transcriptError).toBe(true);
  });

  it("meeting mode: resolved unusable sentinel sets transcriptError without setState", async () => {
    mocks.fetchSTT.mockResolvedValue("Meetwings STT Error: 401");
    const props = meetingProps();
    render(<AutoSpeechVAD {...props} />);
    await speak();
    expect(getMicHealth().transcriptError).toBe(true);
    expect(props.setState).not.toHaveBeenCalled();
    expect(props.addMeetingTranscript).not.toHaveBeenCalled();
  });

  it("meeting mode: silence does not set transcriptError", async () => {
    mocks.fetchSTT.mockResolvedValue("   ");
    render(<AutoSpeechVAD {...meetingProps()} />);
    await speak();
    expect(getMicHealth().transcriptError).toBe(false);
  });

  it("transcript error, unmount, remount: false", async () => {
    mocks.fetchSTT.mockResolvedValue("Meetwings STT Error: 401");
    const { unmount } = render(<AutoSpeechVAD {...meetingProps()} />);
    await speak();
    expect(getMicHealth().transcriptError).toBe(true);
    unmount();
    render(<AutoSpeechVAD {...meetingProps()} />);
    expect(getMicHealth().transcriptError).toBe(false);
  });
});

describe("Audio", () => {
  const audioProps = (over: Record<string, unknown>) =>
    ({ ...baseProps(), meetingAssistMode: false, enableVAD: false, meetingTranscript: [], ...over }) as never;

  it("mounts the VAD only when canUseVoice && enableVAD, and renders no button", () => {
    const { rerender } = render(<Audio {...audioProps({})} />);
    expect(mocks.mounts).toBe(0);
    expect(screen.queryAllByRole("button")).toHaveLength(0);

    rerender(<Audio {...audioProps({ enableVAD: true })} />);
    expect(mocks.mounts).toBe(1);
    expect(mocks.unmounts).toBe(0);
  });

  it("does not mount the VAD without a speech provider", () => {
    mocks.app.selectedSttProvider = { provider: "", variables: {} };
    render(<Audio {...audioProps({ enableVAD: true })} />);
    expect(mocks.mounts).toBe(0);
  });

  it("meeting mode renders no guest-audio indicator", () => {
    render(<Audio {...audioProps({ enableVAD: true, meetingAssistMode: true })} />);
    expect(screen.queryByTitle("Listening for guest audio")).toBeNull();
  });
});
