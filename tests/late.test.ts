// A train known to run very late (reported 2 Jan 2027, the real trains of that evening): the TGV
// from Basel, 19:33, left at 21:01; the planner still recommended it, left the 19:36 out, and
// under way nothing said there was a train sooner.
import { describe, expect, it } from 'vitest';
import type { Connection, Waypoint } from '../src/core/model';
import { zurichDateTime } from '../src/core/ojp/request';
import { journeysToWatch, liveState } from '../src/core/live';
import { arrivesAt, leavesAt } from '../src/core/planner/options';
import { plan, zurichLocal } from '../src/core/planner/plan';
import { lateNext, quickerThan } from '../src/core/quicker';
import { remainingRoute, replanPoint, restChain, restLegs, withRest } from '../src/core/replan';
import { isPlanned, mended, newTrip, type PlannedTrip } from '../src/core/trip';
import { newTour } from './helpers/edit';
import { conn, DATE, deps, ref, ride } from './helpers/timetable';

const at = (hm: string) => Date.parse(zurichDateTime(`${DATE}T${hm}`));
const iso = (hm: string) => new Date(at(hm)).toISOString();
const hm = (t: number | string) => zurichLocal(Number(t) || Date.parse(String(t))).slice(11);
const w = (name: string, kind: Waypoint['kind'], dwellMin = 0): Waypoint => ({
  stopRef: ref(name),
  name,
  kind,
  dwellMin,
});

const late = (c: Connection, dep: string, arr: string): Connection => {
  const s = c.sections[0]!;
  return {
    ...c,
    depEst: iso(dep),
    arrEst: iso(arr),
    sections: [{ ...s, from: { ...s.from, depEst: iso(dep) }, to: { ...s.to, arrEst: iso(arr) } }],
  };
};
const train = (line: string, dep: string, arr: string, from = 'Basel SBB', to = 'Zürich HB') =>
  conn(
    ride(
      line,
      [
        [from, dep],
        [to, arr],
      ],
      { journey: `${line} ${dep}` },
    ),
  );

const TGV = train('TGV 9', '19:33', '20:26');
const evening = [
  late(TGV, '21:01', '21:48'),
  train('IR 36', '19:36', '20:49'),
  train('IR 37', '19:43', '20:52'),
  train('IC 3', '20:07', '21:00'),
  train('IR 36', '20:07', '21:24'),
  train('IC 3', '20:33', '21:26'),
  train('RE 36', '20:36', '21:49'),
  train('IR 37', '20:43', '21:52'),
  train('IC 3', '21:07', '22:00'),
];
const ICE = train('ICE 7', '18:30', '19:20', 'Olten', 'Basel SBB');

describe('planning with a train known to be late', () => {
  it('goes by the times expected: another recommended, every departure worth taking offered', async () => {
    const tour = {
      ...newTour('t', DATE),
      waypoints: [w('Basel SBB', 'start'), w('Zürich HB', 'end')],
      anchor: { departAt: '19:20' },
    };
    const r = await plan(tour, deps(evening).deps);
    expect(hm(r.recommended!.dep)).toBe('19:36');
    const deps_ = r.options!.map((c) => hm(c.dep));
    expect(deps_).toEqual(expect.arrayContaining(['19:33', '19:36', '19:43', '20:07', '20:33']));
    // Overtaken by the late TGV: leaving later, it is there sooner.
    expect(deps_).not.toContain('20:36');
    const tgv = r.options!.find((c) => hm(c.dep) === '19:33')!;
    expect([hm(leavesAt(tgv)), hm(arrivesAt(tgv))]).toEqual(['21:01', '21:48']);
  });

  it('arrive by: a train that will be there too late is none in time', async () => {
    const tour = {
      ...newTour('t', DATE),
      waypoints: [w('Basel SBB', 'start'), w('Zürich HB', 'end')],
      anchor: { arriveBy: '20:55' },
    };
    const r = await plan(tour, deps(evening).deps);
    expect(hm(r.recommended!.dep)).toBe('19:43');
  });
});

