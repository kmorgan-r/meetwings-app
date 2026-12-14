import { useSyncExternalStore } from "react";
import { Button } from "@/components";
import { getMicHealth, subscribeToMicHealth } from "@/lib/overlay-capsule.store";
import { formatShortcutKeyForDisplay, getShortcutsConfig } from "@/lib/storage/shortcuts.storage";
import { RecordingClock } from "../RecordingClock";

function recordTitle(): string {
  const binding = getShortcutsConfig().bindings.audio_recording;
  return binding?.enabled && binding.key
    ? `Start recording · ${formatShortcutKeyForDisplay(binding.key)}`
    : "Start recording";
}

export function RecordSlot({
  recording,
  onToggle,
  disabledReason,
}: {
  recording: boolean;
  onToggle: () => void;
  disabledReason?: string;
}) {
  const health = useSyncExternalStore(subscribeToMicHealth, getMicHealth);
  if (!recording) {
    return (
      <Button
        type="button"
        size="sm"
        aria-label="Start recording"
        title={disabledReason ?? recordTitle()}
        disabled={!!disabledReason}
        onClick={onToggle}
        // pointer-events-auto: a disabled button must still get hover so the title shows.
        className="bg-foreground text-background hover:bg-foreground/90 disabled:pointer-events-auto disabled:cursor-not-allowed"
      >
        <span className="size-2 rounded-full bg-red-500" />
        Record
      </Button>
    );
  }
  const error = health.errored ? "Mic error" : health.transcriptError ? "Transcript error" : null;
  const text = error ?? (!health.listening ? "Starting…" : null);
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="size-2 rounded-full bg-red-500" />
      {text ? (
        <span role={error ? "status" : undefined} className={error ? "text-destructive" : "text-muted-foreground"}>{text}</span>
      ) : (
        <RecordingClock />
      )}
    </div>
  );
}

export function StopButton({ onStop }: { onStop: () => void }) {
  return (
    <Button type="button" size="sm" variant="destructive" aria-label="Stop recording" onClick={onStop}>
      <span className="size-2 bg-white" />
      Stop
    </Button>
  );
}
