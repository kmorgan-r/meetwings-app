import { readFileSync } from "node:fs";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { listen } = vi.hoisted(() => ({
  listen: vi.fn(async () => () => {}),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => true) }));

import { STORAGE_KEYS, DEFAULT_SHORTCUT_ACTIONS } from "@/config";
import { getShortcutsConfig } from "@/lib/storage/shortcuts.storage";
import { useGlobalShortcuts } from "@/hooks/useGlobalShortcuts";

describe("capsule shortcuts", () => {
  beforeEach(() => {
    localStorage.clear();
    listen.mockClear();
  });

  it("drops a stored system_audio binding", () => {
    localStorage.setItem(
      STORAGE_KEYS.SHORTCUTS,
      JSON.stringify({
        bindings: { system_audio: { key: "ctrl+shift+m", enabled: true } },
        customActions: [],
      })
    );
    expect(getShortcutsConfig().bindings).not.toHaveProperty("system_audio");
  });

  it("has no default system_audio and renames audio_recording", () => {
    expect(getShortcutsConfig().bindings).not.toHaveProperty("system_audio");
    const rec = DEFAULT_SHORTCUT_ACTIONS.find((a) => a.id === "audio_recording");
    expect(rec?.name).toBe("Record meeting");
    expect(rec?.description).toBe("Start or stop recording the meeting");
    expect(rec?.defaultKey).toMatchObject({
      macos: "cmd+shift+a",
      windows: "ctrl+shift+a",
      linux: "ctrl+shift+a",
    });
  });

  it("useGlobalShortcuts has no system audio listener or callback", async () => {
    const { result } = renderHook(() => useGlobalShortcuts());
    await waitFor(() => expect(listen).toHaveBeenCalled());
    expect(listen.mock.calls.map((c) => (c as unknown[])[0])).not.toContain(
      "toggle-system-audio"
    );
    expect(result.current).not.toHaveProperty("registerSystemAudioCallback");
  });

  it("rust: no system_audio arm; only handle_focus_input emits focus-text-input", () => {
    const src = readFileSync("src-tauri/src/shortcuts.rs", "utf8");
    expect(src).not.toContain('"system_audio"');
    const fnBody = (name: string) => {
      const start = src.indexOf(`fn ${name}`);
      const next = src.indexOf("\nfn ", start + 1);
      return src.slice(start, next === -1 ? undefined : next);
    };
    expect(fnBody("handle_toggle_window")).not.toContain("focus-text-input");
    expect(fnBody("handle_focus_input")).toContain("focus-text-input");
  });
});
