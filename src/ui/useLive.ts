// The live state of a trip, ticking with the clock, and the one place that asks for it
// (`LiveWatch`, app-wide since 0.68.0): live calls for the train you are on (and the next one
// shortly before it leaves: journeysToWatch) every 2 min while the page is visible.
import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { expectedArrival, journeysToWatch, liveState } from '../core/live';
import type { JourneyStatus } from '../core/ojp/journey';
import { hasLive, journeyQueryOf } from '../core/ojp/request';
import { isLive, isPlanned, type PlannedTrip as Trip } from '../core/trip';
import { loadLive, saveLive } from '../io/liveAnswers';
import { fetchJourney, ojpConfigured } from '../io/ojp';
import { useTrips } from '../trips';
import { refreshNow, useNow } from './useNow';

const POLL_MS = 120_000;

/** Live answers, shared by every screen: each sees the same delays. */
export const useLiveStatus = create<{
  status: Map<string, JourneyStatus>;
  /** The journeys `fetchedAt` and `failed` are about. */
  watch: string;
  fetchedAt: number | null;
  failed: boolean;
  /** The answers kept on the device are in. */
  loaded: boolean;
}>()(() => ({ status: new Map(), watch: '', fetchedAt: null, failed: false, loaded: false }));

/**
 * The last answers of the trip under way, kept on the device (0.68.0: a train ridden late was on
 * time again once it was no longer asked about, and after a restart a missed change was made).
 */
export async function loadLiveStatus(): Promise<void> {
  const kept = await loadLive();
  useLiveStatus.setState((s) => ({ status: new Map([...kept, ...s.status]), loaded: true }));
}

/** The trips under way now, with what live data says of their arrival. */
function underWay(now: number, status: Map<string, JourneyStatus>): Trip[] {
  return useTrips
    .getState()
    .trips.filter(isPlanned)
    .filter((t) => isLive(t, now, expectedArrival(t.chain.connections, status)));
}

const journeysOf = (trips: Trip[]) =>
  new Set(
    trips.flatMap((t) =>
      t.chain.connections.flatMap((c) => c.sections.flatMap((s) => s.journey ?? [])),
    ),
  );

/** Asks for the trains of every trip under way, whatever screen is open. Renders nothing. */
export function LiveWatch() {
  const now = useNow();
  const trips = useTrips((s) => s.trips);
  const { status, loaded } = useLiveStatus();
  const watch = useMemo(
    () =>
      trips && loaded
        ? [
            ...new Set(
              underWay(now, status).flatMap((t) =>
                journeysToWatch(liveState(t.chain.connections, now, status), now).filter(hasLive),
              ),
            ),
          ].join('|')
        : '',
    [trips, loaded, now, status],
  );

  useEffect(() => {
    // "Live at" and "not updated" describe the trains watched now, not an earlier trip's.
    if (useLiveStatus.getState().watch !== watch)
      useLiveStatus.setState({ watch, fetchedAt: null, failed: false });
    if (!watch || !ojpConfigured()) return;
    const ctrl = new AbortController();
    const poll = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        // One train's answer failing does not throw away the other's.
        const settled = await Promise.allSettled(
          watch.split('|').map(async (j) => {
            const q = journeyQueryOf(j);
            return q ? ([j, await fetchJourney(q, ctrl.signal)] as const) : null;
          }),
        );
        if (ctrl.signal.aborted) return;
        if (settled.every((x) => x.status === 'rejected')) throw new Error('live');
        const got = settled.map((x) => (x.status === 'fulfilled' ? x.value : null));
        // The trains of the trips under way keep their last answer, ridden or not; the rest go.
        const old = useLiveStatus.getState().status;
        const mine = journeysOf(underWay(Date.now(), old));
        const next = new Map([...old].filter(([j]) => mine.has(j)));
        for (const g of got) if (g) next.set(g[0], g[1]);
        useLiveStatus.setState({ status: next, fetchedAt: Date.now(), failed: false });
        void saveLive(next);
      } catch {
        if (!ctrl.signal.aborted) useLiveStatus.setState({ failed: true });
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        refreshNow();
        void poll();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      ctrl.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [watch]);
  return null;
}

/** `trip` only while it is under way; what `LiveWatch` asked for, as its state now. */
export function useLive(trip: Trip | undefined) {
  const now = useNow();
  const { status, fetchedAt, failed } = useLiveStatus();
  const state = useMemo(
    () => (trip ? liveState(trip.chain.connections, now, status) : undefined),
    [trip, now, status],
  );
  return { state, now, fetchedAt, failed };
}
