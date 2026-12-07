// R2.4: classification, stage 1. The research sample of 23 holdings (D10) with the recorded wallet's real accounts, then one rule
// per row of a table, then the three example wallets as recorded.
import { beforeAll, describe, expect, it } from 'vitest';

import type { Mint } from '@core/address';
import { aggregate } from '@core/aggregate';
import { classify, type Classification, type ClassifiedHolding } from '@core/classify';
import { analyzeAccount } from '@core/closability';
import { quoteAllowsBurn } from '@core/gate';
import type { QuoteResult, TokenAccount } from '@core/domain';
import { holdingsOf, valueHolding, type MarketReading } from '@core/market';
import { div, fromBaseUnits, parseDecimal } from '@core/money';
import { planQuotes, SOL_MINT } from '@core/sellable';

import { loadFixture } from './support/fixtures';
import { readRecorded, type WalletId } from './support/reader';
import { pricedWallets } from './support/recorded-wallets';

const NOW = 1_800_000_000_000;
const sells: QuoteResult = { kind: 'ok', sellable: 1_000n as never, quotedOut: 1_000n as never, priceImpact: null, quotedAt: NOW as never, approximate: false };
const refused: QuoteResult = { kind: 'noQuote', scope: 'atAnySize', part: null, quotedAt: NOW as never };
const notAtOnce: QuoteResult = { kind: 'noQuote', scope: 'atFullSize', part: null, quotedAt: NOW as never };
const priced = (usd: string, o: { old?: boolean; reserve?: string } = {}): MarketReading => ({
  marketData: 'read',
  fetchedAt: NOW,
  token: { name: 'N' as never, symbol: 'S' as never, imageUrl: null, decimals: 6, totalReserveUsd: parseDecimal(o.reserve ?? '1000'), volume24hUsd: null, topPools: [] },
  price: { usd: parseDecimal(usd), status: o.old ? 'old' : 'current', lastTradeAt: null },
});
const shown = (h: ClassifiedHolding) => (h.why ? `${h.status} ${h.why}` : h.status);

describe('the research sample of 23 holdings', () => {
  const EXPECTED: Record<string, string> = {
    MEW: 'Sellable', CLOUD: 'Sellable', 'hyloSOL+': 'Sellable', cbBTC: 'Sellable', KET: 'Sellable', DBR: 'Sellable', IQ50: 'Sellable',
    xORCA: 'Sellable', FAF: 'Sellable', BERN: 'Sellable', TripleT: 'Sellable', CASHCAT: 'Sellable', PENGU: 'Sellable',
    // Under $0.05: not quoted by the app, whatever the research run was told.
    USD1: 'Dust', VALOR: 'Dust',
    RTX: 'CantSellNow no-quote', GOFX: 'CantSellNow no-quote', EPCT: 'CantSellNow no-quote', UST: 'CantSellNow no-quote',
    sSTREAM: 'CantSellNow no-quote', SOBB: 'CantSellNow no-quote', LDT: 'CantSellNow no-quote',
    xWHALES: 'CantSellNow empty-pool',
  };

  it('classifies each one', async () => {
    const rows = (loadFixture('jupiter', 'd10-holdings').response.body as { holdings: { symbol: string; mint: string; listedUsd: string; reserveUsd: string; daysSinceLastTrade: string; quote: 'ok' | 'no-quote' }[] }).holdings;
    const wanted = new Set(rows.map((r) => r.mint));
    const accounts = (await readRecorded('many')).reading.accounts.filter((a) => a.mint !== null && wanted.has(a.mint) && a.amount !== 0n);
    const held = new Map(holdingsOf(accounts).map((h) => [h.mint as string, h]));
    // A price per token that makes the balance worth what CoinGecko listed it at in that run.
    const readings = new Map(
      rows.map((r) => {
        const h = held.get(r.mint)!;
        return [r.mint, priced(div(parseDecimal(r.listedUsd), fromBaseUnits(h.raw, h.decimals!)).toString(), { old: parseDecimal(r.daysSinceLastTrade).gt(parseDecimal('7')), reserve: r.reserveUsd })] as const;
      }),
    );
    const plan = planQuotes(rows.map((r) => valueHolding(held.get(r.mint)!, readings.get(r.mint)!)));
    const quotes = new Map<string, QuoteResult>(rows.map((r) => [r.mint, plan.skipped.get(r.mint as Mint) ?? (r.quote === 'ok' ? sells : refused)]));
    const bySymbol = new Map(classify(accounts, readings, quotes).holdings.map((h) => [rows.find((r) => r.mint === h.mint)!.symbol, h]));
    expect(Object.fromEntries([...bySymbol].map(([symbol, h]) => [symbol, shown(h)]))).toEqual(EXPECTED);
    expect([bySymbol.size, bySymbol.get('BERN')!.flags.token2022, bySymbol.get('BERN')!.flags.approximate]).toEqual([23, true, true]);
  });
});

