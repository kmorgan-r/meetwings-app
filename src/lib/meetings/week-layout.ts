/**
 * Week-grid layout maths. Items come from `mergeMeetings`, so all-day spans
 * are already local midnights; nothing here converts UTC dates. Minutes are
 * wall-clock (`getHours() * 60 + getMinutes()`), so a DST day keeps its
 * labels.
 */
import { addLocalDays } from "./ranges";

export interface Segment {
  key: string;
  dayIndex: number;
  startMin: number;
  endMin: number;
}

export function segmentKey(itemKey: string, dayIndex: number): string {
  return `${itemKey}@${dayIndex}`;
}

const wallMinutes = (ms: number) => {
  const d = new Date(ms);
  return d.getHours() * 60 + d.getMinutes();
};

/** True when [startMs, endMs) touches the day; a zero-length item counts inside it. */
function overlapsDay(startMs: number, endMs: number, dayStart: number): boolean {
  const dayEnd = addLocalDays(dayStart, 1);
  return startMs < dayEnd && (endMs > dayStart || (startMs === endMs && startMs >= dayStart));
}

export function daySegments(
  item: { key: string; startMs: number; endMs: number; isAllDay: boolean },
  dayStarts: number[],
): Segment[] {
  const out: Segment[] = [];
  dayStarts.forEach((dayStart, dayIndex) => {
    if (!overlapsDay(item.startMs, item.endMs, dayStart)) return;
    const key = segmentKey(item.key, dayIndex);
    if (item.isAllDay) {
      out.push({ key, dayIndex, startMin: 0, endMin: 1440 });
      return;
    }
    const dayEnd = addLocalDays(dayStart, 1);
    const startMin = item.startMs <= dayStart ? 0 : wallMinutes(item.startMs);
    const endMin = item.endMs >= dayEnd ? 1440 : wallMinutes(item.endMs);
    out.push({ key, dayIndex, startMin, endMin: Math.max(startMin, endMin) });
  });
  return out;
}

/** Per day, clusters of transitively overlapping segments share one `lanes` count. */
export function layoutLanes(segments: Segment[]): Map<string, { lane: number; lanes: number }> {
  const result = new Map<string, { lane: number; lanes: number }>();
  const byDay = new Map<number, Segment[]>();
  for (const s of segments) {
    const list = byDay.get(s.dayIndex);
    if (list) list.push(s);
    else byDay.set(s.dayIndex, [s]);
  }
  for (const list of byDay.values()) {
    list.sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
    let cluster: { key: string; lane: number }[] = [];
    let laneEnds: number[] = [];
    const flush = () => {
      for (const c of cluster) result.set(c.key, { lane: c.lane, lanes: laneEnds.length });
      cluster = [];
      laneEnds = [];
    };
    let clusterEnd = -1;
    for (const s of list) {
      if (cluster.length && s.startMin >= clusterEnd) flush();
      let lane = laneEnds.findIndex((end) => end <= s.startMin);
      if (lane === -1) lane = laneEnds.length;
      laneEnds[lane] = s.endMin;
      cluster.push({ key: s.key, lane });
      clusterEnd = cluster.length === 1 ? s.endMin : Math.max(clusterEnd, s.endMin);
    }
    flush();
  }
  return result;
}

/** Mon-Fri day starts, plus Saturday and/or Sunday only when an item overlaps that day. */
export function visibleDays(
  weekStartMs: number,
  items: { startMs: number; endMs: number }[],
): number[] {
  const days = Array.from({ length: 7 }, (_, i) => addLocalDays(weekStartMs, i));
  return days.filter(
    (day, i) => i < 5 || items.some((it) => overlapsDay(it.startMs, it.endMs, day)),
  );
}

export function initialScrollMinute(timed: Segment[]): number {
  return timed.reduce((min, s) => Math.min(min, s.startMin), 480);
}
