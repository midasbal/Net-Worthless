// R3.4: the burn gate. A table of cases with their verdicts and reasons, the research sample E1, a property (nothing lacking either
// positive signal is ever approved), staleness and copies, and the collector that gathers the evidence.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createBurnCheck } from '@client/burn-check';
import { createJupiterOrderClient } from '@client/jupiter-order';
import { createQuoteScheduler } from '@client/quote-scheduler';
import type { Mint } from '@core/address';
import { planBatches } from '@core/batch-planner';
import { closeTransaction } from '@core/close-transaction';
import { grantConsent, madeByConsent, requiredTexts, usableConsent } from '@core/consent';
import { KEEP_REASON } from '@core/copy/gate';
import type { QuoteResult, TokenAccount } from '@core/domain';
import { usableApproval, type GateApproved } from '@core/gate';
import { evaluateBurn, type GateInput, type GateVerdict } from '@core/gate/evaluator';
import { holdingsOf, valueHolding, type MarketReading } from '@core/market';
import { analyseRecord, type RecordReading } from '@core/market-analysis';
import { marketFacts, type DayCandle, type PoolHistory, type PoolRef } from '@core/market-record';
import { parseDecimal } from '@core/money';
import { SOL_MINT } from '@core/sellable';

import { E1, e1Verdict } from './support/e1-gate';
import { loadFixture } from './support/fixtures';
import { addressFrom } from './support/token-bytes';
import { consent } from './support/consent';

const DAY = 86_400;
const d = parseDecimal;
const NOW = Date.parse('2026-12-07T12:00:00Z');
const TODAY = Date.parse('2026-12-07T00:00:00Z') / 1000;
const ago = (days: number) => TODAY - days * DAY;
const OWNER = addressFrom(900);
const MINT = addressFrom(1);

const account = (patch: Record<string, unknown> = {}): TokenAccount =>
  ({
    ...{ address: addressFrom(100), program: 'token', mint: MINT, owner: OWNER, amount: 1_000_000n, decimals: 6, lamports: 2_039_280n },
    ...{ delegate: null, delegatedAmount: null, closeAuthority: null, frozen: false, isNative: false, condition: { kind: 'holding' }, explanation: '' },
    ...{ flags: [], accountExtensions: [], mintExtensions: [], mintAuthorities: { mint: false, freeze: false, mintByProgram: false }, display: null },
    ...patch,
  }) as unknown as TokenAccount;

/** Priced at an old price whose pool last traded `stampDays` ago (null: CoinGecko gave no time). */
const priced = (stampDays: number | null = 120, usd = '0.5'): MarketReading => ({
  marketData: 'read',
  fetchedAt: NOW,
  token: { name: 'N' as never, symbol: 'SYM' as never, imageUrl: null, decimals: 6, totalReserveUsd: d('3'), volume24hUsd: d('0'), topPools: [] },
  price: { usd: d(usd), status: 'old', lastTradeAt: stampDays === null ? null : ago(stampDays) + 60 },
});
const unlisted: MarketReading = { marketData: 'unlisted', fetchedAt: NOW };

const candle = (timestamp: number, volume = '100'): DayCandle => ({ timestamp, close: d('1'), volumeUsd: d(volume) });
interface Pools {
  candles?: DayCandle[];
  listed?: number;
  checked?: number;
  more?: boolean;
  recentRead?: boolean;
}
function quiet(p: Pools = {}): RecordReading {
  const pool: PoolRef = { address: 'p', createdAt: null };
  const history: PoolHistory = { pool, candles: new Map((p.candles ?? [candle(ago(120))]).map((c) => [c.timestamp, c])), recentRead: p.recentRead ?? true, startReached: true };
  const listed = p.listed ?? 1;
  return { state: 'read', facts: marketFacts([history], { pools: [pool], more: p.more ?? false }, NOW), pools: { listed, checked: p.checked ?? listed, more: p.more ?? false } };
}
const refused: Extract<QuoteResult, { kind: 'noQuote' }> = { kind: 'noQuote', scope: 'atAnySize', part: null, quotedAt: (NOW - 1_000) as never };

