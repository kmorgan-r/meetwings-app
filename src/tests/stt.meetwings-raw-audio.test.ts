import { beforeEach, describe, expect, it, vi } from "vitest";

// With the Meetwings cloud API, fetchSTT hands each clip to the Rust command
// transcribe_audio. It sends the WAV as the raw request body (#114): as base64
// in a JSON argument, a 30 s clip reached the main process as 1.3 MB of text
// and was copied twice more before it was decoded.

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  shouldUseMeetwingsAPI: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn() }));
vi.mock("@/lib/functions/meetwings.api", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  shouldUseMeetwingsAPI: mocks.shouldUseMeetwingsAPI,
}));

import { fetchSTT } from "@/lib/functions/stt.function";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.shouldUseMeetwingsAPI.mockResolvedValue(true);
  mocks.invoke.mockResolvedValue({ success: true, transcription: "Hi there." });
});

describe("fetchSTT with the Meetwings API", () => {
  it("sends the clip to transcribe_audio as raw bytes, not base64", async () => {
    const audio = new Blob([new TextEncoder().encode("RIFF raw clip")], {
      type: "audio/wav",
    });

    const text = await fetchSTT({
      provider: undefined,
      selectedProvider: { provider: "", variables: {} },
      audio,
    });

    expect(text).toBe("Hi there.");
    const [command, payload] = mocks.invoke.mock.calls[0];
    expect(command).toBe("transcribe_audio");
    expect(payload).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(payload as Uint8Array)).toBe("RIFF raw clip");
  });
});
