// Pull-to-reload asks the trains again; what the planner said about the plan stays said
// (review of 11 Nov 2026: a tight change between legs, a line not ridden and the choice's own
// notes were dropped for good).
import { describe, expect, it } from 'vitest';
import type { TripQuery } from '../src/core/ojp/request';
import { movedTrains, recheckDue, refreshChain } from '../src/core/refresh';
import { localStop } from '../src/core/eu/leg';
import { hasLive } from '../src/core/ojp/request';
import { newTrip, type PlannedTrip } from '../src/core/trip';
import { saidOf } from '../src/ui/PullReload';
import type { Warning } from '../src/core/warnings';
import { addWaypoint, newTour } from './helpers/edit';
import { DATE, conn, deps, index, ref, ride } from './helpers/timetable';

describe('a trip reloaded', () => {
  it('says which trains moved (0.69.0)', () => {
    const at = (dep: string, arr: string) => [
      conn(
        ride('IC 8', [
          ['Zürich HB', dep],
          ['Bern', arr],
        ]),
      ),
    ];
    expect(movedTrains(at('08:02', '08:58'), at('08:02', '08:58'))).toEqual([]);
    expect(movedTrains(at('08:02', '08:58'), at('08:05', '09:01'))).toMatchObject([
      { at: 'Zürich HB' },
    ]);
    expect(movedTrains(at('08:02', '08:58'), at('08:02', '09:01'))).toMatchObject([{ at: 'Bern' }]);
  });

  it('keeps the tight change between legs and the planner’s notes on the choice', async () => {
    let route = newTour('t', DATE, { stopRef: ref('Zürich HB'), name: 'Zürich HB' });
    route = addWaypoint(route, { stopRef: ref('Luzern'), name: 'Luzern' });
    route = addWaypoint(route, { stopRef: ref('Interlaken Ost'), name: 'Interlaken Ost' });
    const a = conn(
      ride('IR 70', [
        ['Zürich HB', '08:04'],
        ['Luzern', '08:45'],
      ]),
    );
    const b = conn(
      ride('PE LIX', [
        ['Luzern', '08:47'],
        ['Interlaken Ost', '10:41'],
      ]),
    );
    const sparse: Warning = {
      type: 'sparse',
      severity: 'info',
      legIndex: 1,
      key: 'wSparse',
      params: {},
    };
    const trip = newTrip(
      't',
      { ...route, name: 'x' },
      [],
      { connections: [a, b], warnings: [sparse], score: 0, dep: a.dep, arr: b.arr },
      new Date(0),
    );
    const r = await refreshChain(trip, {
      ...deps([]).deps,
      today: DATE,
      ask: async (q: TripQuery) => (q.origin.name === 'Zürich HB' ? [a] : [b]),
    } as never);
    const types = r.chain.warnings.map((w) => `${w.type}@${w.legIndex}`);
    expect(types).toContain('tight-transfer@0');
    expect(types).toContain('sparse@1');
  });
});

describe('asked again by itself (0.71.0)', () => {
  const c = conn(
    ride('IC 8', [
      ['Zürich HB', '08:02'],
      ['Bern', '08:58'],
    ]),
  );
  const planned = (at: number) =>
    newTrip(
      't',
      { ...newTour('t', DATE), name: '' },
      [],
      { connections: [c], warnings: [], score: 0, dep: c.dep, arr: c.arr },
      new Date(at),
    );
  const H = 3_600_000;
  const dep = Date.parse(c.dep);
  it('when it leaves within three days and its timetable is over 12 h old', () => {
    expect(recheckDue(planned(dep - 90 * H), dep - 24 * H)).toBe(true);
    expect(recheckDue(planned(dep - 90 * H), dep - 80 * H)).toBe(false);
    expect(recheckDue(planned(dep - 30 * H), dep - 24 * H)).toBe(false);
    expect(recheckDue(planned(dep - 90 * H), dep + H)).toBe(false);
  });
});

