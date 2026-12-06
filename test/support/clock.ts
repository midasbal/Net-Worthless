import type { Clock } from '@core/io';

/** A clock that always returns the same instant (epoch milliseconds). */
export const fixedClock = (epochMs: number): Clock => ({ now: () => epochMs });