// ---- one rule per row -----------------------------------------------------------------------------------------------

const OWNER = `Owner${'1'.repeat(39)}`;
const OTHER = `Other${'1'.repeat(39)}`;
const mint = (n: number) => `Mint${n}${'1'.repeat(40 - String(n).length)}`;
const account = (n: number, patch: Record<string, unknown> = {}): TokenAccount =>
  ({
    ...{ address: mint(100 + n), program: 'token', mint: mint(n), owner: OWNER, amount: 1_000_000n, decimals: 6, lamports: 2_000_000n },
    ...{ delegate: null, delegatedAmount: null, closeAuthority: null, frozen: false, isNative: false, condition: { kind: 'holding' }, explanation: '' },
    ...{ flags: [], accountExtensions: [], mintExtensions: [], mintAuthorities: null, display: null },
    ...patch,
  }) as unknown as TokenAccount;

const frozen = { frozen: true, condition: { kind: 'frozen-holding' } };
const withheld = { program: 'token-2022', accountExtensions: [{ kind: 'transferFeeAmount', withheldAmount: 5n }] };
const feeToken = { kind: 'transferFeeConfig', withdrawWithheldAuthority: null, withheldAmount: 0n, older: { basisPoints: 100, maximumFee: 100n }, newer: { basisPoints: 100, maximumFee: 100n } };
const unknownExtension = { program: 'token-2022', condition: { kind: 'unknown-extension', where: 'mint', typeIds: [99] } };

interface Case {
  accounts?: Record<string, unknown>[];
  reading?: MarketReading | 'none';
  quote?: QuoteResult | 'none';
  expect: string;
  flag?: Partial<ClassifiedHolding['flags']>;
  blocks?: string[];
  note?: string | null;
}
const inputs = (c: Case) => {
  const accounts = (c.accounts ?? [{}]).map((patch, i) => account(1, { address: mint(100 + i), ...patch }));
  const id = accounts[0]!.mint!;
  const readings = new Map(c.reading === 'none' ? [] : [[id as string, c.reading ?? priced('10')]]);
  const quotes = new Map(c.quote === 'none' ? [] : [[id as string, c.quote ?? sells]]);
  return { accounts, readings, quotes };
};
const one = (c: Case): ClassifiedHolding => {
  const { accounts, readings, quotes } = inputs(c);
  return classify(accounts, readings, quotes).holdings[0]!;
};

const unlisted: MarketReading = { marketData: 'unlisted', fetchedAt: NOW };
const skippedUnlisted: QuoteResult = { kind: 'skipped', reason: 'unlisted' };
const nft = { decimals: 0, amount: 1n };
const nonTransferable = { program: 'token-2022', condition: { kind: 'non-transferable' }, mintExtensions: [{ kind: 'nonTransferable' }] };
const FEES_STUCK = 'It holds transfer fees that cannot be moved out, because its token no longer has a transfer-fee setting. Its rent stays in the account.';
const OTHERS_CLOSE = 'Someone else can close this account, and only they can. Its rent stays in the account.';

