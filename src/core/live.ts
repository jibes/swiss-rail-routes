// Where a trip stands at a moment: from its connections, the time, and live calls (OJP TripInfo)
// when known. Position comes from the timetable only (no GPS, SPEC "Now").
import type { Connection, PlatformCall, Section } from './model';
import type { JourneyStatus, LiveCall } from './ojp/journey';
import { isTight, runsOn, walkMinutes } from './planner/connection';
import { stopKey } from './stops';

export interface LiveStop {
  key: string;
  name: string;
  /** Planned and expected (live, else planned) times, ms. */
  arr?: number;
  dep?: number;
  arrPlan?: number;
  depPlan?: number;
  /** The platform to go to: the vehicle's, else the one known as the plan was made, else the plan's. */
  platform?: string;
  /** The timetable's platform. */
  platformPlan?: string;
  cancelled: boolean;
  /** Its times come from the vehicle's own report, not the plan's estimate. */
  reported: boolean;
}

/**
 * A next step's time by the timetable, its delay said beside it ("09:04 +7"), as the line has it
 * (0.69.0: the card said 09:11 +7, the list 09:11).
 */
export const onTime = (n: { at: number; delayMin: number }) =>
  n.at - Math.max(0, n.delayMin) * 60_000;

/**
 * The platform of a ride's end and whether it moved: the vehicle's report, else the one known as
 * the plan was made, against the timetable's. One taken back shows nothing.
 */
export function platformAt(c: PlatformCall, live?: Pick<LiveStop, 'platform'>) {
  const now = live?.platform ?? c.platformEst ?? c.platform;
  return { now, moved: platformMoved({ platform: now, platformPlan: c.platform }) };
}

/** A platform the vehicle reports other than the planned one: both, else nothing. */
export function platformMoved(s?: Pick<LiveStop, 'platform' | 'platformPlan'>) {
  return s?.platform && s.platformPlan && s.platform !== s.platformPlan
    ? { now: s.platform, was: s.platformPlan }
    : undefined;
}

export interface LiveRide {
  leg: number;
  section: number;
  s: Section;
  stops: LiveStop[];
  cancelled: boolean;
}

export type Phase = 'before' | 'riding' | 'waiting' | 'done';

export interface Risk {
  /** Index into `rides` of the ride whose connection is at risk (the one to catch). */
  ride: number;
  marginMin: number;
  /** `notServed`: the train runs but no longer stops where you get on or off (`stop`). */
  reason: 'tight' | 'missed' | 'cancelled' | 'notServed';
  stop?: string;
}

export interface LiveState {
  phase: Phase;
  rides: LiveRide[];
  /** The ride being travelled (riding) or the next one (before/waiting). */
  current: number;
  /** Riding: between stops[i] and stops[i+1] of the current ride, `fraction` of the way. */
  between?: { i: number; fraction: number };
  /** The whole trip, 0…1 by time. */
  progress: number;
  next?: { kind: 'board' | 'alight'; ride: number; stop: LiveStop; at: number; delayMin: number };
  risks: Risk[];
}

const ms = (iso?: string) => (iso ? Date.parse(iso) : undefined);

// Expected: what the vehicle reports (on time included, so a delay the plan was made with
// does not stay once it is made up); until it reports, the delay known as the plan was made.
function liveStop(c: PlatformCall, live?: LiveCall): LiveStop {
  const arrPlan = ms(c.arr);
  const depPlan = ms(c.dep);
  return {
    key: stopKey(c.stopRef),
    name: c.name,
    arrPlan,
    depPlan,
    arr: (live ? ms(live.arrEst) : ms(c.arrEst)) ?? arrPlan,
    dep: (live ? ms(live.depEst) : ms(c.depEst)) ?? depPlan,
    platform: live?.platform ?? c.platformEst ?? c.platform,
    platformPlan: c.platform,
    cancelled: live?.cancelled ?? false,
    reported: !!live,
  };
}

/** Every ride of the trip with its stops, live times merged in where the vehicle reported them. */
export function liveRides(chain: Connection[], status: Map<string, JourneyStatus>): LiveRide[] {
  return chain.flatMap((c, leg) =>
    c.sections.flatMap((s, section): LiveRide[] => {
      if (s.mode === 'walk') return [];
      const st = s.journey ? status.get(s.journey) : undefined;
      const reported = st?.calls ?? [];
      const calls = [s.from, ...s.intermediate, s.to];
      // Matched in order, not by stop alone: a train calling twice at one stop (a loop, a
      // reversal) has two calls there (review, 0.65.1: the second's times went to the first).
      let at = 0;
      const callOf = (key: string) => {
        const i = reported.findIndex((x, j) => j >= at && x.key === key);
        if (i < 0) return undefined;
        at = i + 1;
        return reported[i];
      };
      return [
        {
          leg,
          section,
          s,
          stops: calls.map((x) => liveStop(x, callOf(stopKey(x.stopRef)))),
          cancelled: st?.cancelled ?? false,
        },
      ];
    }),
  );
}