interface Case {
  accounts?: Record<string, unknown>[];
  reading?: MarketReading;
  quote?: QuoteResult | null;
  amount?: bigint;
  record?: RecordReading | null;
  readAt?: number;
  recordAt?: number;
  ownerKind?: GateInput['ownerKind'];
}
function input(c: Case = {}): GateInput {
  const accounts = (c.accounts ?? [{}]).map((patch, i) => account({ address: addressFrom(100 + i), ...patch }));
  const holding = valueHolding(holdingsOf(accounts)[0]!, c.reading ?? priced());
  return {
    holding,
    ownerKind: c.ownerKind ?? 'wallet',
    readAt: c.readAt ?? NOW - 1_000,
    quote: c.quote === null ? null : { result: c.quote ?? refused, amount: c.amount ?? holding.raw },
    market: c.record === null ? null : { record: c.record ?? quiet(), readAt: c.recordAt ?? NOW - 1_000 },
    nowMs: NOW,
  };
}
const said = (v: GateVerdict) => (v.kind === 'eligible' ? `eligible ${v.evidence.signal}` : v.reasons.join(' '));

// ---- the table ----------------------------------------------------------------------------------------------------

const CASES: Record<string, [Case, string]> = {
  // Both signals.
  'no pool at all, unlisted': [{ reading: unlisted, record: { state: 'no-pool' } }, 'eligible no-pool'],
  'every pool read and quiet, the stamp old': [{}, 'eligible quiet-pools'],
  'six pools, all read': [{ record: quiet({ listed: 6 }) }, 'eligible quiet-pools'],
  'a few cents still traded today is not a market': [{ record: quiet({ candles: [candle(ago(120)), candle(ago(0), '9.99')] }) }, 'eligible quiet-pools'],
  'dormant: the last $10 day and CoinGecko’s last trade 90 days ago': [{ record: quiet({ candles: [candle(ago(90))] }), reading: priced(91) }, 'eligible quiet-pools'],
  // Jupiter's side.
  'a quote: it sells': [{ quote: { kind: 'ok', sellable: 1n as never, quotedOut: 1n as never, priceImpact: null, quotedAt: NOW as never, approximate: false } }, 'sells'],
  'an error, which is also what unknown wording becomes': [{ quote: { kind: 'error', transient: false, code: 'validation' } }, 'quote-error'],
  'only part can be taken': [{ quote: { kind: 'noQuote', scope: 'atFullSize', part: null, quotedAt: NOW as never } }, 'not-at-once'],
  'not asked': [{ quote: null }, 'not-asked'],
  'skipped as dust': [{ quote: { kind: 'skipped', reason: 'dust' } }, 'not-asked'],
  'still pending': [{ quote: { kind: 'pending' } }, 'not-asked'],
  'a quote a minute old': [{ quote: { ...refused, quotedAt: (NOW - 60_000) as never } }, 'quote-stale'],
  'asked about another amount': [{ amount: 999_999n }, 'quote-other-amount'],
  // CoinGecko's side.
  'CoinGecko was not asked about the token': [{ reading: { marketData: 'unchecked' } }, 'no-market-data'],
  'its row was unreadable': [{ reading: { marketData: 'unreadable', fetchedAt: NOW } }, 'no-market-data'],
  'the pools were not read': [{ record: null }, 'record-not-read'],
  'CoinGecko unavailable': [{ record: { state: 'unavailable' } }, 'record-unavailable'],
  'the run’s limit': [{ record: { state: 'limit' } }, 'run-limit'],
  'an unreadable pool list': [{ record: { state: 'unreadable' } }, 'pools-unreadable'],
  'too many pools to read': [{ record: { state: 'too-many-pools' } }, 'too-many-pools'],
  'seven pools': [{ record: quiet({ listed: 7 }) }, 'too-many-pools'],
  'a full list of twenty': [{ record: quiet({ listed: 2, more: true }) }, 'too-many-pools'],
  'a pool not read': [{ record: quiet({ listed: 2, checked: 1 }) }, 'pools-unread'],
  'a newest page missing': [{ record: quiet({ recentRead: false }) }, 'page-missing'],
  '$10 traded 29 days ago': [{ record: quiet({ candles: [candle(ago(29), '10')] }) }, 'traded-recently'],
  'fading: $10 traded 30 days ago': [{ record: quiet({ candles: [candle(ago(30), '10')] }) }, 'fading'],
  'fading: $10 traded 89 days ago': [{ record: quiet({ candles: [candle(ago(89), '10')] }) }, 'fading'],
  'fading, as the look-alike ORCA was: $10 53 days ago, last trade 49': [{ record: quiet({ candles: [candle(ago(53)), candle(ago(49), '2')] }), reading: priced(49) }, 'fading stamp-recent'],
  'CoinGecko’s last trade 89 days ago': [{ reading: priced(89), record: quiet({ candles: [candle(ago(120)), candle(ago(89), '1')] }) }, 'stamp-recent'],
  'CoinGecko’s last trade 29 days ago': [{ reading: priced(29), record: quiet({ candles: [candle(ago(29), '1')] }) }, 'stamp-recent'],
  'no last-trade time': [{ reading: priced(null) }, 'no-stamp'],
  'unlisted with pools: no time to confirm the quiet': [{ reading: unlisted }, 'no-stamp'],
  'trading elsewhere: a stamp later than any candle': [{ reading: priced(100), record: quiet({ candles: [candle(ago(120))] }) }, 'trading-elsewhere'],
  'a stamp with no candle at all': [{ record: quiet({ candles: [] }) }, 'answers-disagree'],
  'a price beside "no pool"': [{ record: { state: 'no-pool' } }, 'answers-disagree'],
  'CoinGecko evidence ten minutes old': [{ recordAt: NOW - 600_000 }, 'record-stale'],
  // The account.
  frozen: [{ accounts: [{ frozen: true }] }, 'frozen'],
  'one frozen account of two': [{ accounts: [{}, { frozen: true }] }, 'frozen'],
  paused: [{ accounts: [{ program: 'token-2022', mintExtensions: [{ kind: 'pausable', paused: true }] }] }, 'paused'],
  'non-transferable': [{ accounts: [{ program: 'token-2022', mintExtensions: [{ kind: 'nonTransferable' }] }] }, 'non-transferable'],
  'a collectible': [{ accounts: [{ decimals: 0, amount: 1n }] }, 'collectible'],
  'wrapped SOL': [{ accounts: [{ mint: SOL_MINT, isNative: true, decimals: 9 }] }, 'wrapped-sol'],
  'someone else may close it': [{ accounts: [{ closeAuthority: addressFrom(7) }] }, 'account'],
  'the issuer must sign a burn': [{ accounts: [{ program: 'token-2022', flags: [{ kind: 'permissioned-burn', authority: addressFrom(7), reason: 'r' }] }] }, 'account'],
  'an extension this app does not know': [{ accounts: [{ program: 'token-2022', condition: { kind: 'unknown-extension', where: 'mint', typeIds: [99] } }] }, 'account'],
  'a program-owned wallet': [{ ownerKind: 'program-owned' }, 'program-owned'],
  // Who can still mint it.
  'minted by a program, although both signals hold': [{ accounts: [{ mintAuthorities: { mint: true, freeze: false, mintByProgram: true } }] }, 'program-minted'],
  'minted by a wallet': [{ accounts: [{ mintAuthorities: { mint: true, freeze: false, mintByProgram: false } }] }, 'eligible quiet-pools'],
  'the mint was not read': [{ accounts: [{ mintAuthorities: null }] }, 'account'],
  'the wallet read a minute ago': [{ readAt: NOW - 60_000 }, 'account-stale'],
};

