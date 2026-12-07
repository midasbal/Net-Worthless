// R2.3: the aggregator. The three example wallets as recorded (chain, CoinGecko and R2.2 quote results), then one rule per case.
import { beforeAll, describe, expect, it } from 'vitest';

import { aggregate, shownGapPercent, shownUsd, type AggregateInput, type Valuation } from '@core/aggregate';
import type { Mint } from '@core/address';
import type { QuoteResult, TokenAccount } from '@core/domain';
import type { MarketReading } from '@core/market';
import { add, parseDecimal, sub, type Decimal } from '@core/money';
import { planQuotes } from '@core/sellable';

import { loadFixture } from './support/fixtures';
import type { WalletId } from './support/reader';
import { pricedWallets } from './support/recorded-wallets';

interface Quoted {
  mint: string;
  raw: string;
  kind: 'ok' | 'notAtOnce';
  sellableLamports?: string;
  priceImpact?: string;
  partAmount?: string;
  partLamports?: string;
}
const recordedQuotes = loadFixture('jupiter', 'r22-quoted-wallets').response.body as { solUsd: string; wallets: Record<WalletId, Quoted[]> };

const usd = (v: Decimal | null) => (v === null ? null : v.toFixed(2));
const identity = (v: Valuation) => {
  const gap = v.gap!;
  // What CoinGecko lists is accounted for exactly: nothing lost, nothing counted twice.
  expect(gap.totalUsd.toString()).toBe([gap.belowListedUsd, gap.cannotSellUsd, gap.smallerSalesUsd, gap.notYetKnownUsd].reduce(add).toString());
  expect(sub(v.listed.usd!, gap.sellableOfListedUsd).toString()).toBe(gap.totalUsd.toString());
};

let recorded: Record<WalletId, { input: AggregateInput; value: Valuation }>;

beforeAll(async () => {
  const { at, wallets } = await pricedWallets();
  const build = (id: WalletId) => {
    const { reading, valued } = wallets[id];
    // The planner decides what is skipped; the recorded run says what was answered; everything else is still to be asked.
    const quotes = new Map<string, QuoteResult>(planQuotes(valued).skipped);
    for (const q of recordedQuotes.wallets[id]) {
      quotes.set(
        q.mint,
        q.kind === 'ok'
          ? { kind: 'ok', sellable: BigInt(q.sellableLamports!) as never, quotedOut: BigInt(q.sellableLamports!) as never, priceImpact: q.priceImpact ? parseDecimal(q.priceImpact) : null, quotedAt: at as never, approximate: false }
          : { kind: 'noQuote', scope: 'atFullSize', part: { amount: BigInt(q.partAmount!) as never, sellable: BigInt(q.partLamports!) as never }, quotedAt: at as never },
      );
    }
    const input: AggregateInput = { reading, readings: new Map(valued.map((h) => [h.mint, h.reading])), quotes, solUsd: parseDecimal(recordedQuotes.solUsd), coingeckoUnavailable: false, nowMs: at };
    return { input, value: aggregate(input) };
  };
  recorded = { tidy: build('tidy'), t22: build('t22'), many: build('many') };
});

