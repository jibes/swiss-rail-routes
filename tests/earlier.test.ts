// The connections before the first shown (0.70.0, `planEarlier`), seen live on 1 Jan 2027: from
// Ausserferrera before the 18:42 "none" though one leaves at 16:22; Zürich–Bern before the 10:02
// jumped to the 09:02.
import { describe, expect, it } from 'vitest';
import { newTour } from './helpers/edit';
import { planEarlier } from '../src/core/planner/options';
import { plan, zurichLocal } from '../src/core/planner/plan';
import { zurichDateTime } from '../src/core/ojp/request';
import type { Waypoint } from '../src/core/model';
import { conn, DATE, deps, ref, ride } from './helpers/timetable';

const at = (hm: string) => Date.parse(zurichDateTime(`${DATE}T${hm}`));
const plus = (hm: string, min: number) => zurichLocal(at(hm) + min * 60_000).slice(11);
const day = (...times: string[]) =>
  times.map((t) =>
    conn(
      ride('IR 70', [
        ['Zürich HB', t],
        ['Luzern', plus(t, 41)],
      ]),
    ),
  );
const w = (name: string, kind: Waypoint['kind']): Waypoint => ({
  stopRef: ref(name),
  name,
  kind,
  dwellMin: 0,
});
const tour = { ...newTour('t', DATE), waypoints: [w('Zürich HB', 'start'), w('Luzern', 'end')] };
const earlier = async (times: string[], edge: string, least = -Infinity) => {
  const d = deps(day(...times));
  const r = await planEarlier(tour, at(edge), least, (t) => plan(t, d.deps));
  return {
    times: (r.options ?? []).map((c) => zurichLocal(Date.parse(c.dep)).slice(11)),
    calls: d.tt.calls.length,
  };
};

describe('earlier connections', () => {
  it('a sparse line: the one before, however long before', async () => {
    expect((await earlier(['14:22', '16:22', '18:42'], '18:42')).times).toEqual(['14:22', '16:22']);
    expect((await earlier(['06:10', '18:42'], '18:42')).times).toEqual(['06:10']);
  });

  it('a busy line: no gap up to the first', async () => {
    const times = Array.from({ length: 30 }, (_, i) => plus('05:02', i * 10));
    const r = await earlier(times, '09:52');
    expect(r.times.at(-1)).toBe('09:42');
    expect(r.times[0]).toBe('07:52');
    expect(r.times).toHaveLength(12);
  });

  it('just after midnight: that day only', async () => {
    expect((await earlier(['00:10', '01:20'], '01:20')).times).toEqual(['00:10']);
  });

  it('none: said after asking from the start of the day; never before `least`', async () => {
    const none = await earlier(['18:42'], '18:42');
    expect(none.times).toEqual([]);
    expect(none.calls).toBe(3);
    expect((await earlier(['14:22', '16:22', '18:42'], '18:42', at('15:00'))).times).toEqual([
      '16:22',
    ]);
  });
});
