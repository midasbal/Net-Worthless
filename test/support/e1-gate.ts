// The research sample E1 as the burn gate sees it: one account per token, CoinGecko's recorded pools, candles and last-trade time,
// and Jupiter refusing (test-input: the research did not ask it about most of them). Each token's decimals, program and mint
// authority are its real ones, decoded from its mint account (recorded wallet reads, and `e1-mints` for those in none). The amount
// held is 1,000 whole tokens (test-input): large enough that no token reads as dust.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import type { TokenAccount } from '@core/domain';
import { evaluateBurn, type GateVerdict } from '@core/gate/evaluator';
import { holdingsOf, valueHolding, type MarketReading } from '@core/market';
import type { RecordReading } from '@core/market-analysis';
import { marketFacts, type PoolRef } from '@core/market-record';
import { fromJsonDouble, parseDecimal } from '@core/money';
import { decodeMintData, fromBase64, tokenProgramOf, type TokenProgramName } from '@core/solana';

import { FIXTURE_ROOT, loadFixture } from './fixtures';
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

export interface MintFacts {
  readonly program: TokenProgramName;
  readonly decimals: number;
  readonly mintByProgram: boolean;
}

/** Every recorded mint account, decoded by the app's own decoder. */
function recordedMints(): ReadonlyMap<string, MintFacts> {
  const found = new Map<string, MintFacts>();
  const sources = [
    ...readdirSync(join(FIXTURE_ROOT, 'helius')).filter((f) => /^mints-(many|tidy|t22)-\d+\.json$/.test(f)).map((f) => ['helius', f] as const),
    ['solana-rpc', 'e1-mints.json'] as const,
  ];
  for (const [upstream, file] of sources) {
    const recorded = loadFixture(upstream, file.replace('.json', ''));
    const addresses = (recorded.provenance.requestBody as { params: [string[]] }).params[0];
    const body = (recorded.response.body ?? JSON.parse(String(recorded.response.bodyText))) as { result: { value: ({ owner: string; data: [string, string] } | null)[] } };
    addresses.forEach((address, i) => {
      const account = body.result.value[i];
      const program = account ? tokenProgramOf(account.owner) : null;
      const decoded = account && program ? decodeMintData(fromBase64(account.data[0]), program) : null;
      if (program && decoded?.ok) found.set(address, { program, decimals: decoded.value.decimals, mintByProgram: decoded.value.mintByProgram });
    });
  }
  return found;
}

const MINTS = recordedMints();
export function mintOf(mint: string): MintFacts {
  const facts = MINTS.get(mint);
  if (!facts) throw new Error(`no recorded mint account for ${mint}`);
  return facts;
}

/** An account holding this sample token, with its mint's real facts. */
export function burnableAccount(mint: string, n = 0): TokenAccount {
  const { program, decimals, mintByProgram } = mintOf(mint);
  return {
    ...{ address: addressFrom(5_000 + n), program, mint, owner: addressFrom(900), amount: 1_000n * 10n ** BigInt(decimals), decimals, lamports: 2_039_280n },
    ...{ delegate: null, delegatedAmount: null, closeAuthority: null, frozen: false, isNative: false, condition: { kind: 'holding' }, explanation: '' },
    ...{ flags: [], accountExtensions: [], mintExtensions: [], mintAuthorities: { mint: mintByProgram, freeze: false, mintByProgram }, display: null },
  } as unknown as TokenAccount;
}

/** CoinGecko's pricing answer for a sample token: no row for one with no pool, else an old price with its last-trade time. */
export const e1Reading = (t: Sample, usd = '1'): MarketReading =>
  t.pools.length === 0
    ? { marketData: 'unlisted', fetchedAt: E1_AT }
    : {
        marketData: 'read',
        fetchedAt: E1_AT,
        token: { name: t.name as never, symbol: t.name as never, imageUrl: null, decimals: mintOf(t.mint).decimals, totalReserveUsd: parseDecimal('100'), volume24hUsd: parseDecimal('0'), topPools: [] },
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
