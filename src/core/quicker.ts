// A next train running so late that another gets you there sooner (0.72.0, reported 2 Jan 2027: a
// TGV from Basel 89 min late was kept without a word while the IR36 went an hour before it).
// Pure: when to look, and which of the connections found to offer. Nothing is changed by itself.
import type { LiveRide, LiveState } from './live';
import type { Section } from './model';
import { expectedArr, MIN, ms, rides, runsOn } from './planner/connection';
import { leavesAt } from './planner/options';
import type { PlannedChain, PlanResult } from './planner/plan';
import { stopKey } from './stops';
import type { PlannedTrip } from './trip';

/** The next train is this late: others are looked for. */
export const LATE_MIN = 15;
/** Sooner by this much: offered. */
export const SOONER_MIN = 10;
/** Time to change your mind and the platform. */
const CHANGE_MIN = 3;

/** The next train to board, when it runs late enough to look for another; not one you lost. */
export function lateNext(state: LiveState): LiveRide | undefined {
  if (state.phase === 'done') return undefined;
  const i = state.phase === 'riding' ? state.current + 1 : state.current;
  const r = state.rides[i];
  const { dep, depPlan } = r?.stops[0] ?? {};
  if (!r || dep === undefined || depPlan === undefined) return undefined;
  if (state.risks.some((x) => x.ride === i && x.reason !== 'tight')) return undefined;
  // The train you are on, under another number.
  if (state.phase === 'riding' && runsOn(state.rides[i - 1]!.s, r.s)) return undefined;
  return dep - depPlan >= LATE_MIN * MIN ? r : undefined;
}

export interface Quicker {
  chain: PlannedChain;
  /** The train to take instead. */
  ride: Section;
  /** Where it gets you, when, and how much sooner: unknown when the late train breaks the trip. */
  to: string;
  arr: string;
  min?: number;
}

/** A train by its journey and by where and when you board it (a shared link has no journeys). */
const idsOf = (s: Section) => [
  ...(s.journey ? [s.journey] : []),
  `${stopKey(s.from.stopRef)}|${ms(s.from.dep ?? '')}`,
];

/**
 * Of the connections found for what lies ahead, the best one that gets you sooner to the end of
 * the late train's leg (your next stay, or where the trip ends), and no later to the trip's end.
 * When the late train costs you a train after it, the trip's own arrival is none to compare with:
 * the best one found.
 * `at`: when you can be where the rest starts.
 */
export function quickerThan(
  trip: Pick<PlannedTrip, 'chain' | 'legs'>,
  state: LiveState,
  late: LiveRide,
  found: PlanResult | null,
  at: number,
  now: number,
): Quicker | undefined {
  // Without one of your stations it is another trip, not the same one sooner.
  if (!found?.options || found.relaxed.length) return undefined;
  const mine = new Set(state.rides.flatMap((r) => idsOf(r.s)));
  const arrival = (r?: LiveRide) => r?.stops.at(-1)?.arr;
  const ours = arrival(state.rides.findLast((r) => r.leg === late.leg));
  const end = arrival(state.rides.at(-1));
  if (ours === undefined || end === undefined) return undefined;
  const broken = state.risks.some(
    (x) => x.ride > state.rides.indexOf(late) && x.reason !== 'tight',
  );
  const after = trip.chain.connections.length - late.leg;
  const fits = found.options.flatMap((chain): Quicker[] => {
    const leg = chain.connections[chain.connections.length - after];
    const all = chain.connections.flatMap((c) => rides(c).map(([s]) => s));
    const ride = all.find((s) => !idsOf(s).some((x) => mine.has(x)));
    if (!leg || !ride) return [];
    if (chain.warnings.some((w) => w.severity === 'error' || w.type === 'tight-transfer'))
      return [];
    const from = Math.max(now, state.phase === 'riding' ? at : 0) + CHANGE_MIN * MIN;
    if (ride === all[0] && leavesAt(chain) < from) return [];
    const q = {
      chain,
      ride,
      to: trip.legs[late.leg]?.to.name ?? ride.to.name,
      arr: expectedArr(leg),
    };
    if (broken) return [q];
    const min = Math.floor((ours - ms(q.arr)) / MIN);
    if (min < SOONER_MIN || ms(expectedArr(chain.connections.at(-1)!)) > end) return [];
    return [{ ...q, min }];
  });
  return fits.sort((a, b) => a.chain.score - b.chain.score)[0];
}
