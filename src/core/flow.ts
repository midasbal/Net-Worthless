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

// ---- a rate-limit window that learns from the answers (R0.8 carry-over, Jupiter keyless) -------------------------------

export interface WindowPacerConfig {
  /** The limit the provider documents: used whenever the answers carry no readable rate-limit headers. */
  readonly documentedLimit: number;
  readonly documentedWindowMs: number;
  /** Added to a `x-ratelimit-reset` time: the header has a resolution of one second. */
  readonly resetMarginMs: number;
  /** Added to the time our own oldest request ages out of the documented window (the server saw it later than we sent it). */
  readonly sentMarginMs: number;
}

export type PacedResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly retryAfterMs: number };

interface WindowReading {
  readonly remaining: number;
  readonly resetAtMs: number;
}

/**
 * Reads `x-ratelimit-current`, `-remaining` (signed) and `-reset` (epoch seconds). All three must be present and well formed,
 * and the reset must be a time that makes sense on this clock: a browser clock that is minutes off would otherwise make us
 * wait for a time that never comes or send into a closed window. Anything else is "unreadable" (undefined).
 */
export function readRateWindow(headers: Headers, nowMs: number): WindowReading | undefined {
  const current = headers.get('x-ratelimit-current');
  const remaining = headers.get('x-ratelimit-remaining');
  const reset = headers.get('x-ratelimit-reset');
  if (current === null || remaining === null || reset === null) return undefined;
  if (!/^\d{1,6}$/.test(current) || !/^-?\d{1,6}$/.test(remaining) || !/^\d{9,11}$/.test(reset)) return undefined;
  const limit = parseInt(current, 10) + parseInt(remaining, 10);
  const resetAtMs = parseInt(reset, 10) * 1000;
  if (limit < 1 || resetAtMs < nowMs - 2_000 || resetAtMs > nowMs + 70_000) return undefined;
  return { remaining: parseInt(remaining, 10), resetAtMs };
}

export interface WindowPacer {
  /**
   * Waits until a request may go, runs `send` (one at a time, in the order called) and learns the window from the headers of
   * what it returns. `ok: false` says how long to wait when the slot cannot be had before `deadlineAt`.
   */
  run<T extends { readonly status: number; readonly headers: Headers }>(deadlineAt: number, send: () => Promise<T>): Promise<PacedResult<T>>;
}

/**
 * Header-driven pacing with the documented limit as the fallback (never an observed limit). With readable headers, requests
 * go while a slot is left (`x-ratelimit-remaining` above 0), then wait for the reset. Without them (absent, malformed, a clock that makes
 * the reset implausible) the client counts its own requests against the documented sliding window. A 429 blocks further
 * requests until the reset it names, or for a growing delay when it names none. One request is in flight at a time, so the
 * headers of one answer are always known before the next request is decided.
 */
export function createWindowPacer(io: { clock: Clock; sleep: Sleep; random: Random }, config: WindowPacerConfig): WindowPacer {
  let tail: Promise<unknown> = Promise.resolve();
  let reading: WindowReading | undefined;
  let blockedUntil = 0;
  let throttled = 0;
  const sentAt: number[] = [];

  const waitMs = (now: number): number => {
    if (blockedUntil > now) return blockedUntil - now;
    if (reading) return reading.remaining > 0 ? 0 : Math.max(0, reading.resetAtMs + config.resetMarginMs - now);
    while (sentAt.length > 0 && (sentAt[0] ?? 0) <= now - config.documentedWindowMs) sentAt.shift();
    if (sentAt.length < config.documentedLimit) return 0;
    return Math.max(0, (sentAt[sentAt.length - config.documentedLimit] ?? now) + config.documentedWindowMs + config.sentMarginMs - now);
  };

  async function one<T extends { readonly status: number; readonly headers: Headers }>(deadlineAt: number, send: () => Promise<T>): Promise<PacedResult<T>> {
    const wait = waitMs(io.clock.now());
    if (wait > 0) {
      if (io.clock.now() + wait > deadlineAt) return { ok: false, retryAfterMs: wait };
      await io.sleep(wait);
    }
    sentAt.push(io.clock.now());
    if (reading) reading = { ...reading, remaining: reading.remaining - 1 };
    const response = await send();
    const now = io.clock.now();
    reading = readRateWindow(response.headers, now);
    if (response.status === 429) {
      throttled += 1;
      const delay = reading ? Math.max(0, reading.resetAtMs + config.resetMarginMs - now) : backoffMs({ attempt: throttled, baseMs: 2_000, capMs: 30_000, jitter: 0.25, random: io.random });
      blockedUntil = now + delay;
    } else {
      throttled = 0;
    }
    return { ok: true, value: response };
  }

  return {
    run(deadlineAt, send) {
      const result = tail.then(() => one(deadlineAt, send));
      tail = result.catch(() => undefined);
      return result;
    },
  };
}