// Where a case gives no quote, the map holds one that pays: a holding that cannot move or is not quotable must not carry it.
const CASES: Record<string, Case> = {
  'a frozen balance is Blocked': { accounts: [frozen], expect: 'Blocked', blocks: ['frozen'] },
  'a paused token is Blocked': { accounts: [{ program: 'token-2022', condition: { kind: 'paused-holding' }, mintExtensions: [{ kind: 'pausable', paused: true }] }], expect: 'Blocked', blocks: ['paused'] },
  'a non-transferable token is Blocked': { accounts: [nonTransferable], expect: 'Blocked', blocks: ['non-transferable'] },
  'so is a non-transferable account': { accounts: [{ program: 'token-2022', accountExtensions: [{ kind: 'nonTransferableAccount' }] }], expect: 'Blocked', blocks: ['non-transferable'] },
  'fees that cannot be released do not stop a sale: a note on the rent': { accounts: [withheld], expect: 'Sellable', blocks: [], note: FEES_STUCK },
  'fees that can be released need no note': { accounts: [{ ...withheld, mintExtensions: [feeToken] }], expect: 'Sellable', blocks: [], note: null, flag: { approximate: true } },
  'someone else can close it: a note on the rent, classified by the quote': { accounts: [{ closeAuthority: OTHER }], expect: 'Sellable', blocks: [], note: OTHERS_CLOSE },
  'the same with no quote': { accounts: [{ closeAuthority: OTHER }], quote: refused, expect: 'CantSellNow no-quote', note: OTHERS_CLOSE },
  'one free account is enough: classified by its quote, the stuck part named': { accounts: [frozen, {}], expect: 'Sellable', blocks: ['frozen'] },
  'an unsupported extension keeps its price and quote, not offered here': { accounts: [unknownExtension], expect: 'Sellable', blocks: [], flag: { saleNotHere: 'Sellable elsewhere, not offered here: this token uses an extension this app does not support' } },
  'a frozen account is Blocked also with an unsupported extension': { accounts: [{ ...unknownExtension, frozen: true }], expect: 'Blocked', blocks: ['frozen'] },
  'a confidential balance beside an open one follows the quote': { accounts: [{ program: 'token-2022', flags: [{ kind: 'confidential-balance', reason: 'r' }] }], expect: 'Sellable', blocks: [] },
  'under $0.05 is Dust even with a quote': { reading: priced('0.049'), expect: 'Dust' },
  'so is under $0.05 at an old price': { reading: priced('0.01', { old: true }), expect: 'Dust' },
  'exactly $0.05 is not dust': { reading: priced('0.05'), expect: 'Sellable' },
  'an old price with a quote is Sellable': { reading: priced('3', { old: true }), expect: 'Sellable' },
  'a plain refusal': { quote: refused, expect: 'CantSellNow no-quote' },
  'not this much at once': { quote: notAtOnce, expect: 'CantSellNow not-at-once' },
  'unlisted, not asked yet': { reading: unlisted, quote: skippedUnlisted, expect: 'CantSellNow unlisted', flag: { unlisted: true } },
  'unlisted, quoted at the burn step': { reading: unlisted, expect: 'Sellable', flag: { unlisted: true } },
  'an unlisted collectible is not valued here, in a group of its own': { accounts: [nft], reading: unlisted, expect: 'Collectible', flag: { collectible: true, unlisted: true } },
  'a listed token with no decimals is quoted like any other': { accounts: [{ decimals: 0, amount: 3n }], expect: 'Sellable', flag: { collectible: true } },
  'no reserve anywhere, not asked': { quote: { kind: 'skipped', reason: 'zero-reserve' }, expect: 'CantSellNow empty-pool' },
  'still waiting': { quote: 'none', expect: 'Unquoted waiting' },
  'an error is never a verdict': { quote: { kind: 'error', transient: true, code: 'timeout' }, expect: 'Unquoted error' },
  'CoinGecko could not be asked: the quote still decides': { reading: 'none', expect: 'Sellable', flag: { unlisted: false } },
  'wrapped SOL is SOL, offered nothing': { accounts: [{ mint: SOL_MINT, isNative: true, decimals: 9, amount: 1_000_000_000n }], expect: 'Sellable', flag: { wrappedSol: true, saleNotHere: null } },
};

