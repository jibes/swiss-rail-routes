import { useEffect, useRef, useState } from 'react';
import { optionsKey, UNDER_WAY_MS } from '../core/answers';
import type { Leg } from '../core/model';
import { arrivesAt, leavesAt, planEarlier } from '../core/planner/options';
import type { PlanResult, PlannedChain } from '../core/planner/plan';
import { dayOf, otherDay, type Trip } from '../core/trip';
import { daysBetween } from '../core/stay';
import { log } from '../io/log';
import { planRoute } from '../io/planTrip';
import { loadOptions, saveOptions } from '../io/tours';
import { useTrips } from '../trips';
import { usePrefs, useT } from '../store';
import { hhmm, shortDate, zurichHm } from './format';
import { Icon } from './icons';
import { RailLoader } from './RailLoader';

interface Option {
  c: PlannedChain;
  legs: Leg[];
}

/** Minutes late, as expected, beside the timetable's time (0.72.0: the arrival's too). */
function Late({ at, plan }: { at: number; plan: string }) {
  const t = useT();
  const n = Math.round((at - Date.parse(plan)) / 60_000);
  return n > 0 ? (
    <span className="late">
      {' '}
      <span aria-hidden="true">+{n}</span>
      <span className="sr-only">{t('lateBy', { n })}</span>
    </span>
  ) : null;
}
const keyOf = (c: PlannedChain) => `${Date.parse(c.dep)}|${Date.parse(c.arr)}`;

/**
 * The connections found for the trip, as one strip (0.5.7). The arrows load more, earlier or
 * later, into the strip, and the nearest one loaded becomes the trip (0.8.3), so the line shows
 * it at once; a tap goes back to any other. The timetable service answers leg by leg, so "more"
 * means planning again from just before the first or after the last.
 */
