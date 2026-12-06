// The CoinGecko circuit breaker (SPEC 11, v1.3.2; roadmap R5.3 builds the degraded app on it). Two pure pieces:
// `classifyCoinGeckoResponse` decides what an answer means, from the recorded patterns held as data in the constants;
// `createBreaker` counts consecutive counted failures within a window, asks for the fixed health probe before opening,
// and recovers through the same probe. Time comes from the injected clock. State is per serverless instance (design check).
import { BREAKER } from './constants';
import type { Clock } from './io';
import type { UpstreamErrorCode } from './upstream-error';

export type Classification =
  | { readonly kind: 'ok' }
  | { readonly kind: 'failure'; readonly code: UpstreamErrorCode; readonly counted: boolean };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** CoinGecko puts its error in `status.error_code` and `status.error_message`. */
function errorBody(body: unknown): { code: number | undefined; message: string } {
  const status = isRecord(body) ? body['status'] : undefined;
  if (!isRecord(status)) return { code: undefined, message: '' };
  const code = status['error_code'];
  const message = status['error_message'];
  return { code: typeof code === 'number' ? code : undefined, message: typeof message === 'string' ? message : '' };
}

/**
 * What an HTTP answer means for the breaker. Counted: a 401 whose body is an authentication failure (error_code 10002, or a
 * message starting "Requests without API key"), 403, 5xx. Never counted: 429, 400, 404, a 401 with error_code 10005, any
 * other 401 message (a validation error). A 401 that matches no recorded pattern is counted only when it answers the
 * breaker's own probe.
 */
export function classifyCoinGeckoResponse(status: number, body: unknown, options: { readonly isProbe: boolean }): Classification {
  if (status >= 200 && status < 300) return { kind: 'ok' };
  if (status === 429) return { kind: 'failure', code: 'rate_limited', counted: false };
  if (status === 404) return { kind: 'failure', code: 'not_found', counted: false };
  if (status === 400) return { kind: 'failure', code: 'validation', counted: false };
  if (status === 403) return { kind: 'failure', code: 'forbidden', counted: BREAKER.counted.statuses.includes(403) };
  if (status >= BREAKER.counted.statusRanges[0].from && status <= BREAKER.counted.statusRanges[0].to) return { kind: 'failure', code: 'unavailable', counted: true };
  if (status === 401) {
    const { code, message } = errorBody(body);
    const auth = BREAKER.counted.authentication401;
    if ((code !== undefined && auth.errorCodes.some((c) => c === code)) || auth.messagePrefixes.some((p) => message.startsWith(p))) return { kind: 'failure', code: 'unauthorized', counted: true };
    if (code !== undefined && BREAKER.never.errorCodes401.some((c) => c === code)) return { kind: 'failure', code: 'plan_restricted', counted: false };
    return options.isProbe ? { kind: 'failure', code: 'unauthorized', counted: true } : { kind: 'failure', code: 'validation', counted: false };
  }
  return { kind: 'failure', code: 'malformed_response', counted: false };
}

export interface Breaker {
  isOpen(): boolean;
  /** Open and the recovery probe is due. */
  probeDue(): boolean;
  /** A call succeeded: the run of failures ends. */
  recordSuccess(): void;
  /** A call ended in a counted failure. True when the threshold is reached: the caller must run the probe before opening. */
  recordCountedFailure(): boolean;
  /** The probe's verdict: healthy closes the breaker, a failed probe opens it. */
  recordProbe(healthy: boolean): void;
}

export function createBreaker(io: { clock: Clock }, config: { consecutiveFailures: number; windowMs: number; probeIntervalMs: number } = BREAKER): Breaker {
  let failures: number[] = [];
  let open = false;
  let nextProbeAt = 0;
  return {
    isOpen: () => open,
    probeDue: () => open && io.clock.now() >= nextProbeAt,
    recordSuccess() {
      failures = [];
    },
    recordCountedFailure() {
      const now = io.clock.now();
      failures = [...failures.filter((t) => now - t <= config.windowMs), now];
      return failures.length >= config.consecutiveFailures;
    },
    recordProbe(healthy) {
      failures = [];
      open = !healthy;
      nextProbeAt = healthy ? 0 : io.clock.now() + config.probeIntervalMs;
    },
  };
}