describe('the table', () => {
  it.each(Object.entries(CASES))('%s', (_, [c, expected]) => {
    const verdict = evaluateBurn(input(c));
    expect(said(verdict)).toBe(expected);
    if (verdict.kind === 'keep') for (const reason of verdict.reasons) expect(KEEP_REASON[reason]).toMatch(/\.$/);
  });

  it('every reason there is has a case or is the collector’s own', () => {
    const seen = new Set(Object.values(CASES).flatMap(([, e]) => e.split(' ')));
    expect(Object.keys(KEEP_REASON).filter((r) => !seen.has(r))).toEqual([]);
  });

  it('carries what the confirmation needs: typing from $1 of CoinGecko value, and for every value it does not know', () => {
    const consent = (reading: MarketReading) => evaluateBurn(input({ reading, record: reading === unlisted ? { state: 'no-pool' } : quiet() })).consent;
    expect([consent(priced(120, '0.99')).typed, consent(priced(120, '1')).typed, consent(unlisted).typed, consent(unlisted).valueUsd]).toEqual([false, true, true, null]);
    expect(consent(priced(120, '5'))).toMatchObject({ symbol: 'SYM', mint: MINT });
  });
});

// ---- the research sample ------------------------------------------------------------------------------------------

describe('the research sample (E1), with Jupiter refusing every token (test-input)', () => {
  it('establishes "no pool" for all twenty, approves eight, and no token with more than six pools', () => {
    const noPool = E1.filter((t) => t.pools.length === 0).map((t) => e1Verdict(t));
    expect(noPool.every((v) => v.evidence.signal === 'no-pool')).toBe(true);
    const tally = noPool.reduce<Record<string, number>>((n, v) => ((n[said(v)] = (n[said(v)] ?? 0) + 1), n), {});
    // The other twelve have no decimals (a collectible) or a program that can still mint them.
    expect(tally).toEqual({ 'eligible no-pool': 8, collectible: 5, 'program-minted': 6, 'collectible program-minted': 1 });
    for (const t of E1.filter((x) => x.pools.length > 6)) expect(said(e1Verdict(t)), t.name).toContain('too-many-pools');
  });

  it('refuses every still-trading token and the false death on CoinGecko’s side alone', () => {
    const passing = E1.filter((t) => (t.research === 'still-trading' || t.research === 'false-death') && e1Verdict(t).kind === 'eligible').map((t) => t.name);
    expect(passing).toEqual([]);
    // The look-alike ORCA, which the 30-day rule passed: its last $10 day was 52 days before.
    expect(said(e1Verdict(E1.find((t) => t.name === 'ORCA look-alike')!))).toBe('fading stamp-recent');
  });

  it('and which of the seven long-quiet ones pass', () => {
    const quietOnes = Object.fromEntries(E1.filter((t) => t.research === 'obituary').map((t) => [t.name, said(e1Verdict(t))]));
    expect(quietOnes).toEqual({
      // Both markets are quiet; a program can still mint both, so both are kept.
      xWHALES: 'program-minted',
      sSTREAM: 'program-minted',
      LDT: 'too-many-pools',
      '46B1ka': 'eligible quiet-pools',
      '6dSYvK': 'eligible quiet-pools',
      '88AYm3': 'eligible quiet-pools',
      EBztaE: 'stamp-recent',
    });
  });
});

