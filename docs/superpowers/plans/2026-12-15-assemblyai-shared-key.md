# One AssemblyAI Key Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Speaker diarization and the Speakers page use API Setup's AssemblyAI key; the old separate key migrates once and is deleted.

**Architecture:** One storage helper module owns resolve / save / migrate. `Audio.tsx` and `DiarizationSettings.tsx` call it instead of reading `assemblyai_api_key`; `initializeApp` in `app.context.tsx` runs the migration after the secure caches load.

**Tech Stack:** React 19, TypeScript, Vitest + Testing Library, `@tauri-apps/plugin-store` via `@/lib/secure-storage`.

**Spec:** `docs/superpowers/specs/2026-12-15-assemblyai-shared-key-design.md`

## Global Constraints

- Provider id `"assemblyai-diarization"`; variable name written `api_key`; reads accept `api_key` then `API_KEY`.
- Legacy key: `STORAGE_KEYS.ASSEMBLYAI_API_KEY` (`"assemblyai_api_key"`).
- Saved configs blob: `STT_CONFIGS_KEY` (`"secure_stt_provider_configs"`) from `@/lib/storage/secure-provider-configs`.
- Never log a key value. No new dependencies. No commits until the owner says so (owner instruction overrides the commit steps below: stage nothing, leave the tree dirty).
- Tests in `src/tests/` are not type-checked by `tsconfig` (memory: tests-not-typechecked) — keep them simple.

## Review Focus

1. Malformed or missing saved-config JSON → resolve returns `""`, no throw (Task 1 test `returns "" for malformed saved configs`).
2. Typing in the Speakers box with Groq selected writes per keystroke → other providers' saved configs (groq) and other AssemblyAI vars survive (Task 1 test `save keeps other providers and vars`).
3. Key edited in the dashboard window while Groq is selected must reach the overlay → resolve reads the store fresh, not the per-window cache (Task 1 test `reads saved key fresh, not from cache`).
4. Two windows run the migration at once / on every start → second run is a no-op (Task 1 test `migration is idempotent`).
5. AssemblyAI selected with an empty live key → resolves `""` (box shows the missing-key warning) instead of silently using a stale saved key (Task 1 test `selected AssemblyAI with empty live key resolves ""`).

---

### Task 1: Shared key helper

**Files:**
- Create: `src/lib/storage/assemblyai-key.storage.ts`
- Modify: `src/lib/storage/index.ts` (add `export * from "./assemblyai-key.storage";`)
- Test: `src/tests/assemblyai-key.storage.test.ts`

**Interfaces:**
- Produces:
  - `ASSEMBLYAI_PROVIDER_ID = "assemblyai-diarization"`
  - `interface SttSelection { provider: string; variables: Record<string, string> }`
  - `readAssemblyAIKey(selected: SttSelection): Promise<string>`
  - `saveAssemblyAIKey(apiKey: string, selected: SttSelection, setSelected: (s: SttSelection) => Promise<void>): Promise<void>`
  - `migrateDiarizationKey(): Promise<void>`

Test harness: `vi.mock("@/lib/secure-storage")` with a `Map`-backed `secureGet`/`secureSet`/`secureDelete` and a no-op `migrateFromLocalStorage`; the real `secure-provider-configs` runs on top. `beforeEach`: clear the map, `resetSecureProviderConfigsCache()`. Seed saved configs with `map.set("secure_stt_provider_configs", JSON.stringify({...}))`.

- [ ] **Step 1: Write the failing tests**