/** Minutes of planned walking between two rides, across a leg's end too (walks at the end of
 * one connection and the start of the next, at a change without a stay). */
function walkMin(chain: Connection[], a: LiveRide, b: LiveRide): number {
  const walks =
    a.leg === b.leg
      ? chain[a.leg]!.sections.slice(a.section + 1, b.section)
      : [
          ...chain[a.leg]!.sections.slice(a.section + 1),
          ...chain[b.leg]!.sections.slice(0, b.section),
        ];
  return walks.reduce((m, s) => m + (s.mode === 'walk' ? walkMinutes(s) : 0), 0);
}

const depOf = (r: LiveRide) => r.stops[0]!.dep ?? r.stops[0]!.depPlan ?? 0;
const arrOf = (r: LiveRide) => r.stops.at(-1)!.arr ?? r.stops.at(-1)!.arrPlan ?? 0;
const delay = (expected?: number, plan?: number) =>
  expected !== undefined && plan !== undefined ? Math.round((expected - plan) / 60_000) : 0;

/** Minutes short of a change that may still be made: counted as made once the train has left. */
export const HOLD_MIN = 2;

export function liveState(
  chain: Connection[],
  now: number,
  status: Map<string, JourneyStatus> = new Map(),
): LiveState {
  const rides = liveRides(chain, status);
  const risks: Risk[] = [];
  /**
   * The first ride you cannot be on (missed, cancelled, or not stopping where you board): you
   * stay where it would have left from until you replan, however late it gets, and nothing
   * after it counts.
   */
  let stuck: number | undefined;
  for (let i = 0; i < rides.length && stuck === undefined; i++) {
    const b = rides[i]!;
    const a = rides[i - 1];
    const sameVehicle = !!a && runsOn(a.s, b.s);
    const walk = a && !sameVehicle ? walkMin(chain, a, b) : 0;
    const margin = a && !sameVehicle ? (depOf(b) - arrOf(a)) / 60_000 : Infinity;
    const boardGone = b.stops[0]!.cancelled;
    // A change missed by a minute or two is often made (trains wait a little, and an estimate
    // is rough): once the onward train has left, it counts as made, so where you are moves on
    // (reported, 0.40.0: "here" stayed at Vallorcine, 1 min short, through a stay at Chamonix).
    // So is one missed only by the plan's own estimate, the arriving train not reporting it
    // (0.63.3, reported: held at Vallorcine by a +7 known at planning, "next train 14:10, now"
    // at 14:47; held, no train is asked about again, so nothing could correct it).
    const certain = !!a && a.stops.at(-1)!.reported;
    const madeAfterAll =
      !b.cancelled && !boardGone && (margin >= walk - HOLD_MIN || !certain) && depOf(b) <= now;
    if ((b.cancelled || boardGone || margin < walk) && !madeAfterAll) {
      // Before boarding, or never boarded: lost. A ride long over was ridden.
      if (arrOf(b) <= now && !b.cancelled && !boardGone && margin >= 0) continue;
      risks.push(
        b.cancelled
          ? { ride: i, marginMin: 0, reason: 'cancelled' }
          : boardGone
            ? { ride: i, marginMin: 0, reason: 'notServed', stop: b.stops[0]!.name }
            : { ride: i, marginMin: Math.round(margin), reason: 'missed' },
      );
      stuck = i;
      break;
    }
    if (arrOf(b) <= now) continue;
    // The exit not served: said; you are on board (or will be) all the same.
    if (b.stops.at(-1)!.cancelled)
      risks.push({ ride: i, marginMin: 0, reason: 'notServed', stop: b.stops.at(-1)!.name });
    // Tight only while the change is still ahead.
    else if (a && !sameVehicle && depOf(b) > now && isTight(margin, walk))
      risks.push({ ride: i, marginMin: Math.round(margin), reason: 'tight' });
  }
  if (!rides.length) return { phase: 'done', rides, current: 0, progress: 1, risks };

  const start = depOf(rides[0]!);
  const end = arrOf(rides.at(-1)!);
  const progress = Math.min(1, Math.max(0, (now - start) / Math.max(1, end - start)));
  const board = (i: number) => {
    const stop = rides[i]!.stops[0]!;
    return {
      kind: 'board' as const,
      ride: i,
      stop,
      at: depOf(rides[i]!),
      delayMin: delay(stop.dep, stop.depPlan),
    };
  };
  const alight = (i: number) => {
    const stop = rides[i]!.stops.at(-1)!;
    return {
      kind: 'alight' as const,
      ride: i,
      stop,
      at: arrOf(rides[i]!),
      delayMin: delay(stop.arr, stop.arrPlan),
    };
  };

  if (now < start) return { phase: 'before', rides, current: 0, progress, next: board(0), risks };
  for (let i = 0; i < rides.length; i++) {
    const r = rides[i]!;
    // A ride you cannot be on: you wait where it would have taken you from (replan from here).
    if (now < depOf(r) || i === stuck)
      return { phase: 'waiting', rides, current: i, progress, next: board(i), risks };
    if (now < arrOf(r)) {
      // A stop without times (one walked through beside the train's, stitched in) takes its
      // place between its neighbours' (third audit, 11 Nov 2026: as 0 the marker jumped past
      // it, almost to the next stop).
      const times = between(r.stops.map((x) => x.dep ?? x.arr));
      const arrAt = (k: number) => r.stops[k]!.arr ?? times[k]!;
      const depAt = (k: number) => r.stops[k]!.dep ?? times[k]!;
      let j = 0;
      while (j + 1 < times.length - 1 && now >= arrAt(j + 1)) j++;
      const from = depAt(j);
      const to = arrAt(j + 1);
      const fraction = Math.min(1, Math.max(0, (now - from) / Math.max(1, to - from)));
      return {
        phase: 'riding',
        rides,
        current: i,
        between: { i: j, fraction },
        progress,
        next: alight(i),
        risks,
      };
    }
  }
  return { phase: 'done', rides, current: rides.length - 1, progress: 1, risks };
}

