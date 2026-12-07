// The research sample E1 as the burn gate sees it: one burnable account per token, CoinGecko's recorded pools, candles and
// last-trade time, and Jupiter refusing (test-input: the research did not ask it about most of them). Who can mint each token is
// taken from the recorded wallets where `programMintedMints` is used; otherwise nobody's program (test-input).
import type { TokenAccount } from '@core/domain';
import { evaluateBurn, type GateVerdict } from '@core/gate/evaluator';
import { holdingsOf, valueHolding, type MarketReading } from '@core/market';
import type { RecordReading } from '@core/market-analysis';
import { marketFacts, type PoolRef } from '@core/market-record';
import { fromJsonDouble, parseDecimal } from '@core/money';

import { loadFixture } from './fixtures';
import { readRecorded } from './reader';
import { addressFrom } from './token-bytes';

export interface Sample {
  mint: string;
  name: string;
  research: string;
  stamp: number | null;
  pools: [string, string | null][];
  candles: Record<string, [number, number, number][]>;
}
const fixture = loadFixture('coingecko', 'e1-markets');
export const E1 = (fixture.response.body as { tokens: Sample[] }).tokens;
export const E1_AT = Date.parse(fixture.provenance.capturedAt);

/** The mints of the recorded wallets that a program can mint (29 of E1's 37 mints are in those recordings). */
export async function programMintedMints(): Promise<ReadonlySet<string>> {
  const found = new Set<string>();
  for (const id of ['many', 'tidy', 't22'] as const) for (const a of (await readRecorded(id)).reading.accounts) if (a.mint && a.mintAuthorities?.mintByProgram) found.add(a.mint);
  return found;
}

export const burnableAccount = (mint: string, n = 0, amount = 1_000_000n, decimals = 6, mintByProgram = false): TokenAccount =>
  ({
    ...{ address: addressFrom(5_000 + n), program: 'token', mint, owner: addressFrom(900), amount, decimals, lamports: 2_039_280n },
    ...{ delegate: null, delegatedAmount: null, closeAuthority: null, frozen: false, isNative: false, condition: { kind: 'holding' }, explanation: '' },
    ...{ flags: [], accountExtensions: [], mintExtensions: [], mintAuthorities: { mint: mintByProgram, freeze: false, mintByProgram }, display: null },
  }) as unknown as TokenAccount;

/** CoinGecko's pricing answer for a sample token: no row for one with no pool, else an old price with its last-trade time. */
export const e1Reading = (t: Sample, usd = '1'): MarketReading =>
  t.pools.length === 0
    ? { marketData: 'unlisted', fetchedAt: E1_AT }
    : {
        marketData: 'read',
        fetchedAt: E1_AT,
        token: { name: t.name as never, symbol: t.name as never, imageUrl: null, decimals: 6, totalReserveUsd: parseDecimal('100'), volume24hUsd: parseDecimal('0'), topPools: [] },
        price: { usd: parseDecimal(usd), status: 'old', lastTradeAt: t.stamp },
      };

/** As if every listed pool had been read, so that no refusal comes only from what the probe did not fetch. */
export function e1Record(t: Sample): RecordReading {
  if (t.pools.length === 0) return { state: 'no-pool' };
  const pools: PoolRef[] = t.pools.map(([address]) => ({ address, createdAt: null }));
  const histories = Object.entries(t.candles).map(([address, rows]) => ({ pool: { address, createdAt: null }, candles: new Map(rows.map(([timestamp, close, volume]) => [timestamp, { timestamp, close: fromJsonDouble(close).value, volumeUsd: fromJsonDouble(volume).value }])), recentRead: true, startReached: false }));
  const more = pools.length >= 20;
  return { state: 'read', facts: marketFacts(histories, { pools, more }, E1_AT), pools: { listed: pools.length, checked: pools.length, more } };
}

export function e1Verdict(t: Sample, account: TokenAccount = burnableAccount(t.mint), reading: MarketReading = e1Reading(t)): GateVerdict {
  const holding = valueHolding(holdingsOf([account])[0]!, reading);
  return evaluateBurn({
    holding,
    ownerKind: 'wallet',
    readAt: E1_AT,
    quote: { result: { kind: 'noQuote', scope: 'atAnySize', part: null, quotedAt: E1_AT as never }, amount: holding.raw },
    market: { record: e1Record(t), readAt: E1_AT },
    nowMs: E1_AT,
  });
}