describe('under way, the next train very late', () => {
  const tour = {
    ...newTour('t', DATE),
    waypoints: [w('Olten', 'start'), w('Basel SBB', 'stop', 12), w('Zürich HB', 'end')],
    anchor: { departAt: '18:30' },
  };
  const tripWith = async (tgv: Connection): Promise<PlannedTrip> => {
    const r = await plan(tour, deps([ICE, tgv]).deps);
    const t = newTrip('t', tour, r.legs, r.recommended, new Date(at('12:00')));
    if (!isPlanned(t)) throw new Error('not planned');
    return t;
  };
  const look = async (trip: PlannedTrip, now: number, list = evening) => {
    const state = liveState(trip.chain.connections, now);
    const next = lateNext(state);
    const point = replanPoint(trip, state, now)!;
    const found = await plan(remainingRoute(trip, point), deps(list).deps);
    return { state, next, point, found, trip, now };
  };
  const offer = (x: Awaited<ReturnType<typeof look>>) =>
    x.next && quickerThan(x.trip, x.state, x.next, x.found, x.point.at, x.now);

  it('offers the one that gets you there sooner, and taking it makes it the trip', async () => {
    const x = await look(await tripWith(evening[0]!), at('19:10'));
    const q = offer(x)!;
    expect([q.ride.category, hm(q.ride.from.dep!), q.to, q.min]).toEqual([
      'IR',
      '19:36',
      'Zürich HB',
      59,
    ]);
    const taken = withRest(
      x.trip,
      { point: x.point, opened: { state: x.state, now: x.now } },
      x.found.legs!,
      q.chain,
      new Date(x.now),
    );
    expect(taken.chain!.connections.map((c) => hm(c.dep))).toEqual(['18:30', '19:36']);
  });

  it('the late train costing you the one after it: the best way on, no gain claimed', async () => {
    const trip = await tripWith(evening[0]!);
    const c = trip.chain.connections[1]!;
    const on = train('S 12', '20:35', '21:00', 'Zürich HB', 'Winterthur').sections[0]!;
    const via = { ...c, sections: [...c.sections, on], arr: on.to.arr!, arrEst: undefined };
    const broken = {
      ...trip,
      chain: { ...trip.chain, connections: [trip.chain.connections[0]!, via] },
    };
    const now = at('19:10');
    const state = liveState(broken.chain.connections, now);
    // The TGV's own report: only then is the change known to be missed.
    state.risks = [{ ride: 2, marginMin: -73, reason: 'missed' }];
    const x = await look(trip, now);
    const q = offer({ ...x, trip: broken, state, next: lateNext(state) })!;
    expect([q.ride.category, q.min, hm(q.arr)]).toEqual(['IR', undefined, '20:49']);
  });

  it('waiting: not one leaving before you can change platform', async () => {
    const x = await look(await tripWith(evening[0]!), at('19:34'));
    expect(hm(offer(x)!.ride.from.dep!)).toBe('19:43');
  });

  it('nothing when on time, when nothing is sooner, or when a station of yours is left out', async () => {
    expect((await look(await tripWith(TGV), at('19:10'))).next).toBeUndefined();
    const trip = await tripWith(evening[0]!);
    expect(offer(await look(trip, at('19:10'), [evening[0]!, evening[8]!]))).toBeUndefined();
    const x = await look(trip, at('19:10'));
    const found = { ...x.found, relaxed: [{ legIndex: 0, rule: 'mustPass' as const }] };
    expect(offer({ ...x, found })).toBeUndefined();
  });

  it('another train taken, then the late one again: every connection keeps its leg (0.72.1)', async () => {
    const trip = await tripWith(evening[0]!);
    const now = at('20:02');
    const state = liveState(trip.chain.connections, now);
    expect(state.phase).toBe('waiting');
    const point = replanPoint(trip, state, now)!;
    // The strip's own entry for the train planned, as `useRest` makes it.
    const mine = restChain(trip, state, point, now)!;
    const legs = restLegs(trip, point, mine);
    expect(legs.map((l) => [l.index, l.from.name, l.to.name])).toEqual([
      [0, 'Basel SBB', 'Zürich HB'],
    ]);
    const found = await plan(remainingRoute(trip, point), deps(evening).deps);
    const ic = found.options!.find((c) => hm(c.dep) === '20:07')!;
    const opened = { state, now };
    const other = withRest(trip, { point, opened }, found.legs!, ic, new Date(now));
    if (!isPlanned(other)) throw new Error('not planned');
    const then = liveState(other.chain.connections, now);
    const change = { point: replanPoint(other, then, now)!, opened: { state: then, now } };
    const back = withRest(other, change, legs, mine, new Date(now));
    expect(back.chain!.connections.map((c) => hm(c.dep))).toEqual(['18:30', '19:33']);
    expect(back.legs).toHaveLength(2);
    expect(back.route.waypoints.map((x) => x.name)).toEqual(['Olten', 'Basel SBB', 'Zürich HB']);
    // Without its legs it is not taken.
    expect(withRest(other, change, [], mine, new Date(now))).toBe(other);

    // One saved so before: nothing crashes on it, and it comes back as it was.
    const broken = {
      ...back,
      legs: back.legs!.slice(0, 1),
      route: { ...back.route, waypoints: back.route.waypoints.slice(0, 2) },
    } as PlannedTrip;
    const live = liveState(broken.chain.connections, now);
    expect(replanPoint(broken, live, now)).toBeNull();
    const [whole] = mended([broken]);
    expect(whole!.chain!.connections.map((c) => hm(c.dep))).toEqual(['18:30', '20:07']);
    expect(whole!.route.waypoints.at(-1)!.name).toBe('Zürich HB');
    const fine = [trip];
    expect(mended(fine)).toBe(fine);
  });

  it('the late train is asked about from its timetable time on, not only near the new one', async () => {
    const trip = await tripWith(evening[0]!);
    const now = at('19:25');
    expect(journeysToWatch(liveState(trip.chain.connections, now), now)).toEqual(['TGV 9 19:33']);
  });
});
