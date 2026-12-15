/**
 * One AssemblyAI key for speech-to-text and speaker diarization.
 *
 * The key lives in API Setup's AssemblyAI provider config. When AssemblyAI is
 * the selected STT provider, its live variables (localStorage-backed, synced
 * across windows by the `storage` event) are the truth; otherwise the saved
 * provider config in secure storage is. The Speakers page edits the same key.
 */

import { STORAGE_KEYS } from "@/config";
import {
  migrateFromLocalStorage,
  secureDelete,
  secureGet,
} from "@/lib/secure-storage";
import {
  STT_CONFIGS_KEY,
  loadSecureSTTConfigs,
  updateSTTConfigCache,
} from "./secure-provider-configs";

export const ASSEMBLYAI_PROVIDER_ID = "assemblyai-diarization";

export interface SttSelection {
  provider: string;
  variables: Record<string, string>;
}

const keyOf = (vars: Record<string, string> | undefined): string =>
  vars?.api_key || vars?.API_KEY || "";

/**
 * The AssemblyAI key diarization should use. The saved config is read fresh
 * from the store, not the per-window cache, so a key edited in the dashboard
 * window reaches the overlay.
 */
export async function readAssemblyAIKey(selected: SttSelection): Promise<string> {
  if (selected.provider === ASSEMBLYAI_PROVIDER_ID) {
    // No fallback: the key API Setup shows is the key used.
    return keyOf(selected.variables);
  }
  try {
    const stored = await secureGet(STT_CONFIGS_KEY);
    return stored ? keyOf(JSON.parse(stored)[ASSEMBLYAI_PROVIDER_ID]) : "";
  } catch {
    return "";
  }
}

/** Save the shared key from anywhere (Speakers page). */
export async function saveAssemblyAIKey(
  apiKey: string,
  selected: SttSelection,
  // The context types its setter as returning void; the implementation returns a Promise.
  setSelected: (selection: SttSelection) => void | Promise<void>
): Promise<void> {
  if (selected.provider === ASSEMBLYAI_PROVIDER_ID) {
    // The app's setter merges into the live variables, same path as API Setup.
    await setSelected({ provider: ASSEMBLYAI_PROVIDER_ID, variables: { api_key: apiKey } });
    return;
  }
  const configs = await loadSecureSTTConfigs();
  await updateSTTConfigCache(ASSEMBLYAI_PROVIDER_ID, {
    ...configs[ASSEMBLYAI_PROVIDER_ID],
    api_key: apiKey,
  });
}

/**
 * One-time: move the old Speakers-page key into API Setup's AssemblyAI config
 * (only if that has no key), then delete it. Safe to run on every start.
 * Returns the legacy key it retired, or null when there was none.
 */
export async function migrateDiarizationKey(): Promise<string | null> {
  await migrateFromLocalStorage(STORAGE_KEYS.ASSEMBLYAI_API_KEY, true);
  const legacy = await secureGet(STORAGE_KEYS.ASSEMBLYAI_API_KEY);
  if (!legacy) return null;

  const savedVars = (await loadSecureSTTConfigs())[ASSEMBLYAI_PROVIDER_ID];
  if (!keyOf(savedVars)) {
    await updateSTTConfigCache(ASSEMBLYAI_PROVIDER_ID, { ...savedVars, api_key: legacy });
  }
  await secureDelete(STORAGE_KEYS.ASSEMBLYAI_API_KEY);
  return legacy;
}

/**
 * AssemblyAI selected with an empty live key (team first-join, cloud mode) ran
 * diarization on the legacy key; seed the live key with it so the upgrade loses
 * nothing. Never replaces a live key. Returns `prev` unchanged otherwise.
 */
export function seedLiveKey(prev: SttSelection, retiredKey: string | null): SttSelection {
  if (!retiredKey || prev.provider !== ASSEMBLYAI_PROVIDER_ID || keyOf(prev.variables)) {
    return prev;
  }
  return { ...prev, variables: { ...prev.variables, api_key: retiredKey } };
}
