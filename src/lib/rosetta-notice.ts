// The dashboard notice for an Intel build running under Rosetta on an Apple
// Silicon Mac (#114). The updater never fixes this on its own: it asks for the
// platform the binary was compiled for, so an Intel install keeps getting Intel
// updates. The notice points to the arm64 download until it is dismissed, or
// until the native build replaces this one (then the backend reports false).
import { invoke } from "@tauri-apps/api/core";
import { STORAGE_KEYS } from "@/config/constants";
import { isMacOS } from "@/lib/platform";
import { safeLocalStorage } from "@/lib/storage/helper";

/** The stable-name copy publish.yml uploads with every release. */
export const ARM64_DMG_URL =
  "https://github.com/kmorgan-r/meetwings-app/releases/latest/download/Meetwings-macos-arm64.dmg";

// A process never changes architecture while it runs, so the backend is asked
// once. `translated` holds the answer once it is in, for a first render
// without a flash of no notice on every dashboard page change.
let pending: Promise<boolean> | null = null;
let translated: boolean | null = null;

const dismissed = () =>
  safeLocalStorage.getItem(STORAGE_KEYS.ROSETTA_NOTICE_DISMISSED) === "true";

function isTranslated(): Promise<boolean> {
  pending ??= invoke<boolean>("is_rosetta_translated")
    // An older backend without the command, or any failure: no notice.
    .catch(() => false)
    .then((value) => {
      translated = value === true;
      return translated;
    });
  return pending;
}

/** Whether to show the notice: a Mac, never dismissed, and running under Rosetta. */
export async function shouldShowRosettaNotice(): Promise<boolean> {
  if (!isMacOS() || dismissed()) return false;
  return isTranslated();
}

/** The answer without waiting, or null while the backend has not answered yet. */
export function cachedRosettaNotice(): boolean | null {
  if (!isMacOS() || dismissed()) return false;
  return translated;
}

export function dismissRosettaNotice(): void {
  safeLocalStorage.setItem(STORAGE_KEYS.ROSETTA_NOTICE_DISMISSED, "true");
}

export function resetRosettaNoticeForTests(): void {
  pending = null;
  translated = null;
}