```ts
const AAI = { provider: "assemblyai-diarization", variables: { api_key: "LIVE" } };
const GROQ = { provider: "groq", variables: { api_key: "G" } };
const saved = (o: object) => map.set("secure_stt_provider_configs", JSON.stringify(o));
const blob = () => JSON.parse(map.get("secure_stt_provider_configs")!);

it("selected AssemblyAI uses its live key, not the saved one", async () => {
  saved({ "assemblyai-diarization": { api_key: "OLD" } });
  expect(await readAssemblyAIKey(AAI)).toBe("LIVE");
});
it('selected AssemblyAI with empty live key resolves ""', async () => {
  saved({ "assemblyai-diarization": { api_key: "OLD" } });
  expect(await readAssemblyAIKey({ provider: "assemblyai-diarization", variables: {} })).toBe("");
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
it("save with AssemblyAI selected goes through the selection setter only", async () => {
  const set = vi.fn(async () => {});
  await saveAssemblyAIKey("NEW", AAI, set);
  expect(set).toHaveBeenCalledWith({ provider: "assemblyai-diarization", variables: { api_key: "NEW" } });
  expect(map.has("secure_stt_provider_configs")).toBe(false);
});
it("save keeps other providers and vars", async () => {
  saved({ groq: { api_key: "G" }, "assemblyai-diarization": { api_key: "OLD", model: "m" } });
  await saveAssemblyAIKey("NEW", GROQ, vi.fn());
  expect(blob()).toEqual({ groq: { api_key: "G" }, "assemblyai-diarization": { api_key: "NEW", model: "m" } });
});
it("migration moves the old key when API Setup has none, then deletes it", async () => {
  map.set("assemblyai_api_key", "OLD");
  saved({ groq: { api_key: "G" } });
  await migrateDiarizationKey();
  expect(blob()).toEqual({ groq: { api_key: "G" }, "assemblyai-diarization": { api_key: "OLD" } });
  expect(map.has("assemblyai_api_key")).toBe(false);
});
it("migration never overwrites an API Setup key", async () => {
  map.set("assemblyai_api_key", "OLD");
  saved({ "assemblyai-diarization": { api_key: "KEEP" } });
  await migrateDiarizationKey();
  expect(blob()["assemblyai-diarization"].api_key).toBe("KEEP");
  expect(map.has("assemblyai_api_key")).toBe(false);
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
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run src/tests/assemblyai-key.storage.test.ts`
Expected: FAIL, cannot resolve `@/lib/storage/assemblyai-key.storage`.

- [ ] **Step 3: Implement the module**

