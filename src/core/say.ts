// How a train and a length of time are said, the same everywhere: the line, the cards,
// notifications, the calendar (0.69.0: "IC 817" there, IC8 on the screen).
import type { Section } from './model';

/** "R62", "IC3"; numeric lines with their category: "CC 63" (cog), "PB 2461" (cable car). */
export const badge = (s: Pick<Section, 'line' | 'category' | 'number'>) =>
  s.line && /[A-Za-z]/.test(s.line)
    ? s.line
    : [s.category, s.line ?? s.number].filter(Boolean).join(' ');

/** Where a ride is boarded or left: a platform, or a bus's stand (0.71.0). */
export const platformKey = (mode?: string) => (mode === 'bus' ? 'stand' : 'platform');

/** "45 min", from an hour "1h45". */
export const duration = (min: number) =>
  min < 60 ? `${min} min` : `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}`;
