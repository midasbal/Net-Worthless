// A Jupiter-like rate limiter for the pacing tests: a pure sliding window, answers carry the three documented headers (or none),
// a request over the limit gets HTTP 429 and is not counted. Time is the test clock; each answer takes `latencyMs`.
import { createJupiterOrderClient } from '@client/jupiter-order';
import { WRAPPED_SOL_MINT } from '@core/constants';

import { fixtureStep, START, testIo } from './upstream';

const QUOTE = fixtureStep('jupiter', 'order-quote-only-xorca').response.body;
const XORCA = 'xorcaYqbXUNz3474ubUMJAdu2xgPsew3rUCe5ughT3N';

export interface WindowSpec {
  readonly limit: number;
  readonly windowMs: number;
  /** Leave the three headers out, or send them with these values. */
  readonly headers: 'full' | 'none' | 'garbled' | 'clock-off';
  readonly latencyMs?: number;
  /** Requests from elsewhere (another tab) already inside the window at the start: how many, and how long ago the last was. */
  readonly maxWaitMs?: number;
  readonly foreign?: { readonly count: number; readonly agoMs: number };
}

export function pacedWallet(spec: WindowSpec) {
  const accepted: number[] = [];
  const state = { throttled: 0 };
  const t: ReturnType<typeof testIo> = testIo(() => step());
  if (spec.foreign) for (let i = 0; i < spec.foreign.count; i += 1) accepted.push(START - spec.foreign.agoMs - (spec.foreign.count - 1 - i) * 10);
  const clock = () => t.clock.now;
  function step() {
    t.advance(spec.latencyMs ?? 50);
    const now = clock();
    while (accepted.length > 0 && (accepted[0] ?? 0) <= now - spec.windowMs) accepted.shift();
    const over = accepted.length >= spec.limit;
    if (!over) accepted.push(now);
    if (over) state.throttled += 1;
    const oldest = accepted[0] ?? now;
    const offset = spec.headers === 'clock-off' ? 600 : 0; // the browser's clock is ten minutes behind the server's
    const headers: Record<string, string> =
      spec.headers === 'none'
        ? {}
        : spec.headers === 'garbled'
          ? { 'x-ratelimit-current': 'a lot', 'x-ratelimit-remaining': '??', 'x-ratelimit-reset': 'soon' }
          : {
              'x-ratelimit-current': String(accepted.length),
              'x-ratelimit-remaining': String(spec.limit - accepted.length),
              'x-ratelimit-reset': String(Math.floor((oldest + spec.windowMs) / 1000) + offset),
            };
    return over ? { status: 429, headers, body: { error: 'Rate limit exceeded' } } : { status: 200, headers, body: QUOTE };
  }
  const order = createJupiterOrderClient({ io: t.io, ...(spec.maxWaitMs === undefined ? {} : { maxWaitMs: spec.maxWaitMs }) });
  const request = { inputMint: XORCA, outputMint: WRAPPED_SOL_MINT, amount: 528_906n };

  /** Values `tokens` wallet tokens one after the other, as the scheduler will; returns when the 30th and the last finished. */
  async function value(tokens: number) {
    const done: number[] = [];
    let waits = 0;
    while (done.length < tokens) {
      try {
        await order.order(request);
        done.push(clock() - START);
      } catch (error) {
        const retry = (error as { code?: string; retryAfterMs?: number }).retryAfterMs;
        if ((error as { code?: string }).code !== 'rate_limited') throw error;
        waits += 1;
        await t.io.sleep(retry ?? 2_000);
        if (waits > 200) throw new Error('never finished');
      }
    }
    return { done, firstThirtyMs: done[Math.min(29, tokens - 1)] ?? 0, allMs: done[tokens - 1] ?? 0, throttled: state.throttled, sleeps: t.sleeps, calls: t.calls.length };
  }
  return { value, order, t, state };
}