// ---- the property -------------------------------------------------------------------------------------------------

describe('no input lacking either positive signal is ever approved', () => {
  const times = fc.constantFrom(NOW, NOW - 1_000, NOW - 59_999, NOW - 60_000, NOW - 599_999, NOW - 600_000);
  const quotes = fc.oneof(
    fc.constant(null),
    times.map((quotedAt): QuoteResult => ({ ...refused, quotedAt: quotedAt as never })),
    times.map((quotedAt): QuoteResult => ({ kind: 'noQuote', scope: 'atFullSize', part: null, quotedAt: quotedAt as never })),
    fc.constantFrom<QuoteResult>({ kind: 'pending' }, { kind: 'error', transient: true, code: 'timeout' }, { kind: 'skipped', reason: 'dust' }, { kind: 'ok', sellable: 1n as never, quotedOut: 1n as never, priceImpact: null, quotedAt: NOW as never, approximate: false }),
  );
  const stamps = fc.option(fc.integer({ min: 0, max: 400 }), { nil: null });
  const readings = fc.oneof(
    stamps.map((s) => priced(s)),
    fc.constantFrom<MarketReading>(unlisted, { marketData: 'unchecked' }, { marketData: 'unreadable', fetchedAt: NOW }),
  );
  const records = fc.oneof(
    fc.constant(null),
    fc.constantFrom<RecordReading>({ state: 'no-pool' }, { state: 'unreadable' }, { state: 'too-many-pools' }, { state: 'unavailable' }, { state: 'limit' }),
    fc
      .record({ days: fc.array(fc.tuple(fc.integer({ min: 0, max: 400 }), fc.constantFrom('0', '9.99', '10', '500')), { maxLength: 4 }), listed: fc.integer({ min: 1, max: 8 }), unread: fc.boolean(), recentRead: fc.boolean() })
      .map((r) => quiet({ candles: r.days.map(([day, volume]) => candle(ago(day), volume)), listed: r.listed, checked: r.unread ? r.listed - 1 : r.listed, recentRead: r.recentRead })),
  );

  it('holds over random inputs', () => {
    let approved = 0;
    fc.assert(
      fc.property(quotes, readings, records, times, times, fc.boolean(), (quote, reading, record, readAt, recordAt, frozen) => {
        const given = input({ quote, reading, record, readAt, recordAt, accounts: [{ frozen }] });
        const verdict = evaluateBurn(given);
        if (verdict.kind !== 'eligible') return;
        approved += 1;
        // Signal one, restated from the input alone.
        expect(quote?.kind === 'noQuote' && quote.scope === 'atAnySize' && NOW - quote.quotedAt < 60_000).toBe(true);
        expect(frozen).toBe(false);
        expect(NOW - readAt).toBeLessThan(60_000);
        // Signal two.
        expect(reading.marketData === 'read' || reading.marketData === 'unlisted').toBe(true);
        expect(NOW - recordAt).toBeLessThan(600_000);
        if (record!.state === 'no-pool') expect(reading.marketData === 'read' && reading.price !== null).toBe(false);
        else {
          expect(record!.state).toBe('read');
          const read = record as Extract<RecordReading, { state: 'read' }>;
          const stamp = (reading as Extract<MarketReading, { marketData: 'read' }>).price!.lastTradeAt!;
          expect([read.pools.listed <= 6, read.pools.checked === read.pools.listed, read.facts.partial]).toEqual([true, true, false]);
          expect((read.facts.lastMeaningfulDay ?? 0) < ago(89)).toBe(true);
          expect(stamp < NOW / 1000 - 90 * DAY).toBe(true);
          // "Quiet" here is what R3.2 calls dormant: the two lines cannot drift apart unnoticed.
          expect(analyseRecord(read, { stamp, balance: null, shown: null, refused: true, nowMs: NOW }).class).toBe('dormant');
          expect(Math.floor(stamp / DAY) * DAY < read.facts.lastTrade! + 2 * DAY).toBe(true);
        }
      }),
      { numRuns: 4_000, seed: 34 },
    );
    // The property is not empty: some random inputs do pass.
    expect(approved).toBeGreaterThan(0);
  });
});

