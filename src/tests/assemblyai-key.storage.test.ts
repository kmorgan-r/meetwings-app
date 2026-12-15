import { beforeEach, describe, expect, it, vi } from "vitest";

// Map-backed secure storage: the real secure-provider-configs runs on top of it,
// so these tests observe the stored blob exactly as the app would write it.
const store = vi.hoisted(() => {
  const map = new Map<string, string>();
  return {
    map,
    secureGet: vi.fn(async (key: string) => map.get(key) ?? null),
    secureSet: vi.fn(async (key: string, value: string) => {
      map.set(key, value);
    }),
    secureDelete: vi.fn(async (key: string) => {
      map.delete(key);
    }),
    migrateFromLocalStorage: vi.fn(async () => {}),
  };
});
vi.mock("@/lib/secure-storage", () => store);

import {
  loadSecureSTTConfigs,
  resetSecureProviderConfigsCache,
} from "@/lib/storage/secure-provider-configs";
import {
  migrateDiarizationKey,
  readAssemblyAIKey,
  saveAssemblyAIKey,
  seedLiveKey,
} from "@/lib/storage/assemblyai-key.storage";

const { map, secureSet } = store;
const AAI = { provider: "assemblyai-diarization", variables: { api_key: "LIVE" } };
const GROQ = { provider: "groq", variables: { api_key: "G" } };
const saved = (o: object) => map.set("secure_stt_provider_configs", JSON.stringify(o));
const blob = () => JSON.parse(map.get("secure_stt_provider_configs")!);

beforeEach(() => {
  map.clear();
  vi.clearAllMocks();
  resetSecureProviderConfigsCache();
});

describe("readAssemblyAIKey", () => {
  it("selected AssemblyAI uses its live key, not the saved one", async () => {
    saved({ "assemblyai-diarization": { api_key: "OLD" } });
    expect(await readAssemblyAIKey(AAI)).toBe("LIVE");
  });

  it('selected AssemblyAI with empty live key resolves ""', async () => {
    saved({ "assemblyai-diarization": { api_key: "OLD" } });
    expect(
      await readAssemblyAIKey({ provider: "assemblyai-diarization", variables: {} })
    ).toBe("");
  });

  it("another provider selected uses the saved AssemblyAI key (api_key, then API_KEY)", async () => {
    saved({ "assemblyai-diarization": { API_KEY: "SAVED" } });
    expect(await readAssemblyAIKey(GROQ)).toBe("SAVED");
  });

  it("reads saved key fresh, not from cache", async () => {
    saved({ "assemblyai-diarization": { api_key: "A" } });
    await loadSecureSTTConfigs();
    saved({ "assemblyai-diarization": { api_key: "B" } });
    expect(await readAssemblyAIKey(GROQ)).toBe("B");
  });

  it('returns "" for malformed saved configs', async () => {
    map.set("secure_stt_provider_configs", "{not json");
    expect(await readAssemblyAIKey(GROQ)).toBe("");
  });
});

describe("saveAssemblyAIKey", () => {
  it("save with AssemblyAI selected goes through the selection setter only", async () => {
    const set = vi.fn(async () => {});
    await saveAssemblyAIKey("NEW", AAI, set);
    expect(set).toHaveBeenCalledWith({
      provider: "assemblyai-diarization",
      variables: { api_key: "NEW" },
    });
    expect(map.has("secure_stt_provider_configs")).toBe(false);
  });

  it("save keeps other providers and vars", async () => {
    saved({ groq: { api_key: "G" }, "assemblyai-diarization": { api_key: "OLD", model: "m" } });
    await saveAssemblyAIKey("NEW", GROQ, vi.fn(async () => {}));
    expect(blob()).toEqual({
      groq: { api_key: "G" },
      "assemblyai-diarization": { api_key: "NEW", model: "m" },
    });
  });
});

describe("migrateDiarizationKey", () => {
  it("migration moves the old key when API Setup has none, then deletes it", async () => {
    map.set("assemblyai_api_key", "OLD");
    saved({ groq: { api_key: "G" } });
    await migrateDiarizationKey();
    expect(blob()).toEqual({
      groq: { api_key: "G" },
      "assemblyai-diarization": { api_key: "OLD" },
    });
    expect(map.has("assemblyai_api_key")).toBe(false);
  });

  it("migration never overwrites an API Setup key", async () => {
    map.set("assemblyai_api_key", "OLD");
    saved({ "assemblyai-diarization": { api_key: "KEEP" } });
    await migrateDiarizationKey();
    expect(blob()["assemblyai-diarization"].api_key).toBe("KEEP");
    expect(map.has("assemblyai_api_key")).toBe(false);
  });

  it("migration returns the legacy key it retired, or null", async () => {
    map.set("assemblyai_api_key", "OLD");
    saved({ "assemblyai-diarization": { api_key: "KEEP" } });
    expect(await migrateDiarizationKey()).toBe("OLD");
    expect(await migrateDiarizationKey()).toBeNull();
  });

  it("migration is idempotent", async () => {
    map.set("assemblyai_api_key", "OLD");
    await migrateDiarizationKey();
    const after = map.get("secure_stt_provider_configs");
    secureSet.mockClear();
    await migrateDiarizationKey();
    expect(map.get("secure_stt_provider_configs")).toBe(after);
    expect(secureSet).not.toHaveBeenCalled();
  });
});

// AssemblyAI selected with an empty live key (team first-join, cloud mode) used
// diarization through the legacy key; after the upgrade rule 1 reads the live
// key, so the retired legacy key seeds it.
describe("seedLiveKey", () => {
  it("seeds an empty live AssemblyAI key, keeping other vars", () => {
    const prev = { provider: "assemblyai-diarization", variables: { model: "m" } };
    expect(seedLiveKey(prev, "OLD")).toEqual({
      provider: "assemblyai-diarization",
      variables: { model: "m", api_key: "OLD" },
    });
  });

  it("never replaces a live key", () => {
    expect(seedLiveKey(AAI, "OLD")).toBe(AAI);
  });

  it("leaves other providers alone", () => {
    expect(seedLiveKey(GROQ, "OLD")).toBe(GROQ);
  });

  it("does nothing without a retired key", () => {
    const prev = { provider: "assemblyai-diarization", variables: {} };
    expect(seedLiveKey(prev, null)).toBe(prev);
  });
});
