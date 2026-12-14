// The temporary design preview (/design-lab): what keeps it honest. It is not indexed and nothing links to it, its figures are the
// recorded wallet's, its palettes are what the stylesheet paints and every text level passes WCAG AA, and a selection is named by
// p, f, w and m alone.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { classify } from '@core/classify';
import { EVIDENCE_HERO, FOOTNOTE, HERO, PREVIEW } from '@core/copy/design-lab';
import { evidenceFor } from '@core/evidence';
import { formatUsd } from '@core/money';
import { lamportsUsd } from '@core/sellable';
import { createCoinIndex } from '@server/coin-index';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { CHOSEN, contrast, DEFAULT_SELECTION, FONTS, HEROES, PALETTES, queryOf, RECOMMENDED, selectionFrom, WORDMARKS } from '@ui/design-lab/options';
import { HOLDING, LEDGER, ORCA_STORY, XRAY_ITEMS } from '@ui/design-lab/figures';

import { designLabMetadata } from '../src/app/design-lab/metadata';
import robots from '../src/app/robots';
import { loadFixture } from './support/fixtures';
import { finishedQuotes, pricedWallets } from './support/recorded-wallets';
import { testIo } from './support/upstream';

const root = new URL('..', import.meta.url).pathname;
const read = (path: string) => readFileSync(join(root, path), 'utf8');

describe('not indexed, not linked', () => {
  it('says noindex and nofollow, and robots.txt keeps crawlers off it', () => {
    expect(designLabMetadata.robots).toMatchObject({ index: false, follow: false });
    expect(robots().rules).toEqual({ userAgent: '*', allow: '/', disallow: '/design-lab' });
  });

  it('nothing else in the app links to it', () => {
    const files = (dir: string): string[] => readdirSync(join(root, dir)).flatMap((name) => (statSync(join(root, dir, name)).isDirectory() ? files(`${dir}/${name}`) : [`${dir}/${name}`]));
    const mentions = files('src').filter((f) => !f.includes('design-lab') && f !== 'src/app/robots.ts' && read(f).includes('/design-lab'));
    expect(mentions).toEqual([]);
  });
});

async function recorded() {
  const { at, wallets } = await pricedWallets();
  const { quotes, solUsd } = finishedQuotes(wallets.many, 'many', at);
  const { holdings } = classify(wallets.many.reading.accounts, new Map(wallets.many.valued.map((h) => [h.mint, h.reading])), quotes);
  const list = loadFixture('coingecko', 'coins-list-solana');
  const t = testIo([list]);
  const coins = await createCoinGeckoClient({ apiKey: 'test-key-not-real', io: t.io }).solanaCoins();
  const index = createCoinIndex({ load: async () => coins, clock: t.io.clock });
  index.warm();
  await new Promise((r) => setTimeout(r, 0));
  const holding = (mint: string) => holdings.find((h) => h.mint === mint)!;
  const facts = (mint: string) => {
    const h = holding(mint);
    const reading = h.reading.marketData === 'read' ? h.reading.token : null;
    const other = index.lookup([{ mint, symbol: reading?.symbol ?? '', name: reading?.name ?? '' }])?.[0]?.other;
    const listing = other ? ({ kind: 'other', name: other.name, symbol: other.symbol, id: other.id, mint: other.mint } as never) : undefined;
    return { h, reading, other, line: evidenceFor({ holding: h, solUsd, info: undefined, listing, nowMs: at }).line.map((f) => f.text) };
  };
  const usd = (lamports: bigint) => formatUsd(lamportsUsd(lamports as never, solUsd), 'down');
  const quoted = (mint: string) => {
    const q = holding(mint).quote;
    return q.kind === 'ok' ? usd(q.sellable) : q.kind === 'noQuote' && q.part ? usd(q.part.quotedOut ?? q.part.sellable) : null;
  };
  return { holding, facts, quoted, many: wallets.many };
}

