import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { expectedArrival } from '../core/live';
import { lateNext, quickerThan } from '../core/quicker';
import {
  dropLine,
  entriesOf,
  insertEntries,
  moveEntry,
  removeEntry,
  replaceEntry,
  setEntryStayUntil,
  setEntryStay,
  stationEntry,
} from '../core/line';
import type { Tour } from '../core/model';
import { autoName } from '../core/naming';
import { plannedRows, routeRows, type LineRow } from '../core/rows';
import { stopKey } from '../core/stops';
import { compactTrip, dayOf, isPlanned, newTrip, isLive } from '../core/trip';
import {
  acceptDate,
  acceptTime,
  addDays,
  anchorTime,
  atTime,
  earliestDay,
  movedBy,
  timeOfChoice,
  timeOnDate,
} from '../core/when';
import { usePrefs, useT } from '../store';
import { lineName } from './TemplatePicker';
import { useTrips } from '../trips';
import { AddSheet, entriesFor, type Picked } from './AddSheet';
import { PullReload, saidOf, useReload } from './PullReload';
import { hhmm, longDate, nextFive, shiftHm, shortDate, zurichHm } from './format';
import { Icon } from './icons';
import { TripLine } from './TripLine';
import { forgetRefocus } from './StationPanel';
import { TripLive, UndoChange } from './TripLive';
import { NotFound } from './NotFound';
import { OptionsBar } from './OptionsBar';
import { ShareSheet } from './ShareSheet';
import { PlanNotices } from './PlanNotices';
import { TripFacts } from './TripFacts';
import { go } from './useHash';
import { useLive, useLiveStatus } from './useLive';
import { useNow } from './useNow';
import { usePlanner } from './usePlanner';
import { useLayer } from './layers';
import { WhenField } from './WhenField';
import { rememberDeleted } from './undoDelete';
import { useStopIndex } from './useStopIndex';
import { log } from '../io/log';
import { RestApply } from './RestApply';
import { staysOnDay } from '../core/stay';
import { onwardFrom } from '../core/nights';
import { draftAt, restDraft, useRestDrafts } from './restDraft';
import { useRest } from './useRest';
import { planAgain, reloadInto, useMovedTrains } from '../io/recheck';

/** The entries a pick adds. */

/**
 * The one screen (SPEC §3a, 0.4.0): a trip is one line, always with a date. Before it leaves you
 * edit it in place and it plans itself; under way it shows where you are.
 */
/** The line's actions, each logged by name with its arguments (debug log). */
function logged<A extends object>(trip: string, act: A): A {
  return Object.fromEntries(
    Object.entries(act).map(([name, f]) => [
      name,
      (...args: unknown[]) => {
        // What it was called with, not the click that called it (`scrub` says an event's name).
        log(`line.${name}`, { trip, args });
        (f as (...a: unknown[]) => void)(...args);
      },
    ]),
  ) as A;
}