describe('the three example wallets, as recorded', () => {
  it('headline lines', () => {
    const lines = Object.fromEntries(
      Object.entries(recorded).map(([id, { value: v }]) => [
        id,
        {
          listed: usd(v.listed.usd),
          couldSell: usd(v.couldSell.usd),
          beyondListed: usd(v.couldSell.beyondListedUsd),
          cannotSell: usd(v.cannotSell.usd),
          smaller: usd(v.smallerSales.listedUsd),
          old: usd(v.oldPrices.usd),
          rent: [v.rent.accounts, v.rent.lamports.toString()],
          progress: `${v.progress.done}/${v.progress.asked}`,
        },
      ]),
    );
    expect(lines).toMatchSnapshot();
    for (const { value } of Object.values(recorded)) identity(value);
  });

  it('agrees with the research probe, taken a day earlier when old prices were still counted in', () => {
    // ideation/DEFINITION_REVIEW2: CoinGecko listed $27,090 for 4mAeCB; EPCT ($69.02) could not be sold.
    const { value } = recorded.many;
    const both = add(value.listed.usd!, value.oldPrices.usd);
    expect(both.gt(parseDecimal('26550')) && both.lt(parseDecimal('27630'))).toBe(true); // within 2 %
    expect(value.gap!.rows[0]).toMatchObject({ outcome: 'not-at-once' });
    // Only the 30 largest were quoted in the recording, so its totals say so.
    expect([value.progress.done, value.progress.asked, value.couldSell.complete, value.cannotSell.complete]).toEqual([30, 64, false, false]);
  });

  it('the old-price line names its largest contributor with its last trade and the money in its pool; none of it is listed', () => {
    const { value, input } = recorded.many;
    expect(usd(value.oldPrices.usd)).toBe('21267.76');
    const largest = value.oldPrices.largest!;
    expect(largest.mint.startsWith('BBHxdVbZ')).toBe(true);
    // Its pool is listed with billions of reserve, and half a dollar of USDC: the money is the figure carried.
    expect([usd(largest.usd), usd(largest.poolMoneyUsd), Math.floor((input.nowMs / 1000 - largest.lastTradeAt!) / 86_400)]).toMatchSnapshot();
    // X1 on that figure (CP-2a): half-up for a listed or old value, down for what could be had.
    expect([shownUsd(largest.usd, 'listed-or-gap'), shownUsd(largest.usd, 'could-get')]).toMatchSnapshot();
  });

  it('explains the gap with CoinGecko facts, largest first', () => {
    for (const { value } of Object.values(recorded)) {
      const rows = value.gap!.rows;
      for (let i = 1; i < rows.length; i += 1) expect(rows[i - 1]!.gapUsd.gte(rows[i]!.gapUsd)).toBe(true);
    }
    const top = (id: WalletId) =>
      recorded[id].value.gap!.rows.slice(0, 3).map((r) => ({
        symbol: r.symbol,
        mint: r.mint.slice(0, 8),
        listed: usd(r.listedUsd),
        sellable: usd(r.sellableUsd),
        gap: `${usd(r.gapUsd)} (${shownGapPercent(r.gapUsd, r.listedUsd)}%)`,
        outcome: r.outcome,
        poolMoney: usd(r.facts.poolMoneyUsd),
        volume24h: usd(r.facts.volume24hUsd),
        marks: r.marks,
      }));
    expect({ many: top('many'), tidy: top('tidy'), t22: top('t22') }).toMatchSnapshot();
    expect(recorded.t22.value.gap!.rows[0]!.marks).toContain('price-impact');
  });
});

// ---- one rule per case ---------------------------------------------------------------------------------------------

const NOW = 1_800_000_000_000;
const mint = (n: number) => `Mint${n}${'1'.repeat(40 - String(n).length)}` as Mint;
const account = (n: number, patch: Partial<TokenAccount> = {}): TokenAccount =>
  ({
    ...{ address: mint(100 + n), program: 'token', mint: mint(n), owner: mint(999), amount: 1_000_000n, decimals: 6, lamports: 2_000_000n },
    ...{ delegate: null, delegatedAmount: null, closeAuthority: null, frozen: false, isNative: false, condition: { kind: 'holding' }, explanation: '' },
    ...{ flags: [], accountExtensions: [], mintExtensions: [], display: null },
    ...patch,
  }) as unknown as TokenAccount;
const priced = (price: string | null, patch: { status?: 'current' | 'old'; reserve?: string; volume?: string } = {}): MarketReading => ({
  marketData: 'read',
  fetchedAt: NOW,
  token: { name: 'N' as never, symbol: 'S' as never, imageUrl: null, decimals: 6, totalReserveUsd: parseDecimal('1000000'), volume24hUsd: parseDecimal(patch.volume ?? '100'), topPools: [{ money: { asset: 'USDC', usd: parseDecimal(patch.reserve ?? '1000000') } } as never] },
  price: price === null ? null : { usd: parseDecimal(price), status: patch.status ?? 'current', lastTradeAt: NOW / 1000 - 60 },
});
// One SOL costs $100, so 10_000_000 lamports are $1.
const sells = (lamports: bigint): QuoteResult => ({ kind: 'ok', sellable: lamports as never, quotedOut: lamports as never, priceImpact: null, quotedAt: NOW as never, approximate: false });
const none: QuoteResult = { kind: 'noQuote', scope: 'atAnySize', part: null, quotedAt: NOW as never };
const notAtOnce: QuoteResult = { kind: 'noQuote', scope: 'atFullSize', part: null, quotedAt: NOW as never };
const failed: QuoteResult = { kind: 'error', transient: true, code: 'timeout' };

type Row = [accounts: TokenAccount[], reading: MarketReading | null, quote: QuoteResult | null];
const run = (rows: Row[], patch: Partial<AggregateInput> = {}) =>
  aggregate({
    reading: { accounts: rows.flatMap(([a]) => a), pages: [] },
    readings: new Map(rows.flatMap(([a, r]) => (r ? [[a[0]!.mint!, r] as const] : []))),
    quotes: new Map(rows.flatMap(([a, , q]) => (q ? [[a[0]!.mint!, q] as const] : []))),
    solUsd: parseDecimal('100'),
    coingeckoUnavailable: false,
    nowMs: NOW,
    ...patch,
  });
