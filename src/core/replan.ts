// "Replan from here" (SPEC "Now"): keep what is travelled, plan the rest from the next place
// one can get off, with the rest of the route editable (a spontaneous stop, a longer stay).
import type { LiveState } from './live';
import type { Connection, Leg, Section, Tour, Waypoint } from './model';
import { changeWarning, type PlannedChain } from './planner/plan';
import { normalise } from './edit';
import { stopKey } from './stops';
import { zurichDateTime } from './ojp/request';
import { walkMinutes } from './planner/connection';
import { revise, type PlannedTrip as Trip, type TripVersion } from './trip';

export interface ReplanPoint {
  stop: { stopRef: string; name: string };
  /** Earliest time to leave from there, ms. */
  at: number;
  /** The travelled part: whole connections before, the current one cut at `stop`. */
  keep: Connection[];
  /** Index of the planned leg the point lies in. */
  leg: number;
}

/** Where a stop is, [lon, lat], when known (the stop index); trims a cut ride's track. */
export type StopPosition = (key: string) => [number, number] | undefined;

/** Index of the track point nearest `at`, searching from `from` on. */
function nearest(track: [number, number][], at: [number, number], from = 0): number {
  let best = from;
  let dist = Infinity;
  for (let i = from; i < track.length; i++) {
    const [x, y] = track[i]!;
    const d = (x - at[0]) ** 2 + (y - at[1]) ** 2;
    if (d < dist) {
      dist = d;
      best = i;
    }
  }
  return best;
}

/**
 * The track up to the point nearest `at`, searched after the point nearest the stop before it
 * (`after`), so a line that passes near the stop earlier (a loop, a spiral) is not cut there.
 * Undefined when there is no track or no position.
 */
function trimTrack(
  track: Section['geometry'],
  at?: [number, number],
  after?: [number, number],
): Section['geometry'] {
  if (!track || track.length < 2 || !at) return undefined;
  const best = nearest(track, at, after ? nearest(track, after) : 0);
  return best >= 1 ? track.slice(0, best + 1) : undefined;
}

/**
 * Cuts a ride at a stop: it ends there, arriving as timetabled. At its own last stop nothing is
 * cut (the track stays whole); elsewhere the track is trimmed at the stop, or dropped when the
 * stop's position is unknown (the map then draws that part straight).
 */
function cutRide(s: Section, key: string, pos?: StopPosition): Section {
  const calls = [s.from, ...s.intermediate, s.to];
  const i = calls.findIndex((c) => stopKey(c.stopRef) === key);
  if (i <= 0 || i === calls.length - 1) return s;
  const end = calls[i]!;
  return {
    ...s,
    to: { ...end, dep: undefined },
    intermediate: s.intermediate.slice(0, i - 1),
    geometry: trimTrack(s.geometry, pos?.(key), pos?.(stopKey(calls[i - 1]!.stopRef))),
  };
}

export function replanPoint(
  trip: Trip,
  state: LiveState,
  now: number,
  pos?: StopPosition,
): ReplanPoint | null {
  if (state.phase === 'done' || !state.rides.length) return null;
  // A timetable longer than the trip's legs (saved by 0.68.0–0.72.0): nothing to go on from.
  if (!trip.legs[state.rides[state.current]!.leg]) return null;
  const chain = trip.chain.connections;
  if (state.phase === 'before') {
    const first = state.rides[0]!.stops[0]!;
    return {
      stop: { stopRef: first.key, name: first.name },
      at: Math.max(now, first.dep ?? now),
      keep: [],
      leg: 0,
    };
  }
  const ride = state.rides[state.current]!;
  // The next stop it serves (0.70.0: one cancelled was where the rest was planned from).
  const i = (state.between?.i ?? 0) + 1;
  const stop =
    state.phase === 'riding'
      ? (ride.stops.find((x, k) => k >= i && !x.cancelled) ?? ride.stops[i]!)
      : ride.stops[0]!;
  const at = state.phase === 'riding' ? (stop.arr ?? now) : now;
  const c = chain[ride.leg]!;
  // Sections of the current connection up to the point.
  const upTo = state.phase === 'riding' ? ride.section : ride.section - 1;
  const sections = c.sections
    .slice(0, upTo + 1)
    .map((s, i) =>
      i === ride.section && state.phase === 'riding' ? cutRide(s, stop.key, pos) : s,
    );
  const rides = sections.filter((s) => s.mode !== 'walk');
  const cut: Connection[] = rides.length
    ? [
        {
          ...c,
          sections,
          arr: rides.at(-1)!.to.arr ?? c.arr,
          transfers: Math.max(0, rides.length - 1),
        },
      ]
    : [];
  return {
    stop: { stopRef: stop.key, name: stop.name },
    at,
    keep: [...chain.slice(0, ride.leg), ...cut],
    leg: ride.leg,
  };
}

/**
 * The timetable still ahead from the point (0.68.0): what the options strip shows as chosen under
 * way, the same train riding on included. None when its first train is gone.
 */
