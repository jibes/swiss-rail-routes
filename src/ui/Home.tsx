import { useEffect } from 'react';
import { expectedArrival, held, liveState, onTime } from '../core/live';
import { autoName } from '../core/naming';
import { platformKey } from '../core/say';
import { isGone, type Warning } from '../core/warnings';
import { stopKey } from '../core/stops';
import { dayOf, isPlanned, newTrip, sortTrips, type Trip } from '../core/trip';
import { newTour } from '../core/edit';
import { usePrefs, useT } from '../store';
import { lineName } from './TemplatePicker';
import { useTours } from '../tours';
import { useTrips } from '../trips';
import { badge, duration, hhmm, minutesBetween, nextFive } from './format';
import { Icon } from './icons';
import { Logo } from './Logo';
import { MiniLine } from './MiniLine';
import { go, useHash } from './useHash';
import { heldText } from './TripLive';
import { useLiveStatus } from './useLive';
import { useNow } from './useNow';
import { useStopIndex } from './useStopIndex';
import { forgetDeleted, useDeleted } from './undoDelete';

/** A trip on the list: its day, name, line and times. */
function Card({
  trip,
  live,
  past,
  stop,
  open,
  next,
}: {
  trip: Trip;
  live: boolean;
  /** Under way: its next step, said in place of its times (0.60.0: the bar above the list went). */
  next?: string;
  /** Over: drawn quieter, and one never planned is said so (none is coming in the background). */
  past?: boolean;
  open?: boolean;
  stop: Parameters<typeof autoName>[1];
}) {
  const t = useT();
  const lang = usePrefs((s) => s.lang);
  const d = new Date(`${trip.route.date}T12:00:00Z`);
  const fmt = (o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(lang, { ...o, timeZone: 'UTC' }).format(d);
  const c = trip.chain;
  const gone = live || past ? undefined : goneIn(c?.warnings, t);
  return (
    <li>
      <a
        href={`#/trip/${trip.id}`}
        className={`card ${live ? 'live' : ''} ${past ? 'past' : ''}`}
        // Beside the open trip (desktop columns): which one it is.
        aria-current={open ? 'page' : undefined}
      >
        <span className="day" aria-hidden="true">
          <b>{d.getUTCDate()}</b>
          <i>{fmt({ weekday: 'short' })}</i>
          <i>{fmt({ month: 'short' })}</i>
        </span>
        <span className="cbody">
          <span className="name">
            {trip.name || autoName(trip.route, stop, lineName) || t('newTour')}
          </span>
          {trip.route.waypoints.length > 1 && <MiniLine tour={trip.route} />}
          <span className="sub num">
            <span className="sr-only">
              {fmt({ weekday: 'long', day: 'numeric', month: 'long' })} ·{' '}
            </span>
            {gone ? (
              <span className="red-text">{gone}</span>
            ) : next ? (
              next
            ) : c ? (
              `${hhmm(c.dep)} – ${hhmm(c.arr)} · ${duration(minutesBetween(c.dep, c.arr))}`
            ) : trip.route.waypoints.length > 1 ? (
              t(past ? 'notPlannedPast' : 'notPlanned')
            ) : (
              t('addStations')
            )}
          </span>
        </span>
      </a>
    </li>
  );
}

/** A train no longer in the timetable, said on the card too (0.71.0: only on the trip's line). */
const goneIn = (warnings: Warning[] | undefined, t: ReturnType<typeof useT>) => {
  const w = warnings?.find((x) => x.type === 'train-gone');
  return w && t(w.key, w.params);
};

/** A trip under way's next step, the time first: boarding (train, time, platform) or getting off. */
function nextStep(
  x: Trip,
  now: number,
  status: Parameters<typeof liveState>[2],
  t: ReturnType<typeof useT>,
): string | undefined {
  if (!isPlanned(x)) return undefined;
  const s = liveState(x.chain.connections, now, status);
  const n = s.next;
  const ride = n ? s.rides[n.ride] : undefined;
  if (!n || !ride) return undefined;
  const at = `${hhmm(onTime(n))}${n.delayMin > 0 ? ` +${n.delayMin}` : ''}`;
  // As the trip's card says it (review, 0.65.0: the list still said the train gone).
  const stuck = held(s, now);
  const gone = goneIn(
    x.chain.warnings.filter((w) => isGone([w], ride.leg, ride.section)),
    t,
  );
  if (gone && n.kind === 'board') return gone;
  if (stuck) return `${at} · ${heldText(stuck, ride.s, t)}`;
  return n.kind === 'board'
    ? `${at} · ${badge(ride.s)}${n.stop.platform ? ` · ${t(platformKey(ride.s.mode), { p: n.stop.platform })}` : ''}`
    : `${at} · ${t('nowAlight', { stop: n.stop.name })}`;
}

/**
 * The one list (SPEC §3a): every trip has a date; under way first, then coming up, then the
 * trips over, folded (0.52.0: a trip stays a trip).
 */
/** Trips made with New trip on this device, this visit: the only empty ones tidied away. */
const madeHere = new Set<string>();

export function Home() {
  const openId = /^\/trip\/([\w-]+)/.exec(useHash())?.[1];
  const t = useT();
  const trips = useTrips((s) => s.trips);
  const tripsFailed = useTrips((s) => s.failed);
  const toursFailed = useTours((s) => s.failed);
  const storageFailed = tripsFailed || toursFailed;
  const add = useTrips((s) => s.add);
  const remove = useTrips((s) => s.remove);
  const deleted = useDeleted((s) => s.trip);
  const liveStatus = useLiveStatus((s) => s.status);
  const now = useNow();
  const index = useStopIndex();
  const stop = (r: string) => index?.byRef(stopKey(r));
  // "New trip" and then Back leaves an empty trip: tidy it away, unless it is the one open (in
  // columns the list stands beside it; reported in review: the trip being made was deleted).
  // Only one made on this device: another's, synced in while its first station is still being
  // chosen there, is not ours to tidy (second audit).
  useEffect(() => {
    for (const x of useTrips.getState().trips)
      if (!x.route.waypoints.length && x.id !== openId && madeHere.has(x.id)) remove(x.id);
  }, [remove, openId]);
  const arrivalOf = (x: Trip) =>
    x.chain ? expectedArrival(x.chain.connections, liveStatus) : undefined;
  const { live, ahead, past } = sortTrips(trips, now, arrivalOf);

  return (
    <main className="page home">
      <div className="brand">
        <Logo />
        <span>{t('appName')}</span>
      </div>
      <h1 className="h1">
        {ahead.length
          ? t('tripsAhead', { n: ahead.length })
          : live.length
            ? t('underWay')
            : t('nothingPlanned')}
      </h1>
      {storageFailed && (
        <p role="alert" className="notice red">
          {t('storageFailed')}
        </p>
      )}
      {!live.length && !ahead.length && <p className="muted empty">{t('noTripsYet')}</p>}
      {live.length > 0 && (
        <section>
          {/* Only trips under way: the title says so already ("Under way"). */}
          {ahead.length > 0 && <h2 className="section-label">{t('nowSection')}</h2>}
          <ul className="cards" aria-label={t('nowSection')}>
            {live.map((x) => (
              <Card
                key={x.id}
                trip={x}
                open={x.id === openId}
                live
                next={nextStep(x, now, liveStatus, t)}
                stop={stop}
              />
            ))}
          </ul>
        </section>
      )}
      {ahead.length > 0 && (
        <section>
          {/* Said only beside another part (review, 0.66.0: "5 planned" over "Upcoming"). */}
          {live.length > 0 && <h2 className="section-label">{t('upcoming')}</h2>}
          <ul className="cards" aria-label={t('upcoming')}>
            {ahead.map((x) => (
              <Card key={x.id} trip={x} open={x.id === openId} live={false} stop={stop} />
            ))}
          </ul>
        </section>
      )}

      {deleted && (
        <div className="toast" role="status">
          <span>
            {t('tripDeleted', {
              name: deleted.name || autoName(deleted.route, stop, lineName) || t('newTour'),
            })}
          </span>
          <button
            type="button"
            onClick={() => {
              add(deleted);
              forgetDeleted();
            }}
          >
            {t('undo')}
          </button>
        </div>
      )}

      {/* Over (0.52.0): still trips, edited as any other; folded, most recent first. */}
      {past.length > 0 && (
        // Open while one of them is the trip open beside the list.
        <details className="fold past-trips" open={past.some((x) => x.id === openId) || undefined}>
          <summary className="section-label">{t('pastTripsN', { n: past.length })}</summary>
          <ul className="cards" aria-label={t('pastTrips')}>
            {past.map((x) => (
              <Card key={x.id} trip={x} open={x.id === openId} live={false} past stop={stop} />
            ))}
          </ul>
        </details>
      )}

      <footer className="home-foot">
        <a className="settings-link" href="#/settings">
          <Icon name="gear" size={18} />
          {t('settings')}
        </a>
      </footer>

      <div className="dock">
        <div className="dock-inner">
          <button
            type="button"
            className="primary wide"
            onClick={() => {
              const id = crypto.randomUUID();
              // Today, from the next few minutes: the first connection after then.
              const tour = newTour(id, dayOf(Date.now()));
              tour.anchor = { departAt: nextFive(Date.now()) };
              madeHere.add(id);
              add(newTrip(id, tour, undefined, undefined, new Date()));
              go(`/trip/${id}`);
            }}
          >
            <Icon name="plus" />
            {t('newTour')}
          </button>
        </div>
      </div>
    </main>
  );
}
