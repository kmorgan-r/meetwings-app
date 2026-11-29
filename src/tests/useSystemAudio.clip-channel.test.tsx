import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The live-answers path (system-audio button) gets its speech clips as raw WAV
// bytes on the Channel it passes to start_system_audio_capture, like the
// meeting-audio hook, instead of base64 in a global `speech-detected` event
// (#114).

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  httpFetch: vi.fn(),
}));

// The real fetchSTT runs against this provider; only the HTTP call is stubbed.
const OPENAI_STT = {
  id: "openai",
  name: "OpenAI",
  curl: 'curl -X POST "https://api.openai.com/v1/audio/transcriptions" -H "Authorization: Bearer {{API_KEY}}" -F "file=@audio.wav" -F "model=whisper-1"',
  responseContentPath: "text",
  isStreaming: false,
};

vi.mock("@/contexts", () => ({
  useApp: () => ({
    selectedSttProvider: { provider: "openai", variables: {} },
    allSttProviders: [OPENAI_STT],
    selectedAIProvider: { provider: null },
    allAiProviders: [],
    systemPrompt: "",
    selectedAudioDevices: { output: "default" },
    sttLanguage: "en",
  }),
}));
vi.mock("@/hooks", () => ({
  useWindowResize: () => ({ resizeWindow: vi.fn() }),
  useGlobalShortcuts: () => ({ registerSystemAudioCallback: vi.fn() }),
}));
vi.mock("@tauri-apps/api/core", async () => ({
  invoke: mocks.invoke,
  Channel: (await import("./helpers/tauri-channel")).FakeChannel,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: mocks.httpFetch }));
// shouldUseMeetwingsAPI stays real: setup.ts stubs localStorage, so the
// Meetwings API flag reads as off and the selected provider is used.

// Load the @/lib barrel before the hook. useSystemAudio imports
// @/lib/functions first, and inside that import something loads @/lib, whose
// `export * from "./functions"` vitest copies while functions is still half
// loaded: shouldUseMeetwingsAPI is then missing from @/lib. Real ESM in the
// app resolves the binding live; only the test transform is order-sensitive.
import "@/lib";
import { useSystemAudio } from "@/hooks/useSystemAudio";
import { blobText, clipBytes, lastClipChannel } from "./helpers/tauri-channel";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.invoke.mockReset().mockImplementation(async (command: string) =>
    command === "check_system_audio_access" ? true : undefined
  );
  mocks.listen.mockReset().mockResolvedValue(() => {});
  mocks.httpFetch.mockReset().mockImplementation(
    async () =>
      new Response(JSON.stringify({ text: "What is the budget?" }), {
        status: 200,
      })
  );
});

describe("useSystemAudio - speech clips arrive as raw bytes on a channel", () => {
  it("transcribes the WAV bytes sent on the channel startCapture opened", async () => {
    const { result } = renderHook(() => useSystemAudio());

    await act(async () => {
      await result.current.startCapture();
    });
    await act(async () => {
      lastClipChannel(mocks.invoke).onmessage(clipBytes("RIFF a question"));
    });

    await waitFor(() =>
      expect(result.current.lastTranscription).toBe("What is the budget?")
    );
    const body = mocks.httpFetch.mock.calls[0][1].body as FormData;
    const uploaded = body.get("file") as Blob;
    expect(uploaded.type).toBe("audio/wav");
    expect(await blobText(uploaded)).toBe("RIFF a question");
  });

  it("shows why transcription failed when the speech provider can't be reached", async () => {
    mocks.httpFetch.mockRejectedValue(new Error("connection refused"));
    const { result } = renderHook(() => useSystemAudio());

    await act(async () => {
      await result.current.startCapture();
    });
    await act(async () => {
      lastClipChannel(mocks.invoke).onmessage(clipBytes("RIFF a question"));
    });

    await waitFor(() =>
      expect(result.current.error).toContain("connection refused")
    );
    expect(result.current.lastTranscription).toBe("");
  });

  it("no longer listens for the base64 speech-detected event", async () => {
    renderHook(() => useSystemAudio());
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.listen).not.toHaveBeenCalledWith(
      "speech-detected",
      expect.anything()
    );
  });
});