const lines = (v: Valuation) => ({ listed: usd(v.listed.usd), sell: usd(v.couldSell.usd), cannot: usd(v.cannotSell.usd), smaller: usd(v.smallerSales.listedUsd), old: usd(v.oldPrices.usd) });

describe('what each line includes and leaves out', () => {
  it('a sale below listed, no quote, and not at once each land on their own line', () => {
    const v = run([
      [[account(1)], priced('10'), sells(90_000_000n)], // listed $10, sells $9
      [[account(2)], priced('5'), none],
      [[account(3)], priced('3'), notAtOnce],
    ]);
    expect(lines(v)).toEqual({ listed: '18.00', sell: '9.00', cannot: '5.00', smaller: '3.00', old: '0.00' });
    expect(v.gap!.rows.map((r) => [usd(r.gapUsd), r.outcome])).toEqual([['5.00', 'no-quote'], ['3.00', 'not-at-once'], ['1.00', 'sells']]);
    identity(v);
  });

  it('frozen, paused and non-transferable balances are listed and cannot be sold today, also beside a movable account', () => {
    const v = run([
      [[account(1, { frozen: true, condition: { kind: 'frozen-holding' } })], priced('10'), null],
      [[account(2, { condition: { kind: 'paused-holding' }, mintExtensions: [{ kind: 'pausable', paused: true } as never] })], priced('10'), null],
      [[account(3, { condition: { kind: 'non-transferable' }, mintExtensions: [{ kind: 'nonTransferable' } as never] })], priced('10'), null],
      [[account(4), account(4, { address: mint(204) as never, frozen: true, condition: { kind: 'frozen-holding' } })], priced('10'), sells(100_000_000n)],
    ]);
    expect(lines(v)).toEqual({ listed: '50.00', sell: '10.00', cannot: '40.00', smaller: '0.00', old: '0.00' });
    expect(v.progress).toEqual({ asked: 1, done: 1, complete: true });
    identity(v);
  });

  it('an old price is on its own line only; a quote for the same holding counts, and is set apart from what is listed', () => {
    const v = run([
      [[account(1)], priced('500', { status: 'old' }), sells(20_000_000n)],
      [[account(2)], priced('7', { status: 'old' }), none],
    ]);
    expect(lines(v)).toEqual({ listed: '0.00', sell: '2.00', cannot: '0.00', smaller: '0.00', old: '507.00' });
    expect(usd(v.couldSell.beyondListedUsd)).toBe('2.00');
    expect(v.gap!.rows).toEqual([]);
    identity(v);
  });

  it('unlisted, unreadable and unchecked are counted and priced nowhere; a quote for one still counts', () => {
    const v = run([
      [[account(1)], { marketData: 'unlisted', fetchedAt: NOW }, { kind: 'skipped', reason: 'unlisted' }],
      [[account(2)], { marketData: 'unreadable', fetchedAt: NOW }, sells(10_000_000n)],
      [[account(3)], null, { kind: 'pending' }],
      [[account(4, { amount: null, condition: { kind: 'unreadable', reason: 'malformed-account' } })], null, null],
    ]);
    expect(lines(v)).toEqual({ listed: '0.00', sell: '1.00', cannot: '0.00', smaller: '0.00', old: '0.00' });
    expect(v.notCounted).toMatchObject({ unlisted: 1, unreadable: 1, unchecked: 1, unreadableAccounts: 1 });
    expect([v.health.coingecko, v.listed.complete]).toEqual(['partial', false]);
  });

  it('sales this app does not offer count in "could sell" and are flagged', () => {
    const guarded = account(1, { program: 'token-2022', flags: [{ kind: 'cpi-guard', reason: 'Blocks sales made through another program.' }] });
    const v = run([[[guarded], priced('10'), sells(100_000_000n)]]);
    expect([usd(v.couldSell.usd), v.couldSell.notOfferedHere.count, usd(v.couldSell.notOfferedHere.usd)]).toEqual(['10.00', 1, '10.00']);
  });

  it('rent counts closable empty accounts only', () => {
    const empty = (n: number, kind: string) => account(n, { amount: 0n as never, condition: { kind } as never });
    const v = run([
      [[empty(1, 'closable-empty')], null, null],
      [[empty(2, 'frozen-empty')], null, null],
      [[empty(3, 'closable-empty')], null, null],
      [[account(4)], priced('1'), sells(1n)],
    ]);
    expect([v.rent.accounts, v.rent.lamports, usd(v.rent.usd)]).toEqual([3, 6_000_000n, '0.60']);
  });
});