describe('the figures are the recorded wallet\u2019s', () => {
  it('every statement row is what the app computes from the recordings', async () => {
    const r = await recorded();
    for (const row of LEDGER) {
      const h = r.holding(row.mint);
      const name = h.reading.marketData === 'read' ? h.reading.token.name : '';
      expect([row.name, row.listed, row.real], row.mint).toEqual([name, formatUsd(h.listedValueUsd!, 'half-up'), r.quoted(row.mint)]);
    }
    const epics = r.facts(HOLDING.mint);
    expect([String(epics.h.raw), epics.reading?.decimals, epics.reading?.topPools[0]?.address, HOLDING.listed]).toEqual([HOLDING.raw, HOLDING.decimals, HOLDING.pool, formatUsd(epics.h.listedValueUsd!, 'half-up')]);
  });

  it('the Orca story: its old price, the money in that pool, and the other mint CoinGecko lists; no quote is claimed', async () => {
    const r = await recorded();
    const orca = r.facts(ORCA_STORY.mint);
    const pool = orca.reading?.topPools[0];
    expect([formatUsd(orca.h.oldValueUsd!, 'half-up'), orca.h.listedValueUsd, pool?.address, orca.other?.mint, orca.other?.id]).toEqual([ORCA_STORY.oldValue, null, ORCA_STORY.pool, ORCA_STORY.otherMint, ORCA_STORY.otherId]);
    expect(formatUsd(pool!.money!.usd, 'down')).toBe(ORCA_STORY.poolMoney);
    expect(r.quoted(ORCA_STORY.mint)).toBeNull();
  });

  it('every evidence sentence is one the app itself writes for that holding, and every x-ray pair is its holding\u2019s', async () => {
    const r = await recorded();
    const mints: Record<string, string> = { orca: ORCA_STORY.mint, epics: HOLDING.mint, crema: LEDGER.find((l) => l.name === 'Crema')!.mint };
    for (const c of EVIDENCE_HERO.cases) {
      const written = r.facts(mints[c.key]!).line;
      for (const line of c.lines) expect(written, `${c.key}: ${line}`).toContain(line);
    }
    expect(PREVIEW.evidence.every((line) => r.facts(HOLDING.mint).line.includes(line))).toBe(true);
    for (const item of XRAY_ITEMS.filter((x) => x.key !== 'orca')) {
      const row = LEDGER.find((l) => l.name === item.name)!;
      expect([item.listed, item.real]).toEqual([row.listed, row.real]);
    }
    expect([XRAY_ITEMS[0]!.listed, XRAY_ITEMS[0]!.real]).toEqual([ORCA_STORY.oldValue, ORCA_STORY.poolMoney]);
  });

  it('a footnote names the dates of the recordings it rests on, and the hero\u2019s body is the one sentence', () => {
    const day = (name: string, upstream: 'coingecko' | 'jupiter' | 'helius') => new Date(loadFixture(upstream, name).provenance.capturedAt).getUTCDate();
    expect([day('accounts-spam-heavy-spl', 'helius'), day('r21-many-1', 'coingecko'), day('r22-quoted-wallets', 'jupiter'), day('r33-composition-wallets', 'coingecko'), day('coins-list-solana', 'coingecko')]).toEqual([6, 7, 7, 7, 10]);
    expect(FOOTNOTE.quoted).toBe('Balances read 6 Dec 2026; prices and quotes 7 Dec 2026.');
    expect(FOOTNOTE.listing).toBe("Balances read 6 Dec 2026; prices and quotes 7 Dec 2026; CoinGecko's coin list 10 Dec 2026.");
    expect(HERO.body.map((p) => p.text).join('')).toBe('See what your Solana wallet would really sell for, take back the SOL locked in empty accounts, and clear the junk safely.');
  });
});

describe('palettes', () => {
  it('the stylesheet paints the colours the page reports', () => {
    const css = read('src/ui/design-lab/design-lab.css');
    for (const p of PALETTES) {
      const block = new RegExp(`\\[data-palette='${p.id}'\\] \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
      const painted = Object.fromEntries([...block.matchAll(/--([a-z0-9-]+): (#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]));
      expect(painted, p.id).toEqual({ bg: p.bg, surface: p.surface, raised: p.raised, line: p.line, text: p.text, text2: p.text2, text3: p.text3, accent: p.accent, 'on-accent': p.onAccent, verified: p.verified, refused: p.refused, warning: p.warning });
    }
  });

  it('every text level, the verdict colours and the button label pass AA; the value first proposed for Ink and gold does not', () => {
    for (const p of PALETTES) {
      for (const colour of [p.text, p.text2, p.text3, p.accent, p.verified, p.refused, p.warning]) for (const ground of [p.bg, p.surface]) expect(contrast(colour, ground), `${p.id} ${colour} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.onAccent, p.accent), `${p.id} button`).toBeGreaterThanOrEqual(4.5);
    }
    const ink = PALETTES[0]!;
    expect(contrast(ink.proposedText3!, ink.bg)).toBeLessThan(4.5);
  });
});

describe('the selection in the URL', () => {
  it('round trips every combination, and junk is the default', () => {
    for (const hero of HEROES) for (const p of PALETTES) for (const font of FONTS) for (const wordmark of WORDMARKS) for (const motion of [true, false]) {
      const selection = { hero, palette: p.id, font, wordmark, motion };
      const query = Object.fromEntries(new URLSearchParams(queryOf(selection)));
      expect(Object.keys(query)).toEqual(['h', 'p', 'f', 'w', 'm']);
      expect(selectionFrom(query)).toEqual(selection);
    }
    expect(selectionFrom({ h: '9', p: '9', f: 'z', w: '0', m: 'maybe', wallet: 'x' })).toEqual(DEFAULT_SELECTION);
    expect(selectionFrom({ p: ['1', '2'], f: 'ab' })).toEqual(DEFAULT_SELECTION);
    expect(DEFAULT_SELECTION).toMatchObject({ ...RECOMMENDED, ...CHOSEN, motion: true });
  });
});
