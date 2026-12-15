/**
 * Local-time day maths for the Meetings page. Days are moved with Date
 * setters, never by adding 24 h in ms, so a DST-change day keeps its 23 or 25
 * hours and every bound stays a local midnight.
 */

/** How many times "Show more upcoming" may extend the List by a week. */
export const MAX_EXTRA_WEEKS = 3;

export function startOfLocalDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function addLocalDays(dayStartMs: number, n: number): number {
  const d = new Date(dayStartMs);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

/** `YYYY-MM-DD` of the local calendar day. */
export function localDayKey(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Both providers send all-day bounds as UTC midnight. The date is what
 * counts, so each bound becomes local midnight of that same UTC date: west of
 * UTC a Dec 16 event would otherwise land on Dec 15.
 */
export function allDayLocalSpan(startMs: number, endMs: number): { startMs: number; endMs: number } {
  const localMidnight = (ms: number) => {
    const d = new Date(ms);
    return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).getTime();
  };
  return { startMs: localMidnight(startMs), endMs: localMidnight(endMs) };
}

/** Start of today − 14 days to start of tomorrow + 7 days, + 7 days per extra week. */
export function listRange(now: number, extraWeeks: number): { startMs: number; endMs: number } {
  const weeks = Math.min(Math.max(extraWeeks, 0), MAX_EXTRA_WEEKS);
  const today = startOfLocalDay(now);
  return { startMs: addLocalDays(today, -14), endMs: addLocalDays(today, 1 + 7 + 7 * weeks) };
}

/** Monday 00:00 of the week holding `anyMs` to the next Monday 00:00. */
export function weekRange(anyMs: number): { startMs: number; endMs: number } {
  const day = startOfLocalDay(anyMs);
  // getDay() is 0 on Sunday; the week starts on Monday.
  const startMs = addLocalDays(day, -((new Date(day).getDay() + 6) % 7));
  return { startMs, endMs: addLocalDays(startMs, 7) };
}