describe('the marks on a gap', () => {
  it('thin pool, stale price and price impact, ranked by the gap they sit on; none on an ordinary gap', () => {
    const quoted = (lamports: bigint, impact: string): QuoteResult => ({ ...(sells(lamports) as Extract<QuoteResult, { kind: 'ok' }>), priceImpact: parseDecimal(impact) });
    const v = run([
      [[account(1)], priced('100', { reserve: '999' }), quoted(500_000_000n, '-0.5')], // $100 against $999 of money, sells $50
      [[account(2)], priced('80', { volume: '0' }), none],
      [[account(3)], priced('100', { reserve: '1000' }), sells(960_000_000n)], // exactly a tenth: not thin
      [[account(4)], priced('1000', { reserve: '10', volume: '0' }), sells(9_710_000_000n)], // 2.9 % under: ordinary
    ]);
    expect(v.gap!.rows.map((r) => [usd(r.gapUsd), r.marks])).toEqual([
      ['80.00', ['stale-price']],
      ['50.00', ['thin-pool', 'price-impact']],
      ['29.00', []],
      ['4.00', []],
    ]);
    expect(v.gap!.marks.map((m) => [m.mark, usd(m.usd), m.count])).toEqual([['stale-price', '80.00', 1], ['thin-pool', '50.00', 1], ['price-impact', '50.00', 1]]);
  });
});

describe('while data is missing', () => {
  const rows: Row[] = [
    [[account(1)], priced('10'), sells(90_000_000n)],
    [[account(2)], priced('5'), { kind: 'pending' }],
  ];

  it('quotes still arriving: totals are marked incomplete and the unanswered value is not called a loss to anyone', () => {
    const v = run(rows);
    expect(v.progress).toEqual({ asked: 2, done: 1, complete: false });
    expect([v.couldSell.complete, v.cannotSell.complete, v.health.jupiter]).toEqual([false, false, 'checking']);
    expect([usd(v.gap!.notYetKnownUsd), usd(v.cannotSell.usd), v.gap!.rows.length]).toEqual(['5.00', '0.00', 1]);
    identity(v);
  });

  it('an error keeps them incomplete; no answer at all is "-" with the reason, never $0', () => {
    expect(run([rows[0]!, [[account(2)], priced('5'), failed]]).couldSell).toMatchObject({ complete: false, why: null });
    const down = run([[[account(1)], priced('10'), failed]]);
    expect([down.couldSell.usd, down.couldSell.why, down.health.jupiter, down.cannotSell.complete]).toEqual([null, 'Jupiter could not be reached.', 'errors', false]);
  });

  it('no SOL price, CoinGecko unavailable, a failed chain read and a truncated one', () => {
    const noSol = run(rows, { solUsd: null });
    expect([noSol.couldSell.usd, noSol.couldSell.why, noSol.gap, usd(noSol.listed.usd)]).toEqual([null, 'The SOL price could not be read.', null, '15.00']);

    const down = run(rows.map(([a, , q]) => [a, null, q]), { coingeckoUnavailable: true });
    expect([down.listed.usd, down.listed.why, down.cannotSell.usd, down.health.coingecko]).toEqual([null, 'CoinGecko is unavailable.', null, 'unavailable']);

    // TM GAP-8: the chain could not be read, so there is no number at all.
    const rpc = run(rows, { reading: null });
    expect([rpc.health.rpc, rpc.listed.usd, rpc.couldSell.usd, rpc.cannotSell.usd, rpc.rent.usd, rpc.gap]).toEqual(['failed', null, null, null, null, null]);
    expect(rpc.listed.why).toBe('The wallet could not be read.');

    const cut = run([rows[0]!], { reading: { accounts: [account(1)], pages: [{ truncated: true } as never] } });
    expect([cut.health.rpc, cut.listed.complete, cut.couldSell.complete]).toEqual(['truncated', false, false]);
  });
});

describe('rounding (X1)', () => {
  it('what could be had is rounded down; listed, old and gaps half-up; nothing is rounded before that', () => {
    const v = run([[[account(1, { amount: 3_333_335n as never })], priced('1.5'), sells(49_999_999n)]]);
    expect(v.listed.usd!.toString()).toBe('5.0000025');
    expect(v.couldSell.usd!.toString()).toBe('4.9999999');
    expect([shownUsd(v.couldSell.usd!, 'could-get'), shownUsd(v.gap!.totalUsd, 'listed-or-gap'), shownGapPercent(v.gap!.totalUsd, v.listed.usd!)]).toEqual(['4.99', '0.00', '0.0']);
    expect(shownUsd(parseDecimal('2.005'), 'listed-or-gap')).toBe('2.01');
    expect(shownGapPercent(parseDecimal('1'), parseDecimal('0'))).toBeNull();
  });
});
