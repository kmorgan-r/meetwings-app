# One AssemblyAI key for speech-to-text and speaker diarization

Date: 2026-12-15. Approved by the owner in conversation ("ok sounds good").

## Why

Speaker diarization kept its own AssemblyAI key (secure-store `assemblyai_api_key`, Speakers page) apart from the AssemblyAI STT provider key (API Setup). On 2026-12-15 the owner replaced a key from an unfunded account in API Setup; diarization kept the old one and failed silently (`Audio.tsx` swallows diarization errors). One key, edited in either place, removes that trap.

## Goals

- Diarization reads the AssemblyAI key from API Setup's AssemblyAI provider config.
- The Speakers page key box shows and edits that same key.
- Nobody loses diarization on upgrade: an old Speakers-only key moves into the AssemblyAI provider config once, then the old entry is deleted.

## Non-goals

- Changing the async upload/poll API or adopting the sync API.
- Surfacing AssemblyAI error bodies, or the Verify check (separate follow-ups).
- Rewording the Speakers page "Requirements" copy beyond the key box.

## How the key resolves (decided)

`assemblyai-diarization` is the provider id; its variable is `api_key`.

1. AssemblyAI is the selected STT provider → its live `variables.api_key` (localStorage-backed `selectedSttProvider`, synced across windows by the `storage` event), even when empty. No fallback: the key API Setup shows is the key used, and clearing it stops diarization. (Builder's call, refining "live key wins".)
2. Otherwise → the saved AssemblyAI provider config in secure storage (`secure_stt_provider_configs["assemblyai-diarization"].api_key`), read fresh from the store, not from the per-window cache, so an edit made in the dashboard window reaches the overlay. Missing or malformed JSON → `""`, never a throw.

Both read `api_key`, then `API_KEY` (existing code accepts either); writes use `api_key`.

## Writing from the Speakers page (decided)

- AssemblyAI selected → `onSetSelectedSttProvider({ provider: "assemblyai-diarization", variables: { api_key } })` (merges into the live variables, same path as API Setup).
- Otherwise → `updateSTTConfigCache("assemblyai-diarization", { ...saved, api_key })`.

## Migration (decided)

Runs once per app start in `initializeApp`, right after the secure caches load: carry the legacy localStorage key into secure storage (existing `migrateFromLocalStorage`), then if `assemblyai_api_key` is non-empty and the saved AssemblyAI config has no `api_key`, copy it there; then delete `assemblyai_api_key`. A live key in API Setup always wins over a migrated one.

## Approaches considered

- **Speakers box edits the shared key (picked):** one key, editable in either place; Groq-STT users never switch providers to set it.
- **Read-only note + link to API Setup:** less code, but API Setup only shows the key field for the selected provider, so a Groq user would have to switch to AssemblyAI and back.
- **Keep two keys, copy on save:** two sources of truth again; rejected.

## Left to the builder

File placement of the helper, exact copy under the key box, test file names.
