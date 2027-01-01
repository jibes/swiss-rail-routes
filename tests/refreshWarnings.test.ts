// Pull-to-reload asks the trains again; what the planner said about the plan stays said
// (review of 11 Nov 2026: a tight change between legs, a line not ridden and the choice's own
// notes were dropped for good).
import { describe, expect, it } from 'vitest';
import type { TripQuery } from '../src/core/ojp/request';
import { movedTrains, recheckDue, refreshChain } from '../src/core/refresh';
import { newTrip } from '../src/core/trip';
import type { Warning } from '../src/core/warnings';
import { addWaypoint, newTour } from './helpers/edit';
import { DATE, conn, deps, ref, ride } from './helpers/timetable';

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
