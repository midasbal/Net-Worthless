// R2.6: evidence lines. The catalogue and its words, the authority rules, which rows owe a line, the example wallets as recorded,
// the word guard, and a hostile token name passing through inert (TM GAP-3).
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createEnrichment } from '@client/enrichment';
import type { Mint } from '@core/address';
import { classify, type ClassifiedHolding } from '@core/classify';
import { FORBIDDEN_PARTNERSHIP_PHRASES, FORBIDDEN_WORDS } from '@core/constants';
import { KEEP_TEXT } from '@core/copy/accounts';
import { BLOCKED_NOTE, COLLECTIBLE_ROW, EVIDENCE, RISK_LABEL } from '@core/copy/evidence';
import type { QuoteResult, TokenAccount } from '@core/domain';
import { authorityFact, evidenceFor, renderFact, type Evidence, type FactId, type FactInput } from '@core/evidence';
import type { MarketReading } from '@core/market';
import { parseDecimal } from '@core/money';
import { SOL_MINT } from '@core/sellable';
import type { InfoReading } from '@core/token-info';

import * as copy from '../scripts/check/copy.mjs';
import { makeApi } from './support/api';
import { FIXTURE_ROOT, loadFixture } from './support/fixtures';
import { finishedQuotes, finishedValuation, pricedWallets } from './support/recorded-wallets';
import { makeTree, removeTrees } from './support/tree';
import type { WalletId } from './support/reader';

const d = parseDecimal;
const NOW = 1_800_000_000_000;

// ---- the catalogue ------------------------------------------------------------------------------------------------

