// A planned trip's trains asked again: stops, platforms, tracks and notices come fresh, the
// trains stay the ones chosen. Shared links (which hold only the trains) and pull-down reload
// are both this.
import type { GaData, RouteTemplate } from './data';
import type { Connection, LatLon, Section } from './model';
import { rides } from './planner/connection';
import {
  changeWarning,
  legRules,
  lineMissed,
  mergeRepeats,
  splitLoops,
  zurichLocal,
  type PlannedChain,
} from './planner/plan';
import type { TripQuery } from './ojp/request';
import { euPos, isEu, type Local } from './eu/plan';
import { badge } from './say';
import { stopKey } from './stops';
import { isPlanned, type PlannedTrip, type Trip } from './trip';
import { warningsFor, type Warning } from './warnings';

export interface RefreshDeps {
  ask: (q: TripQuery) => Promise<Connection[]>;
  templates: RouteTemplate[];
  ga: GaData;
  stop: (ref: string) => LatLon | undefined;
  place?: (name: string) => LatLon | undefined;
  /** Today, `YYYY-MM-DD`: a train missing from a day gone by says nothing about it. */
  today: string;
  /** Now, ms: a train that has left may be missing from the answer and is not gone. */
  now?: number;
  /** The app's own station for one named by a foreign operator (trips planned before 0.72.2). */
  local?: Local;
}

export interface Refreshed {
  chain: PlannedChain;
  /** Rides asked, answered with their own train, missing from the answer, or not answered. */
  rides: number;
  found: number;
  gone: number;
  failed: number;
  /** Rides OJP does not know (abroad), left as planned. */
  abroad: number;
}

/** Rides asked at once: a long trip stays quick, within the Worker's limit per client. */
const AT_ONCE = 3;
const shift = (t: string, by: number) =>
  by ? new Date(Date.parse(t) + by).toISOString().replace('.000', '') : t;

/** Warnings for what the chain holds now (the planner's own, as they depend on the trip). */
export function chainWarnings(
  trip: Pick<Trip, 'route'>,
  connections: Connection[],
  deps: Pick<RefreshDeps, 'templates' | 'ga' | 'stop' | 'place'>,
): Warning[] {
  const rules = legRules(splitLoops(mergeRepeats(trip.route)), deps);
  // The trains' own warnings, and those the planner says across legs that the trains alone
  // tell: a tight change between two legs, a line not ridden (reported in review: a reload
  // dropped them for good).
  return connections.flatMap((c, i) => [
    ...warningsFor(c, {
      legIndex: i,
      date: trip.route.date,
      ticket: trip.route.ticket,
      templates: rules[i]?.templates ?? [],
      ga: deps.ga,
      stop: deps.stop,
      place: deps.place,
    }),
    ...changeWarning(connections[i - 1], c, i),
    ...(rules[i] ? lineMissed(c, rules[i], i) : []),
  ]);
}

/** Said by the planner about the choice itself (other options, the stay's window): kept as said. */
// `next-day` is no longer said (0.64.1): an old one is not carried on (review, 0.65.1).
const CHOICE: ReadonlySet<Warning['type']> = new Set(['window-missed', 'sparse']);

/**
 * What moved when a trip's trains were asked again (0.69.0): each ride's departure, else its
 * arrival, where the timetable's time is another now.
 */
export function movedTrains(before: Connection[], after: Connection[]) {
  return before.flatMap((c, ci) =>
    c.sections.flatMap((s, si) => {
      const n = after[ci]?.sections[si];
      if (!n || s.mode === 'walk') return [];
      const moved = (a?: string, b?: string) => !!a && !!b && Date.parse(a) !== Date.parse(b);
      if (moved(s.from.dep, n.from.dep))
        return [{ line: badge(n), at: n.from.name, was: s.from.dep!, now: n.from.dep! }];
      if (moved(s.to.arr, n.to.arr))
        return [{ line: badge(n), at: n.to.name, was: s.to.arr!, now: n.to.arr! }];
      return [];
    }),
  );
}

const RECHECK_DAYS = 3;
const RECHECK_AFTER_H = 12;

/** Whether a trip is asked again by itself: it leaves soon and its timetable is old. */
export function recheckDue(t: Trip, now: number): t is PlannedTrip {
  if (!isPlanned(t)) return false;
  const ahead = Date.parse(t.chain.dep) - now;
  // A Swiss train planned by Transitous (a leg from or to abroad) has no live data until OJP is
  // asked for it: at once, also under way, whatever the age of its timetable (0.72.2).
  const soon = (dep?: string) =>
    !!dep && Date.parse(dep) > now && Date.parse(dep) - now < RECHECK_DAYS * 86_400_000;
  if (
    t.chain.connections.some((c) =>
      c.sections.some(
        (s) =>
          !!s.journey?.startsWith('eu:') &&
          !isEu(s.from.stopRef) &&
          !isEu(s.to.stopRef) &&
          soon(s.from.dep),
      ),
    )
  )
    return true;
  return (
    ahead > 0 &&
    ahead < RECHECK_DAYS * 86_400_000 &&
    now - Date.parse(t.savedAt) > RECHECK_AFTER_H * 3_600_000
  );
}

