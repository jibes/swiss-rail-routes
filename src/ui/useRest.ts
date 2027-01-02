// What lies ahead of a trip under way, as the trip screen's time and options work on it (0.68.0):
// the connections from where you are, the one you are to take, and another made the trip's the
// same way as a station changed (`withRest`), so Undo takes any of them back.
import { useEffect, useMemo, useState } from 'react';
import { optionsKey, UNDER_WAY_MS } from '../core/answers';
import type { Leg } from '../core/model';
import type { LiveState } from '../core/live';
import type { PlannedChain } from '../core/planner/plan';
import { restChain, restLegs, withRest } from '../core/replan';
import { isPlanned, zurichTime, type PlannedTrip, type Trip } from '../core/trip';
import { log } from '../io/log';
import { PlanningUnavailable, WorkerError } from '../io/ojp';
import { planRoute } from '../io/planTrip';
import { useTrips } from '../trips';
import { hhmm, zurichHm } from './format';
import { useRestDrafts, type RestDraft } from './restDraft';
import { useStopIndex } from './useStopIndex';

/** The id the rest is planned under: none of the saved trips', so nothing is kept for it. */
export const restId = (id: string) => `${id}-replan`;

const sameTimes = (a: PlannedChain | undefined, b: PlannedChain) =>
  !!a && Date.parse(a.dep) === Date.parse(b.dep) && Date.parse(a.arr) === Date.parse(b.arr);

/**
 * `on`: the trip is being changed, or its next train runs late (0.72.0); only then are connections
 * asked for, and again once older than `UNDER_WAY_MS`, the last ones staying meanwhile.
 */
export function useRest(
  trip: PlannedTrip | undefined,
  state: LiveState | undefined,
  ahead: RestDraft | null,
  now: number,
  on: boolean,
) {
  const index = useStopIndex();
  const update = useTrips((s) => s.update);
  const plan = useRestDrafts((s) => (trip ? s.plans[trip.id] : undefined));
  const [failed, setFailed] = useState<{
    key: string;
    at: number;
    unavailable: boolean;
    detail: string;
  }>();
  const key = ahead && ahead.route.waypoints.length >= 2 ? optionsKey(ahead.route) : '';
  const chain = useMemo(
    () => (trip && state && ahead ? restChain(trip, state, ahead.point, now) : undefined),
    [trip, state, ahead, now],
  );
  const known = !!key && plan?.key === key;
  const fresh = known && now - plan!.at < UNDER_WAY_MS;
  // Failed: not again at once, but not never.
  const due = on && !!key && !fresh && !(failed?.key === key && now - failed.at < UNDER_WAY_MS);

  useEffect(() => {
    if (!due || !trip || !ahead) return;
    const ctrl = new AbortController();
    log('rest.plan', { trip: trip.id, from: ahead.route.anchor });
    planRoute(
      { ...trip, id: restId(trip.id), route: ahead.route, editedAt: undefined },
      ctrl.signal,
      false,
      UNDER_WAY_MS,
    )
      .then((r) => {
        if (ctrl.signal.aborted) return;
        setFailed(undefined);
        useRestDrafts.getState().planned(trip.id, key, r);
      })
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return;
        log('rest.fail', { trip: trip.id, e });
        setFailed({
          key,
          at: Date.now(),
          unavailable: e instanceof PlanningUnavailable,
          detail: e instanceof WorkerError ? e.detail : e instanceof Error ? e.name : '',
        });
      });
    return () => ctrl.abort();
    // Asked once for these stations from here: the clock and live answers move on meanwhile.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [due, key]);

  if (!trip || !ahead || !key) return null;
  // Earliest you can leave from there, to the minute: nothing before it is offered.
  const leave =
    'departAt' in ahead.route.anchor
      ? zurichTime(ahead.route.date, ahead.route.anchor.departAt)
      : now;
  const error = failed?.key === key && !known ? failed : undefined;
  const asTrip: Trip = {
    ...trip,
    id: restId(trip.id),
    route: ahead.route,
    chain,
    legs: chain && restLegs(trip, ahead.point, chain),
    editedAt: undefined,
  };
  return {
    trip: asTrip,
    /** The time it leaves from there: the train's, else the earliest. */
    from: chain ? zurichHm(Date.parse(chain.dep)) : zurichHm(leave),
    at: ahead.point.stop.name,
    floor: Math.max(now, leave),
    result: known ? plan!.result : null,
    /** Recent enough to act on, also while the next answer is on its way. */
    recent: known && now - plan!.at < 2 * UNDER_WAY_MS,
    planning: !known && !error,
    error,
    retry: () => setFailed(undefined),
    choose: (c: PlannedChain, legs: Leg[]) => {
      if (sameTimes(chain, c)) return;
      log('rest.choose', { trip: trip.id, dep: hhmm(c.dep), arr: hhmm(c.arr) });
      update(trip.id, (x) =>
        isPlanned(x)
          ? withRest(x, ahead, legs, c, new Date(), (k) => {
              const s = index?.byRef(k);
              return s ? [s.lon, s.lat] : undefined;
            })
          : x,
      );
    },
  };
}
