import { describe, expect, it } from 'vitest';
import type { LineRow } from '../src/core/rows';
import {
  MAX_POINTS,
  parseWeather,
  placeWith,
  rowWeather,
  skyKind,
  tempText,
  weatherDays,
  weatherPoints,
} from '../src/core/weather';
import { conn, index, ride } from './helpers/timetable';

// Open-Meteo's answer for two places (its documented form: one object each, in the order asked).
const hours = (day: string) =>
  Array.from({ length: 24 }, (_, h) => `${day}T${String(h).padStart(2, '0')}:00`);
const cell = (cloud: number[], rain: number[], temp?: number[]) => ({
  latitude: 0,
  longitude: 0,
  hourly: {
    time: hours('2026-11-07'),
    cloud_cover: cloud,
    precipitation_probability: rain,
    is_day: hours('2026-11-07').map((_, h) => (h >= 6 && h < 16 ? 1 : 0)),
    ...(temp ? { temperature_2m: temp } : {}),
  },
});
const flat = (v: number) => Array.from({ length: 24 }, () => v);
const STM = { lat: 46.4983, lon: 9.8459 };
const TIR = { lat: 46.2163, lon: 10.1676 };

describe('weather along a trip', () => {
  // St. Moritz sunny and dry; Tirano rain at 13–15 UTC (14:00–16:00 Swiss time).
  const tiranoRain = flat(0).map((_, h) => (h >= 13 && h <= 14 ? 70 : 10));
  const f = parseWeather(
    [cell(flat(10), flat(0), flat(-2.4)), cell(flat(80), tiranoRain, flat(9))],
    [STM, TIR],
  );

  it('reads an hour for a place, by its forecast cell', () => {
    expect(f.at(STM, Date.parse('2026-11-07T11:30:00Z'))).toEqual({
      cloud: 0.1,
      rain: 0,
      day: true,
      temp: -2.4,
    });
    // A stop 1 km away is the same cell.
    expect(f.at({ lat: 46.505, lon: 9.84 }, Date.parse('2026-11-07T11:30:00Z'))?.cloud).toBe(0.1);
    expect(f.at(TIR, Date.parse('2026-11-07T20:00:00Z'))?.day).toBe(false);
    expect(f.at({ lat: 47.4, lon: 8.5 }, Date.parse('2026-11-07T11:30:00Z'))).toBeUndefined();
  });

  const place = (ref: string) => {
    const s = index.byRef(ref);
    return s && { lat: s.lat, lon: s.lon };
  };
  const bernina = ride('R 1631', [
    ['St. Moritz', '12:15'],
    ['Poschiavo', '13:58'],
    ['Tirano', '14:32'],
  ]);
  const rows: LineRow[] = [
    {
      type: 'station',
      name: 'St. Moritz',
      key: bernina.from.stopRef,
      role: 'start',
      dep: bernina.from.dep,
    },
    { type: 'ride', section: bernina, leg: 0, sectionIndex: 0 },
    {
      type: 'station',
      name: 'Tirano',
      key: bernina.to.stopRef,
      role: 'stop',
      stay: 120,
      arr: bernina.to.arr,
      dep: '2026-11-07T15:32:00Z',
    },
  ];
  void conn;

  it('a stay: its highest chance of rain while you are there; a ride: at every stop it calls at', () => {
    const w = rowWeather(rows, f, place);
    expect(w[0]).toMatchObject({ rain: 0, day: true });
    expect(w[0]!.cloud).toBeCloseTo(0.1);
    // 14:32–16:32 Swiss time in Tirano: the 70 % hours.
    expect(w[2]!.rain).toBe(0.7);
    // Poschiavo has no forecast asked here: the ride's stops between say none for it.
    expect(w[1]!.mids).toEqual([undefined]);
  });

  it('asks each place once, rounded, and the trip’s day', () => {
    const pts = weatherPoints(rows, place);
    expect(pts.length).toBe(3);
    expect(weatherDays(rows)).toEqual({ from: '2026-11-07', to: '2026-11-07' });
  });
});

