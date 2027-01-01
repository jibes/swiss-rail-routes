// Trips planned ahead are asked again by themselves (0.69.0 on opening one; 0.71.0 every one due
// whenever the app comes on screen, so notifications and the list go by the times now), and a
// trip whose train is gone is planned again on a tap.
import { create } from 'zustand';
import { movedTrains, recheckDue, type Refreshed } from '../core/refresh';
import { compactTrip, withoutTimetable, type PlannedTrip, type Trip } from '../core/trip';
import { useTrips } from '../trips';
import { forgetDay } from './answers';
import { log } from './log';
import { reloadTrip } from './refresh';
import { forgetPlan } from './tours';

/** The trip's trains asked again, and the trip with what they answer. */
export async function reloadInto(trip: PlannedTrip): Promise<Refreshed> {
  const r = await reloadTrip(trip);
  // What was kept of a timetable that is another now would only be planned from again.
  if (r.gone || movedTrains(trip.chain.connections, r.chain.connections).length)
    await forgetTimetable(trip);
  // Changed meanwhile (edited, replanned): that is the newer trip.
  if (r.found || r.gone)
    useTrips.getState().update(trip.id, (x) =>
      x.chain === trip.chain
        ? compactTrip({
            ...x,
            chain: r.chain,
            savedAt: new Date().toISOString(),
            compact: undefined,
          })
        : x,
    );
  return r;
}

const forgetTimetable = (trip: Trip) =>
  Promise.all([forgetDay(trip.route.date), forgetPlan(trip.id)]);

/** Planned anew, past every answer and option kept (the same plan would come back). */
export async function planAgain(trip: Trip) {
  log('trip.again', { trip: trip.id });
  await forgetTimetable(trip);
  useTrips.getState().update(trip.id, withoutTimetable);
}

type Moved = ReturnType<typeof movedTrains>;
const timesOf = (c: { dep: string; arr: string }) => `${c.dep}|${c.arr}`;

/** What moved since a trip was planned, by trip, with the times it is about. */
const useMoved = create<{ by: Record<string, { of: string; what: Moved }> }>(() => ({ by: {} }));

/** Edited or another connection chosen since: another timetable's news, none. */
export function useMovedTrains(trip: Trip | undefined): Moved {
  const m = useMoved((s) => (trip ? s.by[trip.id] : undefined));
  return m && trip?.chain && m.of === timesOf(trip.chain) ? m.what : NONE;
}
const NONE: Moved = [];

/** One that failed (offline) waits this long. */
const AGAIN_MS = 10 * 60_000;

/** Asks the trips due, one after the other, now and whenever the app is looked at again. */
export function watchRecheck() {
  const tried = new Map<string, number>();
  let busy = false;
  let on = true;
  async function run() {
    if (busy) return;
    busy = true;
    try {
      while (on && navigator.onLine !== false && document.visibilityState === 'visible') {
        const now = Date.now();
        const x = useTrips
          .getState()
          .trips.filter((t): t is PlannedTrip => recheckDue(t, now))
          .filter((t) => now - (tried.get(t.id) ?? -Infinity) > AGAIN_MS)
          .sort((a, b) => Date.parse(a.chain.dep) - Date.parse(b.chain.dep))[0];
        if (!x) return;
        tried.set(x.id, now);
        log('trip.recheck', { trip: x.id });
        try {
          const r = await reloadInto(x);
          const what = movedTrains(x.chain.connections, r.chain.connections);
          if (what.length)
            useMoved.setState((s) => ({
              by: { ...s.by, [x.id]: { of: timesOf(r.chain), what } },
            }));
        } catch (e) {
          log('trip.recheck.fail', { trip: x.id, e });
        }
      }
    } finally {
      busy = false;
    }
  }
  const look = () => void run();
  document.addEventListener('visibilitychange', look);
  window.addEventListener('online', look);
  // Trips synced in, or planned long ago and restored.
  const off = useTrips.subscribe((s, p) => s.trips !== p.trips && look());
  look();
  return () => {
    on = false;
    off();
    document.removeEventListener('visibilitychange', look);
    window.removeEventListener('online', look);
  };
}