// Every fact there is: a new id does not compile until it has a sample here.
const CATALOGUE: Record<FactId, readonly (readonly [FactInput, string])[]> = {
  'pool-money': [[{ id: 'pool-money', money: { asset: 'USDC', usd: d('0.5032') } }, 'The pool behind this price holds $0.50 of USDC']],
  'volume-24h': [[{ id: 'volume-24h', usd: d('0') }, '$0.00 traded in 24 h']],
  'last-trade': [[{ id: 'last-trade', days: 0 }, 'Last trade less than a day ago'], [{ id: 'last-trade', days: 1 }, 'Last trade 1 day ago'], [{ id: 'last-trade', days: 20 }, 'Last trade 20 days ago']],
  'old-price': [[{ id: 'old-price', usd: d('21216.165'), days: 49 }, '$21,216.17 at an old price, last trade 49 days ago'], [{ id: 'old-price', usd: d('2'), days: null }, '$2.00 at an old price']],
  'not-listed': [[{ id: 'not-listed' }, 'Not listed on CoinGecko']],
  unreadable: [[{ id: 'unreadable' }, "CoinGecko's answer for this token could not be read"]],
  unchecked: [[{ id: 'unchecked' }, 'CoinGecko was not reached for this token']],
  'reference-price': [[{ id: 'reference-price' }, "CoinGecko's reference price"]],
  'account-delegate': [[{ id: 'account-delegate', delegate: 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE', amount: '1.5' }, 'orca…ktZE is approved to move up to 1.5 of this token from this account. It stays until it is revoked or the account is closed.']],
  'listed-coin': [[{ id: 'listed-coin', name: 'Orca' }, 'CoinGecko lists this token as Orca']],
  'other-listing': [[{ id: 'other-listing', name: 'PUMP CAT', symbol: 'PUMPCAT', mint: 'DFQHUeSxUHsSZDqYJHq8HcpMbmcC7YS9ZyUHMzVdg9Sq' }, 'CoinGecko lists a different token as PUMP CAT (PUMPCAT), at DFQH…g9Sq']],
  'pool-pair': [[{ id: 'pool-pair' }, 'The pool behind this price pairs it with another token, not with SOL, USDC or USDT']],
  'jupiter-value': [[{ id: 'jupiter-value', usd: d('57.7875863') }, 'Jupiter values this amount at $57.79']],
  'no-quote': [[{ id: 'no-quote' }, 'Jupiter: no quote']],
  'not-at-once': [
    [{ id: 'not-at-once', part: null }, 'Jupiter: not this much at once'],
    [{ id: 'not-at-once', part: { percent: d('43.9'), usd: d('13.779') } }, 'Jupiter: not this much at once; it quotes 43% of it for about $13.77'],
  ],
  'price-impact': [[{ id: 'price-impact', fraction: d('-0.5958') }, 'Jupiter price impact 59.6%']],
  'transfer-fee': [[{ id: 'transfer-fee' }, 'Approximate: the token takes its own fee from a transfer']],
  'empty-pool': [[{ id: 'empty-pool' }, 'CoinGecko reports no reserve in any pool; Jupiter was not asked']],
  'not-asked': [[{ id: 'not-asked' }, 'Jupiter not asked yet']],
  dust: [[{ id: 'dust' }, 'Under $0.05: not quoted']],
  collectible: [[{ id: 'collectible' }, COLLECTIBLE_ROW]],
  waiting: [[{ id: 'waiting' }, 'Asking Jupiter']],
  'quote-error': [[{ id: 'quote-error' }, 'Jupiter could not be asked']],
  'not-offered': [[{ id: 'not-offered', sentence: 'Sellable elsewhere, not offered here: this token has a transfer hook' }, 'Sellable elsewhere, not offered here: this token has a transfer hook']],
  blocked: [[{ id: 'blocked', block: 'frozen' }, "Frozen by the token's issuer"], [{ id: 'blocked', block: 'paused' }, "Paused by the token's issuer"], [{ id: 'blocked', block: 'non-transferable' }, 'This token cannot be transferred']],
  'permanent-delegate': [[{ id: 'permanent-delegate' }, "The issuer can move or burn anyone's tokens of this mint at any time"]],
  'top-10': [[{ id: 'top-10', percent: d('97.1023'), days: 0 }, 'Top-10 holders own 97.1%'], [{ id: 'top-10', percent: d('98'), days: 2 }, 'Top-10 holders own 98% (counted 2 days ago)']],
  holders: [[{ id: 'holders', count: 70626, days: null }, '70,626 holders']],
  'gt-score': [[{ id: 'gt-score', score: 41.8 }, 'GT score 42 of 100']],
  'no-token-info': [[{ id: 'no-token-info' }, 'CoinGecko has no token information for it']],
  authority: [
    [authorityFact('mint', true, 'yes'), 'Mint authority: yes'],
    [authorityFact('freeze', false, 'no'), 'Freeze authority: no'],
    [authorityFact('mint', true, 'unknown'), "Mint authority: yes (from the chain; CoinGecko didn't report it)"],
    [authorityFact('freeze', false, 'unknown'), "Freeze authority: no (from the chain; CoinGecko didn't report it)"],
    [authorityFact('mint', true, 'no'), 'Mint authority: yes (from the chain; CoinGecko says no)'],
    [authorityFact('freeze', false, 'yes'), 'Freeze authority: no (from the chain; CoinGecko says yes)'],
    [authorityFact('mint', null, 'no'), 'Mint authority: no (from CoinGecko)'],
    // Nothing known is "unknown", never "no".
    [authorityFact('mint', null, 'unknown'), 'Mint authority: unknown'],
  ],
};

const forbidden = new RegExp(`(?<![\\w-])(?:${[...FORBIDDEN_WORDS, ...FORBIDDEN_PARTNERSHIP_PHRASES].join('|')})s?(?![\\w-])`, 'i');

describe('the catalogue', () => {
  afterAll(removeTrees);

  it.each(Object.entries(CATALOGUE))('%s says exactly this', (_, samples) => {
    for (const [input, text] of samples) expect(renderFact(input).text).toBe(text);
  });

  it('no rendered fact, note or label holds a word SPEC 8.1 forbids, or says why', () => {
    const everything = [...Object.values(CATALOGUE).flatMap((s) => s.map(([input]) => renderFact(input).text)), BLOCKED_NOTE, KEEP_TEXT.nonTransferable, RISK_LABEL, EVIDENCE.notListed];
    for (const text of everything) {
      expect(text).not.toMatch(forbidden);
      expect(text).not.toMatch(/because|due to|caused/i);
    }
  });

  it('the guard rejects a forbidden word planted in a template', async () => {
    const found = async (body: string) => (await copy.check(makeTree({ 'src/core/copy/evidence.ts': body }))).findings.filter((f) => f.rule === 'forbidden-word').length;
    expect(await found("export const EVIDENCE = { noQuote: 'Jupiter: no quote, a likely scam' };\n")).toBe(1);
    expect(await found('export const EVIDENCE = { top10: (p: string) => `A rug: top-10 holders own ${p} %` };\n')).toBe(1);
    expect(await found("export const EVIDENCE = { noQuote: 'Jupiter: no quote' };\n")).toBe(0);
  });
});

// ---- which rows owe a line ----------------------------------------------------------------------------------------

const mint = (n: number) => `Mint${n}${'1'.repeat(40 - String(n).length)}`;
const account = (patch: Record<string, unknown> = {}): TokenAccount =>
  ({
    ...{ address: mint(100), program: 'token', mint: mint(1), owner: mint(999), amount: 1_000_000n, decimals: 6, lamports: 2_000_000n },
    ...{ delegate: null, delegatedAmount: null, closeAuthority: null, frozen: false, isNative: false, condition: { kind: 'holding' }, explanation: '' },
    ...{ flags: [], accountExtensions: [], mintExtensions: [], mintAuthorities: { mint: false, freeze: true, mintByProgram: false }, display: null },
    ...patch,
  }) as unknown as TokenAccount;
const priced = (usd: string, reserve = '5000'): MarketReading => ({
  marketData: 'read',
  fetchedAt: NOW,
  token: { name: 'N' as never, symbol: 'S' as never, imageUrl: null, decimals: 6, totalReserveUsd: d(reserve), volume24hUsd: d('12'), topPools: [{ money: { asset: 'SOL', usd: d('40') } } as never] },
  price: { usd: d(usd), status: 'current', lastTradeAt: NOW / 1000 - 3 * 86_400 },
});
const unlisted: MarketReading = { marketData: 'unlisted', fetchedAt: NOW };
// One SOL is $100, so 10_000_000 lamports are $1.
const sells = (lamports: bigint, impact?: string): QuoteResult => ({ kind: 'ok', sellable: lamports as never, quotedOut: lamports as never, priceImpact: impact ? d(impact) : null, quotedAt: NOW as never, approximate: false });

function row(patch: Record<string, unknown>, reading: MarketReading, quote: QuoteResult | null, info?: InfoReading): Evidence {
  const a = account(patch);
  const holding = classify([a], new Map([[a.mint!, reading]]), new Map(quote ? [[a.mint!, quote]] : [])).holdings[0]!;
  return evidenceFor({ holding, solUsd: d('100'), info, nowMs: NOW });
}
const ids = (facts: Evidence['line']) => facts.map((f) => f.id);

describe('which rows owe a line', () => {
  const market = ['pool-money', 'volume-24h', 'last-trade'];

  it('a sale within 3 % of listed owes none; at 3 % it does', () => {
    expect(ids(row({}, priced('10'), sells(97_000_001n)).line)).toEqual([]);
    expect(ids(row({}, priced('10'), sells(110_000_000n)).line)).toEqual([]);
    expect(ids(row({}, priced('10'), sells(97_000_000n)).line)).toEqual(market);
    expect(ids(row({}, priced('10'), sells(50_000_000n, '-0.4')).line)).toEqual([...market, 'price-impact']);
    expect(ids(row({}, priced('10'), sells(50_000_000n, '-0.009')).line)).toEqual(market);
  });

  it('every other row says something', () => {
    expect(ids(row({}, priced('10'), { kind: 'noQuote', scope: 'atAnySize', part: null, quotedAt: NOW as never }).line)).toEqual([...market, 'no-quote']);
    expect(ids(row({}, priced('10'), { kind: 'noQuote', scope: 'atFullSize', part: { amount: 250_000n as never, sellable: 20_000_000n as never }, quotedAt: NOW as never }).line)).toEqual([...market, 'not-at-once']);
    expect(row({}, priced('10'), { kind: 'noQuote', scope: 'atFullSize', part: { amount: 250_000n as never, sellable: 20_000_000n as never }, quotedAt: NOW as never }).line.at(-1)!.text).toBe('Jupiter: not this much at once; it quotes 25% of it for about $2.00');
    expect(ids(row({}, priced('10'), null).line)).toEqual([...market, 'waiting']);
    expect(ids(row({}, priced('10'), { kind: 'error', transient: true, code: 'timeout' }).line)).toEqual([...market, 'quote-error']);
    expect(ids(row({}, priced('0.01'), null).line)).toEqual([...market, 'dust']);
    expect(ids(row({}, unlisted, { kind: 'skipped', reason: 'unlisted' }).line)).toEqual(['not-listed', 'not-asked']);
    expect(ids(row({}, priced('10', '0'), { kind: 'skipped', reason: 'zero-reserve' }).line)).toEqual(['volume-24h', 'last-trade', 'empty-pool']);
    expect(ids(row({ decimals: 0, amount: 1n }, unlisted, null).line)).toEqual(['collectible']);
    expect(ids(row({}, unlisted, sells(1n)).line)).toEqual(['not-listed']);
  });

  it('a Blocked row says what holds it and whether burning is possible', () => {
    const soulbound = row({ program: 'token-2022', mintExtensions: [{ kind: 'nonTransferable' }] }, unlisted, null);
    expect([ids(soulbound.line), soulbound.notes]).toEqual([['not-listed', 'blocked'], ['Non-transferable: often a receipt or credential, so this app never burns it; its rent stays.']]);
    const frozen = row({ frozen: true }, priced('10'), null);
    expect([ids(frozen.line), frozen.notes]).toEqual([[...market, 'blocked'], [BLOCKED_NOTE]]);
  });

  it('a plain sale still says when it is approximate or not offered here, and when the rent stays', () => {
    const fee = { kind: 'transferFeeConfig', withdrawWithheldAuthority: null, withheldAmount: 0n, older: { basisPoints: 100, maximumFee: 100n }, newer: { basisPoints: 100, maximumFee: 100n } };
    expect(ids(row({ program: 'token-2022', mintExtensions: [fee] }, priced('10'), sells(100_000_000n)).line)).toEqual(['transfer-fee']);
    expect(ids(row({ flags: [{ kind: 'cpi-guard', reason: 'r' }] }, priced('10'), sells(100_000_000n)).line)).toEqual(['not-offered']);
    expect(row({ closeAuthority: mint(7) }, priced('10'), sells(100_000_000n)).notes).toEqual(['Someone else can close this account, and only they can. Its rent stays in the account.']);
  });

  it('risk facts: the permanent delegate on any row; authorities only where CoinGecko was asked', () => {
    const delegate = { program: 'token-2022', mintExtensions: [{ kind: 'permanentDelegate', delegate: mint(8) }] };
    expect(ids(row(delegate, priced('10'), sells(100_000_000n)).risk)).toEqual(['permanent-delegate']);
    expect(ids(row({}, priced('10'), sells(100_000_000n)).risk)).toEqual([]);
    expect(row({}, priced('10'), sells(1n), { state: 'none', fetchedAt: NOW }).risk.map((f) => f.text)).toEqual(['CoinGecko has no token information for it', "Mint authority: no (from the chain; CoinGecko didn't report it)", "Freeze authority: yes (from the chain; CoinGecko didn't report it)"]);
    expect(row({ mintAuthorities: null }, priced('10'), sells(1n), { state: 'unchecked' }).risk.map((f) => f.text)).toEqual(['Mint authority: unknown', 'Freeze authority: unknown']);
  });

  it('wrapped SOL, sold as itself, owes nothing', () => {
    expect(row({ mint: SOL_MINT, isNative: true, decimals: 9, amount: 1_000_000_000n }, priced('100'), sells(1_000_000_000n)).line).toEqual([]);
  });
});

// ---- the example wallets, as recorded ------------------------------------------------------------------------------

describe('the three example wallets, as recorded', () => {
  let rows: Record<WalletId, { holding: ClassifiedHolding; evidence: Evidence }[]>;
  let gaps: Record<WalletId, string[]>;

  beforeAll(async () => {
    const answers = new Map(
      readdirSync(join(FIXTURE_ROOT, 'coingecko'))
        .filter((f) => f.startsWith('r25-info-'))
        .map((f) => loadFixture('coingecko', f.replace(/\.json$/, '')))
        .map((f) => [f.provenance.path.split('/').at(-2)!, { status: f.response.status, headers: {}, bodyText: f.response.bodyText ?? JSON.stringify(f.response.body) }]),
    );
    const api = makeApi({ coingecko: (_body, call) => answers.get(new URL(call.url).pathname.split('/').at(-2)!) ?? { status: 400, body: {} } });
    const { at, wallets } = await pricedWallets();
    const enrichment = createEnrichment({ fetch: (input, init) => api.routes.tokenInfo(new Request(`https://app.test${String(input)}`, init)), clock: { now: () => at }, sleep: async () => {}, random: () => 0.5 });
    const info = (await enrichment.info([...answers.keys()])).readings;
    const run = (id: WalletId) => {
      const { reading, valued } = wallets[id];
      const { quotes, solUsd } = finishedQuotes(wallets[id], id, at);
      return classify(reading.accounts, new Map(valued.map((h) => [h.mint, h.reading])), quotes).holdings.map((holding) => ({ holding, evidence: evidenceFor({ holding, solUsd, info: info.get(holding.mint), nowMs: at }) }));
    };
    rows = { tidy: run('tidy'), t22: run('t22'), many: run('many') };
    gaps = Object.fromEntries((['tidy', 't22', 'many'] as const).map((id) => [id, finishedValuation(wallets[id], id, at).gap!.rows.filter((r) => r.marks.length > 0 || r.outcome !== 'sells').map((r) => r.mint as string)])) as Record<WalletId, string[]>;
  });

  it('every non-trivial gap row has a fact line', () => {
    for (const id of ['tidy', 't22', 'many'] as const) {
      for (const m of gaps[id]) expect(rows[id].find((r) => r.holding.mint === (m as Mint))!.evidence.line.length, `${id} ${m}`).toBeGreaterThan(0);
    }
    expect(gaps.many.length).toBeGreaterThan(0);
  });

  it('every holding but a sale within 3 % says something, and no line carries a token name', () => {
    for (const list of Object.values(rows)) {
      for (const { holding, evidence } of list) {
        const gap = holding.status === 'Sellable' && holding.listedValueUsd !== null;
        if (!gap) expect(evidence.line.length, `${holding.mint} ${holding.status}`).toBeGreaterThan(0);
        for (const fact of [...evidence.line, ...evidence.risk]) expect(fact.text).not.toMatch(forbidden);
      }
    }
  });

  it('the largest gaps read like this', () => {
    const read = (id: WalletId, prefix: string) => {
      const { holding, evidence } = rows[id].find((r) => r.holding.mint.startsWith(prefix))!;
      return { status: holding.why ? `${holding.status} ${holding.why}` : holding.status, line: evidence.line.map((f) => f.text).join(' · '), risk: evidence.risk.map((f) => f.text) };
    };
    expect({ EPCT: read('many', 'CvB1zt'), CRM: read('many', 'CRMaDA'), oldORCA: read('many', 'BBHxdV'), TSLAx: read('t22', 'XsDoVf'), mihao: read('tidy', '4CxjZy') }).toMatchSnapshot();
  });
});

// ---- hostile names (TM GAP-3) ---------------------------------------------------------------------------------------

describe('a hostile token name', () => {
  it('passes through inert: no markup, no link, no script image, no hidden characters, and no part of any line', async () => {
    const hostile = loadFixture('coingecko', 'hostile-tokens-multi-names-and-numbers');
    const body = hostile.response.body as { data: { id: string; attributes: Record<string, unknown> & { address: string } }[] };
    // The recorded hostile row also has a broken number, which makes it unreadable (so its name is never shown at all). Here the
    // numbers are sound and the text stays hostile.
    const first = { ...body.data[0]!, attributes: { ...body.data[0]!.attributes, price_usd: '1', total_reserve_in_usd: '1000', volume_usd: { h24: '1' } } };
    const target = first.attributes.address as string;
    // The same row once more, with an address to phish with as its name.
    const phishing = { ...first, attributes: { ...first.attributes, name: 'Claim at https://evil.example/claim', symbol: '[x](https://evil.example)' } };
    const render = async (row: unknown) => {
      const api = makeApi({ coingecko: () => ({ status: 200, body: { ...body, data: [row] } }) });
      const enrichment = createEnrichment({ fetch: (input, init) => api.routes.tokens(new Request(`https://app.test${String(input)}`, { ...init, headers: { 'content-type': 'application/json' } })), clock: { now: () => NOW }, sleep: async () => {}, random: () => 0.5 });
      const reading = (await enrichment.read([target])).readings.get(target)!;
      if (reading.marketData !== 'read') throw new Error(`not read: ${reading.marketData}`);
      const a = account({ mint: target, decimals: reading.token.decimals });
      const holding = classify([a], new Map([[target, reading]]), new Map()).holdings[0]!;
      const evidence = evidenceFor({ holding, solUsd: d('100'), info: undefined, nowMs: NOW });
      const { name, symbol, imageUrl } = reading.token;
      const html = renderToStaticMarkup(
        createElement('li', null, imageUrl ? createElement('img', { src: imageUrl, alt: '' }) : createElement('span', { className: 'placeholder' }), createElement('b', null, symbol), createElement('span', null, name), createElement('small', null, evidence.line.map((f) => f.text).join(' · '))),
      );
      return { html, line: evidence.line.map((f) => f.text).join(' '), name: String(name), symbol: String(symbol) };
    };
    for (const row of [first, phishing]) {
      const { html, line, name, symbol } = await render(row);
      expect(html).not.toMatch(/<script|<a[ >]|href=|javascript:|onerror=[^&]*>|<img/i);
      expect(html).toContain('class="placeholder"');
      expect(html).not.toMatch(/[\u0000-\u0008​-‏‪-‮⁦-⁩]/);
      for (const text of [name, symbol]) if (text) expect(line).not.toContain(text);
    }
  });
});