export function OptionsBar({
  trip,
  result,
  planning,
  failed: planFailed = false,
  choose,
  from,
  move,
  floor,
}: {
  /**
   * Under way: the earliest you can leave (now, or as you get to the next stop); a connection
   * gone is none to choose. Any other time (0.52.0: a trip put in after it ran, or one gone)
   * there is none, and every connection that day is.
   */
  floor?: number;
  trip: Trip;
  /** The screen's own plan (its options, the recommended one). */
  result: PlanResult | null;
  planning: boolean;
  /** Planning failed (offline, the service): the screen says so; the strip says nothing. */
  failed?: boolean;
  choose: (c: PlannedChain, legs: Leg[]) => void;
  /** The time searched from, and moving it (when nothing was found, the arrows do that). */
  from: string;
  move: (min: number) => void;
}) {
  const t = useT();
  // The route without its name or time: options of one route, whatever time they were asked from.
  const reservations = 'avoid';
  const lang = usePrefs((s) => s.lang);
  const base = optionsKey(trip.route, reservations);
  // Options loaded with the arrows, for this route and day; kept while you choose among them,
  // and on the device until they have left (`srr.options.v1`), so opening the trip again shows
  // them without asking.
  const [more, setMoreNow] = useState<{ base: string; list: Option[] }>({ base, list: [] });
  const setMore = (m: { base: string; list: Option[] }) => {
    setMoreNow(m);
    void saveOptions(
      trip.id,
      { key: m.base, list: m.list },
      new Set(useTrips.getState().trips.map((x) => x.id)),
    );
  };
  useEffect(() => {
    let on = true;
    void loadOptions(trip.id, base).then((list) => {
      if (on && list.length)
        setMoreNow((m) => (m.base === base && m.list.length ? m : { base, list }));
    });
    return () => {
      on = false;
    };
  }, [trip.id, base]);
  const [busy, setBusy] = useState<'earlier' | 'later' | null>(null);
  const [none, setNone] = useState<{
    base: string;
    dir: 'earlier' | 'later';
    failed?: boolean;
  } | null>(null);
  const own: Option[] =
    result?.options && result.legs ? result.options.map((c) => ({ c, legs: result.legs! })) : [];
  const extra = more.base === base ? more.list : [];
  const chosen = trip.chain && trip.legs ? [{ c: trip.chain, legs: trip.legs }] : [];
  // Gone already (under way), by when it is expected to leave (0.70.0: a late train can still be
  // caught): no option any more, but for the one chosen.
  const ahead = (o: Option) =>
    floor === undefined ||
    leavesAt(o.c) >= floor ||
    (!!trip.chain && keyOf(o.c) === keyOf(trip.chain));
  // The plan's own last: its delays are the newest known.
  const all = [...new Map([...extra, ...chosen, ...own].map((o) => [keyOf(o.c), o])).values()]
    .filter(ahead)
    .sort((a, b) => Date.parse(a.c.dep) - Date.parse(b.c.dep));
  const noMore = none?.base === base && !none.failed ? none.dir : null;
  const failed = none?.base === base && none.failed;
  const strip = useRef<HTMLDivElement>(null);
  /** The route as it is now, for an answer that comes after an edit. */
  const current = useRef(base);
  useEffect(() => {
    current.current = base;
  }, [base]);
  const chosenKey = trip.chain ? keyOf(trip.chain) : '';
  // The chosen one in view, also after more were loaded around it. Only the strip scrolls
  // (scrollIntoView would move the page too).
  useEffect(() => {
    const box = strip.current;
    const el = box?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (box && el) box.scrollLeft = el.offsetLeft - (box.clientWidth - el.offsetWidth) / 2;
  }, [chosenKey, all.length]);
  // What is loading, in view: the strip scrolls to the end being filled.
  useEffect(() => {
    const box = strip.current;
    if (busy && box) box.scrollLeft = busy === 'later' ? box.scrollWidth : 0;
  }, [busy]);

  const load = async (dir: 'earlier' | 'later') => {
    const first = all[0];
    const last = all.at(-1);
    if (!first || !last) return;
    // Later: from just after the last option. Earlier: those that day up to the first
    // (`planEarlier`).
    // Never from before now: a connection gone is none to choose (and choosing it would end the
    // trip at once).
    const least = floor ?? -Infinity;
    const at =
      dir === 'later' ? Math.max(least, Date.parse(last.c.dep) + 60_000) : Date.parse(first.c.dep);
    if (dir === 'earlier' && Date.parse(first.c.dep) <= least + 60_000) {
      log('options.more.none', { trip: trip.id, dir, why: 'now' });
      return setNone({ base, dir });
    }
    log('options.more', { trip: trip.id, dir, from: zurichHm(at), shown: all.length });
    if (dayOf(at) !== trip.route.date) {
      log('options.more.otherDay', { trip: trip.id, dir });
      return setNone({ base, dir });
    }
    setBusy(dir);
    setNone(null);
    try {
      const ask = (route: Trip['route']) =>
        planRoute(
          {
            ...trip,
            // Not under way, a time gone is asked for as such (planRoute's fromNow keeps it).
            ...(floor !== undefined ? {} : { editedAt: new Date().toISOString() }),
            route,
          },
          undefined,
          false,
          floor === undefined ? undefined : UNDER_WAY_MS,
        );
      const r = await (dir === 'later'
        ? ask({ ...trip.route, anchor: { departAt: zurichHm(at) } })
        : planEarlier(trip.route, at, least, ask));
      const found = (r.options ?? []).filter(
        (c) =>
          !all.some((o) => keyOf(o.c) === keyOf(c)) &&
          dayOf(Date.parse(c.dep)) === trip.route.date &&
          leavesAt(c) >= least,
      );
      const fresh =
        dir === 'later'
          ? found.filter((c) => Date.parse(c.dep) > Date.parse(last.c.dep))
          : found.filter((c) => Date.parse(c.dep) < Date.parse(first.c.dep));
      fresh.sort((a, b) => Date.parse(a.dep) - Date.parse(b.dep));
      log('options.more.done', {
        trip: trip.id,
        dir,
        found: found.length,
        fresh: fresh.map((c) => `${hhmm(c.dep)}-${hhmm(c.arr)}`),
      });
      if (!fresh.length || !r.legs) setNone({ base, dir });
      else {
        const loaded = fresh.map((c) => ({ c, legs: r.legs! }));
        // The route changed while they came: they are another route's.
        if (current.current !== base) return;
        // Kept with the route, then the one next to where you were becomes the trip.
        setMore({ base, list: [...all, ...loaded] });
        const next = dir === 'later' ? loaded[0]! : loaded.at(-1)!;
        log('options.more.choose', { trip: trip.id, dep: next.c.dep, arr: next.c.arr });
        choose(next.c, next.legs);
      }
    } catch (e) {
      log('options.more.fail', { trip: trip.id, dir, e });
      // Not none: the service did not answer (offline, busy). Say so; the arrow stays usable.
      setNone({ base, dir, failed: true });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="options-wrap">
      <div className="options-bar">
        {/* The arrows scroll with the options: more earlier before the first, more later
            after the last. */}
        <div className="opts" ref={strip}>
          <button
            type="button"
            className="shift"
            aria-label={t('earlierOptions')}
            aria-busy={busy === 'earlier'}
            disabled={
              planning || busy !== null || noMore === 'earlier' || (!all.length && planFailed)
            }
            onClick={() => (all.length ? void load('earlier') : move(-60))}
          >
            <Icon name="back" size={18} />
          </button>
          <div className="opts-list" role="group" aria-label={t('alternatives')}>
            {busy === 'earlier' && (
              <span className="opt loading">
                <RailLoader label={t('loadingMore')} small />
              </span>
            )}
            {all.map(({ c, legs }) => {
              const on = keyOf(c) === chosenKey;
              return (
                <button
                  key={keyOf(c)}
                  type="button"
                  className={`opt ${planning ? 'stale' : ''}`}
                  aria-pressed={on && !planning}
                  disabled={planning}
                  onClick={() => {
                    // What is shown stays: the options loaded so far are kept with this route.
                    setMore({ base, list: all });
                    choose(c, legs);
                  }}
                >
                  <b>
                    {hhmm(c.dep)}
                    {/* Late already, as the line says it. */}
                    <Late at={leavesAt(c)} plan={c.dep} />
                    {result?.recommended && keyOf(c) === keyOf(result.recommended) && (
                      <span
                        className="best"
                        role="img"
                        aria-label={t('recommended')}
                        title={t('recommended')}
                      />
                    )}
                  </b>
                  <span>
                    {
                      // Another day than the trip's: said, as the same time on two days looks
                      // the same (reported, 0.40.0: three 14:48 from Narvik).
                      otherDay(c.dep, trip.route.date) && (
                        <span className="day">
                          {shortDate(otherDay(c.dep, trip.route.date)!, lang)} ·{' '}
                        </span>
                      )
                    }
                    {/* Under each option its arrival, always (review, 0.66.0: "back", a duration or
                        an arrival, by the trip; the duration is in the facts below). */}
                    {t('arrAt', { time: hhmm(c.arr) })}
                    <Late at={arrivesAt(c)} plan={c.arr} />
                    {/* Arriving another day (a night train): said, as 09:28 alone reads as today. */}
                    {(() => {
                      const n = daysBetween(dayOf(Date.parse(c.dep)), dayOf(Date.parse(c.arr)));
                      return n > 0 ? (
                        <span className="plus-day" title={t('plusDaysSaid', { n })}>
                          {' '}
                          <span aria-hidden="true">{t('plusDays', { n })}</span>
                          <span className="sr-only">{t('plusDaysSaid', { n })}</span>
                        </span>
                      ) : null;
                    })()}
                  </span>
                </button>
              );
            })}
            {busy === 'later' && (
              <span className="opt loading">
                <RailLoader label={t('loadingMore')} small />
              </span>
            )}
            {!all.length && !planFailed && (
              <span className="single muted">
                {/* The screen announces planning once; this loader is only seen. */}
                {planning ? <RailLoader small /> : t('noneFrom', { time: from })}
              </span>
            )}
          </div>
          <button
            type="button"
            className="shift"
            aria-label={t('laterOptions')}
            aria-busy={busy === 'later'}
            disabled={
              planning || busy !== null || noMore === 'later' || (!all.length && planFailed)
            }
            onClick={() => (all.length ? void load('later') : move(60))}
          >
            <Icon name="next" size={18} />
          </button>
        </div>
      </div>
      {(noMore || failed) && (
        <p className="muted options-note" role="status">
          {failed ? t('moreFailed') : noMore === 'later' ? t('noLater') : t('noEarlier')}
          {failed && none && (
            <button
              type="button"
              className="text-button"
              disabled={busy !== null}
              onClick={() => void load(none.dir)}
            >
              {t('retry')}
            </button>
          )}
        </p>
      )}
    </div>
  );
}
