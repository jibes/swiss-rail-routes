// A change of a trip under way (0.62.0): the rest from where you are, with the change made on it,
// one per trip, planned by `RestApply` and then the trip's; and the connections found for that
// rest, which the options strip offers (0.68.0).
import { create } from 'zustand';
import type { LiveState } from '../core/live';
import type { Tour } from '../core/model';
import type { PlanResult } from '../core/planner/plan';
import { remainingRoute, replanPoint, type ReplanPoint } from '../core/replan';
import type { PlannedTrip } from '../core/trip';

export interface RestDraft {
  /** Where you are: the rest starts there, fixed. */
  point: ReplanPoint;
  route: Tour;
  /** The live state, time and trip version it began with: cut again at saving. */
  opened: { state: LiveState; now: number; version?: number };
}

interface Drafts {
  drafts: Record<string, RestDraft>;
  set: (id: string, d: RestDraft) => void;
  discard: (id: string) => void;
  /** The last plan of each trip's rest, with the stations it is for (`optionsKey`), and when. */
  plans: Record<string, { key: string; result: PlanResult; at: number }>;
  planned: (id: string, key: string, result: PlanResult) => void;
}

export const useRestDrafts = create<Drafts>((set) => ({
  drafts: {},
  set: (id, d) => set((s) => ({ drafts: { ...s.drafts, [id]: d } })),
  discard: (id) =>
    set((s) => {
      const { [id]: _, ...rest } = s.drafts;
      return { drafts: rest };
    }),
  plans: {},
  planned: (id, key, result) =>
    set((s) => ({ plans: { ...s.plans, [id]: { key, result, at: Date.now() } } })),
}));

/**
 * The rest from where you are now: once a train has left (0.68.0: before that nothing is behind
 * you, and the trip is edited whole), until you have arrived; else null.
 */
export function restDraft(trip: PlannedTrip, state: LiveState, now: number): RestDraft | null {
  if (state.phase !== 'riding' && state.phase !== 'waiting') return null;
  return draftAt(trip, state, now);
}

/** The same also before the first train, by its timetable: to look for another when it is late. */
export function draftAt(trip: PlannedTrip, state: LiveState, now: number): RestDraft | null {
  const p = replanPoint(trip, state, now);
  if (!p) return null;
  const plan = state.rides[0]?.stops[0]?.depPlan;
  const point =
    state.phase === 'before' && plan !== undefined ? { ...p, at: Math.max(now, plan) } : p;
  return {
    point,
    route: remainingRoute(trip, point),
    opened: { state, now, version: trip.version },
  };
}
