// The last live answers of the trips under way, kept on the device (`srr.live.v1`): a cache that
// is replaced at every answer, never synced; storage that cannot be read gives none.
import { get, set } from 'idb-keyval';
import type { JourneyStatus } from '../core/ojp/journey';

const LIVE = 'srr.live.v1';

export async function loadLive(): Promise<[string, JourneyStatus][]> {
  try {
    const raw = await get<unknown>(LIVE);
    return Array.isArray(raw)
      ? raw.filter(
          (x): x is [string, JourneyStatus] =>
            Array.isArray(x) &&
            typeof x[0] === 'string' &&
            Array.isArray((x[1] as JourneyStatus | undefined)?.calls),
        )
      : [];
  } catch {
    return [];
  }
}

export const saveLive = (status: Map<string, JourneyStatus>): Promise<void> =>
  set(LIVE, [...status]).catch(() => undefined);
