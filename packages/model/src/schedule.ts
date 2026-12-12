import type { Schedule } from '@warsha/contracts';

/**
 * When a schedule is due, in its own time zone. Shared by the node, which fires schedules,
 * and the app, which shows when one is next due, so the two always agree.
 */

interface Wall {
  y: number;
  m: number;
  d: number;
  h: number;
  mi: number;
}

const HOUR = 3_600_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Whether the name is a time zone this system knows. */
export function isTimeZone(timeZone: string): boolean {
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

function wallAt(ms: number, timeZone: string): Wall & { s: number } {
  const parts: Record<string, number> = {};
  for (const part of formatter(timeZone).formatToParts(new Date(ms))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  return { y: parts.year ?? 0, m: parts.month ?? 1, d: parts.day ?? 1, h: parts.hour ?? 0, mi: parts.minute ?? 0, s: parts.second ?? 0 };
}

function offsetAt(ms: number, timeZone: string): number {
  const w = wallAt(ms, timeZone);
  return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000;
}

/** The moment a wall-clock time happens in a zone. A time skipped by a clock change lands just after. */
function moment(w: Wall, timeZone: string): number {
  const guess = Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi);
  const first = guess - offsetAt(guess, timeZone);
  return guess - offsetAt(first, timeZone);
}

/** The first time the schedule is due strictly after `after`, or null when it never is again. */
export function nextDue(schedule: Schedule, after: Date): Date | null {
  const tz = schedule.timeZone;
  const [h = 0, mi = 0] = schedule.at.split(':').map(Number);
  const from = after.getTime();
  const here = wallAt(from, tz);
  if (schedule.every === 'once') {
    if (schedule.date === null) return null;
    const [y = 0, m = 1, d = 1] = schedule.date.split('-').map(Number);
    const at = moment({ y, m, d, h, mi }, tz);
    return at > from ? new Date(at) : null;
  }
  if (schedule.every === 'hour') {
    let at = moment({ ...here, mi }, tz);
    while (at <= from) at += HOUR;
    return new Date(at);
  }
  for (let k = 0; k < 9; k += 1) {
    const day = new Date(Date.UTC(here.y, here.m - 1, here.d + k));
    const weekday = day.getUTCDay();
    if (schedule.every === 'weekdays' && (weekday === 0 || weekday === 6)) continue;
    if (schedule.every === 'week' && weekday !== (schedule.weekday ?? 0)) continue;
    const at = moment({ y: day.getUTCFullYear(), m: day.getUTCMonth() + 1, d: day.getUTCDate(), h, mi }, tz);
    if (at > from) return new Date(at);
  }
  return null;
}

/**
 * The latest due time in (after, now], and how many earlier ones it stands for. Null when none
 * is due. After a long sleep many times may have passed; they fire once, as one.
 */
export function latestDue(schedule: Schedule, after: Date, now: Date): { at: Date; missed: number } | null {
  let at = nextDue(schedule, after);
  if (at === null || at > now) return null;
  let missed = 0;
  // An hourly schedule asleep for a year passes 8760 times; beyond that the count is a floor.
  for (let i = 0; i < 20_000; i += 1) {
    const next = nextDue(schedule, at);
    if (next === null || next > now) break;
    at = next;
    missed += 1;
  }
  return { at, missed };
}
