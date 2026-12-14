import {
  getActiveAutoRecording,
  subscribeToMeetingCard,
} from "@/lib/meeting-cards.store";

export const CAPSULE_WIDTH = 320;
export const BAR_WIDTH = 500;

function makeFlag<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: T) => {
      if (Object.is(value, next)) return;
      value = next;
      listeners.forEach((l) => l());
    },
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    reset: () => {
      value = initial;
      listeners.clear();
    },
  };
}

const toolbarOpen = makeFlag(false);
export const getToolbarOpen = toolbarOpen.get;
export const setToolbarOpenFlag = toolbarOpen.set;
export const subscribeToToolbarOpen = toolbarOpen.subscribe;

const fileDialogOpen = makeFlag(false);
export const getFileDialogOpen = fileDialogOpen.get;
export const setFileDialogOpen = fileDialogOpen.set;
export const subscribeToFileDialogOpen = fileDialogOpen.subscribe;

const manualStartedAt = makeFlag<number | null>(null);
export const getManualStartedAt = manualStartedAt.get;
export const setManualStartedAt = manualStartedAt.set;

let closeHandler: (() => void) | null = null;
export const setToolbarCloseHandler = (fn: (() => void) | null): void => {
  closeHandler = fn;
};
export const runToolbarCloseHandler = (): void => closeHandler?.();

/**
 * The earlier of the auto and manual starts: keeps a manual start that
 * auto-record later adopts, and the original start across a quiet restart.
 */
export function getRecordingStartedAt(): number | null {
  const auto = getActiveAutoRecording()?.startedAt ?? null;
  const manual = getManualStartedAt();
  if (auto === null) return manual;
  if (manual === null) return auto;
  return Math.min(auto, manual);
}

export function subscribeToRecordingStart(l: () => void): () => void {
  const offManual = manualStartedAt.subscribe(l);
  const offCard = subscribeToMeetingCard(l);
  return () => {
    offManual();
    offCard();
  };
}

let tick = 0;
let tickTimer: ReturnType<typeof setInterval> | null = null;
const tickListeners = new Set<() => void>();
export const getClockTick = (): number => tick;
export function subscribeToClockTick(l: () => void): () => void {
  tickListeners.add(l);
  if (!tickTimer) {
    tickTimer = setInterval(() => {
      tick++;
      tickListeners.forEach((fn) => fn());
    }, 1000);
  }
  return () => {
    tickListeners.delete(l);
    if (tickListeners.size === 0 && tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  };
}

export interface MicHealth {
  listening: boolean;
  errored: boolean;
  transcriptError: boolean;
}

const INITIAL_MIC_HEALTH: MicHealth = { listening: false, errored: false, transcriptError: false };
let micHealth = INITIAL_MIC_HEALTH;
const micListeners = new Set<() => void>();

/** Returns the stored reference: a fresh object per call loops useSyncExternalStore. */
export const getMicHealth = (): MicHealth => micHealth;
export function setMicHealth(patch: Partial<MicHealth>): void {
  const next = { ...micHealth, ...patch };
  if ((Object.keys(next) as (keyof MicHealth)[]).every((k) => next[k] === micHealth[k])) return;
  micHealth = next;
  micListeners.forEach((l) => l());
}
export const subscribeToMicHealth = (l: () => void): (() => void) => {
  micListeners.add(l);
  return () => {
    micListeners.delete(l);
  };
};

export function resetOverlayCapsuleForTests(): void {
  toolbarOpen.reset();
  fileDialogOpen.reset();
  manualStartedAt.reset();
  closeHandler = null;
  micHealth = INITIAL_MIC_HEALTH;
  micListeners.clear();
  tickListeners.clear();
  if (tickTimer) clearInterval(tickTimer);
  tickTimer = null;
  tick = 0;
}