/**
 * Why you cannot take the next train (0.63.3, all three reasons since 0.68.0): missed (its train
 * gone; until then it is a risk), cancelled, or not stopping where you board. The card and the
 * list say it in place of the next step, with the way to another; the same risk is not said twice.
 */
export function held(state: LiveState, now: number): Risk | undefined {
  const n = state.next;
  if ((state.phase !== 'waiting' && state.phase !== 'before') || n?.kind !== 'board')
    return undefined;
  return state.risks.find(
    (r) =>
      r.ride === n.ride &&
      (r.reason === 'cancelled' ||
        (r.reason === 'notServed' && n.stop.cancelled) ||
        (r.reason === 'missed' && n.at < now - 60_000)),
  );
}

/** Times with the gaps filled in a straight line between the known ones on either side. */
function between(times: (number | undefined)[]): number[] {
  const out = [...times];
  for (let k = 0; k < out.length; k++) {
    if (out[k] !== undefined) continue;
    let a = k - 1;
    while (a >= 0 && times[a] === undefined) a--;
    let b = k + 1;
    while (b < out.length && times[b] === undefined) b++;
    const ta = a >= 0 ? times[a] : undefined;
    const tb = b < out.length ? times[b] : undefined;
    out[k] =
      ta !== undefined && tb !== undefined ? ta + ((tb - ta) * (k - a)) / (b - a) : (ta ?? tb ?? 0);
  }
  return out as number[];
}

/** On board, the next train is watched too once its departure is this close (minutes). */
export const WATCH_NEXT_MIN = 20;

/**
 * Journeys worth asking OJP about now: the train you are on or about to board, and, on board,
 * the next one only when it leaves within WATCH_NEXT_MIN (when its delay or cancellation can
 * break the connection). Each is a request every poll, so no more than that.
 */
export function journeysToWatch(state: LiveState, now: number): string[] {
  if (state.phase === 'done') return [];
  const soon = (r?: LiveRide) => {
    const { dep: d, depPlan = d } = r?.stops[0] ?? {};
    // Not one that has left (a train missed): nothing to watch there. Close by the timetable: one
    // reported late was no longer asked about until close again, its delay as old (0.72.0).
    return d !== undefined && d > now && Math.min(d, depPlan!) - now <= WATCH_NEXT_MIN * 60_000;
  };
  // Waiting (a stay, or before the first train): the train to board only once it is close.
  if (state.phase !== 'riding' && !soon(state.rides[state.current])) return [];
  const rides = [state.rides[state.current]];
  const next = state.rides[state.current + 1];
  const { dep, depPlan = dep } = next?.stops[0] ?? {};
  if (
    state.phase === 'riding' &&
    dep !== undefined &&
    Math.min(dep, depPlan!) - now <= WATCH_NEXT_MIN * 60_000
  )
    rides.push(next);
  return rides.map((r) => r?.s.journey).filter((j): j is string => !!j);
}

/** The expected arrival at the end of the trip, with what live data says (undefined: none). */
export function expectedArrival(
  chain: Connection[],
  status: Map<string, JourneyStatus>,
): number | undefined {
  const last = liveRides(chain, status).at(-1);
  return last?.stops.at(-1)?.arr;
}
