// The landing page: every figure is computed again from the recordings and the recorded runs, every evidence sentence is one the
// app writes itself, the footnotes' dates are the recordings' dates, the numbers in the copy are the code's thresholds, the old
// app address still arrives, and the page as served (before any script) already shows every figure.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { classify } from '@core/classify';
import { ATTRIBUTION, CANONICAL_ADDRESS, CHECK_PATH, REFERENCE_PRICE_IDS, THRESHOLDS } from '@core/constants';
import { COINGECKO_TEXT, ENTER_TEXT, HERO_TEXT, SAFETY_TEXT, STATEMENT_TEXT } from '@core/copy/landing';
import { evidenceFor } from '@core/evidence';
import { linkTo } from '@core/links';
import { formatUsd } from '@core/money';
import { transactionRecordOf } from '@core/receipt';
import { lamportsUsd } from '@core/sellable';
import { minimumReceivedFor } from '@core/solana';
import { createCoinIndex } from '@server/coin-index';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { contrast, PALETTES } from '@ui/design-lab/options';
import { HELD, ORCA, ROWS, RUNS, TAGS } from '@ui/landing/figures';
import { appAddressFor } from '@ui/landing/FragmentForward';
import { Landing } from '@ui/landing/Landing';

import { loadFixture } from './support/fixtures';
import { finishedQuotes, pricedWallets } from './support/recorded-wallets';
import { testIo } from './support/upstream';

const root = new URL('..', import.meta.url).pathname;
const read = (path: string) => readFileSync(join(root, path), 'utf8');

async function recorded() {
  const { at, wallets } = await pricedWallets();
  const { quotes, solUsd } = finishedQuotes(wallets.many, 'many', at);
  const { holdings } = classify(wallets.many.reading.accounts, new Map(wallets.many.valued.map((h) => [h.mint, h.reading])), quotes);
  const t = testIo([loadFixture('coingecko', 'coins-list-solana')]);
  const coins = await createCoinGeckoClient({ apiKey: 'test-key-not-real', io: t.io }).solanaCoins();
  const index = createCoinIndex({ load: async () => coins, clock: t.io.clock });
  index.warm();
  await new Promise((r) => setTimeout(r, 0));
  const holding = (mint: string) => holdings.find((h) => h.mint === mint)!;
  const evidence = (mint: string) => {
    const h = holding(mint);
    const token = h.reading.marketData === 'read' ? h.reading.token : null;
    const other = index.lookup([{ mint, symbol: token?.symbol ?? '', name: token?.name ?? '' }])?.[0]?.other;
    const listing = other ? ({ kind: 'other', name: other.name, symbol: other.symbol, id: other.id, mint: other.mint } as never) : undefined;
    return evidenceFor({ holding: h, solUsd, info: undefined, listing, nowMs: at }).line;
  };
  const usd = (lamports: bigint) => formatUsd(lamportsUsd(lamports as never, solUsd), 'down');
  const quoted = (mint: string) => {
    const q = holding(mint).quote;
    return q.kind === 'ok' ? usd(q.sellable) : q.kind === 'noQuote' && q.part ? usd(q.part.quotedOut ?? q.part.sellable) : null;
  };
  return { holdings, holding, evidence, quoted };
}

describe('the statement is the recorded wallet’s', () => {
  it('every row, its figures and its evidence are what the app computes', async () => {
    const r = await recorded();
    expect(r.holdings).toHaveLength(HELD);
    for (const row of ROWS) {
      const h = r.holding(row.mint);
      expect(row.name, row.mint).toBe(h.reading.marketData === 'read' ? h.reading.token.name : '');
      // The recorded run did not reach Orca for a quote: that is a gap in the recording, not a sentence about Jupiter.
      const written = r.evidence(row.mint).filter((f) => !(row.mint === ORCA.mint && f.id === 'quote-error'));
      expect(row.facts, row.name).toEqual(written);
      if (row.mint === ORCA.mint) continue;
      expect([row.listed, row.real], row.name).toEqual([formatUsd(h.listedValueUsd!, 'half-up'), r.quoted(row.mint)]);
    }
  });

  it('the Orca figure: an old price the app does not list, the money in its pool, no quote, and another mint is CoinGecko’s Orca', async () => {
    const r = await recorded();
    const h = r.holding(ORCA.mint);
    const pool = h.reading.marketData === 'read' ? h.reading.token.topPools[0]! : null;
    expect([h.listedValueUsd, formatUsd(h.oldValueUsd!, 'half-up'), formatUsd(pool!.money!.usd, 'down'), pool!.money!.asset, pool!.address, r.quoted(ORCA.mint)]).toEqual([null, ORCA.value, ORCA.poolMoney, 'USDC', ORCA.pool, null]);
    expect(r.evidence(ORCA.mint).find((f) => f.id === 'other-listing')?.text).toContain('CoinGecko lists a different token as Orca');
    // The price is the onchain endpoint's, and only its answer that includes inactive sources has one (planning/LANDING.md).
    const answer = loadFixture('coingecko', 'r21-many-4');
    expect([answer.provenance.path.startsWith('/api/v3/onchain/networks/solana/tokens/multi/'), answer.provenance.query['include_inactive_source']]).toEqual([true, 'true']);
  });

  it('the hanging tags repeat rows of the same wallet', () => {
    for (const tag of TAGS) expect(ROWS.find((row) => row.name === tag.name)?.listed).toBe(tag.listed);
  });
});

