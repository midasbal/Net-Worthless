// The Jupiter order client (roadmap R0.7), browser, keyless: `GET /swap/v2/order` WITHOUT a taker, so it is a quote only
// and carries no wallet address. The browser's own IP is what Jupiter limits, so the client paces itself: the answers' rate-limit
// headers drive it, the documented limit (30 per 60 s) is the fallback when they are absent or unreadable (`createWindowPacer`,
// UPSTREAM.jupiter.orderPacing). Only the exact answer HTTP 400
// "Failed to get quotes" is a verdict ("no quote"); every other failure is a typed transient or input error (X6).
import * as z from 'zod/mini';

import { isMint } from '@core/address';
import { UPSTREAM } from '@core/constants';
import { backoffMs, createWindowPacer, withRetry, type WindowPacerConfig } from '@core/flow';
import { parseJson, sendOnce } from '@core/http';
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

export function createJupiterOrderClient(options: { readonly io: UpstreamIo; readonly origin?: string; readonly pacing?: WindowPacerConfig; readonly maxWaitMs?: number }) {
  const { io } = options;
  const origin = options.origin ?? UPSTREAM.jupiter.origin;
  const pacer = createWindowPacer(io, options.pacing ?? UPSTREAM.jupiter.orderPacing);
  const maxWaitMs = options.maxWaitMs ?? UPSTREAM.jupiter.orderMaxWaitMs;

  async function order(request: OrderRequest): Promise<OrderOutcome> {
    if (!isMint(request.inputMint) || !isMint(request.outputMint) || request.amount <= 0n) throw new UpstreamError(NAME, 'validation');
    const url = `${origin}/swap/v2/order?${new URLSearchParams({ inputMint: request.inputMint, outputMint: request.outputMint, amount: request.amount.toString() })}`;
    const deadlineAt = io.clock.now() + UPSTREAM.callDeadlineMs;
    const waitDeadlineAt = io.clock.now() + maxWaitMs;
    return withRetry(io, {
      deadlineAt,
      maxAttempts: 2,
      delayMs: (error) => (error.code === 'unavailable' || error.code === 'timeout' || error.code === 'network' ? backoffMs({ attempt: 1, baseMs: 500, capMs: 500, jitter: UPSTREAM.jitter, random: io.random }) : null),
      onRetry: (error, attempt, waitMs) => io.log({ upstream: NAME, event: 'retry', code: error.code, attempt, waitMs }),
      run: async (attempt): Promise<OrderOutcome> => {
        const paced = await pacer.run(waitDeadlineAt, () => sendOnce(io, NAME, url, { method: 'GET', headers: { accept: 'application/json' } }, { timeoutMs: UPSTREAM.jupiter.timeoutMs, maxBytes: 1_000_000 }));
        if (!paced.ok) throw new UpstreamError(NAME, 'rate_limited', { retryAfterMs: paced.retryAfterMs });
        const raw = paced.value;
        io.log({ upstream: NAME, event: 'attempt', status: raw.status, attempt });
        if (raw.status === 429) throw new UpstreamError(NAME, 'rate_limited', { status: 429 });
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
