import { Channel } from "@tauri-apps/api/core";

/**
 * The `onClip` argument for start_system_audio_capture. Rust sends each speech
 * clip on it as raw WAV bytes, which arrive here as an ArrayBuffer and are
 * handed on as an `audio/wav` Blob.
 *
 * Clips used to come as base64 in a global `speech-detected` event (#114).
 * Base64 and JSON-in-a-script copied every clip several times over in the main
 * process, and every hook listening for the event received every clip, whoever
 * had started the capture. A channel delivers only to the caller that started
 * the capture.
 */
export function speechClipChannel(
  onClip: (audio: Blob) => void
): Channel<ArrayBuffer> {
  const channel = new Channel<ArrayBuffer>();
  channel.onmessage = (wav) => onClip(new Blob([wav], { type: "audio/wav" }));
  return channel;
}