// ---- staleness and copies ---------------------------------------------------------------------------------------------

describe('an approval', () => {
  const approve = (): GateApproved => {
    const v = evaluateBurn(input({ reading: unlisted, record: { state: 'no-pool' }, quote: { ...refused, quotedAt: (NOW - 20_000) as never }, readAt: NOW - 5_000 }));
    if (v.kind !== 'eligible') throw new Error(said(v));
    return v.approvals[0]!;
  };
  const held = account();
  // Each stamped with the consent it asks for: what is judged here is the approval.
  const plan = (approvals: GateApproved[], nowMs?: number) => planBatches({ reading: { owner: OWNER, ownerKind: 'wallet', accounts: [held] } as never, burns: approvals.map(consent), ...(nowMs === undefined ? {} : { nowMs }), priorityEstimate: 0 }).burns.length;

  it('lapses 60 seconds after the older of its quote and its account reading', () => {
    const approval = approve();
    expect(approval.expiresAt).toBe(NOW - 20_000 + 60_000);
    expect([plan([approval], NOW), plan([approval], NOW + 39_999), plan([approval], NOW + 40_000)]).toEqual([1, 1, 0]);
    expect(closeTransaction(OWNER, [held], [consent(approval)], NOW).purpose).toBe('burn-close');
    expect(() => closeTransaction(OWNER, [held], [consent(approval)], NOW + 40_000)).toThrow('burn-not-approved');
  });

  it('is nothing without a clock', () => {
    expect(plan([approve()])).toBe(0);
    expect(() => closeTransaction(OWNER, [held], [consent(approve())])).toThrow('burn-not-approved');
  });

  it('read back from storage, or sent from another tab, is not an approval', () => {
    const approval = approve();
    // What storage or a message would give back: the same fields, as a new object.
    const revived: GateApproved = Object.assign(JSON.parse(JSON.stringify(approval, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))), { rawAmount: approval.rawAmount });
    expect([usableApproval(revived, NOW), plan([revived], NOW), plan([structuredClone(approval)], NOW)]).toEqual([false, 0, 0]);
  });

  it('cannot be copied into another, nor changed', () => {
    const approval = approve();
    // The type system accepts this; the builders do not.
    const copy: GateApproved = { ...approval, expiresAt: NOW + 3_600_000 };
    expect([usableApproval(approval, NOW), usableApproval(copy, NOW), plan([copy], NOW)]).toEqual([true, false, 0]);
    expect(() => {
      (approval as { expiresAt: number }).expiresAt = NOW + 3_600_000;
    }).toThrow(TypeError);
  });
});

