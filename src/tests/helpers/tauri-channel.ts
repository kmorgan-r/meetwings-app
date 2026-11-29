import type { Mock } from "vitest";

/**
 * Stand-in for `Channel` from @tauri-apps/api/core. The real class registers
 * a callback on window.__TAURI_INTERNALS__, which the test DOM lacks. Tests
 * play Rust's side by calling `onmessage` themselves.
 *
 * Use it from a mock factory:
 *   vi.mock("@tauri-apps/api/core", async () => ({
 *     invoke: mocks.invoke,
 *     Channel: (await import("./helpers/tauri-channel")).FakeChannel,
 *   }));
 */
export class FakeChannel<T = unknown> {
  onmessage: (message: T) => void = () => {};
}

/** The `onClip` channel the most recent start_system_audio_capture call was given. */
export function lastClipChannel(invoke: Mock): FakeChannel<ArrayBuffer> {
  const starts = invoke.mock.calls.filter(
    ([command]) => command === "start_system_audio_capture"
  );
  const channel = starts.at(-1)?.[1]?.onClip;
  if (!(channel instanceof FakeChannel)) {
    throw new Error("start_system_audio_capture was not given an onClip channel");
  }
  return channel as FakeChannel<ArrayBuffer>;
}

/** A clip as Rust sends it on the channel: WAV bytes in an ArrayBuffer. */
export function clipBytes(text = "RIFF fake wav bytes"): ArrayBuffer {
  return new TextEncoder().encode(text).buffer as ArrayBuffer;
}

/** The bytes of a Blob, as text, for comparing with what `clipBytes` sent. */
export async function blobText(blob: Blob): Promise<string> {
  return new TextDecoder().decode(await blob.arrayBuffer());
}
