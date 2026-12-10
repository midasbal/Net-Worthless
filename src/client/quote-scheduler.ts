// R2.2, browser side: asks Jupiter for the planned holdings one at a time (planning/R22_DESIGN.md). The order client paces itself
// by the answers' headers; this decides what happens after each answer. Only "Failed to get quotes" is a verdict; everything else
// that is not a quote is an error, asked again once at the end. A 429 is waited out and the same holding is asked again.
import { MARKET_RECORD, THRESHOLDS } from '@core/constants';
import type { QuoteResult } from '@core/domain';
import type { Mint } from '@core/address';
import type { Clock, Sleep } from '@core/io';
import { baseUnits, lamports, ZERO } from '@core/money';
import { sellableLamports, SOL_MINT, transferFeeOn, type QuoteJob, type QuotePlan } from '@core/sellable';
import { UpstreamError } from '@core/upstream-error';

import type { JupiterOrderClient, OrderOutcome } from './jupiter-order';

/** How often one holding is asked again after a 429 before it is left as an error. */
const THROTTLE_TRIES = 5;

export interface QuoteProgress {
  /** Holdings that are asked (skipped ones are not counted). */
  readonly total: number;
  readonly done: number;
  /** Every holding of the plan: skipped, pending or answered. */
  readonly results: ReadonlyMap<Mint, QuoteResult>;
}

export interface QuoteSchedulerDeps {
  readonly order: JupiterOrderClient['order'];
  readonly clock: Clock;
  readonly sleep: Sleep;
}

export function createQuoteScheduler(deps: QuoteSchedulerDeps) {
  /** By mint and amount, with when it was asked. */
  const cache = new Map<string, { readonly result: QuoteResult; readonly at: number }>();

  /** `fresh`: ask Jupiter now (the burn check, R4.2): no cached answer, and an earlier one does not stand in for an error. */
  async function run(plan: QuotePlan, options: { readonly onProgress?: (progress: QuoteProgress) => void; readonly signal?: AbortSignal; readonly fresh?: boolean } = {}): Promise<QuoteProgress> {
    const results = new Map<Mint, QuoteResult>(plan.skipped);
    for (const job of plan.jobs) results.set(job.mint, { kind: 'pending' });
    let done = 0;
    const progress = (): QuoteProgress => ({ total: plan.jobs.length, done, results });
    const report = () => options.onProgress?.(progress());
    const stopped = () => options.signal?.aborted === true;

    /** One request, waiting out 429s. Throws what is not a 429. */
    async function ask(mint: Mint, amount: bigint): Promise<OrderOutcome> {
      for (let tries = 1; ; tries += 1) {
        try {
          return await deps.order({ inputMint: mint, outputMint: SOL_MINT, amount });
        } catch (error) {
          if (!(error instanceof UpstreamError) || error.code !== 'rate_limited' || tries >= THROTTLE_TRIES || stopped()) throw error;
          // The client's pacer holds the next request back; a wait it could not hold is slept here.
          if (error.retryAfterMs !== undefined) await deps.sleep(error.retryAfterMs);
        }
      }
    }

    /** What would arrive of a quote for `amount` of this token: never more than the quote less the token's own fee. */
    const arriving = (job: QuoteJob, amount: bigint, quotedOut: bigint) => lamports(sellableLamports(quotedOut, amount, transferFeeOn(amount, job.extensions)));

    /** The answer for one holding: the full size, and the ladder under it when that has no quote. */
    async function quote(job: QuoteJob): Promise<QuoteResult> {
      if (job.mint === SOL_MINT) return { kind: 'ok', sellable: lamports(job.amount), quotedOut: lamports(job.amount), priceImpact: ZERO, quotedAt: deps.clock.now(), approximate: false };
      const full = await ask(job.mint, job.amount);
      if (full.kind === 'ok') {
        return { kind: 'ok', sellable: arriving(job, job.amount, full.outAmount), quotedOut: lamports(full.outAmount), priceImpact: full.priceImpact, quotedAt: full.quotedAt, approximate: transferFeeOn(job.amount, job.extensions) > 0n, inputValueUsd: full.inputValueUsd, impliedSolUsd: full.impliedSolUsd };
      }
      const part = (amount: bigint, quotedOut: bigint) => ({ amount: baseUnits(amount), sellable: arriving(job, amount, quotedOut), quotedOut: lamports(quotedOut) });
      const notAtOnce = (some: ReturnType<typeof part> | null): QuoteResult => ({ kind: 'noQuote', scope: 'atFullSize', part: some, quotedAt: deps.clock.now() });
      // A plain refusal stands for every size: measured at R2.4, none of those refused quoted smaller.
      if (!full.tooMuch) return { kind: 'noQuote', scope: 'atAnySize', part: null, quotedAt: deps.clock.now() };
      // "Insufficient liquidity": there is a market for less. Jupiter usually names the part; if not, smaller sizes are asked for one.
      if (full.partial) return notAtOnce(part(full.partial.inAmount, full.partial.outAmount));
      for (const share of THRESHOLDS.sizeLadderBps) {
        const amount = (job.amount * BigInt(share)) / 10_000n;
        if (amount === 0n || stopped()) break;
        const answer = await ask(job.mint, baseUnits(amount));
        if (answer.kind === 'ok') return notAtOnce(part(amount, answer.outAmount));
        if (answer.partial) return notAtOnce(part(answer.partial.inAmount, answer.partial.outAmount));
      }
      return notAtOnce(null);
    }

    report();
    const queue = plan.jobs.map((job) => ({ job, again: false }));
    for (let next = queue.shift(); next && !stopped(); next = queue.shift()) {
      const { job, again } = next;
      const key = `${job.mint}:${job.amount}`;
      const known = options.fresh ? undefined : cache.get(key);
      if (known && deps.clock.now() - known.at < MARKET_RECORD.quoteCacheMs) results.set(job.mint, known.result);
      else {
        try {
          const result = await quote(job);
          cache.set(key, { result, at: deps.clock.now() });
          results.set(job.mint, result);
        } catch (error) {
          if (!(error instanceof UpstreamError)) throw error;
          if (!again && error.code !== 'rate_limited') {
            queue.push({ job, again: true });
            continue; // not done yet
          }
          // An earlier answer, with its own time, is kept over an error.
          results.set(job.mint, known?.result ?? { kind: 'error', transient: true, code: error.code });
        }
      }
      done += 1;
      report();
    }
    return progress();
  }

  return { run };
}

