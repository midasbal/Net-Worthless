// R3.5: classification stage 2. Final statuses of the research samples E1 and D10, then one rule per case.
import { describe, expect, it } from 'vitest';

import type { Mint } from '@core/address';
import { aggregate } from '@core/aggregate';
import type { QuoteResult, TokenAccount } from '@core/domain';
import { evaluateBurn, type GateInput, type GateVerdict } from '@core/gate/evaluator';
import { holdingsOf, valueHolding, type MarketReading } from '@core/market';
import type { RecordReading } from '@core/market-analysis';
import { div, fromBaseUnits, parseDecimal } from '@core/money';
import { checkedRowText, classifyChecked, withCheckedQuotes, type CheckedHolding } from '@core/no-market';
import { planQuotes } from '@core/sellable';

import { burnableAccount, E1, E1_AT, e1Reading, e1Verdict, mintOf } from './support/e1-gate';
import { loadFixture } from './support/fixtures';
import { readRecorded } from './support/reader';
import { addressFrom } from './support/token-bytes';

const d = parseDecimal;
const refused = (at: number): QuoteResult => ({ kind: 'noQuote', scope: 'atAnySize', part: null, quotedAt: at as never });
const sells = (at: number): QuoteResult => ({ kind: 'ok', sellable: 1_000n as never, quotedOut: 1_000n as never, priceImpact: null, quotedAt: at as never, approximate: false });
const shown = (h: CheckedHolding) => (h.why ? `${h.status} ${h.why}` : h.status);

describe('the research sample E1: final statuses (each token with its real decimals and mint authority)', () => {
  const accounts = E1.map((t, i) => burnableAccount(t.mint, i));
  const noPool = E1.filter((t) => t.pools.length === 0);
  const readings = new Map(E1.map((t) => [t.mint, e1Reading(t)]));
  // The first screen asks Jupiter about what CoinGecko lists; an unlisted token waits for the burn step.
  const screen = new Map<string, QuoteResult>(E1.map((t) => [t.mint, t.pools.length === 0 ? { kind: 'skipped', reason: 'unlisted' } : refused(E1_AT)]));
  const checks = new Map(E1.map((t, i) => [t.mint, e1Verdict(t, accounts[i])]));
  const statuses = (given: ReadonlyMap<string, GateVerdict>) => {
    const result = classifyChecked(accounts, readings, screen, given, E1_AT);
    return Object.fromEntries(E1.map((t) => [t.name, shown(result.holdings.find((h) => h.mint === (t.mint as Mint))!)]));
  };

  it('before the burn step nothing is "No market": 17 refused, 14 unlisted still to be asked, 6 collectibles', () => {
    const before = Object.values(statuses(new Map()));
    const count = (status: string) => before.filter((s) => s === status).length;
    expect([count('CantSellNow no-quote'), count('CantSellNow unlisted'), count('Collectible')]).toEqual([17, 14, 6]);
  });

  it('after it: 11 "No market", 20 "can\u2019t sell now", 6 collectibles', () => {
    const after = statuses(checks);
    const names = (status: string, pools: boolean) => E1.filter((t) => after[t.name] === status && t.pools.length > 0 === pools).map((t) => t.name).sort();
    expect([names('NoMarket', false).length, names('NoMarket', true)]).toEqual([8, ['46B1ka', '6dSYvK', '88AYm3']]);
    expect(names('CantSellNow no-quote', true)).toEqual(['4uCRv6', 'CEyqpX', 'EBztaE', 'EPCT', 'GOFX', 'GuwRqN', 'LDT', 'ORCA look-alike', 'RTX', 'SOBB', 'UST', 'VALOR', 'sSTREAM', 'xWHALES']);
    // The six with no pool that a program can still mint are quoted, refused and kept; the six with no decimals are collectibles,
    // never quoted (one of them is also program-minted).
    expect(names('CantSellNow no-quote', false)).toHaveLength(6);
    expect(noPool.filter((t) => after[t.name] === 'CantSellNow no-quote').every((t) => mintOf(t.mint).mintByProgram && mintOf(t.mint).decimals > 0)).toBe(true);
    expect(noPool.filter((t) => after[t.name] === 'Collectible').map((t) => mintOf(t.mint).decimals)).toEqual([0, 0, 0, 0, 0, 0]);
  });
});