// Reported 2 Jan 2027: a trip from Sweden, its last train (the French feed's TGV Lyria 9219, Basel
// SBB a station abroad) 2 h late: "get off at 20:26, in 4 min", and a reload blamed the connection.
describe('a Swiss train planned by a foreign timetable (0.72.2)', () => {
  const BASEL = 'eu:47.54740,7.58956:fr-horaires-sncf_FR::LMU:a25be970';
  const calls: [string, string][] = [
    ['Basel SBB', '19:33'],
    ['Zürich HB', '20:26'],
  ];
  const plain = ride('TGV Lyria', calls);
  const lyria = {
    ...plain,
    category: undefined,
    number: undefined,
    line: 'TGV Lyria 9219',
    journey: 'eu:20270102_fr-horaires-sncf_SN9219',
    from: { ...plain.from, stopRef: BASEL },
  };
  const tgv = { ...ride('TGV 9219', calls), journey: '2026-11-07:ch:1:sjyid:100001:9219-001' };
  const other = { ...ride('IR 37', calls), journey: '2026-11-07:ch:1:sjyid:100001:1-001' };
  const c = conn(lyria);
  const trip = newTrip(
    't',
    { ...newTour('t', DATE), name: 'x' },
    [],
    { connections: [c], warnings: [], score: 0, dep: c.dep, arr: c.arr },
    new Date(0),
  ) as PlannedTrip;
  const reload = (answer: ReturnType<typeof conn>[], more = {}, of = trip) =>
    refreshChain(of, {
      ...deps([]).deps,
      today: DATE,
      local: localStop(index),
      ask: async () => answer,
      ...more,
    });

  it('its station is the app’s own, by name where it lies', () => {
    const at = { lat: 47.5474, lon: 7.58956 };
    expect(localStop(index)({ name: 'Basel SBB', ...at })?.stopRef).toBe(ref('Basel SBB'));
    expect(localStop(index)({ name: 'Gare de Lyon', ...at })).toBeUndefined();
  });

  it('is asked at OJP by its minute and number, and has live data from then on', async () => {
    expect(hasLive(lyria.journey)).toBe(false);
    const r = await reload([conn(other), conn(tgv)]);
    expect(r).toMatchObject({ rides: 1, found: 1, gone: 0, failed: 0, abroad: 0 });
    const s = r.chain.connections[0]!.sections[0]!;
    expect(s.from.stopRef).toBe(ref('Basel SBB'));
    expect(hasLive(s.journey)).toBe(true);
    const found = { ...trip, chain: r.chain };
    const before = Date.parse(c.dep) - 3_600_000;
    const swiss = { ...lyria, from: plain.from };
    const unasked = { ...trip, chain: { ...trip.chain, connections: [conn(swiss)] } };
    // Asked by itself, however fresh its timetable, until OJP's train is found.
    const now = new Date(before).toISOString();
    expect(recheckDue({ ...unasked, savedAt: now }, before)).toBe(true);
    expect(recheckDue({ ...found, savedAt: now }, before)).toBe(false);
  });

  it('two trains at the same minute: the one of its line', async () => {
    const ic3 = { ...lyria, line: 'IC3', category: 'IC', number: '3' };
    const of = { ...trip, chain: { ...trip.chain, connections: [conn(ic3)] } };
    const own = { ...tgv, line: 'IC3', number: '789' };
    const r = await reload([conn({ ...other, line: 'IR36' }), conn(own)], {}, of);
    expect(r.found).toBe(1);
    expect(r.chain.connections[0]!.sections[0]!.number).toBe('789');
  });

  it('not found, or abroad: left as planned, never gone, nor the connection blamed', async () => {
    for (const r of [await reload([]), await reload([], { local: undefined })]) {
      expect(r).toMatchObject({ found: 0, gone: 0, failed: 0, abroad: 1 });
      expect(r.chain.warnings.some((w) => w.type === 'train-gone')).toBe(false);
      expect(saidOf(r, false)).toBe('reloadAbroad');
    }
    const down = await reload([], { ask: () => Promise.reject(new Error('offline')) });
    expect(saidOf(down, false)).toBe('reloadFailed');
  });

  it('a train that has left is not gone when the answer leaves it out', async () => {
    const own = { ...trip, chain: { ...trip.chain, connections: [conn(tgv)] } };
    expect((await reload([], { now: Date.parse(c.dep) + 60_000 }, own)).gone).toBe(0);
    expect((await reload([], { now: Date.parse(c.dep) - 60_000 }, own)).gone).toBe(1);
  });
});