- `readAssemblyAIKey`: selected is AssemblyAI → `variables.api_key || variables.API_KEY || ""`. Else `secureGet(STT_CONFIGS_KEY)`, `JSON.parse` inside try/catch, return the provider's `api_key || API_KEY || ""`.
- `saveAssemblyAIKey`: selected is AssemblyAI → `setSelected({ provider: ASSEMBLYAI_PROVIDER_ID, variables: { api_key } })` (the app setter merges). Else `updateSTTConfigCache(ID, { ...(await loadSecureSTTConfigs())[ID], api_key })`.
- `migrateDiarizationKey`: `migrateFromLocalStorage(STORAGE_KEYS.ASSEMBLYAI_API_KEY, true)`; `old = secureGet(legacy)`; if empty return; if saved config lacks both key names → `updateSTTConfigCache(ID, { ...savedVars, api_key: old })`; `secureDelete(legacy)`.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run src/tests/assemblyai-key.storage.test.ts`
Expected: 10 passed.

### Task 2: Wire the app to the helper

**Files:**
- Modify: `src/contexts/app.context.tsx` (`initializeApp`, after the `loadSecureSTTConfigs` `Promise.all`)
- Modify: `src/pages/app/components/completion/Audio.tsx` (replace the `assemblyAIKey` load effect, lines 32-55)
- Modify: `src/pages/speakers/components/DiarizationSettings.tsx` (key state, load/save effects, helper copy)
- Test: `src/tests/diarization-settings.shared-key.test.tsx`

**Interfaces:**
- Consumes: Task 1's `readAssemblyAIKey`, `saveAssemblyAIKey`, `migrateDiarizationKey`; `useApp()`'s `selectedSttProvider` and `onSetSelectedSttProvider`.

- [ ] **Step 1: Write the failing component test**

Mock `@/contexts` (`useApp` → `{ selectedSttProvider: GROQ, onSetSelectedSttProvider }`) and `@/lib/storage/assemblyai-key.storage` (`readAssemblyAIKey` resolves `"SAVED"`, `saveAssemblyAIKey` spy). Seed `SPEAKER_DIARIZATION_ENABLED` = `"true"` so the box renders.

```ts
it("shows the API Setup key and saves edits to it", async () => {
  render(<DiarizationSettings />);
  const box = await screen.findByLabelText(/AssemblyAI API Key/i);
  await waitFor(() => expect(box).toHaveValue("SAVED"));
  fireEvent.change(box, { target: { value: "NEW" } });
  await waitFor(() => expect(saveAssemblyAIKey).toHaveBeenCalledWith("NEW", GROQ, onSetSelectedSttProvider));
  expect(screen.getByText(/same key as AssemblyAI in API Setup/i)).toBeInTheDocument();
});
it("never writes the legacy key", async () => {
  render(<DiarizationSettings />);
  fireEvent.change(await screen.findByLabelText(/AssemblyAI API Key/i), { target: { value: "X" } });
  await waitFor(() => expect(saveAssemblyAIKey).toHaveBeenCalled());
  expect(secureSet).not.toHaveBeenCalledWith("assemblyai_api_key", expect.anything());
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run src/tests/diarization-settings.shared-key.test.tsx`
Expected: FAIL (box value `""`, save spy not called).

- [ ] **Step 3: DiarizationSettings**

Load: effect on `[selectedSttProvider.provider, liveKey]` → `readAssemblyAIKey(selectedSttProvider)` → state. Save: input `onChange` sets state and calls `saveAssemblyAIKey(value, selectedSttProvider, onSetSelectedSttProvider)`, toast on rejection (keep existing toast copy). Remove the old load/save effects and `migrateFromLocalStorage`/`secureGet`/`secureSet` imports. Replace the "Get your API key from assemblyai.com" line's lead-in with: `Same key as AssemblyAI in API Setup. Changing it here changes it there too. Get one from assemblyai.com`.

- [ ] **Step 4: Audio.tsx**

Replace the load effect: effect on `[selectedSttProvider.provider, liveKey, meetingAssistMode]` calls `readAssemblyAIKey(selectedSttProvider)` and sets `assemblyAIKey`; ignore a stale result after unmount/re-run (cancelled flag). Keep the existing load-failure toast in the catch. Drop `secureGet`/`migrateFromLocalStorage` imports if unused. `liveKey` = `selectedSttProvider.variables?.api_key ?? selectedSttProvider.variables?.API_KEY`.

- [ ] **Step 5: app.context.tsx**

After the cache-load `Promise.all` in `initializeApp`: `await migrateDiarizationKey().catch((e) => console.error("[App] AssemblyAI key migration failed:", e instanceof Error ? e.message : e));` imported from `@/lib/storage/assemblyai-key.storage`.

- [ ] **Step 6: Verify**

Run: `npx vitest run src/tests/diarization-settings.shared-key.test.tsx src/tests/assemblyai-key.storage.test.ts src/tests/useSpeakerDiarization.test.ts src/tests/speaker-diarization-integration.test.ts`
Expected: all pass.
Run: `npm run type-check` → exit 0. Run: `npx eslint src/lib/storage/assemblyai-key.storage.ts src/pages/speakers/components/DiarizationSettings.tsx src/pages/app/components/completion/Audio.tsx src/contexts/app.context.tsx` → no errors.
Run: `npx vitest run src/tests/team-settings-applied-consumers.test.tsx src/tests/overlay-minimize-keeps-mounted.test.tsx src/tests/overlay-meeting-targets-survive.test.tsx src/tests/completion-calendar-wiring.test.tsx src/tests/settings-page.meeting-auto-record.test.tsx src/tests/AutoSpeechVad.headless.test.tsx` (every test file importing `app.context` or `completion/Audio`) → all pass; a failure must also fail on `main` to be waved off (memory: vitest-full-suite-flakes).