// R6.1 (planning/R61_SECURITY.md, 3c): attempts to get a burn built that nobody approved, consented to or that is not what was shown.
describe('consent bypass attempts', () => {
  const approve = (patch: Record<string, unknown> = {}, mint: string = MINT, reading: MarketReading = unlisted): GateApproved => {
    const v = evaluateBurn(input({ accounts: [{ mint, ...patch }], reading, record: { state: 'no-pool' }, quote: { ...refused, quotedAt: (NOW - 20_000) as never }, readAt: NOW - 5_000 }));
    if (v.kind !== 'eligible') throw new Error(said(v));
    return v.approvals[0]!;
  };
  const held = account();
  const OTHER_MINT = addressFrom(2);
  const build = (accounts: TokenAccount[], burns: ReturnType<typeof consent>[], nowMs = NOW) => () => closeTransaction(OWNER, accounts, burns, nowMs);

  it('an approval for one token or one account cannot burn another: the account, the mint, the amount, the decimals and the program must all be the approved ones', () => {
    const consented = consent(approve());
    expect(closeTransaction(OWNER, [held], [consented], NOW).purpose).toBe('burn-close');
    expect(build([account({ address: addressFrom(101) })], [consented])).toThrow('burn-mismatch'); // another account of the same mint
    expect(build([account({ mint: OTHER_MINT })], [consented])).toThrow('burn-mismatch'); // the same account address, another mint
    expect(build([account({ amount: 1_000_001n })], [consented])).toThrow('burn-mismatch'); // more than was approved arrived since
    expect(build([account({ amount: 999_999n })], [consented])).toThrow('burn-mismatch');
    expect(build([account({ decimals: 9 })], [consented])).toThrow('burn-mismatch');
    expect(build([account({ program: 'token-2022' })], [consented])).toThrow('burn-mismatch');
    // Two accounts, one approval: the second has no burn of its own.
    expect(build([held, account({ address: addressFrom(101) })], [consented])).toThrow('burn-mismatch');
    // A burn of a token whose account is not the user's.
    expect(build([account({ owner: addressFrom(901) })], [consented])).toThrow('not-the-users');
  });

  it('the stamp is the object itself: a spread, a prototype child, a proxy, a clone or a hand-made one is not a consent', () => {
    const real = consent(approve());
    const forged = [
      { ...real },
      Object.create(real),
      new Proxy(real, {}),
      structuredClone({ approval: { ...real.approval } }),
      Object.freeze({ approval: real.approval }),
      Object.freeze({ approval: { ...real.approval } }),
    ] as unknown as ReturnType<typeof consent>[];
    expect(forged.map((f) => madeByConsent(f))).toEqual(forged.map(() => false));
    for (const f of forged) expect(build([held], [f])).toThrow('burn-not-approved');
    expect(madeByConsent(real)).toBe(true);
  });

  it('a genuine stamp whose approval lapses is refused at the builder, whatever the caller\u2019s clock says before it', () => {
    const real = consent(approve());
    expect([usableConsent(real, NOW), usableConsent(real, NOW + 39_999), usableConsent(real, NOW + 40_000), usableConsent(real, Number.POSITIVE_INFINITY), usableConsent(real, Number.NaN)]).toEqual([true, true, false, false, false]);
    expect(build([held], [real], Number.NaN)).toThrow('burn-not-approved');
  });

  it('the text typed for one token does not consent to another, and a look-alike letter is not the letter', () => {
    const unlistedApproval = approve(); // an unknown value is not zero: the person must type the mint's last four
    const asked = requiredTexts([{ mint: unlistedApproval.mint, symbol: unlistedApproval.ask.symbol, typed: unlistedApproval.ask.typed }], []).get(unlistedApproval.mint);
    expect(asked).toMatchObject({ kind: 'mint' });
    const text = asked!.text;
    const attempt = (typed: string) => grantConsent({ approvals: [unlistedApproval], ticked: [unlistedApproval.mint], held: [], typed: new Map([[unlistedApproval.mint, typed]]) }).burns.length;
    const flipped = `${text.slice(0, -1)}${text.endsWith('a') ? 'b' : 'a'}`;
    const cyrillic = text.replace(/[a-z]/, (c) => ({ a: '\u0430', c: '\u0441', e: '\u0435', o: '\u043e', p: '\u0440', x: '\u0445', y: '\u0443' })[c] ?? c);
    expect(attempt(text)).toBe(1);
    expect([attempt(''), attempt(flipped), attempt(` ${text}x`), attempt(text.toUpperCase() === text ? text.toLowerCase() : text.toUpperCase()), attempt(OTHER_MINT.slice(-4))]).toEqual([0, 0, 0, 0, 0]);
    if (cyrillic !== text) expect(attempt(cyrillic)).toBe(0);
    // Typed for another mint: this one is refused, by name.
    expect(grantConsent({ approvals: [unlistedApproval], ticked: [unlistedApproval.mint], held: [], typed: new Map([[OTHER_MINT as Mint, text]]) }).refused).toEqual([unlistedApproval.mint]);
  });

  it('a token that still trades, or that Jupiter errored on, never yields an approval to build from', () => {
    const trades: QuoteResult = { kind: 'ok', sellable: 5_000n, quotedOut: 5_000n, priceImpact: '-0.1', quotedAt: (NOW - 1_000) as never } as never;
    for (const quote of [trades, { kind: 'error', quotedAt: (NOW - 1_000) as never } as never, { kind: 'pending' } as never, null]) {
      const v = evaluateBurn(input({ reading: unlisted, record: { state: 'no-pool' }, quote: quote as never, readAt: NOW - 5_000 }));
      expect(v.kind).not.toBe('eligible');
    }
  });
});