/** A recorded `getTransaction` answer as our RPC route hands it on (lamports as strings), read by the receipt's own parser. */
function run(name: string, signature: string) {
  const fixture = loadFixture<{ result: { blockTime: number; meta: { preBalances: number[]; postBalances: number[] }; transaction: { message: { instructions: { parsed?: { type: string; info: Record<string, unknown> } }[] } } } }>('solana-rpc', name);
  const result = structuredClone(fixture.response.body!.result);
  const asSent = { ...result, meta: { ...result.meta, preBalances: result.meta.preBalances.map(String), postBalances: result.meta.postBalances.map(String) } };
  const record = transactionRecordOf(asSent, signature)!;
  return { fixture, record, blockTime: new Date(result.blockTime * 1000).toISOString().slice(0, 10), steps: result.transaction.message.instructions.flatMap((i) => (i.parsed ? [i.parsed] : [])) };
}

const sol = (lamports: bigint) => `${lamports / 1_000_000_000n}.${String(lamports % 1_000_000_000n).padStart(9, '0')}`.replace(/\.?0+$/, '');

describe('the proof chips are the recorded runs', () => {
  const close = run('run-close', RUNS.close.signature);
  const burn = run('run-burn', RUNS.burn.signature);
  const sale = run('run-sale', RUNS.sale.signature);
  const wallet = (r: typeof close) => r.record.lamports.get(r.record.feePayer)!;

  it('all three landed on 10 Dec, from one wallet, with nothing between them', () => {
    expect([close, burn, sale].map((r) => [r.record.error, r.blockTime, r.fixture.provenance.capturedAt.slice(0, 10)])).toEqual(Array(3).fill([null, '2026-12-10', '2026-12-14']));
    expect(new Set([close, burn, sale].map((r) => r.record.feePayer)).size).toBe(1);
    expect([wallet(close).after, wallet(burn).after]).toEqual([wallet(burn).before, wallet(sale).before]);
    expect(sol(wallet(sale).after - wallet(close).before)).toBe(RUNS.solAdded);
  });

  it('the close: five accounts, and the SOL they held', () => {
    const closed = close.steps.filter((s) => s.type === 'closeAccount').map((s) => String(s.info['account']));
    expect(closed).toHaveLength(RUNS.close.accounts);
    expect(sol(closed.reduce((sum, a) => sum + close.record.lamports.get(a)!.before, 0n))).toBe(RUNS.close.sol);
  });

  it('the burn: the amount, and the four characters the run notes say were typed are the mint’s last', () => {
    const info = burn.steps.find((s) => s.type === 'burnChecked')!.info as { mint: string; tokenAmount: { uiAmountString: string } };
    expect([info.tokenAmount.uiAmountString, info.mint.slice(-THRESHOLDS.mintTailChars)]).toEqual([RUNS.burn.amount, RUNS.burn.typed]);
  });

  it('the sale: the BONK that left, the SOL that arrived, and the minimum the route enforced', () => {
    const sold = [...sale.record.tokensBefore.values()].find((t) => t.mint === 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263')!;
    expect(`${(sold.amount / 100_000n).toLocaleString('en-US')}.${String(sold.amount % 100_000n).padStart(5, '0')}`).toBe(RUNS.sale.amount);
    const arrived = wallet(sale).after - wallet(sale).before + sale.record.feeLamports;
    const route = sale.record.route!;
    const minimum = minimumReceivedFor(route.quotedOutAmount, BigInt(route.slippageBps));
    expect([sol(arrived), sol(minimum), arrived > minimum]).toEqual([RUNS.sale.arrived, RUNS.sale.minimum, true]);
  });
});

describe('what the copy says is what the code does', () => {
  it('a footnote names the dates of the recordings it rests on', () => {
    const day = (name: string, upstream: 'coingecko' | 'jupiter' | 'helius') => new Date(loadFixture(upstream, name).provenance.capturedAt).getUTCDate();
    expect([day('accounts-spam-heavy-spl', 'helius'), day('r21-many-4', 'coingecko'), day('r22-quoted-wallets', 'jupiter'), day('r33-composition-wallets', 'coingecko'), day('coins-list-solana', 'coingecko')]).toEqual([6, 7, 7, 7, 10]);
    for (const note of [HERO_TEXT.footnote, STATEMENT_TEXT.footnote]) for (const d of ['6 Dec 2026', '7 Dec 2026', '10 Dec 2026']) expect(note).toContain(d);
    expect(ENTER_TEXT.footnote).toContain('balances read 6 Dec, prices 7 Dec 2026');
  });

  it('the thresholds in the words are the thresholds in the code', () => {
    expect([THRESHOLDS.evidenceGapBps, THRESHOLDS.meaningfulDayUsd, THRESHOLDS.gateQuietDays, THRESHOLDS.typedConsentUsd]).toEqual([300, '10', 90, '1']);
    expect(STATEMENT_TEXT.body).toContain('3% or more apart');
    expect(SAFETY_TEXT.cards.find((c) => c.title === 'Two signals before a burn')!.text).toContain('worth $1 or more, or its value is unknown');
    expect(COINGECKO_TEXT.rows.some((row) => row.says.includes('$10 or more') && row.says.includes('last 90'))).toBe(true);
  });

  it('every CoinGecko path shown is one the client calls, and the reference prices are the three named', () => {
    const client = read('src/server/clients/coingecko.ts');
    for (const piece of ['/onchain/networks/solana/tokens/multi/', "include: 'top_pools'", "include_composition: 'true'", '/pools`', '/ohlcv/day', '/info`', "'/coins/list', { include_platform: 'true' }", "'/simple/price'"]) expect(client, piece).toContain(piece);
    expect(Object.values(REFERENCE_PRICE_IDS)).toEqual(['solana', 'usd-coin', 'tether']);
  });
});

describe('the old address of the app still arrives', () => {
  it('an address fragment on / goes to /check unchanged; a section of the page and junk stay', () => {
    const address = '4mAeCB7DqCVyn2tqsWCVvzV6sMxhYxt5PxYkRHYDkVmM';
    expect(appAddressFor(`#${address}`)).toBe(`${CHECK_PATH}#${address}`);
    for (const hash of ['', '#', '#how-it-works', `#${address}/x`, address, '#javascript:alert(1)']) expect(appAddressFor(hash), hash).toBeNull();
    expect(CANONICAL_ADDRESS).toBe('https://networthless.vercel.app');
  });
});

describe('the page as served, before any script', () => {
  const html = renderToStaticMarkup(createElement(Landing));
  const text = html.replace(/<[^>]*>/g, ' ').replaceAll('&#x27;', "'").replaceAll('&amp;', '&');

  it('shows every figure, carries no style attribute, and links where it says', () => {
    for (const figure of [ORCA.value, ORCA.poolMoney, ...ROWS.flatMap((r) => [r.listed, r.real]), RUNS.solAdded, RUNS.close.sol, RUNS.sale.arrived, RUNS.sale.minimum]) expect(text, figure).toContain(figure);
    expect(html).not.toMatch(/\sstyle=/);
    for (const signature of [RUNS.close.signature, RUNS.burn.signature, RUNS.sale.signature]) expect(html).toContain(`href="${linkTo('tx', signature)!}"`);
    expect(html.split(`href="${CHECK_PATH}"`).length - 1).toBe(3);
    expect(html).toContain(ATTRIBUTION.coingecko.text);
  });

  it('the body is the one sentence', () => {
    expect(HERO_TEXT.body.map((p) => p.text).join('')).toBe('See what your Solana wallet would really sell for, take back the SOL locked in empty accounts, and clear the junk safely.');
  });
});

describe('tokens', () => {
  const css = read('src/ui/theme/tokens.css');
  const token = (name: string) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(css)![1]!;

  it('are the lab’s ink and jade', () => {
    const p = PALETTES.find((palette) => palette.id === 'ink-jade')!;
    expect(['bg', 'surface', 'raised', 'line', 'text', 'text2', 'text3', 'accent', 'on-accent', 'refused', 'warning'].map(token)).toEqual([p.bg, p.surface, p.raised, p.line, p.text, p.text2, p.text3, p.accent, p.onAccent, p.refused, p.warning]);
  });

  it('every text level passes AA on the grounds it sits on', () => {
    for (const colour of ['text', 'text2', 'text3', 'accent', 'refused', 'warning']) for (const ground of ['bg', 'surface']) expect(contrast(token(colour), token(ground)), `${colour} on ${ground}`).toBeGreaterThanOrEqual(4.5);
    for (const colour of ['text', 'text2', 'accent']) expect(contrast(token(colour), token('raised')), `${colour} on raised`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('on-accent'), token('accent'))).toBeGreaterThanOrEqual(4.5);
  });
});

describe('one apostrophe', () => {
  it('product copy uses the straight one only', () => {
    for (const file of ['app', 'landing', 'site', 'design-lab', 'evidence', 'run', 'gate', 'record', 'accounts', 'fallback', 'share-card']) expect(read(`src/core/copy/${file}.ts`), file).not.toMatch(/’|\\u2019/);
  });
});
