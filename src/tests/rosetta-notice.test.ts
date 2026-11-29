import { describe, it, expect, beforeEach, vi } from "vitest";
import { installMemoryLocalStorage } from "./memory-local-storage";

const invoke = vi.fn(async (_cmd?: unknown): Promise<unknown> => false);
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...a: Parameters<typeof invoke>) => invoke(...a),
}));

let platform: "windows" | "macos" | "linux" = "macos";
vi.mock("@/lib/platform", () => ({
  isMacOS: () => platform === "macos",
}));

import { STORAGE_KEYS } from "@/config/constants";
import {
  ARM64_DMG_URL,
  cachedRosettaNotice,
  dismissRosettaNotice,
  resetRosettaNoticeForTests,
  shouldShowRosettaNotice,
} from "@/lib/rosetta-notice";

let store: Map<string, string>;

beforeEach(() => {
  store = installMemoryLocalStorage();
  invoke.mockReset();
  invoke.mockResolvedValue(false);
  platform = "macos";
  resetRosettaNoticeForTests();
});

describe("shouldShowRosettaNotice", () => {
  it("is true on a Mac when the backend reports Rosetta translation", async () => {
    invoke.mockResolvedValue(true);
    await expect(shouldShowRosettaNotice()).resolves.toBe(true);
    expect(invoke).toHaveBeenCalledWith("is_rosetta_translated");
  });

  it("is false when the app runs natively", async () => {
    invoke.mockResolvedValue(false);
    await expect(shouldShowRosettaNotice()).resolves.toBe(false);
  });

  it("is false off macOS, without asking the backend", async () => {
    platform = "windows";
    await expect(shouldShowRosettaNotice()).resolves.toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("is false once dismissed, without asking the backend", async () => {
    store.set(STORAGE_KEYS.ROSETTA_NOTICE_DISMISSED, "true");
    invoke.mockResolvedValue(true);
    await expect(shouldShowRosettaNotice()).resolves.toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("is false when the backend call fails (an older backend has no such command)", async () => {
    invoke.mockRejectedValue(new Error("command is_rosetta_translated not found"));
    await expect(shouldShowRosettaNotice()).resolves.toBe(false);
  });

  it("asks the backend once per run: a process never changes architecture", async () => {
    invoke.mockResolvedValue(true);
    await shouldShowRosettaNotice();
    await shouldShowRosettaNotice();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe("dismissRosettaNotice", () => {
  it("stores the dismissal so the notice never comes back", async () => {
    invoke.mockResolvedValue(true);
    await expect(shouldShowRosettaNotice()).resolves.toBe(true);
    dismissRosettaNotice();
    expect(store.get(STORAGE_KEYS.ROSETTA_NOTICE_DISMISSED)).toBe("true");
    await expect(shouldShowRosettaNotice()).resolves.toBe(false);
  });
});

describe("cachedRosettaNotice", () => {
  it("is null until the backend has answered", () => {
    expect(cachedRosettaNotice()).toBeNull();
  });

  it("gives the known answer synchronously after the first check", async () => {
    invoke.mockResolvedValue(true);
    await shouldShowRosettaNotice();
    expect(cachedRosettaNotice()).toBe(true);
    dismissRosettaNotice();
    expect(cachedRosettaNotice()).toBe(false);
  });

  it("is false off macOS without a check", () => {
    platform = "linux";
    expect(cachedRosettaNotice()).toBe(false);
  });
});

describe("ARM64_DMG_URL", () => {
  it("points at the release asset name publish.yml uploads for Apple Silicon", () => {
    expect(ARM64_DMG_URL).toBe(
      "https://github.com/kmorgan-r/meetwings-app/releases/latest/download/Meetwings-macos-arm64.dmg"
    );
  });
});
