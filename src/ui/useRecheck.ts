// A trip planned ahead is asked again by itself (0.69.0: one planned weeks before was never
// checked): opened within RECHECK_DAYS of leaving, its timetable older than RECHECK_AFTER_H.
import { useEffect, useState } from 'react';
import { movedTrains, type Refreshed } from '../core/refresh';
import { compactTrip, isPlanned, type PlannedTrip, type Trip } from '../core/trip';
import { log } from '../io/log';
import { reloadTrip } from '../io/refresh';
import { useTrips } from '../trips';
import { hhmm } from './format';

const RECHECK_DAYS = 3;
const RECHECK_AFTER_H = 12;

const timesOf = (c: { dep: string; arr: string }) => `${c.dep}|${c.arr}`;

/** The trip's trains asked again, and the trip with what they answer. */
export async function reloadInto(trip: PlannedTrip): Promise<Refreshed> {
  const r = await reloadTrip(trip);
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

/** What moved since it was planned ("IC8 Zürich HB 08:05 → 08:09"), if anything; failing, silent. */
export function useRecheck(trip: Trip | undefined): string {
  const [moved, setMoved] = useState<{ of: string; what: string }>();
  const id = trip?.id;
  const planned = !!trip && isPlanned(trip);
  useEffect(() => {
    if (!planned) return;
    const x = useTrips.getState().trips.find((t) => t.id === id);
    if (!x || !isPlanned(x)) return;
    const ahead = Date.parse(x.chain.dep) - Date.now();
    const old = Date.now() - Date.parse(x.savedAt);
    if (!(ahead > 0 && ahead < RECHECK_DAYS * 86_400_000 && old > RECHECK_AFTER_H * 3_600_000))
      return;
    log('trip.recheck', { trip: x.id });
    reloadInto(x).then(
      (r) => {
        const what = movedTrains(x.chain.connections, r.chain.connections)
          .map((m) => `${m.line} ${m.at} ${hhmm(m.was)} → ${hhmm(m.now)}`)
          .join(', ');
        if (what) setMoved({ of: timesOf(r.chain), what });
      },
      (e: unknown) => log('trip.recheck.fail', { trip: x.id, e }),
    );
  }, [id, planned]);
  // Edited or another connection chosen since: another timetable's news.
  return moved && trip?.chain && moved.of === timesOf(trip.chain) ? moved.what : '';
}