// ---- the collector ----------------------------------------------------------------------------------------------------

describe('gathering the evidence', () => {
  const mint = (n: number) => addressFrom(n) as Mint;
  function world(options: { sells?: Set<string>; frozen?: Set<string>; programMinted?: Set<string> } = {}) {
    let now = NOW;
    const asked = { quotes: [] as string[], pools: [] as string[], wallet: 0 };
    const quotes = createQuoteScheduler({
      order: createJupiterOrderClient({
        io: {
          clock: { now: () => now },
          sleep: async (ms: number) => void (now += ms),
          random: () => 0.5,
          log: () => undefined,
          fetch: async (url: string | URL) => {
            const input = new URL(String(url)).searchParams.get('inputMint')!;
            asked.quotes.push(input);
            return options.sells?.has(input) ? Response.json({ inAmount: '1', outAmount: '5', priceImpact: -1, router: 'r' }) : Response.json({ error: 'Failed to get quotes' }, { status: 400 });
          },
        },
      }).order,
      clock: { now: () => now },
      sleep: async (ms: number) => void (now += ms),
    });
    const accounts = Array.from({ length: 20 }, (_, i) => account({ address: addressFrom(100 + i), mint: mint(i + 1), frozen: options.frozen?.has(mint(i + 1)) ?? false, mintAuthorities: { mint: true, freeze: false, mintByProgram: options.programMinted?.has(mint(i + 1)) ?? false } }));
    const check = createBurnCheck({
      wallet: async () => ((asked.wallet += 1), { accounts, ownerKind: 'wallet', readAt: now }),
      market: async (mints) => new Map(mints.map((m) => [m, { marketData: 'unlisted', fetchedAt: now } as MarketReading])),
      quotes,
      records: async (m) => (asked.pools.push(m), { state: 'no-pool' }),
      clock: { now: () => now },
    });
    return { check: check.check, asked, pass: (ms: number) => void (now += ms) };
  }
  const reasons = (v: GateVerdict | undefined) => (v ? said(v) : undefined);

  it('asks CoinGecko only for what Jupiter refused, and Jupiter only for what could be burned', async () => {
    const w = world({ sells: new Set([mint(2)]), frozen: new Set([mint(3)]) });
    const verdicts = await w.check([mint(1), mint(2), mint(3)]);
    expect([1, 2, 3].map((n) => reasons(verdicts.get(mint(n))))).toEqual(['eligible no-pool', 'sells', 'frozen']);
    expect([w.asked.quotes, w.asked.pools]).toEqual([[mint(1), mint(2)], [mint(1)]]);
  });

  it('asks Jupiter about a program-minted token, so that a sale is still found, but never reads its pools', async () => {
    const w = world({ programMinted: new Set([mint(1), mint(2)]), sells: new Set([mint(2)]) });
    const verdicts = await w.check([mint(1), mint(2)]);
    expect([reasons(verdicts.get(mint(1))), reasons(verdicts.get(mint(2)))]).toEqual(['program-minted', 'program-minted sells']);
    expect([w.asked.quotes.length > 0, w.asked.pools]).toEqual([true, []]);
  });

  it('keeps CoinGecko’s evidence for the run: checking again before a burn asks only the quote and the account', async () => {
    const w = world();
    await w.check([mint(1)]);
    w.pass(120_000);
    const again = await w.check([mint(1)]);
    expect([reasons(again.get(mint(1))), w.asked.quotes.length, w.asked.pools.length, w.asked.wallet]).toEqual(['eligible no-pool', 2, 1, 2]);
    w.pass(600_000);
    await w.check([mint(1)]);
    expect(w.asked.pools).toHaveLength(2);
  });

  it('reaches CoinGecko for twelve tokens a run, and no more', async () => {
    const w = world();
    const verdicts = await w.check(Array.from({ length: 14 }, (_, i) => mint(i + 1)));
    expect(w.asked.pools).toHaveLength(12);
    expect([13, 14].map((n) => reasons(verdicts.get(mint(n))))).toEqual(['run-limit', 'run-limit']);
  });
});

describe('a newest page reaches back far enough for 90 days', () => {
  it('on every recorded one: a full page spans at least as many days as it has candles', () => {
    for (const name of ['gofx', 'ust', 'rtx']) {
      const rows = (loadFixture('coingecko', `ohlcv-day-${name}-page0`).response.body as { data: { attributes: { ohlcv_list: number[][] } } }).data.attributes.ohlcv_list;
      const days = rows.map((r) => r[0]!);
      expect(rows.length, name).toBeGreaterThanOrEqual(180);
      expect((Math.max(...days) - Math.min(...days)) / DAY, name).toBeGreaterThanOrEqual(rows.length - 1);
    }
  });
});
