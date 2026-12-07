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

  async function run(plan: QuotePlan, options: { readonly onProgress?: (progress: QuoteProgress) => void; readonly signal?: AbortSignal } = {}): Promise<QuoteProgress> {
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
        return { kind: 'ok', sellable: arriving(job, job.amount, full.outAmount), quotedOut: lamports(full.outAmount), priceImpact: full.priceImpact, quotedAt: full.quotedAt, approximate: transferFeeOn(job.amount, job.extensions) > 0n };
      }
      const part = (amount: bigint, quotedOut: bigint) => ({ amount: baseUnits(amount), sellable: arriving(job, amount, quotedOut) });
      const notAtOnce = (some: ReturnType<typeof part> | null): QuoteResult => ({ kind: 'noQuote', scope: 'atFullSize', part: some, partsRefused: false, quotedAt: deps.clock.now() });
      // "Insufficient liquidity" already says there is a market for less: no ladder is needed.
      if (full.tooMuch) return notAtOnce(full.partial ? part(full.partial.inAmount, full.partial.outAmount) : null);
      // The smaller sizes there are to ask: a balance of a few base units cannot be split.
      const sizes = THRESHOLDS.sizeLadderBps.map((share) => (job.amount * BigInt(share)) / 10_000n).filter((amount) => amount > 0n);
      let asked = 0;
      // A4: worth at least $1 (or being checked for a burn), it is tried in smaller parts before it counts as unsellable.
      if (job.ladder) {
        for (const amount of sizes) {
          // Cancelled part way: there is no verdict yet.
          if (stopped()) return { kind: 'pending' };
          const answer = await ask(job.mint, baseUnits(amount));
          if (answer.kind === 'ok') return notAtOnce(part(amount, answer.outAmount));
          if (answer.tooMuch) return notAtOnce(answer.partial ? part(answer.partial.inAmount, answer.partial.outAmount) : null);
          asked += 1;
        }
      }
      return { kind: 'noQuote', scope: 'atAnySize', part: null, partsRefused: asked === sizes.length, quotedAt: deps.clock.now() };
    }

    report();
    const queue = plan.jobs.map((job) => ({ job, again: false }));
    for (let next = queue.shift(); next && !stopped(); next = queue.shift()) {
      const { job, again } = next;
      // A burn check asks the smaller sizes: it may not be answered by an earlier quote that did not.
      const key = `${job.mint}:${job.amount}:${job.ladder}`;
      const known = cache.get(key);
      if (known && deps.clock.now() - known.at < MARKET_RECORD.quoteCacheMs) results.set(job.mint, known.result);
      else {
        try {
          const result = await quote(job);
          if (result.kind === 'pending') break;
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

