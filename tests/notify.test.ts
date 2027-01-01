import { describe, expect, it } from 'vitest';
import { insertTemplate, newTour } from './helpers/edit';
import { noticesFor, notAgain, uniqueIds } from '../src/core/notify';
import { zurichDateTime } from '../src/core/ojp/request';
import { newTrip } from '../src/core/trip';
import { DATE, conn, index, ref, ride, templates } from './helpers/timetable';

const at = (hhmm: string) => Date.parse(zurichDateTime(`${DATE}T${hhmm}`));
const albula = templates.find((t) => t.id === 'albula')!;
const route = insertTemplate(newTour('r', DATE, { stopRef: ref('Chur'), name: 'Chur' }), albula);
const chain = [
  conn(
    ride(
      'RE 1',
      [
        ['Chur', '15:58'],
        ['Thusis', '16:25'],
        ['Filisur', '16:50'],
        ['Bergün/Bravuogn', '17:00'],
        ['Preda', '17:10'],
        ['St. Moritz', '17:58'],
      ],
      {
        journey: 'j1',
      },
    ),
  ),
];
const trip = newTrip(
  'trip-1',
  route,
  [],
  { connections: chain, warnings: [], score: 0, dep: chain[0]!.dep, arr: chain[0]!.arr },
  new Date(0),
);
const stop = (r: string) => index.byRef(r);

describe('noticesFor', () => {
  it('none for a trip turned quiet (⋯ → Notifications off)', () => {
    expect(noticesFor(trip, at('08:00'), templates, stop).length).toBeGreaterThan(0);
    expect(noticesFor({ ...trip, quiet: true }, at('08:00'), templates, stop)).toEqual([]);
  });

  it('10 min before departure, 5 before the exit, 10 before a highlight with the sunset near', () => {
    const list = noticesFor(trip, at('08:00'), templates, stop);
    const by = (k: string) => list.filter((n) => n.kind === k);
    expect(by('depart')).toHaveLength(1);
    expect(by('depart')[0]!.at).toBe(at('15:48'));
    expect(by('depart')[0]!.params).toMatchObject({
      line: 'RE 1',
      to: 'St. Moritz',
      time: '15:58',
    });
    expect(by('exit')[0]!.at).toBe(at('17:53'));
    const landwasser = by('highlight').find((n) => n.params.highlight === 'landwasser')!;
    expect(landwasser.at).toBe(at('16:40')); // Filisur 16:50, nearest call
    expect(landwasser.params.side).toBe('R');
    expect(landwasser.params.sunset).toMatch(/^1[67]:\d\d$/); // Nov sunset ≈ 17:00, within an hour
    expect(list.map((n) => n.at)).toEqual([...list.map((n) => n.at)].sort((a, b) => a - b));
  });

  it('a train going further than you: where it goes, and where you get off (0.69.0)', () => {
    const on = structuredClone(trip);
    on.chain.connections[0]!.sections[0]!.destination = 'Scuol-Tarasp';
    const params = (x: typeof trip) => noticesFor(x, at('08:00'), templates, stop)[0]!.params;
    expect(params(on)).toMatchObject({ to: 'Scuol-Tarasp', off: 'St. Moritz' });
    expect(params(trip)).toMatchObject({ to: 'St. Moritz', off: '' });
  });

  it("a highlight's side flips for the line ridden the other way", () => {
    const back = structuredClone(trip);
    const c = back.chain.connections[0]!;
    for (const x of c.sections) {
      [x.from, x.to] = [x.to, x.from];
      x.intermediate.reverse();
    }
    c.sections.reverse();
    const list = noticesFor(back, at('08:00'), templates, stop);
    const landwasser = list.find(
      (n) => n.kind === 'highlight' && n.params.highlight === 'landwasser',
    );
    expect(landwasser?.params.side).toBe('L');
  });

  it('skips what is past, keeps ids stable', () => {
    const later = noticesFor(trip, at('16:00'), templates, stop);
    expect(later.some((n) => n.kind === 'depart')).toBe(false);
    const early = noticesFor(trip, at('08:00'), templates, stop);
    const exitId = (l: typeof early) => l.find((n) => n.kind === 'exit')!.id;
    expect(exitId(later)).toBe(exitId(early));
    expect(new Set(early.map((n) => n.id)).size).toBe(early.length);
  });

  it('a change of trains: each train its own departure and exit, ids distinct and 31-bit', () => {
    const two = [
      conn(
        ride('IR 70', [
          ['Zürich HB', '08:04'],
          ['Luzern', '08:45'],
        ]),
        ride('PE LIX', [
          ['Luzern', '08:51'],
          ['Interlaken Ost', '10:41'],
        ]),
      ),
    ];
    const t = newTrip(
      'trip-two',
      newTour('r2', DATE, { stopRef: ref('Zürich HB'), name: 'Zürich HB' }),
      [],
      { connections: two, warnings: [], score: 0, dep: two[0]!.dep, arr: two[0]!.arr },
      new Date(0),
    );
    const list = noticesFor(t, at('07:00'), templates, stop);
    expect(list.filter((n) => n.kind === 'depart').map((n) => n.params.time)).toEqual([
      '08:04',
      '08:51',
    ]);
    expect(list.filter((n) => n.kind === 'exit').map((n) => n.at)).toEqual([
      at('08:40'),
      at('10:36'),
    ]);
    expect(new Set(list.map((n) => n.id)).size).toBe(list.length);
    // Android notification ids are 32-bit signed integers.
    for (const n of list) expect(n.id > 0 && n.id < 2 ** 31).toBe(true);
  });

  it('a ride too short for an exit notice has none: it would come before boarding', () => {
    const t = (arr: string) => {
      const c = [
        conn(
          ride('R 1', [
            ['Zürich HB', '08:04'],
            ['Zug', arr],
          ]),
        ),
      ];
      return newTrip(
        'trip-short',
        newTour('r3', DATE, { stopRef: ref('Zürich HB'), name: 'Zürich HB' }),
        [],
        { connections: c, warnings: [], score: 0, dep: c[0]!.dep, arr: c[0]!.arr },
        new Date(0),
      );
    };
    const kinds = (arr: string) =>
      noticesFor(t(arr), at('07:00'), templates, stop).map((n) => n.kind);
    expect(kinds('08:08')).toEqual(['depart']);
    expect(kinds('08:12')).toEqual(['depart', 'exit']);
  });

  it('the same train on both sides of a stop: no exit there, no departure from it', () => {
    const through = [
      conn(
        ride(
          'RE 1',
          [
            ['Chur', '15:58'],
            ['Filisur', '16:50'],
          ],
          { journey: 'j9' },
        ),
      ),
      conn(
        ride(
          'RE 1',
          [
            ['Filisur', '16:50'],
            ['St. Moritz', '17:58'],
          ],
          { journey: 'j9' },
        ),
      ),
    ];
    const t = newTrip(
      'trip-through',
      route,
      [],
      { connections: through, warnings: [], score: 0, dep: through[0]!.dep, arr: through[1]!.arr },
      new Date(0),
    );
    const list = noticesFor(t, at('08:00'), templates, stop);
    expect(list.filter((n) => n.kind === 'depart').map((n) => n.params.time)).toEqual(['15:58']);
    expect(list.filter((n) => n.kind === 'exit').map((n) => n.params.time)).toEqual(['17:58']);
  });
});

