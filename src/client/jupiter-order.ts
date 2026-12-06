// The Jupiter order client (roadmap R0.7), browser, keyless: `GET /swap/v2/order` WITHOUT a taker, so it is a quote only
// and carries no wallet address. The browser's own IP is what Jupiter limits, so the client paces itself (10 at once, then one
// a second: see UPSTREAM.jupiter.orderPacing for where the numbers come from) and it stops when the response headers say the
// window is used up. Only the exact answer HTTP 400
// "Failed to get quotes" is a verdict ("no quote"); every other failure is a typed transient or input error (X6).
import * as z from 'zod/mini';

import { isMint } from '@core/address';
import { UPSTREAM } from '@core/constants';
import { backoffMs, createTokenBucket, withRetry } from '@core/flow';
import { parseJson, retryAfterMs, sendOnce } from '@core/http';
import type { UpstreamIo } from '@core/io';
import { fromJsonDouble, parseU64, tryParseDecimal, tryParseU64, type Decimal } from '@core/money';
import { UpstreamError } from '@core/upstream-error';

const NAME = 'jupiter-order';
const NO_QUOTE_MESSAGE = 'Failed to get quotes';
const u64String = z.string().check(z.refine((s) => tryParseU64(s) !== undefined, { error: 'not a u64' }));

const orderSchema = z.object({
  inAmount: u64String,
  outAmount: u64String,
  priceImpactPct: z.union([z.string(), z.number()]),
  router: z.string(),
});

export type OrderOutcome =
  | {
      readonly kind: 'ok';
      readonly inAmount: bigint;
      readonly outAmount: bigint;
      /** As Jupiter reports it (a percent, possibly negative); a JSON number is converted through its shortest string. */
      readonly priceImpactPct: Decimal;
      readonly router: string;
      /** When the quote was taken (the injected clock). */
      readonly quotedAt: number;
    }
  | { readonly kind: 'noQuote' };

export interface OrderRequest {
  readonly inputMint: string;
  readonly outputMint: string;
  readonly amount: bigint;
}

export function createJupiterOrderClient(options: { readonly io: UpstreamIo; readonly origin?: string; readonly pacing?: { perSecond: number; burst: number } }) {
  const { io } = options;
  const origin = options.origin ?? UPSTREAM.jupiter.origin;
  const pacing = createTokenBucket(io, options.pacing ?? UPSTREAM.jupiter.orderPacing);
  let blockedUntil = 0;

  async function order(request: OrderRequest): Promise<OrderOutcome> {
    if (!isMint(request.inputMint) || !isMint(request.outputMint) || request.amount <= 0n) throw new UpstreamError(NAME, 'validation');
    const url = `${origin}/swap/v2/order?${new URLSearchParams({ inputMint: request.inputMint, outputMint: request.outputMint, amount: request.amount.toString() })}`;
    const deadlineAt = io.clock.now() + UPSTREAM.callDeadlineMs;
    return withRetry(io, {
      deadlineAt,
      maxAttempts: 2,
      delayMs: (error) => (error.code === 'unavailable' || error.code === 'timeout' || error.code === 'network' ? backoffMs({ attempt: 1, baseMs: 500, capMs: 500, jitter: UPSTREAM.jitter, random: io.random }) : null),
      onRetry: (error, attempt, waitMs) => io.log({ upstream: NAME, event: 'retry', code: error.code, attempt, waitMs }),
      run: async (attempt): Promise<OrderOutcome> => {
        const blockedFor = blockedUntil - io.clock.now();
        if (blockedFor > 0) throw new UpstreamError(NAME, 'rate_limited', { retryAfterMs: blockedFor });
        if (!(await pacing.acquire(deadlineAt))) throw new UpstreamError(NAME, 'rate_limited', { retryAfterMs: 2_000 });
        const raw = await sendOnce(io, NAME, url, { method: 'GET', headers: { accept: 'application/json' } }, { timeoutMs: UPSTREAM.jupiter.timeoutMs, maxBytes: 1_000_000 });
        io.log({ upstream: NAME, event: 'attempt', status: raw.status, attempt });
        // The window is used up (or we were told to stop): wait for the reset before the next request.
        const wait = retryAfterMs(raw.headers, io.clock.now());
        // `x-ratelimit-remaining` is signed: 0 or negative means the window is used up. Two left is close enough to stop.
        const remaining = raw.headers.get('x-ratelimit-remaining');
        const nearlyUsedUp = remaining !== null && /^-?\d{1,6}$/.test(remaining) && parseInt(remaining, 10) <= 2;
        if (raw.status === 429 || (nearlyUsedUp && wait !== undefined)) blockedUntil = io.clock.now() + (wait ?? 2_000);
        if (raw.status === 429) throw new UpstreamError(NAME, 'rate_limited', { status: 429, ...(wait === undefined ? {} : { retryAfterMs: wait }) });
        if (raw.status >= 500) throw new UpstreamError(NAME, 'unavailable', { status: raw.status });
        if (raw.status === 400) {
          const body = parseJson(NAME, raw.text, 400);
          if (typeof body === 'object' && body !== null && (body as { error?: unknown }).error === NO_QUOTE_MESSAGE) return { kind: 'noQuote' };
          throw new UpstreamError(NAME, 'validation', { status: 400 });
        }
        if (raw.status !== 200) throw new UpstreamError(NAME, raw.status === 404 ? 'not_found' : raw.status === 401 || raw.status === 403 ? 'forbidden' : 'malformed_response', { status: raw.status });
        const parsed = z.safeParse(orderSchema, parseJson(NAME, raw.text, 200));
        if (!parsed.success) throw new UpstreamError(NAME, 'malformed_response', { status: 200 });
        const impact = typeof parsed.data.priceImpactPct === 'number' ? safeDouble(parsed.data.priceImpactPct) : tryParseDecimal(parsed.data.priceImpactPct);
        if (impact === undefined) throw new UpstreamError(NAME, 'malformed_response', { status: 200 });
        return { kind: 'ok', inAmount: parseU64(parsed.data.inAmount), outAmount: parseU64(parsed.data.outAmount), priceImpactPct: impact, router: parsed.data.router, quotedAt: io.clock.now() };
      },
    });
  }

  return { order };
}

function safeDouble(value: number): Decimal | undefined {
  try {
    return fromJsonDouble(value).value;
  } catch {
    return undefined;
  }
}

export type JupiterOrderClient = ReturnType<typeof createJupiterOrderClient>;