describe('one rule per row', () => {
  it.each(Object.entries(CASES))('%s', (_, c) => {
    const holding = one(c);
    expect(shown(holding)).toBe(c.expect);
    if (c.blocks) expect(holding.transferBlocks).toEqual(c.blocks);
    if (c.note !== undefined) expect(holding.rentNotes).toEqual(c.note === null ? [] : [c.note]);
    if (c.flag) expect(holding.flags).toMatchObject(c.flag);
    // "Could sell" counts it exactly when it is Sellable.
    const { accounts, readings, quotes } = inputs(c);
    const totals = aggregate({ reading: { accounts, pages: [] }, readings, quotes, solUsd: parseDecimal('100'), coingeckoUnavailable: false, nowMs: NOW });
    expect(totals.couldSell.count).toBe(holding.status === 'Sellable' ? 1 : 0);
  });

  it('the planner asks nothing of an unlisted collectible, also when unlisted ones are asked for', () => {
    const accounts = [account(1, nft), account(2), account(3, nft)];
    const readings = [unlisted, unlisted, priced('9')];
    const plan = planQuotes(holdingsOf(accounts).map((h, i) => valueHolding(h, readings[i]!)), { unlisted: true });
    expect(plan.jobs.map((j) => j.mint)).toEqual([mint(3), mint(2)]);
    expect(plan.skipped.get(mint(1) as Mint)).toEqual({ kind: 'skipped', reason: 'collectible' });
  });

  it('Blocked for selling is not "nothing can be done": a non-transferable token can still be burned, if the gate allows it', () => {
    const of = (patch: Record<string, unknown>[], reading: MarketReading = unlisted) => {
      const holding = one({ accounts: patch, reading, quote: 'none', expect: '' });
      return [holding.status, holding.burn, quoteAllowsBurn(holding.quote, holding.marketData), analyzeAccount(holding.accounts[0]).closability.kind];
    };
    expect(of([nonTransferable])).toEqual(['Blocked', 'if-gate-allows', true, 'burn-close']);
    expect(of([nonTransferable], priced('10'))).toEqual(['Blocked', 'if-gate-allows', true, 'burn-close']);
    // CoinGecko not reached: the gate's other half is unknown, so no.
    expect(of([nonTransferable], { marketData: 'unchecked' })).toEqual(['Blocked', 'if-gate-allows', false, 'burn-close']);
    // Frozen, also when non-transferable too: neither sold nor burned.
    expect(of([frozen])).toEqual(['Blocked', 'never', false, 'blocked']);
    expect(of([{ ...nonTransferable, frozen: true }])).toEqual(['Blocked', 'never', false, 'blocked']);
    // A collectible is never burned, transferable or not.
    expect(of([{ ...nonTransferable, ...nft }]).slice(0, 2)).toEqual(['Blocked', 'never']);
    expect(planQuotes([valueHolding(holdingsOf([account(1, nonTransferable)])[0]!, unlisted)]).skipped.get(mint(1) as Mint)).toEqual({ kind: 'skipped', reason: 'non-transferable' });
  });

  it('a collectible and wrapped SOL are never in a burn plan', () => {
    for (const patch of [{ decimals: 0, amount: 1n }, { isNative: true, mint: SOL_MINT }]) expect(analyzeAccount(account(1, patch)).closability.kind).toBe('keep');
  });

  it('accounts with nothing in them are Empty or Blocked, never holdings', () => {
    const empty = (n: number, patch: Record<string, unknown> = {}) => account(n, { amount: 0n, condition: { kind: 'closable-empty' }, ...patch });
    const accounts = [
      empty(1),
      empty(2, { frozen: true, condition: { kind: 'frozen-empty' } }),
      empty(3, { isNative: true, mint: SOL_MINT }),
      empty(4, { closeAuthority: OTHER, condition: { kind: 'empty-blocked', reasons: ['foreign-close-authority'] } }),
      empty(5, { condition: { kind: 'empty-blocked', reasons: ['confidential-balance'] } }),
      empty(6, { mint: null, amount: null, condition: { kind: 'unreadable', reason: 'malformed-account' } }),
    ];
    const result = classify(accounts, new Map(), new Map());
    const ids = (list: readonly TokenAccount[]) => list.map((a) => accounts.indexOf(a) + 1);
    expect([result.holdings.length, ids(result.empty), ids(result.blocked)]).toEqual([0, [1, 2, 3], [4, 5, 6]]);
  });
});

// ---- the example wallets as recorded --------------------------------------------------------------------------------

describe('the three example wallets, as recorded', () => {
  let results: Record<WalletId, Classification>;
  let accountsIn: Record<WalletId, number>;

  beforeAll(async () => {
    const { wallets } = await pricedWallets();
    const recorded = (loadFixture('jupiter', 'r22-quoted-wallets').response.body as { wallets: Record<WalletId, { mint: string; kind: 'ok' | 'notAtOnce' }[]> }).wallets;
    const run = (id: WalletId) => {
      const { reading, valued } = wallets[id];
      const quotes = new Map<string, QuoteResult>(planQuotes(valued).skipped);
      for (const q of recorded[id]) quotes.set(q.mint, q.kind === 'ok' ? sells : notAtOnce);
      return classify(reading.accounts, new Map(valued.map((h) => [h.mint, h.reading])), quotes);
    };
    results = { tidy: run('tidy'), t22: run('t22'), many: run('many') };
    accountsIn = { tidy: wallets.tidy.reading.accounts.length, t22: wallets.t22.reading.accounts.length, many: wallets.many.reading.accounts.length };
  });

  it('every account is in exactly one place, and nothing is called "no market"', () => {
    for (const [id, c] of Object.entries(results)) {
      expect(c.holdings.reduce((n, h) => n + h.accounts.length, 0) + c.empty.length + c.blocked.length, id).toBe(accountsIn[id as WalletId]);
      expect(c.holdings.map((h) => h.status as string)).not.toContain('NoMarket');
    }
  });

  it('counts by status', () => {
    const counts = Object.fromEntries(
      Object.entries(results).map(([id, c]) => {
        const tally: Record<string, number> = {};
        for (const h of c.holdings) tally[shown(h)] = (tally[shown(h)] ?? 0) + 1;
        return [id, { ...tally, emptyAccounts: c.empty.length, blockedAccounts: c.blocked.length }];
      }),
    );
    expect(counts).toMatchSnapshot();
  });
});
