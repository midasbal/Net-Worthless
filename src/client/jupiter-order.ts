// The Jupiter order client (roadmap R0.7), browser, keyless: `GET /swap/v2/order` WITHOUT a taker, so it is a quote only
// and carries no wallet address. The browser's own IP is what Jupiter limits, so the client paces itself: the answers' rate-limit
// headers drive it, the documented limit (30 per 60 s) is the fallback when they are absent or unreadable (`createWindowPacer`,
// UPSTREAM.jupiter.orderPacing). Two exact HTTP 400 answers are verdicts: "Failed to get quotes" (no quote) and "Insufficient
// liquidity" (not this much at once; Jupiter names what it could take). Neither is in Jupiter's documentation; both are recorded.
// Every other failure is a typed transient or input error (X6).
import * as z from 'zod/mini';

import { isMint } from '@core/address';
import { THRESHOLDS, UPSTREAM, WRAPPED_SOL_MINT } from '@core/constants';
import { backoffMs, createWindowPacer, withRetry, type WindowPacerConfig } from '@core/flow';
import { parseJson, sendOnce } from '@core/http';
import type { UpstreamIo } from '@core/io';
import { div, fromBaseUnits, fromInteger, fromJsonDouble, parseDecimal, parseU64, tryParseDecimal, tryParseU64, type Decimal } from '@core/money';
import { UpstreamError } from '@core/upstream-error';

const NAME = 'jupiter-order';
const NO_QUOTE_MESSAGE = 'Failed to get quotes';
const TOO_MUCH_MESSAGE = 'Insufficient liquidity';
const u64String = z.string().check(z.refine((s) => tryParseU64(s) !== undefined, { error: 'not a u64' }));

const orderSchema = z.object({
  inAmount: u64String,
  outAmount: u64String,
  /** Percentage points (the documented field). */
  priceImpact: z.optional(z.number()),
  /** The same as a fraction; documented as deprecated. Read only when the other is absent. */
  priceImpactPct: z.optional(z.union([z.string(), z.number()])),
  router: z.string(),
  /** Jupiter's own valuations of the two sides, in dollars. Read apart (`jupiterValue`): a bad one is no fact, never a failed quote. */
  inUsdValue: z.optional(z.unknown()),
  outUsdValue: z.optional(z.unknown()),
});
const partialSchema = z.object({ info: z.object({ partialInAmount: u64String, partialOutAmount: u64String }) });

export type OrderOutcome =
  | {
      readonly kind: 'ok';
      readonly inAmount: bigint;
      readonly outAmount: bigint;
      /**
       * A signed FRACTION: -0.5958 is 59.58 % less than market value. Null when Jupiter says the whole value is lost on a quote
       * that does pay (seen on partial amounts): not a usable figure.
       */
      readonly priceImpact: Decimal | null;
      readonly router: string;
      /** When the quote was taken (the injected clock). */
      readonly quotedAt: number;
      /** Jupiter's valuation of what was sold, in dollars: null when absent, not a number, zero (it answers zero for what it does not price), negative or absurd. */
      readonly inputValueUsd: Decimal | null;
      /** The SOL price that Jupiter's valuation of the SOL it pays implies; null when either figure cannot be read. */
      readonly impliedSolUsd: Decimal | null;
    }
  | {
      readonly kind: 'noQuote';
      /** Jupiter said "Insufficient liquidity": there is a market, just not for this much. Never the same as no quote. */
      readonly tooMuch: boolean;
      /** With it, how much of the amount Jupiter could take, and for what; null if it did not say usably. */
      readonly partial: { readonly inAmount: bigint; readonly outAmount: bigint } | null;
    };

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
          const message = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
          if (message === NO_QUOTE_MESSAGE) return { kind: 'noQuote', tooMuch: false, partial: null };
          if (message === TOO_MUCH_MESSAGE) return { kind: 'noQuote', tooMuch: true, partial: partialOf(body, request.amount) };
          throw new UpstreamError(NAME, 'validation', { status: 400 });
        }
        if (raw.status !== 200) throw new UpstreamError(NAME, raw.status === 404 ? 'not_found' : raw.status === 401 || raw.status === 403 ? 'forbidden' : 'malformed_response', { status: raw.status });
        const parsed = z.safeParse(orderSchema, parseJson(NAME, raw.text, 200));
        if (!parsed.success) throw new UpstreamError(NAME, 'malformed_response', { status: 200 });
        const impact = impactOf(parsed.data);
        if (impact === undefined) throw new UpstreamError(NAME, 'malformed_response', { status: 200 });
        const outAmount = parseU64(parsed.data.outAmount);
        const paid = jupiterValue(parsed.data.outUsdValue);
        const impliedSolUsd = request.outputMint === WRAPPED_SOL_MINT && paid && outAmount > 0n ? div(paid, fromBaseUnits(outAmount, 9)) : null;
        return { kind: 'ok', inAmount: parseU64(parsed.data.inAmount), outAmount, priceImpact: outAmount > 0n && impact.lte(TOTAL_LOSS) ? null : impact, router: parsed.data.router, quotedAt: io.clock.now(), inputValueUsd: jupiterValue(parsed.data.inUsdValue) ?? null, impliedSolUsd };
      },
    });
  }

  return { order };
}

const TOTAL_LOSS = fromInteger(-1n);

/** The impact as a fraction; undefined when the answer carries none that can be read. */
function impactOf(data: z.infer<typeof orderSchema>): Decimal | undefined {
  if (data.priceImpact !== undefined) {
    const points = safeDouble(data.priceImpact);
    return points && div(points, fromInteger(100n));
  }
  if (typeof data.priceImpactPct === 'number') return safeDouble(data.priceImpactPct);
  return data.priceImpactPct === undefined ? undefined : tryParseDecimal(data.priceImpactPct);
}

/** What an "Insufficient liquidity" answer says could be taken: only a real part of what was asked. */
function partialOf(body: unknown, asked: bigint): { inAmount: bigint; outAmount: bigint } | null {
  const parsed = z.safeParse(partialSchema, body);
  if (!parsed.success) return null;
  const inAmount = parseU64(parsed.data.info.partialInAmount);
  return inAmount > 0n && inAmount < asked ? { inAmount, outAmount: parseU64(parsed.data.info.partialOutAmount) } : null;
}

const VALUE_MAX = parseDecimal(THRESHOLDS.jupiterValueMaxUsd);
/** One of Jupiter's dollar valuations: a positive finite number below an absurd ceiling, else nothing (never estimated). */
function jupiterValue(value: unknown): Decimal | undefined {
  if (typeof value !== 'number' || !(value > 0)) return undefined;
  const usd = safeDouble(value);
  return usd && usd.lt(VALUE_MAX) ? usd : undefined;
}

function safeDouble(value: number): Decimal | undefined {
  try {
    return fromJsonDouble(value).value;
  } catch {
    return undefined;
  }
}

export type JupiterOrderClient = ReturnType<typeof createJupiterOrderClient>;
