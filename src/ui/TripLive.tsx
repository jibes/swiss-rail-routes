import type { ReactNode } from 'react';
import { platformKey } from '../core/say';
import { held, onTime, type LiveState, type Risk } from '../core/live';
import type { Section } from '../core/model';
import { hasLive } from '../core/ojp/request';
import type { Quicker } from '../core/quicker';
import { towards } from '../core/rows';
import type { PlannedTrip } from '../core/trip';
import { undo } from '../core/trip';
import { useT } from '../store';
import { useTrips } from '../trips';
import { badge, duration } from './format';
import { hhmm } from './format';
import type { useLive } from './useLive';

/** Why the next train is none to take, in a few words (the card, the list). */
export const heldText = (r: Risk, s: Section, t: ReturnType<typeof useT>) =>
  r.reason === 'cancelled'
    ? t('riskCancelled', { line: badge(s) })
    : r.reason === 'notServed'
      ? t('riskNotServed', { line: badge(s), stop: r.stop ?? '' })
      : t('nowMissed');

/** The next step in one sentence: what, when, where. */
function NextStep({
  state,
  now,
  source,
  change,
}: {
  state: LiveState;
  now: number;
  /** Opens the trip for another connection. */
  change: () => void;
  /** Where the times come from (live, or the timetable), said with them. */
  source: ReactNode;
}) {
  const t = useT();
  if (state.phase === 'done' || !state.next)
    return (
      <section className="next">
        <p className="next-label">{t('arrived')}</p>
        {source}
      </section>
    );
  const { next } = state;
  const ride = state.rides[next.ride]!;
  const inMin = Math.max(0, Math.round((next.at - now) / 60_000));
  // Its train missed, cancelled or not stopping here: said so, with the way to another.
  const stuck = held(state, now);
  const label = stuck
    ? heldText(stuck, ride.s, t)
    : next.kind === 'alight'
      ? t('nowAlight', { stop: next.stop.name })
      : state.phase === 'before'
        ? t('nowDepart')
        : t('nowChange');
  return (
    <section className="next">
      <p className="next-label" aria-live="polite">
        {label}
      </p>
      <p className="next-time">
        <span className="num">{hhmm(onTime(next))}</span>
        {next.delayMin > 0 && (
          <span className="late">
            {' '}
            <span aria-hidden="true">+{next.delayMin}</span>
            <span className="sr-only">{t('lateBy', { n: next.delayMin })}</span>
          </span>
        )}
        {stuck ? (
          <button type="button" className="text-button next-in" onClick={change}>
            {t('changeTrip')}
          </button>
        ) : (
          <span className="next-in">
            {inMin === 0 ? t('nowNow') : t('inMin', { d: duration(inMin) })}
          </span>
        )}
      </p>
      {/* Getting off: the label names the station already; only its platform is new. */}
      {(next.kind === 'board' || next.stop.platform) && (
        <p className="next-what">
          {next.kind === 'board' && <span className="badge">{badge(ride.s)}</span>}
          <span>
            {next.kind === 'board'
              ? [
                  t('toward', { to: towards(ride.s) ?? ride.s.to.name }),
                  next.stop.platform && t(platformKey(ride.s.mode), { p: next.stop.platform }),
                  // The train goes further than you: where you get off (0.69.0).
                  towards(ride.s) && t('nowAlight', { stop: ride.s.to.name }),
                ]
                  .filter(Boolean)
                  .join(' · ')
              : t(platformKey(ride.s.mode), { p: next.stop.platform! })}
          </span>
        </p>
      )}
      {source}
    </section>
  );
}

/** Undo of the last change made under way, following or changing. */
export function UndoChange({ trip }: { trip: PlannedTrip }) {
  const t = useT();
  const update = useTrips((s) => s.update);
  if (!trip.previous) return null;
  return (
    <div className="live-actions">
      <button type="button" className="text-button" onClick={() => update(trip.id, undo)}>
        {t('undoChange')}
      </button>
    </div>
  );
}

/**
 * What is live about a trip followed (SPEC §3a): progress, the next step, connections at risk.
 * Changing it (0.63.2) shows none of this; the line keeps its live times and marker.
 */
export function TripLive({
  live,
  change,
  quicker,
  take,
}: {
  live: ReturnType<typeof useLive>;
  change: () => void;
  /** Another train that gets you there sooner than the late next one (0.72.0), and taking it. */
  quicker?: Quicker;
  take: () => void;
}) {
  const t = useT();
  const state = live.state;
  // A train abroad: no live data to come, so its time is the timetable's, and said so (0.72.2).
  const none = !!state?.next && !hasLive(state.rides[state.next.ride]!.s.journey);
  return (
    <>
      {state && (
        <>
          <NextStep
            state={state}
            now={live.now}
            change={change}
            // Where the times come from, said only when live data was asked for and did not come
            // (0.65.0: progress and source were said four ways under way; the line has the rest).
            source={
              (live.failed || none) && (
                <p className="muted live-source">
                  {live.fetchedAt && !none
                    ? t('liveStale', { time: hhmm(live.fetchedAt) })
                    : t('liveOffline')}
                </p>
              )
            }
          />
          {state.risks
            .filter((r) => r !== held(state, live.now))
            .map((r, i) => {
              const ride = state.rides[r.ride]!;
              const at = ride.stops[0]!.name;
              return (
                <div key={i} role="alert" className="notice red">
                  <span>
                    {r.reason === 'cancelled'
                      ? t('riskCancelled', { line: badge(ride.s) })
                      : r.reason === 'notServed'
                        ? t('riskNotServed', { line: badge(ride.s), stop: r.stop ?? '' })
                        : r.reason === 'missed'
                          ? t('riskMissed', { at })
                          : t('riskTight', { at, n: r.marginMin })}
                  </span>
                </div>
              );
            })}
          {quicker && (
            <div role="status" className="notice">
              <p>
                {t(quicker.min === undefined ? 'instead' : 'quicker', {
                  line: badge(quicker.ride),
                  time: hhmm(quicker.ride.from.dep!),
                  at: quicker.ride.from.name,
                  to: quicker.to,
                  arr: hhmm(quicker.arr),
                  d: duration(quicker.min ?? 0),
                })}
              </p>
              <button type="button" className="secondary" onClick={take}>
                {t('takeTrain')}
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