describe('the research sample D10: final statuses', () => {
  const EXPECTED: Record<string, string> = {
    MEW: 'Sellable', CLOUD: 'Sellable', 'hyloSOL+': 'Sellable', cbBTC: 'Sellable', KET: 'Sellable', DBR: 'Sellable', IQ50: 'Sellable',
    xORCA: 'Sellable', FAF: 'Sellable', BERN: 'Sellable', TripleT: 'Sellable', CASHCAT: 'Sellable', PENGU: 'Sellable',
    USD1: 'Dust', VALOR: 'Dust',
    // xWHALES and sSTREAM are minted by a program, so they are kept (R4.1). Both were "No market" under R3.5's rules.
    xWHALES: 'CantSellNow no-quote', sSTREAM: 'CantSellNow no-quote',
    RTX: 'CantSellNow no-quote', GOFX: 'CantSellNow no-quote', EPCT: 'CantSellNow no-quote', UST: 'CantSellNow no-quote',
    SOBB: 'CantSellNow no-quote', LDT: 'CantSellNow no-quote',
  };

  it('hyloSOL+ stays sellable and SOBB stays uncertain', async () => {
    const rows = (loadFixture('jupiter', 'd10-holdings').response.body as { holdings: { symbol: string; mint: string; listedUsd: string; reserveUsd: string; daysSinceLastTrade: string; quote: 'ok' | 'no-quote' }[] }).holdings;
    const wanted = new Set(rows.map((r) => r.mint));
    const accounts = (await readRecorded('many')).reading.accounts.filter((a) => a.mint !== null && wanted.has(a.mint) && a.amount !== 0n);
    const held = new Map(holdingsOf(accounts).map((h) => [h.mint as string, h]));
    // What each balance was listed at, the reserve and the age, as in that run; CoinGecko's last-trade time from E1.
    const readings = new Map<string, MarketReading>(
      rows.map((r) => {
        const h = held.get(r.mint)!;
        const old = d(r.daysSinceLastTrade).gt(d('7'));
        return [r.mint, { marketData: 'read', fetchedAt: E1_AT, token: { name: r.symbol as never, symbol: r.symbol as never, imageUrl: null, decimals: h.decimals!, totalReserveUsd: d(r.reserveUsd), volume24hUsd: null, topPools: [] }, price: { usd: div(d(r.listedUsd), fromBaseUnits(h.raw, h.decimals!)), status: old ? 'old' : 'current', lastTradeAt: E1.find((t) => t.mint === r.mint)?.stamp ?? null } }];
      }),
    );
    const plan = planQuotes(rows.map((r) => valueHolding(held.get(r.mint)!, readings.get(r.mint)!)));
    const screen = new Map<string, QuoteResult>(rows.map((r) => [r.mint, plan.skipped.get(r.mint as Mint) ?? (r.quote === 'ok' ? sells(E1_AT) : refused(E1_AT))]));
    // The burn step checks what the run could not sell; E1 holds CoinGecko's pools for those nine.
    const checks = new Map(
      rows
        .filter((r) => r.quote === 'no-quote')
        .map((r) => {
          const account = accounts.find((a) => a.mint === r.mint)!;
          return [r.mint, e1Verdict(E1.find((t) => t.mint === r.mint)!, account, readings.get(r.mint)!)] as const;
        }),
    );
    const result = classifyChecked(accounts, readings, screen, checks, E1_AT);
    const symbol = (h: CheckedHolding) => rows.find((r) => r.mint === h.mint)!.symbol;
    expect(Object.fromEntries(result.holdings.map((h) => [symbol(h), shown(h)]))).toEqual(EXPECTED);
    expect(checkedRowText(result.holdings.find((h) => symbol(h) === 'sSTREAM')!)).toBe('Minted by a program: it may be a pool share or a receipt. Withdraw it through the app that issued it instead.');
  });
});

// ---- one rule per case ---------------------------------------------------------------------------------------------

const NOW = 1_800_000_000_000;
const MINT = addressFrom(1) as Mint;
/** A plain classic holding of this file's own mint (test-input). */
const plain = (n = 0, amount = 1_000_000n): TokenAccount =>
  ({
    ...{ address: addressFrom(8_000 + n), program: 'token', mint: MINT, owner: addressFrom(900), amount, decimals: 6, lamports: 2_039_280n },
    ...{ delegate: null, delegatedAmount: null, closeAuthority: null, frozen: false, isNative: false, condition: { kind: 'holding' }, explanation: '' },
    ...{ flags: [], accountExtensions: [], mintExtensions: [], mintAuthorities: { mint: false, freeze: false, mintByProgram: false }, display: null },
  }) as unknown as TokenAccount;
const account = plain();
const unlisted: MarketReading = { marketData: 'unlisted', fetchedAt: NOW };

