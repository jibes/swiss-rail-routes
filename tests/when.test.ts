import { describe, expect, it } from 'vitest';
import type { Tour } from '../src/core/model';
import { movedBy, timeOfChoice } from '../src/core/when';
import { acceptDate, acceptTime, earliestDay, PAST_DAYS, timeOnDate } from '../src/core/when';

const today = '2026-11-02';

describe('acceptTime', () => {
  it('any time, also one gone today (a trip already under way, 0.49.0)', () => {
    expect(acceptTime('07:00')).toBe('07:00');
    expect(acceptTime('14:30')).toBe('14:30');
  });
  it('a field being typed is no time', () => {
    expect(acceptTime('')).toBeNull();
  });
});

describe('acceptDate', () => {
  it('today, later, and back as far as the timetable answers', () => {
    expect(acceptDate(today, today)).toBe(today);
    expect(acceptDate('2027-01-01', today)).toBe('2027-01-01');
    expect(earliestDay(today)).toBe('2026-10-19');
    expect(PAST_DAYS).toBe(14);
    expect(acceptDate('2026-10-19', today)).toBe('2026-10-19');
  });
  it('refuses a day further back, however it was entered', () => {
    expect(acceptDate('2026-10-18', today)).toBeNull();
    expect(acceptDate('0002-11-12', today)).toBeNull();
  });
  it('a field being typed is no day', () => {
    expect(acceptDate('', today)).toBeNull();
  });
});

describe('timeOnDate', () => {
  it('moved to today, a time gone becomes the next few minutes', () => {
    expect(timeOnDate(today, today, '09:05', '07:00')).toBe('09:05');
  });
  it('a time still to come stays, and another day keeps its time', () => {
    expect(timeOnDate(today, today, '09:05', '14:30')).toBe('14:30');
    expect(timeOnDate('2026-11-07', today, '09:05', '07:00')).toBe('07:00');
    expect(timeOnDate('2026-10-30', today, '09:05', '07:00')).toBe('07:00');
  });
});

describe('movedBy', () => {
  const route = (anchor: Tour['anchor']) =>
    ({
      date: '2026-12-31',
      anchor,
      waypoints: [{ stayUntil: '2026-12-31T23:30' }, {}],
    }) as unknown as Tour;
  it('an hour later late in the evening is the next day (0.69.0: it stopped at 23:59)', () => {
    expect(movedBy(route({ departAt: '23:10' }), 60)).toMatchObject({
      date: '2027-01-01',
      anchor: { departAt: '00:10' },
      waypoints: [{ stayUntil: '2027-01-01T23:30' }, {}],
    });
    expect(movedBy(route({ departAt: '08:10' }), 60)).toMatchObject({
      date: '2026-12-31',
      anchor: { departAt: '09:10' },
    });
  });
  it('never back into the day before; a time to arrive by stays one', () => {
    expect(movedBy(route({ departAt: '00:30' }), -60)).toMatchObject({
      date: '2026-12-31',
      anchor: { departAt: '00:00' },
    });
    expect(movedBy(route({ arriveBy: '18:00' }), 60).anchor).toEqual({ arriveBy: '19:00' });
  });
});

describe('a connection chosen', () => {
  const r = (anchor: Tour['anchor']) => ({ date: '2026-11-07', anchor }) as Tour;
  const c = { dep: '2026-11-07T08:02:00Z', arr: '2026-11-07T10:00:00Z' }; // 09:02–11:00
  it('its time is the one it leaves at; to arrive by stays so while in time (0.71.0)', () => {
    expect(timeOfChoice(r({ departAt: '08:00' }), c)).toEqual({ departAt: '09:02' });
    expect(timeOfChoice(r({ arriveBy: '11:30' }), c)).toEqual({ arriveBy: '11:30' });
    expect(timeOfChoice(r({ arriveBy: '10:30' }), c)).toEqual({ departAt: '09:02' });
  });
});
