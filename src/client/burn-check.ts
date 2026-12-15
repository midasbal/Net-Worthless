// R3.4, browser side: gathering what the burn gate judges (planning/R34_DESIGN.md). One token at a time, so that each quote is still
// fresh when it is judged: the account first (no call), then Jupiter, then CoinGecko's pools only for what Jupiter refused outright.
// CoinGecko's evidence is kept for the run (10 minutes at most), so the check made again right before a burn is built asks only for
// the quote and the account (A5). Twelve tokens a run reach CoinGecko.
import type { Mint } from '@core/address';
import { MARKET_RECORD } from '@core/constants';
import type { QuoteResult } from '@core/domain';
import { quoteAllowsBurn } from '@core/gate';
import { accountReasons, evaluateBurn, mintedByProgram, type GateInput, type GateVerdict } from '@core/gate/evaluator';
import type { Clock } from '@core/io';
import { holdingsOf, UNCHECKED, valueHolding, type MarketReading } from '@core/market';
import type { RecordReading } from '@core/market-analysis';
import { baseUnits } from '@core/money';
import type { WalletReading } from '@core/wallet-reading';

import type { createQuoteScheduler } from './quote-scheduler';

export interface BurnCheckDeps {
  /** The wallet as the chain has it now. */
  readonly wallet: () => Promise<Pick<WalletReading, 'accounts' | 'ownerKind' | 'readAt'>>;
  /** CoinGecko's pricing answer for these mints (`enrichment.read`). */
  readonly market: (mints: readonly string[]) => Promise<ReadonlyMap<string, MarketReading>>;
  readonly quotes: ReturnType<typeof createQuoteScheduler>;
  /** CoinGecko's pools and their newest days (`records.record(mint, 'recent')`). */
  readonly records: (mint: string) => Promise<RecordReading>;
  readonly clock: Clock;
}

/** One run of the burn step. A new run is a new instance. */
export function createBurnCheck(deps: BurnCheckDeps) {
  const evidence = new Map<string, NonNullable<GateInput['market']>>();
  /** Mints whose pools were asked for this run. */
  const reached = new Set<string>();

  async function pools(mint: string): Promise<NonNullable<GateInput['market']>> {
    const kept = evidence.get(mint);
    if (kept && deps.clock.now() - kept.readAt < MARKET_RECORD.gateEvidenceCacheMs) return kept;
    if (!reached.has(mint) && reached.size >= MARKET_RECORD.maxGateEvaluationsPerRun) return { record: { state: 'limit' }, readAt: deps.clock.now() };
    reached.add(mint);
    const readAt = deps.clock.now();
    const record = await deps.records(mint);
    const read = { record, readAt };
    // A failure is not kept: it is no evidence.
    if (record.state !== 'unavailable' && record.state !== 'limit') evidence.set(mint, read);
    return read;
  }

  /** A verdict for each mint the wallet holds, in the order given. `onVerdict` hears each as it is reached, for a screen's progress. */
  async function check(mints: readonly Mint[], onVerdict?: (mint: Mint, verdict: GateVerdict | null) => void): Promise<ReadonlyMap<Mint, GateVerdict>> {
    const verdicts = new Map<Mint, GateVerdict>();
    const readings = await deps.market(mints);
    let wallet = await deps.wallet();
    for (const mint of mints) {
      // Read again before it grows stale under a long list.
      if (deps.clock.now() - wallet.readAt >= MARKET_RECORD.gateFreshMs / 2) wallet = await deps.wallet();
      const held = holdingsOf(wallet.accounts).find((h) => h.mint === mint);
      if (!held) {
        onVerdict?.(mint, null);
        continue;
      }
      const holding = valueHolding(held, readings.get(mint) ?? UNCHECKED);
      let quote: GateInput['quote'] = null;
      let market: GateInput['market'] = null;
      const answered = holding.marketData === 'read' || holding.marketData === 'unlisted';
      if (accountReasons(holding, wallet.ownerKind).length === 0 && answered) {
        // Asked here for every such holding, also dust and empty pools, which the first screen does not quote.
        const job = { mint, amount: baseUnits(holding.raw), extensions: holding.accounts[0].mintExtensions };
        // Asked every time: a burn cannot rest on an answer given before (the screen's quotes are kept a minute).
        const { results } = await deps.quotes.run({ jobs: [job], skipped: new Map() }, { fresh: true });
        const result: QuoteResult = results.get(mint) ?? { kind: 'pending' };
        quote = { result, amount: holding.raw };
        // Nothing CoinGecko says could allow burning a program-minted token, so its pools are not read for it.
        if (quoteAllowsBurn(result, holding.marketData) && !mintedByProgram(holding)) market = await pools(mint);
      }
      const verdict = evaluateBurn({ holding, ownerKind: wallet.ownerKind, readAt: wallet.readAt, quote, market, nowMs: deps.clock.now() });
      verdicts.set(mint, verdict);
      onVerdict?.(mint, verdict);
    }
    return verdicts;
  }

  return { check };
}