export async function refreshChain(trip: PlannedTrip, deps: RefreshDeps): Promise<Refreshed> {
  const asked = trip.chain.connections.flatMap((c, ci) =>
    c.sections.flatMap((s, si) => (s.mode !== 'walk' ? [{ s, ci, si }] : [])),
  );
  const fresh = new Map<string, Section>();
  const missing: typeof asked = [];
  let failed = 0;
  let abroad = 0;
  // A station of the route keeps its ref, or the line would call it missed.
  const routeRefs = new Set(trip.route.waypoints.map((w) => w.stopRef));
  const own = (c: { stopRef: string; name: string }) => {
    const at = euPos(c.stopRef);
    return (at && !routeRefs.has(c.stopRef) && deps.local?.({ name: c.name, ...at })) || c;
  };
  const one = async (x: (typeof asked)[number]) => {
    const from = { ...x.s.from, ...own(x.s.from) };
    const to = { ...x.s.to, ...own(x.s.to) };
    if (!from.dep) return void failed++;
    // A ride abroad (Transitous, 0.33.0): OJP does not know it; it stays as planned.
    if (isEu(from.stopRef) || isEu(to.stopRef)) return void abroad++;
    // One within Switzerland that Transitous planned: OJP's own train, known by its number.
    const foreign = !!x.s.journey?.startsWith('eu:');
    const journey = foreign ? undefined : x.s.journey;
    const q: TripQuery = {
      // The station, not its platform: a platform may have changed, and OJP's own ids for some
      // platforms are not ids it takes back.
      origin: { ref: stopKey(from.stopRef), name: from.name },
      destination: { ref: stopKey(to.stopRef), name: to.name },
      vias: [],
      notVias: [],
      time: zurichLocal(Date.parse(from.dep)),
      arriveBy: false,
      results: 6,
    };
    let answer: Connection[];
    try {
      answer = await deps.ask(q);
    } catch {
      return void failed++;
    }
    // The same train, boarded and left where it was: an answer may also hold it to another
    // stop (ride it part of the way, then change), which is not this ride. Without its journey
    // (a compact link leaves most out, 0.22.6): the ride leaving there at that minute for there,
    // of the same line where one is known.
    const here = answer
      .flatMap((c) => c.sections)
      .filter(
        (a) =>
          a.mode !== 'walk' &&
          stopKey(a.from.stopRef) === stopKey(from.stopRef) &&
          stopKey(a.to.stopRef) === stopKey(to.stopRef),
      );
    const leaving = () =>
      here.filter((a) => Date.parse(a.from.dep ?? '') === Date.parse(from.dep!));
    const number = /\d+$/.exec(x.s.line ?? '')?.[0];
    const same = foreign
      ? (leaving().find((a) => !!number && a.number === number) ??
        leaving().find((a) => !!a.line && a.line === x.s.line) ??
        (leaving().length === 1 ? leaving()[0] : undefined))
      : journey
        ? here.find((a) => a.journey === journey)
        : here.find(
            (a) =>
              !!a.from.dep &&
              Date.parse(a.from.dep) === Date.parse(from.dep!) &&
              (!x.s.line || !a.line || a.line === x.s.line || a.number === x.s.line),
          );
    if (same) fresh.set(`${x.ci}:${x.si}`, same);
    else if (foreign) abroad++;
    else if (!(Date.parse(from.dep) < (deps.now ?? 0))) missing.push(x);
  };
  for (let i = 0; i < asked.length; i += AT_ONCE)
    await Promise.all(asked.slice(i, i + AT_ONCE).map(one));

  const connections = trip.chain.connections.map((c, ci): Connection => {
    const sections = c.sections.map((s, si) => fresh.get(`${ci}:${si}`) ?? s);
    // Its ends move with the first and last ride; a walk before or after them stays as long.
    const [first, last] = [rides(c)[0]?.[0], rides(c).at(-1)?.[0]];
    const next = { sections } as Connection;
    const [nFirst, nLast] = [rides(next)[0]?.[0], rides(next).at(-1)?.[0]];
    const moved = (a?: string, b?: string) => (a && b ? Date.parse(b) - Date.parse(a) : 0);
    const dep = shift(c.dep, moved(first?.from.dep, nFirst?.from.dep));
    const arr = shift(c.arr, moved(last?.to.arr, nLast?.to.arr));
    // A delay the fresh answer knows: expected times beside the timetable's, as when planned.
    const depEst = nFirst?.from.depEst
      ? shift(dep, moved(nFirst.from.dep, nFirst.from.depEst))
      : undefined;
    const arrEst = nLast?.to.arrEst ? shift(arr, moved(nLast.to.arr, nLast.to.arrEst)) : undefined;
    const { depEst: _d, arrEst: _a, ...rest } = c;
    return {
      ...rest,
      sections,
      dep,
      arr,
      ...(depEst ? { depEst } : {}),
      ...(arrEst ? { arrEst } : {}),
    };
  });
  const warnings = [
    ...chainWarnings(trip, connections, deps),
    ...trip.chain.warnings.filter((w) => CHOICE.has(w.type)),
  ];
  // Gone is said for a train of today or later, by its own day (third audit: a trip of several
  // days begun yesterday never said a train missing from today's answer).
  // In the trip's order, not that of the answers.
  missing.sort((a, b) => a.ci - b.ci || a.si - b.si);
  for (const { s, ci, si } of missing)
    if (
      (s.from.dep ? zurichLocal(Date.parse(s.from.dep)).slice(0, 10) : trip.route.date) >=
      deps.today
    )
      warnings.push({
        type: 'train-gone',
        severity: 'error',
        legIndex: ci,
        sectionIndex: si,
        key: 'wTrainGone',
        params: { line: badge(s), at: s.from.name },
      });
  return {
    chain: {
      ...trip.chain,
      connections,
      warnings,
      dep: connections[0]!.dep,
      arr: connections.at(-1)!.arr,
    },
    rides: asked.length,
    found: fresh.size,
    gone: missing.length,
    failed,
    abroad,
  };
}
