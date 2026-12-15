import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";

const GROQ = { provider: "groq", variables: { api_key: "G" } };

vi.mock("@/contexts", () => ({
  useApp: () => ({
    selectedSttProvider: GROQ,
    allSttProviders: [],
    meetwingsApiEnabled: false,
    selectedAudioDevices: { input: "", output: "" },
    sttLanguage: "en",
  }),
}));

vi.mock("@/hooks", () => ({
  useMeetingAudio: vi.fn(),
  useTranslation: () => ({ translate: vi.fn(), isEnabled: false }),
  useSpeakerDiarization: () => ({ createAudioBuffer: vi.fn(() => null) }),
}));

vi.mock("@/pages/app/components/completion/AutoSpeechVad", () => ({
  AutoSpeechVAD: () => null,
}));

const keyModule = vi.hoisted(() => ({
  readAssemblyAIKey: vi.fn(async () => "K"),
}));
vi.mock("@/lib/storage/assemblyai-key.storage", () => keyModule);

import { Audio } from "@/pages/app/components/completion/Audio";

const props = (enableVAD: boolean) =>
  ({ enableVAD, setEnableVAD: vi.fn(), meetingAssistMode: true }) as any;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Audio re-reads the shared AssemblyAI key", () => {
  // With another STT provider selected, a key edited on the Speakers page
  // (another window) changes neither the provider nor the live key, so the
  // overlay must re-read when recording starts.
  it("re-reads when recording starts", async () => {
    const { rerender } = render(<Audio {...props(false)} />);
    await waitFor(() => expect(keyModule.readAssemblyAIKey).toHaveBeenCalledTimes(1));

    rerender(<Audio {...props(true)} />);
    await waitFor(() => expect(keyModule.readAssemblyAIKey).toHaveBeenCalledTimes(2));
    expect(keyModule.readAssemblyAIKey).toHaveBeenLastCalledWith(GROQ);
  });
});