export function restChain(
  trip: Trip,
  state: LiveState,
  point: ReplanPoint,
  now: number,
): PlannedChain | undefined {
  const ride = state.rides[state.current];
  if (!ride) return undefined;
  const c = trip.chain.connections[ride.leg]!;
  let sections: Section[];
  if (state.phase === 'riding') {
    const calls = [ride.s.from, ...ride.s.intermediate, ride.s.to];
    const m = calls.findIndex(
      (x, k) => k > (state.between?.i ?? 0) && stopKey(x.stopRef) === stopKey(point.stop.stopRef),
    );
    const on = m > 0 && m < calls.length - 1;
    sections = [
      ...(on ? [{ ...ride.s, from: calls[m]!, intermediate: ride.s.intermediate.slice(m) }] : []),
      ...c.sections.slice(ride.section + 1),
    ];
  } else {
    if ((ride.stops[0]!.dep ?? 0) <= now) return undefined;
    sections = c.sections.slice(ride.section);
  }
  // A walk alone at the end of the connection is no train to choose.
  const rides = sections.filter((s) => s.mode !== 'walk');
  const later = trip.chain.connections.slice(ride.leg + 1);
  const first = sections[0];
  const walk = first?.mode === 'walk' ? walkMinutes(first) * 60_000 : 0;
  const dep = rides[0]?.from.dep;
  const head: Connection[] =
    first && dep
      ? [
          {
            ...c,
            sections,
            dep: walk ? new Date(Date.parse(dep) - walk).toISOString() : dep,
            transfers: rides.length - 1,
          },
        ]
      : [];
  const connections = [...head, ...later];
  if (!connections.length) return undefined;
  return {
    connections,
    warnings: [],
    score: 0,
    dep: connections[0]!.dep,
    arr: connections.at(-1)!.arr,
  };
}

/**
 * The legs of `restChain`, one per connection (0.72.1, reported: the strip's own entry had none,
 * and going back to it saved a trip without its last stretch, which crashed the screen).
 */
export function restLegs(trip: Trip, point: ReplanPoint, chain: PlannedChain): Leg[] {
  const legs = trip.legs.slice(trip.legs.length - chain.connections.length);
  return legs.map((l, index) => {
    // A later leg whole; the one you are on from where you are, without the stations passed.
    if (trip.legs.indexOf(l) !== point.leg) return { ...l, index };
    const cut = point.keep[point.leg]?.sections ?? [];
    const passed = new Set(
      cut.flatMap((s) => [s.from, ...s.intermediate, s.to].map((x) => stopKey(x.stopRef))),
    );
    return {
      ...l,
      index,
      from: { ...point.stop, kind: 'start', dwellMin: 0 },
      vias: l.vias.filter((w) => !passed.has(stopKey(w.stopRef))),
    };
  });
}