/** Logs what the line shows, once per timetable: stations struck, changes, rides. */
function LogRows({ trip, rows, at }: { trip: string; rows: LineRow[]; at: string }) {
  useEffect(() => {
    if (!at) return;
    log('trip.rows', {
      trip,
      rows: rows.map((r) =>
        r.type === 'ride'
          ? `[${r.section.category ?? r.section.mode} ${r.section.line ?? r.section.number ?? ''}]`
          : `${r.name}${r.missed ? ' (missed)' : ''}${r.role === 'change' ? ' (change)' : ''}`,
      ),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per timetable, not per render
  }, [trip, at]);
  return null;
}

export function TripScreen({ id }: { id: string }) {
  const t = useT();
  const lang = usePrefs((s) => s.lang);
  const trips = useTrips((s) => s.trips);
  const trip = trips.find((x) => x.id === id);
  const editRoute = useTrips((s) => s.editRoute);
  const update = useTrips((s) => s.update);
  const add = useTrips((s) => s.add);
  const remove = useTrips((s) => s.remove);
  const now = useNow();
  const liveStatus = useLiveStatus((s) => s.status);
  const index = useStopIndex();
  const stop = (r: string) => index?.byRef(stopKey(r));
  // Under way now: the one thing its time decides (0.52.0). Any other time it is edited in place.
  const liveTrip =
    trip &&
    isPlanned(trip) &&
    isLive(trip, now, expectedArrival(trip.chain.connections, liveStatus))
      ? trip
      : undefined;
  const live = useLive(liveTrip);
  // Under way, a change ahead being planned from where you are (0.62.0): the line waits for it.
  const pending = useRestDrafts((s) => (liveTrip ? !!s.drafts[liveTrip.id] : false));
  // Under way the trip is followed (0.63.0): its plan's controls behind Change trip, back with
  // Done. Change works on what lies ahead (`rest`, 0.68.0); a trip edited here that is live once
  // planned (one put in after it left) stays open as it was, whole, until Done.
  const [changing, setChanging] = useState<false | 'rest' | 'whole'>(false);
  // What lies ahead, from where you are: the entries before it stay as ridden (`fixed`), and an
  // edit of the line maps onto the rest by its place (the rest's own tail is the trip's).
  // Before the first train has left nothing is behind you: null, and the trip is edited whole.
  // A train you are not on after all (missed): the rest starts where it left you.
  const current = live.state?.rides[live.state.current];
  const currentKey = current ? `${current.leg}|${current.section}|${current.s.journey ?? ''}` : '';
  const [offTrain, setOffTrain] = useState('');
  const riding = live.state?.phase === 'riding';
  const ahead = useMemo(() => {
    if (!liveTrip || !live.state || pending || changing === 'whole') return null;
    const off = riding && offTrain === currentKey;
    return restDraft(liveTrip, off ? { ...live.state, phase: 'waiting' } : live.state, live.now);
  }, [liveTrip, live.state, live.now, pending, changing, riding, offTrain, currentKey]);
  const planner = usePlanner(trip);
  const following = !!liveTrip && !changing;
  // Followed with the next train running late: is there another that gets you there sooner
  // (0.72.0)? Looked for from where you are, offered, never taken by itself.
  const late = following && !pending && live.state ? lateNext(live.state) : undefined;
  const draft = useMemo(
    () => ahead ?? (late && liveTrip ? draftAt(liveTrip, live.state!, live.now) : null),
    [ahead, late, liveTrip, live.state, live.now],
  );
  const rest = useRest(liveTrip, draft?.opened.state, draft, live.now, !!changing || !!late);
  // Taken before the first train, the trip may no longer be under way: its Undo stays until an edit.
  const [took, setTook] = useState(false);
  const quicker =
    late && liveTrip && draft && rest?.recent
      ? quickerThan(liveTrip, live.state!, late, rest.result, draft.point.at, live.now)
      : undefined;
  const [open, setOpen] = useState<number | null>(null);
  // A change ahead left when the trip is no longer under way (arrived, moved off its day): nothing
  // would plan or offer to discard it (review, 0.65.0).
  const stale = useRestDrafts((s) => !liveTrip && !!s.drafts[id]);
  useEffect(() => {
    if (stale) useRestDrafts.getState().discard(id);
  }, [stale, id]);
  // A new trip opens with the search: where it starts.
  const [sheet, setSheet] = useState<{ after: number } | null>(() =>
    trip && !trip.route.waypoints.length ? { after: -1 } : null,
  );
  const [menu, setMenu] = useState(false);
  const {
    busy: reloading,
    said: reloadSaid,
    reload,
  } = useReload(async () => {
    if (!trip || !isPlanned(trip)) return null;
    return saidOf(await reloadInto(trip), trip.route.date < dayOf(Date.now()));
  });
  const moved = useMovedTrains(trip)
    .map((m) => `${m.line} ${m.at} ${hhmm(m.was)} → ${hhmm(m.now)}`)
    .join(', ');
  const [renaming, setRenaming] = useState(false);
  // Escape and Android's Back close what is open on top first.
  const closeSheet = useCallback(() => setSheet(null), []);
  const [prices, setPrices] = useState<false | 'share' | 'tickets'>(false);
  // Closed, focus goes back to the button that opened it.
  const moreButton = useRef<HTMLButtonElement>(null);
  const shareButton = useRef<HTMLButtonElement>(null);
  const closePrices = useCallback(() => {
    const back = prices === 'tickets' ? moreButton : shareButton;
    setPrices(false);
    setTimeout(() => back.current?.focus(), 0);
  }, [prices]);
  const closePanel = useCallback(() => setOpen(null), []);
  // Closed, focus goes back to ⋯ (review, 0.65.1: it was left on the page).
  const closeMenu = useCallback(() => {
    setMenu(false);
    setTimeout(() => moreButton.current?.focus(), 0);
  }, []);
  // Followed, no panel is open (review, 0.65.0: one left open behind Done took the first Back).
  useLayer(open !== null && !following, closePanel);
  useLayer(menu, closeMenu);
  if (!trip) return <NotFound />;

  const route = trip.route;
  const name = trip.name || autoName(route, stop, lineName) || t('newTour');
  const entries = entriesOf(route);
  const edit = (f: (r: Tour) => Tour) => {
    setChanging(changing || 'whole');
    setTook(false);
    editRoute(id, f);
  };
  // Under way: the entries behind you, and an entry's place in the rest from where you are.
  const restEntries = ahead ? entriesOf(ahead.route) : [];
  const fixed = ahead ? entries.length - (restEntries.length - 1) : 0;
  /**
   * A change of the trip, at any time. Once a train has left it is made on the rest from where
   * you are, planned and then the trip's (`RestApply`); the way behind you stays as ridden.
   */
  const change = (f: (r: Tour, at: (k: number) => number) => Tour) => {
    if (pending) return;
    if (!ahead) return edit((r) => f(r, (k) => k));
    setChanging('rest');
    const at = (k: number) => k - fixed + 1;
    log('replan.begin', { trip: id });
    useRestDrafts.getState().set(id, { ...ahead, route: f(ahead.route, at) });
  };
  // The panel closed on a change: focus back on the line, not lost (review, 0.67.0).
  const toLine = () => {
    forgetRefocus();
    setTimeout(() => document.querySelector<HTMLElement>('.trip-screen .trip-line')?.focus(), 0);
  };
  const chain = trip.chain;
  // Planning from the first moment after an edit (the planner waits for edits to settle):
  // no flash of "nothing found" and no jump while it waits.
  const failed = planner.status === 'error' || planner.status === 'unavailable';
  const planning = !chain && route.waypoints.length >= 2 && planner.status === 'planning';
  // While the next plan comes, the last one stays on the line, dimmed: an edit never collapses
  // the line and jumps the page (the new station sits where it belongs, without times).
  const shown = chain ?? (planning ? planner.previous?.recommended : undefined);
  const rows = shown ? plannedRows(route, shown.connections) : routeRows(route);
  const anchor = anchorTime(route);
  // Older trips and links may ask to arrive by a time: said so, and kept so (0.69.0).
  const arriveBy = 'arriveBy' in route.anchor;
  const today = dayOf(now);

  // A new trip's start: where the last one ends, the day after (0.64.0).
  const next =
    sheet && sheet.after < 0 && !route.waypoints.length ? onwardFrom(trips, now, id) : undefined;
  // Named as the list names it (review, 0.65.1: by its route, "Zürich HB → Zürich HB" for a round
  // trip, and every trip of the week the same).
  const onward = next && {
    ...next,
    from: next.trip.name || autoName(next.trip.route, stop, lineName) || t('newTour'),
  };
  /** The trip moved to another day: its time on that day, stays until a time moved along. */
  const toDay = (d: string) => {
    const hm = timeOnDate(d, today, nextFive(now), anchor);
    // A stay until a date and time moves with the trip (reported in review: it stayed).
    edit((r) => ({
      ...r,
      date: d,
      waypoints: staysOnDay(r.waypoints, r.date, d),
      ...(hm !== anchor ? { anchor: { departAt: hm } } : {}),
    }));
  };

  const pick = (p: Picked) => {
    const at = sheet?.after ?? entries.length - 1;
    log('add.pick', { trip: id, kind: p.kind, after: at });
    if (p.kind === 'onward') toDay(p.date);
    if (p.kind === 'trip' && !route.waypoints.length && !trip.name)
      update(id, (x) => ({ ...x, name: p.tour.name }));
    const added = entriesFor(p, route.date);
    change((r, k) => insertEntries(r, k(at), entriesFor(p, r.date)));
    // A new trip's start: on to where it goes (0.69.0: the search closed on a trip of one station).
    setSheet(!entries.length && added.length === 1 ? { after: 0 } : null);
    setOpen(null);
  };

  /** The time to leave from: the trip's, or under way the rest's, from where you are. */
  const leaveAt = (hm: string) => {
    log('when.time', { trip: id, time: hm, rest: !!rest });
    if (!rest) return edit((r) => atTime(r, hm));
    change((r) => {
      // Not before you can be there; in the evening an early hour is the next day's.
      const least = zurichHm(rest.floor);
      const nextDay = hm < least && Number(least.slice(0, 2)) - Number(hm.slice(0, 2)) > 12;
      return {
        ...r,
        ...(nextDay ? { date: addDays(r.date, 1) } : {}),
        anchor: { departAt: nextDay || hm > least ? hm : least },
      };
    });
  };
  // When, under way: the time from where you are only, as its day is the one you travel on.
  const whenAhead = ahead && (
    <div className="when">
      {rest && (
        <WhenField
          type="time"
          label={t('departFrom')}
          value={rest.from}
          accept={acceptTime}
          commit={leaveAt}
        >
          {(hm) => (
            <>
              <Icon name="clock" size={18} />
              {rest.at} · {hm}
            </>
          )}
        </WhenField>
      )}
      {riding && offTrain !== currentKey && (
        <button
          type="button"
          className="text-button"
          onClick={() => {
            log('rest.notOnTrain', { trip: id });
            setOffTrain(currentKey);
          }}
        >
          {t('notOnTrain')}
        </button>
      )}
    </div>
  );
  // When: the date and the time it leaves from, at the top (before it is under way).
  const when = whenAhead || (
    <div className="when">
      <WhenField
        type="date"
        label={t('date')}
        value={route.date}
        min={earliestDay(today)}
        accept={(d) => acceptDate(d, today)}
        commit={(d) => {
          log('when.date', { trip: id, date: d });
          toDay(d);
        }}
      >
        {(d) => (
          <>
            <Icon name="calendar" size={18} />
            {d.slice(0, 4) === today.slice(0, 4) ? shortDate(d, lang) : longDate(d, lang)}
          </>
        )}
      </WhenField>
      {/* The first connection after this time is the trip; a time gone is one already under way. */}
      <WhenField
        type="time"
        label={t(arriveBy ? 'arriveByTime' : 'departFrom')}
        value={anchor}
        accept={acceptTime}
        commit={leaveAt}
      >
        {(hm) => (
          <>
            <Icon name="clock" size={18} />
            {t(arriveBy ? 'byTime' : 'fromTime')} {hm}
          </>
        )}
      </WhenField>
    </div>
  );

  const optionsBar = ahead ? (
    rest && (
      <OptionsBar
        // Another rest, other connections: nothing carried over from the one before.
        key={rest.trip.route.waypoints[0]!.stopRef}
        floor={rest.floor}
        trip={rest.trip}
        result={rest.result}
        planning={rest.planning}
        failed={!!rest.error}
        from={rest.from}
        move={(min) =>
          min < 0
            ? leaveAt(shiftHm(rest.from, min))
            : change((r) => movedBy({ ...r, anchor: { departAt: rest.from } }, min))
        }
        choose={(c, legs) => {
          setChanging('rest');
          rest.choose(c, legs);
        }}
      />
    )
  ) : (
    <>
      {/* Failed with nothing to choose from: the notice says it, no empty strip. */}
      {route.waypoints.length >= 2 && !(failed && !planner.result?.options?.length) && (
        <OptionsBar
          // Under way, nothing that has left is offered (review, 0.65.0: Earlier asked for
          // trains gone, and taking one that had arrived ended the trip).
          floor={liveTrip && changing !== 'whole' && live.state?.phase !== 'done' ? now : undefined}
          trip={trip}
          result={planner.result}
          planning={planning}
          failed={failed}
          from={anchor}
          move={(min) => {
            log('options.move', { trip: id, min });
            edit((r) => movedBy(r, min));
          }}
          choose={(c, legs) =>
            // The trip takes it, and its time becomes the trip's: planning again (after
            // an edit) starts there.
            (
              log('options.choose', { trip: id, dep: c.dep, arr: c.arr }),
              setChanging(changing || 'whole'),
              setTook(false),
              update(id, (x) =>
                compactTrip({
                  ...x,
                  route: { ...x.route, anchor: timeOfChoice(x.route, c) },
                  chain: c,
                  legs,
                  compact: undefined,
                }),
              )
            )
          }
        />
      )}
    </>
  );

  return (
    <main className={`page trip-screen ${liveTrip ? 'now' : ''}`}>
      {isPlanned(trip) && <PullReload busy={reloading} said={reloadSaid} reload={reload} />}
      <header className="bar">
        <button type="button" className="icon" aria-label={t('back')} onClick={() => go('/')}>
          <Icon name="back" />
        </button>
        <span className="sp" />
        {/* Under way, one switch (0.63.1): Change trip opens the plan's controls, Done follows. */}
        {liveTrip && (
          <button
            type="button"
            className="bar-text"
            // In words (review, 0.65.0): the title's pencil renames, this changes the trip.
            aria-label={t(changing ? 'doneChanging' : 'changeTrip')}
            onClick={() => {
              setChanging(changing ? false : 'rest');
              setOpen(null);
              setOffTrain('');
              setRenaming(false);
            }}
          >
            {t(changing ? 'doneChanging' : 'change')}
          </button>
        )}
        <button
          type="button"
          className="icon open-map"
          aria-label={t('map')}
          disabled={route.waypoints.length < 2}
          onClick={() => go(`/trip/${id}/map`)}
        >
          <Icon name="map" />
        </button>
        {/* What leaves the app, in one sheet (0.61.0): link, calendar, print, prices on SBB.
            Its place kept until the trip has a timetable: the icons do not move. */}
        <button
          ref={shareButton}
          type="button"
          className="icon"
          aria-label={t('shareTrip')}
          disabled={!isPlanned(trip)}
          onClick={() => {
            log('trip.share', { trip: id });
            setPrices('share');
          }}
        >
          <Icon name="share" />
        </button>
        <button
          ref={moreButton}
          type="button"
          className="icon"
          aria-label={t('more')}
          aria-expanded={menu}
          onClick={() => {
            setMenu(!menu);
          }}
        >
          <Icon name="more" />
        </button>
      </header>
      {menu && (
        <div className="menu-scrim" onClick={closeMenu}>
          {/* A disclosure of plain buttons, not an ARIA menu (no arrow-key menu behaviour). */}
          <div className="menu" onClick={(e) => e.stopPropagation()}>
            {isPlanned(trip) && (
              <button
                type="button"
                disabled={reloading}
                onClick={() => {
                  setMenu(false);
                  void reload();
                }}
              >
                <Icon name="refresh" size={18} />
                {t('reloadTrip')}
              </button>
            )}
            {
              <button
                type="button"
                onClick={() => {
                  const quiet = !trip.quiet;
                  log('trip.notifications', { trip: id, on: !quiet });
                  update(id, ({ quiet: _, ...x }) => (quiet ? { ...x, quiet: true } : x));
                  setMenu(false);
                }}
              >
                <Icon name="bell" size={18} />
                {t(trip.quiet ? 'notificationsOn' : 'notificationsOff')}
              </button>
            }
            {/* No prices for a trip over (0.69.0). */}
            {isPlanned(trip) && Date.parse(trip.chain.arr) > now && (
              <button
                type="button"
                onClick={() => {
                  log('trip.tickets', { trip: id });
                  setMenu(false);
                  setPrices('tickets');
                }}
              >
                <Icon name="ticket" size={18} />
                {t('pricesOnSbb')}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                const copy = crypto.randomUUID();
                const date = addDays(route.date < today ? today : route.date, 7);
                const r = {
                  ...structuredClone(route),
                  // The name you gave it comes along.
                  name: trip.name,
                  id: copy,
                  date,
                  // A stay until a time moves with the day (review, 0.65.1: it stayed behind).
                  waypoints: staysOnDay(route.waypoints, route.date, date),
                };
                add(newTrip(copy, r, undefined, undefined, new Date()));
                setMenu(false);
                go(`/trip/${copy}`);
              }}
            >
              <Icon name="loop" size={18} />
              {t('duplicate')}
            </button>
            <button
              type="button"
              className="danger"
              onClick={() => {
                // At once; the list offers Undo for a few seconds.
                rememberDeleted(trip);
                remove(id);
                go('/');
              }}
            >
              <Icon name="trash" size={18} />
              {t('deleteTrip')}
            </button>
          </div>
        </div>
      )}

      {/* While a change ahead is planned, nothing else is changed until it is the trip's. */}
      {!following && !pending && when}

      {following ? (
        // Followed: the name only; renamed while changing.
        <h1>
          <span className="title">{name}</span>
        </h1>
      ) : renaming ? (
        <input
          className="title-input"
          aria-label={t('tourName')}
          defaultValue={name}
          autoFocus
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            // Escape cancels: the name as it was.
            if (e.key === 'Escape') {
              e.currentTarget.value = name;
              // Only the name: the panel or menu behind it stays open.
              e.preventDefault();
              e.stopPropagation();
            }
            if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
          }}
          onBlur={(e) => {
            const v = e.target.value.trim();
            update(id, (x) => ({ ...x, name: v === autoName(route, stop, lineName) ? '' : v }));
            setRenaming(false);
          }}
        />
      ) : (
        <h1>
          {/* The pencil says the name can be changed; the label says so to a screen reader. */}
          <button
            type="button"
            className="title"
            aria-label={`${name}. ${t('renameTrip')}`}
            title={t('renameTrip')}
            onClick={() => setRenaming(true)}
          >
            {name}
            <Icon name="edit" size={16} />
          </button>
        </h1>
      )}

      {/* Followed, what is live: progress, next step, risks; changing, only Undo (0.63.2). */}
      {following && (
        <TripLive
          live={live}
          change={() => setChanging('rest')}
          quicker={quicker}
          take={() => {
            if (!quicker || !rest) return;
            rest.choose(quicker.chain, rest.result?.legs ?? []);
            setTook(true);
          }}
        />
      )}
      {isPlanned(trip) && (liveTrip || took) && <UndoChange trip={trip} />}
      {liveTrip && <RestApply trip={liveTrip} />}
      {moved && (
        <p role="status" className="notice">
          {t('timetableMoved', { what: moved })}
        </p>
      )}
      {
        <>
          {/* Followed, the next step is the headline: the line has the times. */}
          {chain && !following && <TripFacts chain={chain} />}
          <PlanNotices
            state={
              // Followed, looking for another train is not said, nor that it failed.
              ahead && rest
                ? rest.error && !following
                  ? rest.error.unavailable
                    ? 'unavailable'
                    : 'error'
                  : 'done'
                : planning
                  ? 'planning'
                  : failed
                    ? (planner.status as 'error' | 'unavailable')
                    : 'done'
            }
            detail={(!following && rest?.error?.detail) || planner.detail}
            result={ahead && rest ? (following ? null : rest.result) : planner.result}
            retry={ahead && rest ? rest.retry : planner.retry}
          />
          {!following && !pending && optionsBar}

          <LogRows
            trip={id}
            rows={rows}
            at={chain ? `${chain.dep}|${chain.arr}|${JSON.stringify(route.waypoints).length}` : ''}
          />
          <TripLine
            route={route}
            rows={rows}
            warnings={chain?.warnings ?? []}
            planning={planning || pending}
            open={open}
            setOpen={setOpen}
            live={liveTrip && live.state ? { state: live.state, now: live.now } : undefined}
            fixed={fixed}
            // While a change ahead is planned nothing more is changed until it is the trip's.
            act={
              following || pending
                ? undefined
                : {
                    ...logged(id, {
                      replace: (k: number, s: { stopRef: string; name: string }) =>
                        change((r, at) => replaceEntry(r, at(k), s)),
                      stay: (k, min) => change((r, at) => setEntryStay(r, at(k), min)),
                      stayUntil: (k, v) => change((r, at) => setEntryStayUntil(r, at(k), v)),
                      move: (from, to) => {
                        change((r, at) => moveEntry(r, at(from), at(to)));
                        setOpen(ahead ? null : to);
                        if (ahead) toLine();
                      },
                      remove: (k) => {
                        change((r, at) => removeEntry(r, at(k)));
                        setOpen(null);
                        toLine();
                      },
                      // A station the plan chose, kept: yours after entry `k`, its panel open.
                      pin: (k, stop) => {
                        change((r, at) => insertEntries(r, at(k), [stationEntry(stop)]));
                        setOpen(ahead ? null : k + 1);
                      },
                      dropLine: (k) => change((r, at) => dropLine(r, at(k))),
                      addAfter: (k) => setSheet({ after: k }),
                      add: () => setSheet({ after: entries.length - 1 }),
                      later: () => change((r) => movedBy(r, 60)),
                      ...(ahead ? {} : { again: () => void planAgain(trip) }),
                    }),
                  }
            }
          />
        </>
      }

      {sheet && (
        <AddSheet
          key={sheet.after < 0 ? 'start' : 'after'}
          title={
            sheet.after < 0
              ? t('whereStart')
              : entries.length === 1
                ? t('whereTo')
                : t('addAfterStop', { stop: entries[sheet.after]?.w.name ?? '' })
          }
          after={entries[sheet.after]?.w}
          next={entries[sheet.after + 1]?.w}
          first={sheet.after === entries.length - 1 ? entries[0]?.w : undefined}
          onward={onward}
          onPick={pick}
          onClose={closeSheet}
        />
      )}
      {prices && isPlanned(trip) && (
        <ShareSheet trip={trip} name={name} part={prices} onClose={closePrices} />
      )}
    </main>
  );
}
