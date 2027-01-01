// When a trip leaves: what the date and time fields accept (SPEC §3a).
import type { Tour } from './model';
import { zurichDateTime } from './ojp/request';
import { zurichLocal } from './planner/plan';
import { staysOnDay } from './stay';

/** A route's time: to leave from, or (older trips and links) to arrive by. */
export const anchorTime = (r: Pick<Tour, 'anchor'>): string =>
  'arriveBy' in r.anchor ? r.anchor.arriveBy : r.anchor.departAt;

/** A route at another time, still to leave from or to arrive by. */
export const atTime = (r: Tour, hm: string): Tour => ({
  ...r,
  anchor: 'arriveBy' in r.anchor ? { arriveBy: hm } : { departAt: hm },
});

/**
 * A route's time once a connection is chosen: when it leaves. One to arrive by stays so while the
 * connection arrives by then (0.71.0: choosing one made it a time to leave from).
 */
export function timeOfChoice(r: Tour, c: { dep: string; arr: string }): Tour['anchor'] {
  if ('arriveBy' in r.anchor) {
    const by = Date.parse(zurichDateTime(`${r.date}T${r.anchor.arriveBy}`));
    if (Date.parse(c.arr) <= by) return r.anchor;
  }
  return { departAt: zurichLocal(Date.parse(c.dep)).slice(11, 16) };
}

/** A day moved by `n` days. */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * A route's time moved by `min` minutes: past midnight the next day (0.69.0: "Try an hour later"
 * stopped at 23:59), stays until a time with it; never back into the day before.
 */
export function movedBy(r: Tour, min: number): Tour {
  const [h, m] = anchorTime(r).split(':').map(Number) as [number, number];
  const t = Math.max(0, h * 60 + m + min);
  const date = addDays(r.date, Math.floor(t / 1440));
  const two = (n: number) => String(n).padStart(2, '0');
  const hm = `${two(Math.floor((t % 1440) / 60))}:${two(t % 60)}`;
  return { ...atTime(r, hm), date, waypoints: staysOnDay(r.waypoints, r.date, date) };
}

/**
 * How far back a day can be (0.49.0): a trip already under way, or one taken, is entered after
 * its time. OJP answers about two weeks back (10 Nov 2026: back to 26 Oct, nothing before).
 */
export const PAST_DAYS = 14;

/** The first day the date field offers: `PAST_DAYS` before today. */
export function earliestDay(today: string): string {
  return addDays(today, -PAST_DAYS);
}

/** The time a field's value stands for, any time of day (0.49.0: one gone today is a trip
 * already under way); null when it is no time. */
export function acceptTime(hm: string): string | null {
  return /^\d\d:\d\d$/.test(hm) ? hm : null;
}

/** The day a field's value stands for; null when it is no day or further back than the
 * timetable answers (`min` only limits the picker: a day typed passes it). */
export function acceptDate(date: string, today: string): string | null {
  return /^\d{4}-\d\d-\d\d$/.test(date) && date >= earliestDay(today) ? date : null;
}

/** The time a trip moved to `date` leaves from: today, from `soon` when its time has gone (a
 * trip moved to today goes now; a time gone is set on the time field itself). */
export function timeOnDate(date: string, today: string, soon: string, hm: string): string {
  return date === today && soon > hm ? soon : hm;
}