interface Check {
  record?: RecordReading;
  result?: QuoteResult;
  held?: TokenAccount;
  at?: number;
}
function check({ record = { state: 'no-pool' }, result, held = account, at = NOW }: Check = {}): GateVerdict {
  const holding = valueHolding(holdingsOf([held])[0]!, { ...unlisted, fetchedAt: at } as MarketReading);
  const input: GateInput = { holding, ownerKind: 'wallet', readAt: at, quote: { result: result ?? refused(at), amount: holding.raw }, market: { record, readAt: at }, nowMs: at };
  return evaluateBurn(input);
}

function row(verdict: GateVerdict | null, options: { screen?: QuoteResult; held?: TokenAccount; reading?: MarketReading; now?: number } = {}): CheckedHolding {
  const held = options.held ?? account;
  const screen = new Map([[MINT as string, options.screen ?? ({ kind: 'skipped', reason: 'unlisted' } as QuoteResult)]]);
  return classifyChecked([held], new Map([[MINT, options.reading ?? unlisted]]), screen, new Map(verdict ? [[MINT, verdict]] : []), options.now ?? NOW).holdings[0]!;
}

describe('"No market" only on the gate’s say', () => {
  it('an unlisted token gets there after the burn step has quoted it, with the date of the check', () => {
    expect(shown(row(null))).toBe('CantSellNow unlisted');
    const after = row(check());
    expect([shown(after), checkedRowText(after)]).toEqual(['NoMarket', 'No market: Jupiter had no quote and CoinGecko shows no market, checked 2027-01-15.']);
  });

  it('a kept token stays "can’t sell now", and says it is unclear', () => {
    const kept = row(check({ record: { state: 'too-many-pools' } }));
    expect([shown(kept), checkedRowText(kept), kept.check?.kind]).toEqual(['CantSellNow no-quote', "Can't sell now: still trading or unclear.", 'keep']);
  });

  it('never before the pools were read: a refusal alone changes nothing but the reason', () => {
    const screenOnly = row(null, { screen: refused(NOW) });
    expect([shown(screenOnly), checkedRowText(screenOnly)]).toEqual(['CantSellNow no-quote', null]);
  });

  it('not for a part-sale, a newer sale, a changed balance or a check ten minutes old', () => {
    expect(shown(row(check({ result: { kind: 'noQuote', scope: 'atFullSize', part: null, quotedAt: NOW as never } })))).toBe('CantSellNow not-at-once');
    expect(shown(row(check({ at: NOW - 5_000 }), { screen: sells(NOW) }))).toBe('Sellable');
    expect(shown(row(check(), { screen: refused(NOW), held: plain(0, 2_000_000n) }))).toBe('CantSellNow no-quote');
    expect([shown(row(check(), { now: NOW + 599_999 })), shown(row(check(), { now: NOW + 600_000 }))]).toEqual(['NoMarket', 'CantSellNow no-quote']);
  });

  it('a second account the gate did not see keeps the row as it was', () => {
    const verdict = check();
    const two = [account, plain(1)];
    const result = classifyChecked(two, new Map([[MINT, unlisted]]), new Map([[MINT as string, refused(NOW)]]), new Map([[MINT, verdict]]), NOW);
    expect(shown(result.holdings[0]!)).toBe('CantSellNow no-quote');
  });

  it('Dust stays Dust, whatever the gate would approve', () => {
    const reading: MarketReading = { marketData: 'read', fetchedAt: NOW, token: { name: 'N' as never, symbol: 'S' as never, imageUrl: null, decimals: 6, totalReserveUsd: d('1'), volume24hUsd: null, topPools: [] }, price: { usd: d('0.01'), status: 'old', lastTradeAt: NOW / 1000 - 200 * 86_400 } };
    expect(shown(row(check(), { reading }))).toBe('Dust');
  });

  it('only the gate’s own approvals count: a copy of an eligible verdict does not', () => {
    const verdict = check();
    if (verdict.kind !== 'eligible') throw new Error('expected eligible');
    const copied: GateVerdict = { ...verdict, approvals: verdict.approvals.map((a) => ({ ...a })) };
    expect([shown(row(verdict)), shown(row(copied))]).toEqual(['NoMarket', 'CantSellNow no-quote']);
  });

  it('what the burn step learns counts in the totals too: an unlisted token that sells is Sellable and in "could sell"', () => {
    const verdict = check({ result: sells(NOW) });
    expect(shown(row(verdict))).toBe('Sellable');
    const quotes = withCheckedQuotes([account], new Map([[MINT as string, { kind: 'skipped', reason: 'unlisted' } as QuoteResult]]), new Map([[MINT, verdict]]));
    const totals = aggregate({ reading: { accounts: [account], pages: [] }, readings: new Map([[MINT, unlisted]]), quotes, solUsd: d('100'), coingeckoUnavailable: false, nowMs: NOW });
    expect([totals.couldSell.count, totals.couldSell.lamports]).toEqual([1, 1_000n]);
  });
});