describe('a recorded Open-Meteo answer (through the Worker, 6 Nov 2026)', () => {
  it('reads it as the made-up one: St. Moritz at 1818 m and Tirano, hour by hour', async () => {
    const { readFileSync } = await import('node:fs');
    const { gunzipSync } = await import('node:zlib');
    const answer = JSON.parse(
      gunzipSync(
        readFileSync('tests/fixtures/weather/stmoritz-tirano-2026-11-07.json.gz'),
      ).toString(),
    ) as unknown;
    const f = parseWeather(answer, [STM, TIR]);
    const at10 = Date.parse('2026-11-07T10:30:00Z');
    expect(f.at(STM, at10)).toEqual({ cloud: 0.46, rain: 0.18, day: true });
    expect(f.at(TIR, at10)).toEqual({ cloud: 0.86, rain: 0.15, day: true });
    expect(f.source).toBe('open-meteo');
    expect(parseWeather([{ source: 'met.no', hourly: { time: [] } }], [STM]).source).toBe('met.no');
  });
});

describe('the sky in words (0.38.0)', () => {
  it('four kinds of sky; temperatures with a true minus sign', () => {
    expect(skyKind({ cloud: 0.1, rain: 0, day: true })).toBe('sun');
    expect(skyKind({ cloud: 0.5, rain: 0, day: true })).toBe('part');
    expect(skyKind({ cloud: 0.9, rain: 0.8, day: true })).toBe('cloud');
    expect(skyKind({ cloud: 0, rain: 0, day: false })).toBe('night');
    expect(tempText(-2.4)).toBe('\u22122°');
    expect(tempText(-0.4)).toBe('0°');
    expect(tempText(12.6)).toBe('13°');
  });
});

describe('stops the stop index does not list (0.42.0)', () => {
  it('are placed where the answer put them, so they get weather too', () => {
    const fayet = ride('L3', [
      ['St. Moritz', '15:49'],
      ['Tirano', '17:05'],
    ]);
    fayet.from = {
      ...fayet.from,
      stopRef: '8774580',
      name: 'St-Gervais-Le Fayet',
      pos: [6.71, 45.91],
    };
    const rows: LineRow[] = [{ type: 'ride', section: fayet, leg: 0, sectionIndex: 0 }];
    const none = () => undefined;
    // Without: nothing to ask for it (what happened, reported on a trip to Annemasse).
    expect(weatherPoints(rows, none)).toEqual([]);
    expect(weatherPoints(rows, placeWith(none, rows))).toEqual([{ lat: 45.9, lon: 6.7 }]);
    expect(placeWith(none, rows)('8774580')).toEqual({ lat: 45.91, lon: 6.71 });
  });
});

describe('a day with more places than one question takes (0.69.0)', () => {
  const at = (i: number) => ({ lat: 40 + i * 0.2, lon: 8 });
  const ref = (i: number) => `ch:1:sloid:${i}`;
  const place = (r: string) => at(Number(r.split(':')[3]));
  const call = (i: number) => ({
    stopRef: ref(i),
    name: `${i}`,
    dep: '2026-11-07T11:00:00Z',
    arr: '2026-11-07T11:00:00Z',
  });
  const rows = [
    { type: 'station', name: '0', key: ref(0), role: 'start', dep: '2026-11-07T11:00:00Z' },
    {
      type: 'ride',
      leg: 0,
      sectionIndex: 0,
      section: {
        mode: 'rail',
        from: call(0),
        to: call(99),
        intermediate: Array.from({ length: 98 }, (_, i) => call(i + 1)),
      },
    },
    { type: 'station', name: '99', key: ref(99), role: 'end', arr: '2026-11-07T11:00:00Z' },
  ] as unknown as LineRow[];

  it('asks the stations and some of the stops all along, and every stop has a sky near it', () => {
    const pts = weatherPoints(rows, place);
    expect(pts).toHaveLength(MAX_POINTS);
    expect(pts[0]).toEqual({ lat: 40, lon: 8 });
    expect(pts.at(-1)).toEqual({ lat: 59.8, lon: 8 });
    // 0.2° apart: at most three stops (70 km) between two asked about.
    for (let i = 1; i < pts.length; i++) expect(pts[i]!.lat - pts[i - 1]!.lat).toBeLessThan(0.65);
    const f = parseWeather(
      pts.map(() => cell(flat(50), flat(0))),
      pts,
    );
    const mids = rowWeather(rows, f, place)[1]!.mids!;
    expect(mids.filter((x) => !x)).toEqual([]);
  });
});
