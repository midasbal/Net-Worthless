// Long pure work written as a generator, so the same code runs straight through (tests, server) or in steps that give the browser
// a turn between them. Used by the wallet reader and the batch planner.

/** Runs the work without stopping. */
export function runToEnd<T>(steps: Generator<unknown, T, void>): T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** Runs the same work, awaiting `pause` at every place it may be interrupted; `onStep` sees what the work says there. */
export async function runPausing<Y, T>(steps: Generator<Y, T, void>, pause: () => Promise<void>, onStep?: (value: Y) => void): Promise<T> {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    onStep?.(step.value);
    await pause();
  }
}
