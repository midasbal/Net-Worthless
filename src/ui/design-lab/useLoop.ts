'use client';

// The one bit of script the heroes' loops need: a phase that steps through `durations` and starts again. Still (the final phase)
// when motion is off; with the system's reduced-motion setting nothing steps and the stylesheet shows every final state.
import { useEffect, useState } from 'react';

export const reducedMotion = (): boolean => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** `durations` must be a constant: phase i lasts durations[i]. */
export function useLoop(run: boolean, durations: readonly number[]): number {
  const last = durations.length - 1;
  const [phase, setPhase] = useState(0);
  useEffect(() => {
    if (!run || reducedMotion()) return;
    const timer = setTimeout(() => setPhase((p) => (p >= last ? 0 : p + 1)), durations[phase]);
    return () => clearTimeout(timer);
  }, [run, phase, durations, last]);
  return run ? phase : last;
}