/** The rest of the route from the point: unpassed vias and stops of its leg, then the later legs. */
export function remainingRoute(trip: Trip, point: ReplanPoint): Tour {
  // Stations passed on the current leg only: on a round trip the way back passes stations the
  // way out passed too, and those vias stay.
  const cutLeg = point.keep.length > point.leg ? point.keep[point.leg] : undefined;
  const passed = new Set(
    (cutLeg?.sections ?? []).flatMap((s) =>
      [s.from, ...s.intermediate, s.to].map((x) => stopKey(x.stopRef)),
    ),
  );
  const current = trip.legs[point.leg]!;
  // A planned stay at the point (the end of the current leg, or its start while waiting there)
  // is kept: the rest leaves when the stay is over, not on arrival.
  // Waiting before the leg's first ride, the stay at its start counts even when the point is
  // the bus stop a short walk from the station.
  const key = stopKey(point.stop.stopRef);
  const here =
    stopKey(current.to.stopRef) === key && cutLeg
      ? current.to
      : point.keep.length === point.leg
        ? current.from
        : undefined;
  const arrived = point.keep.length ? Date.parse(point.keep.at(-1)!.arr) : point.at;
  // A stay until a date and time (0.51.0) ends then, whatever its length says (reported in
  // review: changing the rest during a night's stay planned you out at once).
  const until = here?.stayUntil ? Date.parse(zurichDateTime(here.stayUntil)) : 0;
  const leave = Math.max(point.at, arrived + (here?.dwellMin ?? 0) * 60_000, until);
  const all: Waypoint[] = [
    ...current.vias.filter((w) => !passed.has(stopKey(w.stopRef))),
    current.to,
    ...trip.legs.slice(point.leg + 1).flatMap((l) => [...l.vias, l.to]),
  ];
  // The point itself starts the rest; only its first appearance goes (a round trip ends there
  // again, and that end stays).
  const first = all.findIndex((w) => stopKey(w.stopRef) === stopKey(point.stop.stopRef));
  const rest = first === 0 ? all.slice(1) : all;
  // Date and time of the point in Zurich: after midnight that is the next day.
  const zurich = (o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich', ...o }).format(leave);
  const local = zurich({ hour: '2-digit', minute: '2-digit' });
  const date = zurich({ year: 'numeric', month: '2-digit', day: '2-digit' });
  const waypoints: Waypoint[] = [
    { ...point.stop, kind: 'start', dwellMin: 0 },
    ...rest.map((w, i) =>
      i === rest.length - 1 ? { ...w, kind: 'end' as const, dwellMin: 0 } : { ...w },
    ),
  ];
  return {
    ...trip.route,
    id: `${trip.id}-replan`,
    date,
    anchor: { departAt: local },
    waypoints,
  };
}

/**
 * The legs travelled: whole ones before the point, and the current one ending at it (a stay
 * planned there stays; else it is a change, never a scenic line's station). The stations of
 * the current leg already passed stay on it (the line still shows them).
 */
const withoutTimes = ({ stayUntil: _u, ...w }: Waypoint) => w;

export function keptLegs(trip: Trip, point: ReplanPoint): Leg[] {
  const passed = new Set(
    (point.keep[point.leg]?.sections ?? []).flatMap((s) =>
      [s.from, ...s.intermediate, s.to].map((x) => stopKey(x.stopRef)),
    ),
  );
  return trip.legs.slice(0, point.keep.length).map((l, i) =>
    i === point.leg
      ? {
          ...l,
          to:
            stopKey(point.stop.stopRef) === stopKey(l.to.stopRef)
              ? { ...l.to, templateId: undefined, ring: undefined, line: undefined }
              : {
                  // The cut point is no stay of yours: the leg end's times stay with that end
                  // (review of 11 Nov 2026: Zug was left "until tomorrow 09:00").
                  ...withoutTimes(l.to),
                  stopRef: point.stop.stopRef,
                  name: point.stop.name,
                  kind: 'stop',
                  dwellMin: 0,
                  templateId: undefined,
                  ring: undefined,
                  line: undefined,
                },
          vias: l.vias.filter(
            (w) =>
              passed.has(stopKey(w.stopRef)) && stopKey(w.stopRef) !== stopKey(point.stop.stopRef),
          ),
        }
      : l,
  );
}

/** The revised trip: the travelled part, then the new plan; warnings re-indexed by leg. */
export function mergeReplan(
  trip: Trip,
  point: ReplanPoint,
  newLegs: Leg[],
  chain: PlannedChain,
): Omit<TripVersion, 'savedAt'> & { legs: Leg[]; chain: PlannedChain } {
  // The cut leg's warnings about rides after the cut are gone with them (review of 11 Nov 2026).
  const kept = point.keep[point.leg]?.sections;
  const cutRides = kept?.length ?? Infinity;
  // A tight change at the cut itself was to the train now replaced: the joint is said anew. It
  // sits on the last ride kept, a walk after it or not (review, 0.65.0: with a walk to the
  // missed train, "tight" stayed for a train no longer taken).
  const lastRide = kept ? kept.findLastIndex((s) => s.mode !== 'walk') : Infinity;
  const after = (w: { type: string }) => (w.type === 'tight-transfer' ? lastRide : cutRides);
  const keptWarnings = trip.chain.warnings.filter(
    (w) =>
      w.legIndex < point.keep.length &&
      !(w.legIndex === point.leg && w.sectionIndex !== undefined && w.sectionIndex >= after(w)),
  );
  const offset = point.keep.length;
  // The change where the rest begins (third audit, 11 Nov 2026: a minute from the IR70 at Zug
  // to the IR1 was offered and said nothing, then the live view called it tight).
  const joint =
    point.keep.length && chain.connections[0]
      ? changeWarning(point.keep.at(-1), chain.connections[0], offset)
      : [];
  const connections = [...point.keep, ...chain.connections];
  // The trip's route as it now runs: what was travelled, then the new rest (its stops, map,
  // shares and "Save as route" all follow the replanned trip). Date and time stay the trip's.
  const legs = [...keptLegs(trip, point), ...newLegs.map((l, i) => ({ ...l, index: offset + i }))];
  const first = legs[0]?.from;
  const route: Tour = first
    ? {
        ...trip.route,
        waypoints: normalise([first, ...legs.flatMap((l) => [...l.vias, l.to])]),
      }
    : trip.route;
  return {
    route,
    legs,
    chain: {
      connections,
      warnings: [
        ...keptWarnings,
        ...joint,
        ...chain.warnings.map((w) => ({ ...w, legIndex: w.legIndex + offset })),
      ],
      score: chain.score,
      dep: connections[0]!.dep,
      arr: connections.at(-1)!.arr,
    },
  };
}

/** A change of what lies ahead, as it began: where you were, when, on which version. */
export interface RestChange {
  point: ReplanPoint;
  opened: { state: LiveState; now: number };
}

/**
 * The trip with another rest (a station, a time or another connection, all one way since
 * 0.68.0): what is travelled, then the new plan. The version before it is kept for Undo.
 */
export function withRest(
  trip: Trip,
  d: RestChange,
  legs: Leg[],
  chain: PlannedChain,
  now: Date,
  pos?: StopPosition,
): Trip {
  // Every connection has its leg, or the trip would lose its stations.
  if (legs.length !== chain.connections.length) return trip;
  const point = replanPoint(trip, d.opened.state, d.opened.now, pos) ?? d.point;
  return revise(trip, mergeReplan(trip, point, legs, chain), now);
}