describe('with what the trains report (0.68.0)', () => {
  const late = (dep: string, arr: string, cancelled = false) =>
    new Map([
      [
        'j1',
        {
          cancelled,
          calls: [
            { key: ref('Chur'), name: 'Chur', depEst: iso(dep), passed: false, cancelled: false },
            {
              key: ref('St. Moritz'),
              name: 'St. Moritz',
              arrEst: iso(arr),
              passed: false,
              cancelled: false,
            },
          ],
        },
      ],
    ]);
  const iso = (hm: string) => zurichDateTime(`${DATE}T${hm}`);
  const list = (s: ReturnType<typeof late>, now = '08:00') =>
    noticesFor(trip, at(now), templates, stop, s);

  it('a late train: its notices as late; a cancelled one: none to leave or get off', () => {
    const l = list(late('16:10', '18:10'));
    const dep = l.find((n) => n.kind === 'depart')!;
    // The timetable's time and how late, as on the screen (0.69.0).
    expect([dep.at, dep.params.time]).toEqual([at('16:00'), '15:58 +12']);
    expect(l.find((n) => n.kind === 'exit')!.at).toBe(at('18:05'));
    const gone = list(late('15:58', '17:58', true));
    expect(gone.filter((n) => n.kind !== 'highlight')).toEqual([]);
  });

  it('a train no longer in the timetable: none to leave or get off (0.71.0)', () => {
    const w = { type: 'train-gone', severity: 'error', legIndex: 0, sectionIndex: 0 };
    const off = {
      ...trip,
      chain: { ...trip.chain, warnings: [w] as unknown as typeof trip.chain.warnings },
    };
    const was = noticesFor(trip, at('08:00'), templates, stop).filter((n) => n.kind === 'depart');
    const now = noticesFor(off, at('08:00'), templates, stop).filter((n) => n.kind === 'depart');
    expect(was.length - now.length).toBe(1);
  });

  it('one given is not given again for a minute or two, but for a real delay', () => {
    const last = new Map<string, number>();
    const given = (s: ReturnType<typeof late>, now: string) =>
      notAgain(list(s, now), last, at(now)).filter((n) => n.kind === 'depart').length;
    expect(given(late('15:58', '17:58'), '15:40')).toBe(1); // told at 15:48
    expect(given(late('15:59', '17:59'), '15:48')).toBe(0);
    expect(given(late('16:06', '18:06'), '15:50')).toBe(1); // 8 min late: told again at 15:56
  });
});

describe('notification ids', () => {
  it('two trips hashing alike keep both their notices (review, 0.65.1)', () => {
    const n = (id: number) => ({ id });
    expect(uniqueIds([n(5), n(5), n(6), n(5)]).map((x) => x.id)).toEqual([5, 6, 7, 8]);
  });
});
