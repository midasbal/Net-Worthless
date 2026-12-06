// Small pure pieces of the upstream clients (roadmap R0.7): retry with a deadline, a token bucket, single-flight.
// All time comes from the injected clock and sleep, all randomness from the injected random source.
import type { Clock, Random, Sleep } from './io';
import { UpstreamError } from './upstream-error';

/** Exponential backoff with jitter: base x 2^(attempt-1), capped, then +-jitter. */
export function backoffMs(input: { attempt: number; baseMs: number; capMs: number; jitter: number; random: Random }): number {
  const raw = Math.min(input.capMs, input.baseMs * 2 ** (input.attempt - 1));
  return Math.round(raw * (1 + (input.random() * 2 - 1) * input.jitter));
}

export interface RetryOptions<T> {
  /** Epoch milliseconds after which no further wait is started. */
  readonly deadlineAt: number;
  readonly maxAttempts: number;
  /** One attempt: returns the value or throws an UpstreamError. */
  readonly run: (attempt: number) => Promise<T>;
  /** The wait before the next attempt, or null to stop and report this error. */
  readonly delayMs: (error: UpstreamError, attempt: number) => number | null;
  readonly onRetry?: (error: UpstreamError, attempt: number, waitMs: number) => void;
}

/** Runs `run`, retrying UpstreamErrors that `delayMs` accepts, never waiting past the deadline. Other errors pass through. */
export async function withRetry<T>(io: { clock: Clock; sleep: Sleep }, options: RetryOptions<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await options.run(attempt);
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      const wait = options.delayMs(error, attempt);
      if (wait === null || attempt >= options.maxAttempts || io.clock.now() + wait > options.deadlineAt) throw error;
      options.onRetry?.(error, attempt, wait);
      await io.sleep(wait);
    }
  }
}

export interface TokenBucket {
  /** Takes one token, waiting for it if the deadline allows; false when it cannot be had in time. */
  acquire(deadlineAt: number): Promise<boolean>;
}

/** A per-instance limiter: `perSecond` tokens a second, at most `burst` stored. */
export function createTokenBucket(io: { clock: Clock; sleep: Sleep }, config: { perSecond: number; burst: number }): TokenBucket {
  let tokens = config.burst;
  let last = io.clock.now();
  const refill = () => {
    const now = io.clock.now();
    tokens = Math.min(config.burst, tokens + ((now - last) / 1000) * config.perSecond);
    last = now;
  };
  return {
    async acquire(deadlineAt) {
      for (;;) {
        refill();
        if (tokens >= 1) {
          tokens -= 1;
          return true;
        }
        const wait = Math.ceil(((1 - tokens) / config.perSecond) * 1000);
        if (io.clock.now() + wait > deadlineAt) return false;
        await io.sleep(wait);
      }
    },
  };
}

/** Identical calls that are in flight at the same time share one promise (R0.7). */
export function createSingleFlight(): <T>(key: string, run: () => Promise<T>) => Promise<T> {
  const inFlight = new Map<string, Promise<unknown>>();
  return <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const existing = inFlight.get(key);
    if (existing) return existing as Promise<T>;
    const started = run().finally(() => inFlight.delete(key));
    inFlight.set(key, started);
    return started;
  };
}
