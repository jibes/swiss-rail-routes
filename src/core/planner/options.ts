// The connections offered for a trip: every one worth taking, and those before the first shown.
// Pure: the planner (or the app's cached ask) is injected.
import type { Tour } from '../model';
import { changesOf, dayOf, zurichTime } from '../trip';
import { expectedArr, expectedDep, MIN, ms } from './connection';
import type { PlannedChain, PlanResult } from './plan';

const troubles = (c: PlannedChain) => c.warnings.filter((w) => w.severity !== 'info').length;

/** When a chain is expected to leave: a late train can still be caught (0.70.0). */
export const leavesAt = (c: PlannedChain): number =>
  ms(c.connections[0] ? expectedDep(c.connections[0]) : c.dep);

/** When it is expected to arrive, the same way. */
export const arrivesAt = (c: PlannedChain): number => {
  const last = c.connections.at(-1);
  return ms(last ? expectedArr(last) : c.arr);
};

/**
 * Nobody would take `c`, by the times expected (0.72.0: a TGV 89 min late was compared as on
 * time): `d` leaves later and arrives no later, at each stay too (an earlier train
 * to a stay is more time there), with no more changes or warnings.
 */
const beats = (d: PlannedChain, c: PlannedChain) =>
  leavesAt(d) > leavesAt(c) &&
  arrivesAt(d) <= arrivesAt(c) &&
  d.connections.every((x, i) => {
    const y = c.connections[i];
    return !y || ms(expectedArr(x)) <= ms(expectedArr(y));
  }) &&
  changesOf(d.connections) <= changesOf(c.connections) &&
  troubles(d) <= troubles(c);

export const unbeaten = (list: PlannedChain[]): PlannedChain[] =>
  list.filter((c) => !list.some((d) => beats(d, c)));

const byDep = (a: PlannedChain, b: PlannedChain) => ms(a.dep) - ms(b.dep);

/**
 * Every departure found, each by its best chain, but for those another beats (0.70.0: only the
 * best, the earliest and the latest were offered, so Zürich–Bern lacked the 10:32 between the
 * 10:06 and the 11:02, and no arrow led to it); the best-scored one recommended. By departure.
 */
export function pickOptions(
  chains: PlannedChain[],
  /** Arrive by: of equally good ones, the one leaving last (not an hour early). */
  late = false,
): Pick<PlanResult, 'options' | 'recommended'> {
  if (!chains.length) return {};
  const tie = (a: PlannedChain, b: PlannedChain) => (late ? leavesAt(b) - leavesAt(a) : 0);
  const perStart = new Map<number, PlannedChain>();
  for (const c of [...chains].sort((a, b) => a.score - b.score || tie(a, b)))
    if (!perStart.has(ms(c.dep))) perStart.set(ms(c.dep), c);
  // By score still: the map keeps the order.
  const recommended = [...perStart.values()][0]!;
  const options = unbeaten([...perStart.values()]);
  if (!options.includes(recommended)) options.push(recommended);
  return { recommended, options: options.sort(byDep) };
}

/** How far back the connections before the first are looked for, in turn; then from midnight. */
const BACK_MIN = [120, 360];
/** Plans asked at most to fill the way up to the first (six connections each). */
const FILL_MAX = 8;

/**
 * The trip's connections that day before `edge`, without a gap up to it (0.70.0: one plan from
 * 2 h before said "none" where the one before had left 2 h 20 earlier, and on a busy line jumped
 * over the hour between). Never from before `least`. None: no `options`.
 */
export async function planEarlier(
  tour: Tour,
  edge: number,
  least: number,
  ask: (t: Tour) => Promise<PlanResult>,
): Promise<PlanResult> {
  const from = Math.max(least, zurichTime(tour.date, '00:00'));
  const hm = (t: number) =>
    new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Europe/Zurich',
      hour: '2-digit',
      minute: '2-digit',
    }).format(t);
  const at = (t: number) => ask({ ...tour, anchor: { departAt: hm(t) } });
  const before = (c: PlannedChain) =>
    ms(c.dep) < edge && leavesAt(c) >= least && dayOf(ms(c.dep)) === tour.date;
  let r: PlanResult = { relaxed: [] };
  for (const back of [...BACK_MIN, Infinity]) {
    const start = Math.max(from, edge - back * MIN);
    r = await at(start);
    if (r.options?.some(before) || start === from) break;
  }
  const found = new Map<number, PlannedChain>();
  let next = r;
  for (let i = 0; i < FILL_MAX; i++) {
    const last = Math.max(0, ...(next.options ?? []).map((c) => ms(c.dep)));
    const isNew = !found.has(last);
    for (const c of next.options ?? []) if (!found.has(ms(c.dep))) found.set(ms(c.dep), c);
    if (!last || !isNew || last + MIN >= edge) break;
    next = await at(last + MIN);
  }
  const options = unbeaten([...found.values()])
    .filter(before)
    .sort(byDep);
  return { ...r, options: options.length ? options : undefined, recommended: undefined };
}
