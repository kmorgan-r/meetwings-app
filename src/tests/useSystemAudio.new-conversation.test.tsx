import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useSystemAudio } from "@/hooks/useSystemAudio";
import { setCapturingConversationId } from "@/lib/storage/active-conversation.storage";

// useSystemAudio() calls useApp() (app.context.tsx:806-808 throws outside an
// AppProvider), plus useWindowResize/useGlobalShortcuts from "@/hooks" and a
// Tauri listen(...) in a mount effect - none of this test's concern, but the
// hook does not mount without them.
vi.mock("@/contexts", () => ({
  useApp: () => ({
    selectedSttProvider: null,
    allSttProviders: [],
    selectedAIProvider: { provider: null },
    allAiProviders: [],
    systemPrompt: "",
    selectedAudioDevices: {},
    sttLanguage: "en",
  }),
}));
vi.mock("@/hooks", () => ({
  useWindowResize: () => ({ resizeWindow: vi.fn() }),
  useGlobalShortcuts: () => ({ registerSystemAudioCallback: vi.fn() }),
}));
vi.mock("@tauri-apps/api/core", async () => ({
  invoke: vi.fn().mockResolvedValue(true),
  Channel: (await import("./helpers/tauri-channel")).FakeChannel,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
// setup.ts stubs localStorage with no-op mocks, so the write is what's observable.
vi.mock("@/lib/storage/active-conversation.storage", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  setCapturingConversationId: vi.fn(),
}));

// `@/lib` is deliberately left unmocked, as meeting-log-page.test.tsx:72-77
// does for the same reason: this test asserts two ids DIFFER, and the
// meeting-assist suite's constant-"conversation-1" mock would make that
// impossible. The real generateConversationId supplies distinct ids, which
// is exactly what is under test - that useSystemAudio's own
// startNewConversation is NOT part of Task 3's ensureConversationId fix and
// must keep minting a fresh id every time it is called.
describe("useSystemAudio new conversation", () => {
  it("mints a distinct id for each new conversation", async () => {
    const { result } = renderHook(() => useSystemAudio());

    await act(async () => {
      result.current.startNewConversation();
    });
    const first = result.current.conversation.id;

    await act(async () => {
      result.current.startNewConversation();
    });
    const second = result.current.conversation.id;

    expect(second).not.toBe(first);
  });
});

describe("the capture the Meetings page must not send yet", () => {
  it("names the recording conversation, follows it, and clears on stop", async () => {
    const written = () => vi.mocked(setCapturingConversationId).mock.lastCall?.[0];
    const { result } = renderHook(() => useSystemAudio());
    // Mount clears whatever a crash left behind.
    expect(written()).toBeNull();

    await act(async () => {
      await result.current.startCapture();
    });
    expect(written()).toBe(result.current.conversation.id);

    await act(async () => {
      result.current.startNewConversation();
    });
    expect(written()).toBe(result.current.conversation.id);

    await act(async () => {
      await result.current.stopCapture();
    });
    expect(written()).toBeNull();
  });
});
