import { useSyncExternalStore } from "react";
import { formatElapsed } from "@/lib/format-elapsed";
import {
  getClockTick,
  getRecordingStartedAt,
  subscribeToClockTick,
  subscribeToRecordingStart,
} from "@/lib/overlay-capsule.store";
import { cn } from "@/lib/utils";

export function RecordingClock({ className }: { className?: string }) {
  const start = useSyncExternalStore(subscribeToRecordingStart, getRecordingStartedAt);
  // Subscribing re-renders this leaf each second; the value itself is unused.
  useSyncExternalStore(subscribeToClockTick, getClockTick);
  if (start === null) return null;
  return (
    <span data-testid="recording-clock" className={cn("tabular-nums", className)}>
      {formatElapsed(start, Date.now())}
    </span>
  );
}
