// The landing page: every figure is computed again from the recordings and the recorded runs, every evidence sentence is one the
// app writes itself, the footnotes' dates are the recordings' dates, the numbers in the copy are the code's thresholds, the old
// app address still arrives, the page as served (before any script) already shows every figure and names no wallet, the address
// field sends nothing but a fragment, and nothing on the page moves on its own.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { aggregate } from '@core/aggregate';
import { classify } from '@core/classify';
import { PREVIEW_TEXT, SITE } from '@core/copy/site';
import { ATTRIBUTION, CANONICAL_ADDRESS, CHECK_PATH, EXAMPLE_WALLETS, FEEDBACK_URL, LICENSE_URL, REFERENCE_PRICE_IDS, REPOSITORY_URL, THRESHOLDS } from '@core/constants';
import { BUILT_TEXT, COINGECKO_TEXT, ENTER_TEXT, FAQ_TEXT, FOOTER_TEXT, HERO_TEXT, HOW_TEXT, PROOF_TEXT, SAFETY_TEXT, SECTION_TEXT, STATEMENT_TEXT, TOP_TEXT } from '@core/copy/landing';
import { evidenceFor } from '@core/evidence';
import { linkTo } from '@core/links';
import { formatUsd } from '@core/money';
import { transactionRecordOf } from '@core/receipt';
import { lamportsUsd } from '@core/sellable';
import { minimumReceivedFor } from '@core/solana';
import { createCoinIndex } from '@server/coin-index';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { judgeAddress } from '@ui/landing/address-input';
import * as preview from '../src/app/opengraph-image';
import NotFound from '../src/app/not-found';
import { HELD, ORCA, ROWS, RUNS, SEED } from '@ui/landing/figures';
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

  it('each card\u2019s balance change is that transaction\u2019s, and the three add up to the figure above them', () => {
    const changes = [close, burn, sale].map((r) => wallet(r).after - wallet(r).before);
    expect(changes.map(sol)).toEqual([RUNS.close.change, RUNS.burn.change, RUNS.sale.change]);
    expect(sol(changes[0]! + changes[1]! + changes[2]!)).toBe(RUNS.solAdded);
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

describe('the disclosure is what the chain shows of the test wallet\u2019s setting up', () => {
  interface Ix { programId: string; parsed?: { type?: string; info?: { mint?: string } } }
  interface Balance { owner?: string; mint: string; uiTokenAmount: { amount: string } }
  interface Tx { blockTime: number; meta: { err: unknown; preTokenBalances: Balance[]; postTokenBalances: Balance[]; innerInstructions?: { instructions: Ix[] }[] }; transaction: { signatures: string[]; message: { accountKeys: { pubkey: string }[]; instructions: Ix[] } } }
  const all = loadFixture<Tx[]>('solana-rpc', 'seed-transactions').response.body!;
  const WSOL = 'So11111111111111111111111111111111111111112';

  // The wallet of the three runs: the one the proof section is about.
  const wallet = run('run-close', RUNS.close.signature).record.feePayer;

  it('the day in UTC, the tokens bought on Jupiter and the test tokens minted, all by that wallet', () => {
    expect(all.every((t) => t.meta.err === null && t.transaction.message.accountKeys[0]!.pubkey === wallet)).toBe(true);
    const first = [...all].sort((a, b) => a.blockTime - b.blockTime)[0]!;
    expect(first.transaction.signatures[0]).toBe(SEED.first);
    const days = new Set(all.map((t) => new Date(t.blockTime * 1000).toISOString().slice(0, 10)));
    expect([...days]).toEqual(['2026-12-10']);
    expect(SEED.date).toBe('10 Dec 2026');
    const instructions = (t: Tx) => [...t.transaction.message.instructions, ...(t.meta.innerInstructions ?? []).flatMap((g) => g.instructions)];
    const minted = new Set(all.flatMap((t) => instructions(t).flatMap((i) => (i.parsed?.type?.startsWith('initializeMint') ? [i.parsed.info!.mint!] : []))));
    const bought = new Set(
      all
        .filter((t) => t.transaction.message.instructions.some((i) => i.programId === 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'))
        .flatMap((t) => {
          const held = (list: Balance[]) => new Map(list.filter((b) => b.owner === wallet).map((b) => [b.mint, BigInt(b.uiTokenAmount.amount)]));
          const before = held(t.meta.preTokenBalances);
          return [...held(t.meta.postTokenBalances)].filter(([mint, amount]) => mint !== WSOL && amount > (before.get(mint) ?? 0n)).map(([mint]) => mint);
        }),
    );
    expect([bought.size, minted.size]).toEqual([SEED.bought, SEED.minted]);
    expect([...bought].some((mint) => minted.has(mint))).toBe(false);
  });
});

describe('what the copy says is what the code does', () => {
  it('a footnote names the dates of the recordings it rests on', () => {
    const day = (name: string, upstream: 'coingecko' | 'jupiter' | 'helius') => new Date(loadFixture(upstream, name).provenance.capturedAt).getUTCDate();
    expect([day('accounts-spam-heavy-spl', 'helius'), day('r21-many-4', 'coingecko'), day('r22-quoted-wallets', 'jupiter'), day('r33-composition-wallets', 'coingecko'), day('coins-list-solana', 'coingecko')]).toEqual([6, 7, 7, 7, 10]);
    for (const note of [HERO_TEXT.footnote, STATEMENT_TEXT.footnote]) for (const d of ['6 Dec 2026', '7 Dec 2026', '10 Dec 2026']) expect(note).toContain(d);
  });

  it('the thresholds in the words are the thresholds in the code', () => {
    expect([THRESHOLDS.evidenceGapBps, THRESHOLDS.meaningfulDayUsd, THRESHOLDS.gateQuietDays, THRESHOLDS.typedConsentUsd]).toEqual([300, '10', 90, '1']);
    expect(STATEMENT_TEXT.body).toContain('3% or more apart');
    expect(HOW_TEXT.ours.steps[1]!.text).toContain('3% or more apart');
    expect(COINGECKO_TEXT.cards.find((c) => c.id === 'history')!.body).toContain('a day of $10 or more has traded in the last 90');
    expect(FAQ_TEXT.items.some((i) => typeof i.a === 'string' && i.a.includes('90 days without a trade'))).toBe(true);
  });

  it('every CoinGecko path shown is one the client calls, and the reference prices are the three named', () => {
    const client = read('src/server/clients/coingecko.ts');
    for (const piece of ['/onchain/networks/solana/tokens/multi/', "include: 'top_pools'", "include_composition: 'true'", '/ohlcv/day', '/info`', "'/coins/list', { include_platform: 'true' }", "'/simple/price'"]) expect(client, piece).toContain(piece);
    expect(COINGECKO_TEXT.cards.map((c) => c.pill)).toEqual(['include_composition=true', '/coins/list?include_platform=true', '/tokens/multi', '/pools/{pool}/ohlcv/day', '/tokens/{mint}/info', '/simple/price']);
    expect(Object.values(REFERENCE_PRICE_IDS)).toEqual(['solana', 'usd-coin', 'tether']);
  });

  it('the recorded examples in the cards and the pile are the statement\u2019s own figures', () => {
    const example = (id: string) => COINGECKO_TEXT.cards.find((c) => c.id === id)!.example;
    const money = COINGECKO_TEXT.cards[0];
    expect([money.figure, money.example]).toEqual([ORCA.poolMoney, `Of USDC, behind the price that put one holding at ${ORCA.value}.`]);
    expect(example('trade')).toContain('49 days');
    expect(HOW_TEXT.today.cards[0]!.text).toContain(`${ORCA.value} on paper. ${ORCA.poolMoney} in the pool`);
    expect(ROWS[0]!.facts.find((f) => f.id === 'old-price')!.text).toContain('49 days ago');
  });

  it('the fee answer rests on the check that refuses a platform fee', () => {
    expect(read('src/core/solana/policy.ts')).toContain("if (platformFeeBps !== 0 || positiveSlippageBps !== 0) add('route_fee_not_neutral'");
  });

  it('the services named are the five the data and the transactions depend on', () => {
    expect(Object.keys(BUILT_TEXT.tiles)).toEqual(['solana', 'coingecko', 'jupiter', 'helius', 'publicnode']);
    for (const logo of readdirSync(join(root, 'public/logos'))) expect(read(`public/logos/${logo}`), logo).not.toMatch(/<script|Gradient|<image|href=["']https?:|\son\w+=/);
  });
});

describe('the old address of the app still arrives', () => {
  it('an address fragment on / goes to /check unchanged; a section of the page and junk stay', () => {
    const address = 'So11111111111111111111111111111111111111112';
    expect(appAddressFor(`#${address}`)).toBe(`${CHECK_PATH}#${address}`);
    for (const hash of ['', '#', '#how-it-works', `#${address}/x`, address, '#javascript:alert(1)']) expect(appAddressFor(hash), hash).toBeNull();
    expect(CANONICAL_ADDRESS).toBe('https://networthless.vercel.app');
  });
});

describe('the address field', () => {
  const address = 'So11111111111111111111111111111111111111112';

  it('takes an address into the fragment, and only there', () => {
    expect(judgeAddress(`  ${address}\n`)).toEqual({ kind: 'ok', to: `${CHECK_PATH}#${address}` });
  });

  it('refuses what is not one, and tells a seed phrase or a private key apart so that it is cleared', () => {
    const kind = (text: string) => judgeAddress(text).kind;
    expect([kind(''), kind('hello'), kind(`${address}x y`), kind('https://example.com/#x')]).toEqual(['empty', 'invalid', 'invalid', 'invalid']);
    expect(kind(Array(12).fill('abandon').join(' '))).toBe('phrase');
    expect(kind(Array(24).fill('zoo').join(', '))).toBe('phrase');
    expect(kind(`[${Array(64).fill(7).join(',')}]`)).toBe('secret');
    expect(kind(RUNS.close.signature)).toBe('secret'); // 64 bytes: the shape of a private key too
  });

  it('cannot be submitted to a server: no field name, the dialog method, no spell checking', () => {
    const html = renderToStaticMarkup(createElement(Landing));
    const form = /<form[\s\S]*?<\/form>/.exec(html)![0];
    expect(form).toContain('method="dialog"');
    expect(form).not.toMatch(/\sname=|\saction=/);
    expect(form).toMatch(/spellcheck="false"/i);
  });
});

describe('the page as served, before any script', () => {
  const html = renderToStaticMarkup(createElement(Landing));
  const text = html.replace(/<[^>]*>/g, ' ').replaceAll('&#x27;', "'").replaceAll('&amp;', '&');

  it('shows every figure, carries no style attribute, and links where it says', () => {
    for (const figure of [ORCA.value, ORCA.poolMoney, ...ROWS.flatMap((r) => [r.listed, r.real]), RUNS.solAdded, RUNS.close.sol, RUNS.sale.arrived, RUNS.sale.minimum]) expect(text, figure).toContain(figure);
    expect(html).not.toMatch(/\sstyle=/);
    for (const signature of [RUNS.close.signature, RUNS.burn.signature, RUNS.sale.signature]) expect(html).toContain(`href="${linkTo('tx', signature)!}"`);
    // The header, the first screen, the closing section, the footer's button and its Product column.
    expect(html.split(`href="${CHECK_PATH}"`).length - 1).toBe(5);
    expect(html).toContain(ATTRIBUTION.coingecko.text);
  });

  it('names no wallet: not the recorded ones, not their token accounts, not the examples', async () => {
    const { wallets } = await pricedWallets();
    const private_ = [...EXAMPLE_WALLETS.map((w) => w.address as string), ...Object.values(wallets).flatMap((w) => w.reading.accounts.map((a) => String(a.address)))];
    expect(private_.length).toBeGreaterThan(200);
    expect(private_.filter((address) => html.includes(address) || html.includes(address.slice(0, 12)))).toEqual([]);
  });

  it('carries what the SPEC asks of every footer, three lines at its foot, and links only what exists', () => {
    const footer = /<footer[\s\S]*<\/footer>/.exec(html)![0];
    for (const piece of [ATTRIBUTION.coingecko.text, ATTRIBUTION.jupiter.text, ATTRIBUTION.jupiter.apiLabel]) expect(footer, piece).toContain(piece);
    expect(FOOTER_TEXT.lines).toEqual(['Built for the Long Tail hackathon', 'Not financial advice', 'Never asks for your seed phrase or private key']);
    const base = /<div class="lp-footer-base">[\s\S]*?<\/ul>/.exec(footer)![0];
    expect([...base.matchAll(/<li>([^<]*)<\/li>/g)].map((m) => m[1])).toEqual([...FOOTER_TEXT.lines]);
    expect(footer).not.toContain('Taylan Bal');
    expect(footer).not.toContain('vercel.app');
    for (const href of [REPOSITORY_URL, LICENSE_URL, ATTRIBUTION.coingecko.url.replaceAll('&', '&amp;')]) expect(footer).toContain(`href="${href}"`);
    for (const [, anchor] of footer.matchAll(/href="#([a-z-]+)"/g)) expect(html, anchor).toContain(`id="${anchor}"`);
    // The docs exist now, so the footer leads to them. FEEDBACK.md exists too (R6.5), and the footer links it.
    expect(footer).toContain('href="/docs/introduction"');
    expect(existsSync(join(root, 'src/app/docs/[slug]/page.tsx'))).toBe(true);
    expect(footer).toContain(`href="${FEEDBACK_URL}"`);
    expect(existsSync(join(root, 'FEEDBACK.md'))).toBe(true);
    expect(read('LICENSE')).toContain('Copyright (c) 2026 Taylan Bal');
  });

  it('has a back-to-top button with a name, a place at the top for the keyboard, and Enter last, above the footer', () => {
    expect(html).toContain(`<button type="button" class="lp-top" aria-label="${TOP_TEXT.button}">`);
    expect(html.indexOf('id="top"')).toBeLessThan(html.indexOf('<header'));
    expect(html).toContain(`id="top" tabindex="-1">${TOP_TEXT.target}</span>`);
    const main = /<main[\s\S]*<\/main>/.exec(html)![0];
    expect(main.lastIndexOf('<section')).toBe(main.indexOf('<section class="lp-section lp-enter"'));
    expect(main.indexOf('class="lp-dock"')).toBeGreaterThan(main.lastIndexOf('</section>'));
  });

  it('numbers its sections 01 to 07 in page order, with Built on as an unnumbered divider under the story', () => {
    const labels = [...html.matchAll(/lp-label-n">(\d\d)<\/span><span class="lp-label-name">([^<]+)</g)].map((m) => [m[1], m[2]]);
    expect(labels).toEqual(Object.values(SECTION_TEXT).map((name, i) => [String(i + 1).padStart(2, '0'), name]));
    const at = (id: string) => html.indexOf(`id="${id}"`);
    const order = ['lp-h1', 'lp-statement-h', 'lp-built-h', 'lp-proof-h', 'lp-how-h', 'lp-cg-h', 'lp-safety-h', 'lp-faq-h', 'lp-enter-h'].map(at);
    expect(order.every((position, i) => position >= 0 && (i === 0 || position > order[i - 1]!))).toBe(true);
    expect(/<section class="lp-section lp-built"[\s\S]*?<\/section>/.exec(html)![0]).not.toContain('lp-label');
  });

  it('highlights one word in every section heading, none in the hero, and gives each word its own box', () => {
    const words = ['statement', 'proof', 'how', 'cg', 'safety', 'faq', 'enter'].map((name) => {
      const heading = new RegExp(`<h2 id="lp-${name}-h"[^>]*>([\\s\\S]*?)</h2>`).exec(html)![1]!;
      const marks = [...heading.matchAll(/data-word="([^"]+)"/g)].map((m) => m[1]!);
      expect(marks, name).toHaveLength(1);
      return marks[0]!;
    });
    expect(words).toEqual(['gap', 'yourself', 'works', 'CoinGecko', 'protects', 'suspicious', 'really']);
    expect(/<h1[\s\S]*?<\/h1>/.exec(html)![0]).not.toContain('lp-mark');
    const css = read('src/ui/landing/landing.css');
    for (const word of words) expect(css, word).toContain(`.lp-mark[data-word='${word}'] { --mark-top:`);
  });

  it('states the test wallet\u2019s setting up once, under the proof, with a setup transaction to check it by', () => {
    const proof = /<section class="lp-section lp-proof"[\s\S]*?<\/section>/.exec(html)![0];
    expect(proof).toContain(PROOF_TEXT.disclosure(SEED.date, SEED.bought, SEED.minted));
    expect(proof).toContain(`href="${linkTo('tx', SEED.first)!}"`);
    expect(html.split('for the demonstration').length - 1).toBe(1);
  });

  it('names each CoinGecko source in plain words above its endpoint', () => {
    expect(COINGECKO_TEXT.cards.map((c) => c.source)).toEqual(['Pool reserves', 'Coin list', 'Token prices', 'Pool history', 'Token info', 'Reference price']);
    for (const card of COINGECKO_TEXT.cards) expect(html).toContain(`<span>${card.source}</span><code>`);
  });

  it('closes on two ways in, the app first, and a decorative tag whose figures the footnote states', () => {
    const enter = /<section class="lp-section lp-enter"[\s\S]*?<\/section>/.exec(html)![0];
    expect(enter).toContain(`<a class="btn btn-primary lp-enter-cta" href="${CHECK_PATH}">${ENTER_TEXT.enter}</a>`);
    expect(enter).not.toContain('class="btn btn-primary">');
    const tag = enter.slice(enter.indexOf('class="lp-hook" aria-hidden="true"'), enter.indexOf('class="lp-enter-way"'));
    expect([tag.includes(ORCA.value), tag.includes(ORCA.poolMoney)]).toEqual([true, true]);
    expect(ENTER_TEXT.footnote).toContain("balance read 6 Dec 2026; CoinGecko's onchain price and pool figure 7 Dec 2026");
    expect(enter).toContain(ATTRIBUTION.coingecko.text);
  });

  it('shows every question with its answer, and the recorded deposit in the one that states it', () => {
    for (const item of FAQ_TEXT.items) expect(text).toContain(item.q);
    expect(text).toContain(`5 of ours gave back ${RUNS.close.sol} SOL`);
    expect(html.split('<details').length - 1).toBe(FAQ_TEXT.items.length);
    expect(ENTER_TEXT.safety).toContain('Never asks for your seed phrase');
    expect(SAFETY_TEXT.cards).toHaveLength(6);
  });

  it('nothing on it moves by itself: no loop, no timer, no control to stop one', () => {
    for (const file of ['src/ui/landing/landing.css', 'src/ui/theme/tokens.css']) expect(read(file), file).not.toMatch(/\binfinite\b/);
    for (const file of readdirSync(join(root, 'src/ui/landing'))) expect(read(`src/ui/landing/${file}`), file).not.toMatch(/setInterval|iterations:\s*Infinity|PauseControl|Pause motion/);
  });

  it('the body is the one sentence', () => {
    expect(HERO_TEXT.body.map((p) => p.text).join('')).toBe('See what your Solana wallet would really sell for, take back the SOL locked in empty accounts, and clear the junk safely.');
  });
});

describe('tokens', () => {
  const css = read('src/ui/theme/tokens.css');
  const token = (name: string) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(css)![1]!;

  /** WCAG 2.x contrast of two hex colours. */
  const contrast = (a: string, b: string) => {
    const luminance = (hex: string) => {
      const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
    };
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high! + 0.05) / (low! + 0.05);
  };

  it('are ink and jade, as chosen', () => {
    expect(['bg', 'surface', 'text', 'accent', 'refused', 'warning'].map(token)).toEqual(['#0b0b0a', '#141412', '#ede9e1', '#43c6a0', '#e4573d', '#eda63a']);
  });

  it('every text level passes AA on the grounds it sits on', () => {
    for (const colour of ['text', 'text2', 'text3', 'accent', 'refused', 'warning']) for (const ground of ['bg', 'surface', 'raised']) expect(contrast(token(colour), token(ground)), `${colour} on ${ground}`).toBeGreaterThanOrEqual(4.5);
    // What can be pressed or typed into is outlined at 3:1 (WCAG 1.4.11); the hairline that only divides is not held to it.
    for (const ground of ['bg', 'surface', 'raised']) expect(contrast(token('control'), token(ground)), `control on ${ground}`).toBeGreaterThanOrEqual(3);
    for (const colour of ['text', 'text2', 'accent']) expect(contrast(token(colour), token('raised')), `${colour} on raised`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('on-accent'), token('accent'))).toBeGreaterThanOrEqual(4.5);
    // The flat blocks that take ink: the footer and the jade card, the paper card, the footer's ink button.
    for (const [colour, ground] of [['on-accent', 'accent'], ['accent-text2', 'accent'], ['bg', 'paper'], ['paper-text2', 'paper'], ['accent', 'on-accent']] as const) expect(contrast(token(colour), token(ground)), `${colour} on ${ground}`).toBeGreaterThanOrEqual(4.5);
  });
});

describe('the icon set', () => {
  const bytes = (path: string) => readFileSync(join(root, path));
  const svg = read('src/app/icon.svg');

  it('is one flat mark in the tokens\u2019 jade and ink, with a 16 and 32 px fallback and a 180 px touch icon', () => {
    const tokens = read('src/ui/theme/tokens.css');
    const token = (name: string) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(tokens)![1]!;
    expect([...svg.matchAll(/fill="(#[0-9a-f]{6})"/g)].map((m) => m[1])).toEqual([token('bg'), token('accent')]);
    expect(svg).not.toMatch(/Gradient|<script|<image|href=|style=/);
    const ico = bytes('src/app/favicon.ico');
    expect([ico.readUInt16LE(2), ico.readUInt16LE(4), ico.readUInt8(6), ico.readUInt8(22)]).toEqual([1, 2, 16, 32]);
    const touch = bytes('src/app/apple-icon.png');
    expect([touch.readUInt32BE(16), touch.readUInt32BE(20)]).toEqual([180, 180]);
    expect(read('src/app/layout.tsx')).toContain(`themeColor: '${token('bg')}'`);
  });
});

describe('what was fixed after the audit', () => {
  const html = renderToStaticMarkup(createElement(Landing));
  const css = read('src/ui/landing/landing.css');

  it('the Orca figure is left out of the listed total as an old price, and the first screen says so', async () => {
    const { wallets } = await pricedWallets();
    const { quotes, solUsd } = finishedQuotes(wallets.many, 'many', Date.parse('2026-12-07T11:00:00Z'));
    const valuation = aggregate({ reading: wallets.many.reading, readings: new Map(wallets.many.valued.map((h) => [h.mint, h.reading])), quotes, solUsd, coingeckoUnavailable: false, nowMs: Date.parse('2026-12-07T11:00:00Z') });
    expect(valuation.oldPrices.ranked).toContain(ORCA.mint);
    expect(valuation.gap?.rows.map((r) => r.mint) ?? []).not.toContain(ORCA.mint);
    expect(html).toContain('leaves it out of your listed total');
  });

  it('the proof leads with the figure rounded and states it exactly', () => {
    expect(Number(RUNS.solAdded).toFixed(3)).toBe(RUNS.solAddedRounded);
    expect(html).toContain(`+${RUNS.solAddedRounded} <small>SOL</small>`);
    expect(html).toContain(PROOF_TEXT.exact(RUNS.solAdded));
  });

  it('hides the statement only once the script has said it is ready, and only near the top', () => {
    const hiding = css.split('\n').filter((line) => line.includes('[data-statement] { opacity: 0'));
    expect(hiding).toHaveLength(1);
    expect(hiding[0]).toContain('.lp-story[data-ready]');
    expect(css).not.toMatch(/scripting: enabled/);
    expect(read('src/ui/landing/StoryMotion.tsx')).toContain("window.scrollY < window.innerHeight * 0.5) root.dataset['ready'] = ''");
  });

  it('the keyboard can skip to the page, meets no empty stop, and finds every question by heading', () => {
    expect(html).toContain(`<a class="skip" href="#main">${SITE.skip}</a>`);
    expect(html).toContain('id="main" tabindex="-1"');
    expect(/<section class="lp-section lp-safety-section"[\s\S]*?<\/section>/.exec(html)![0]).not.toContain('tabindex');
    expect(html.match(/<summary><h3>/g)).toHaveLength(FAQ_TEXT.items.length);
  });

  it('sets no type under 12 px, and gives footer and attribution links 24 px to be tapped', () => {
    for (const file of ['src/ui/landing/landing.css', 'src/ui/theme/tokens.css']) {
      const small = [...read(file).matchAll(/font-size: ([0-9.]+)px/g)].map((m) => Number(m[1])).filter((n) => n < 12);
      expect(small, file).toEqual([]);
    }
    expect(css).toContain('.lp-footer-top li a { display: inline-block; min-height: 24px; }');
    expect(css).toContain('.lp-attribution a { display: inline-block; min-height: 24px;');
  });

  it('on a narrow screen the first screen\u2019s source follows the safety line', () => {
    const hero = /<section class="lp-hero"[\s\S]*?<\/section>/.exec(html)![0];
    expect(hero.indexOf('class="lp-source-below"')).toBeGreaterThan(hero.indexOf('class="lp-safety"'));
    expect(hero.split(HERO_TEXT.footnote.slice(0, 20)).length - 1).toBe(2);
  });
});

describe('a shared link, and a page that is not there', () => {
  it('renders the preview at 1200 by 630 from the recorded figures', async () => {
    expect([preview.size.width, preview.size.height]).toEqual([1200, 630]);
    expect(preview.alt).toContain(ORCA.value);
    expect(preview.alt).toContain(ORCA.poolMoney);
    expect(PREVIEW_TEXT.footnote).toContain('6 Dec 2026');
    expect(PREVIEW_TEXT.footnote).toContain('7 Dec 2026');
    const png = Buffer.from(await preview.default().arrayBuffer());
    expect([png.subarray(1, 4).toString(), png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual(['PNG', 1200, 630]);
  }, 30_000);

  it('the 404 page is ours: no inline style, and two ways on', () => {
    const html = renderToStaticMarkup(createElement(NotFound));
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).toContain(`href="${CHECK_PATH}"`);
    expect(html).toContain('href="/"');
  });
});

describe('one apostrophe', () => {
  it('product copy uses the straight one only', () => {
    for (const file of ['app', 'landing', 'site', 'evidence', 'run', 'gate', 'record', 'accounts', 'fallback', 'share-card']) expect(read(`src/core/copy/${file}.ts`), file).not.toMatch(/’|\\u2019/);
  });
});
