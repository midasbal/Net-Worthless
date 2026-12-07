// The three example wallets as recorded: the R1.1 chain readings, priced from the CoinGecko answers R2.1 recorded (r21-* fixtures),
// through the real route, client and enrichment, at the time of that recording.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { createEnrichment } from '@client/enrichment';
import { aggregate, type Valuation } from '@core/aggregate';
import type { QuoteResult } from '@core/domain';
import { holdingsOf, valueHolding, type MarketReading, type ValuedHolding } from '@core/market';
import { parseDecimal, type Decimal } from '@core/money';
import { planQuotes } from '@core/sellable';

import { makeApi } from './api';
import { FIXTURE_ROOT, loadFixture } from './fixtures';
import { readRecorded, type WalletId } from './reader';

const recorded = (wallet: string) => readdirSync(join(FIXTURE_ROOT, 'coingecko')).filter((f) => f.startsWith(`r21-${wallet}-`)).map((f) => loadFixture('coingecko', f.replace(/\.json$/, '')));
const keyOf = (path: string, query: Record<string, string>) => `${path}?${new URLSearchParams(Object.entries(query).sort())}`;

export async function pricedWallets(): Promise<{ readonly at: number; readonly wallets: Record<WalletId, { readonly valued: ValuedHolding[]; readonly reading: Awaited<ReturnType<typeof readRecorded>>['reading'] }> }> {
  const fixtures = ['tidy', 't22', 'many'].flatMap(recorded);
  const answers = new Map(fixtures.map((f) => [keyOf(f.provenance.path, f.provenance.query as Record<string, string>), { status: f.response.status, headers: {}, bodyText: f.response.bodyText ?? JSON.stringify(f.response.body) }]));
  const at = Date.parse(fixtures[0]!.provenance.capturedAt);
  const api = makeApi({ coingecko: (_body, call) => answers.get(keyOf(new URL(call.url).pathname, Object.fromEntries(new URL(call.url).searchParams))) ?? { status: 400, body: {} } });
  const enrichment = createEnrichment({
    fetch: (input, init) => api.routes.tokens(new Request(`https://app.test${String(input)}`, { ...init, headers: { 'content-type': 'application/json' } })),
    clock: { now: () => at },
    sleep: async () => {},
    random: () => 0.5,
  });
  // The order of the recording run: its cache decided which mints each later batch held.
  const tidy = recorded('tidy')[0]!.provenance.path.split('/multi/')[1]!.split(',');
  const seen = new Map<string, MarketReading>((await enrichment.read(tidy)).readings);
  const wallet = async (id: WalletId) => {
    const { reading } = await readRecorded(id);
    const held = holdingsOf(reading.accounts);
    const { readings } = await enrichment.read(held.map((h) => h.mint));
    for (const [m, r] of readings) seen.set(m, r);
    return { reading, valued: held.map((h) => valueHolding(h, readings.get(h.mint) ?? seen.get(h.mint)!)) };
  };
  const t22 = await wallet('t22');
  const many = await wallet('many');
  return { at, wallets: { t22, many, tidy: await wallet('tidy') } };
}

interface Quoted {
  mint: string;
  kind: 'ok' | 'notAtOnce';
  sellableLamports?: string;
  priceImpact?: string;
  partAmount?: string;
  partLamports?: string;
}

/**
 * A recorded wallet's quotes once quoting is over: the R2.2 answers, and an error for every holding that run did not reach (so
 * no gap row is invented for them).
 */
export function finishedQuotes(wallet: Awaited<ReturnType<typeof pricedWallets>>['wallets'][WalletId], id: WalletId, nowMs: number): { readonly quotes: Map<string, QuoteResult>; readonly solUsd: Decimal } {
  const recorded = loadFixture('jupiter', 'r22-quoted-wallets').response.body as { solUsd: string; wallets: Record<WalletId, Quoted[]> };
  const plan = planQuotes(wallet.valued);
  const quotes = new Map<string, QuoteResult>(plan.skipped);
  for (const job of plan.jobs) quotes.set(job.mint, { kind: 'error', transient: true, code: 'timeout' });
  for (const q of recorded.wallets[id]) {
    const lamports = BigInt(q.sellableLamports ?? '0') as never;
    quotes.set(q.mint, q.kind === 'ok' ? { kind: 'ok', sellable: lamports, quotedOut: lamports, priceImpact: q.priceImpact ? parseDecimal(q.priceImpact) : null, quotedAt: nowMs as never, approximate: false } : { kind: 'noQuote', scope: 'atFullSize', part: q.partAmount ? { amount: BigInt(q.partAmount) as never, sellable: BigInt(q.partLamports!) as never } : null, quotedAt: nowMs as never });
  }
  return { quotes, solUsd: parseDecimal(recorded.solUsd) };
}

/** The totals of a recorded wallet at that point. */
export function finishedValuation(wallet: Awaited<ReturnType<typeof pricedWallets>>['wallets'][WalletId], id: WalletId, nowMs: number): Valuation {
  const { quotes, solUsd } = finishedQuotes(wallet, id, nowMs);
  return aggregate({ reading: wallet.reading, readings: new Map(wallet.valued.map((h) => [h.mint, h.reading])), quotes, solUsd, coingeckoUnavailable: false, nowMs });
}
