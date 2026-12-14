// The temporary design preview (/design-lab): what keeps it honest. It is not indexed and nothing links to it, its figures are the
// recorded wallet's, its palettes are what the stylesheet paints and every text level passes WCAG AA, and a selection is named by
// p, f, w and m alone.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { classify } from '@core/classify';
import { formatUsd } from '@core/money';
import { lamportsUsd } from '@core/sellable';
import { contrast, DEFAULT_SELECTION, PALETTES, queryOf, RECOMMENDED, selectionFrom, WORDMARKS, FONTS } from '@ui/design-lab/options';
import { HOLDING, LEDGER, LEDGER_TOTAL } from '@ui/design-lab/figures';

import { designLabMetadata } from '../src/app/design-lab/metadata';
import robots from '../src/app/robots';
import { finishedQuotes, finishedValuation, pricedWallets } from './support/recorded-wallets';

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

describe('the figures are the recorded wallet’s', () => {
  it('every row, the total and the holding are what the app computes from the recordings of 6 and 7 Dec', async () => {
    const { at, wallets } = await pricedWallets();
    const { quotes, solUsd } = finishedQuotes(wallets.many, 'many', at);
    const valuation = finishedValuation(wallets.many, 'many', at);
    const { holdings } = classify(wallets.many.reading.accounts, new Map(wallets.many.valued.map((h) => [h.mint, h.reading])), quotes);
    const usd = (lamports: bigint) => formatUsd(lamportsUsd(lamports as never, solUsd), 'down');
    for (const row of LEDGER) {
      const h = holdings.find((x) => x.mint === row.mint)!;
      const name = h.reading.marketData === 'read' ? h.reading.token.name : '';
      const q = h.quote;
      const real = q.kind === 'ok' ? usd(q.sellable) : q.kind === 'noQuote' && q.part ? usd(q.part.quotedOut ?? q.part.sellable) : '';
      expect([row.name, row.listed, row.real], row.mint).toEqual([name, formatUsd(h.listedValueUsd!, 'half-up'), real]);
    }
    expect([LEDGER_TOTAL.listed, LEDGER_TOTAL.real, valuation.listed.count]).toEqual([formatUsd(valuation.listed.usd!, 'half-up'), formatUsd(valuation.couldSell.usd!, 'down'), 73]);
    const epct = holdings.find((x) => x.mint === HOLDING.mint)!;
    const token = epct.reading.marketData === 'read' ? epct.reading.token : null;
    expect([String(epct.raw), token?.decimals, token?.topPools[0]?.address, HOLDING.listed]).toEqual([HOLDING.raw, HOLDING.decimals, HOLDING.pool, formatUsd(epct.listedValueUsd!, 'half-up')]);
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
    for (const p of PALETTES) for (const font of FONTS) for (const wordmark of WORDMARKS) for (const motion of [true, false]) {
      const selection = { palette: p.id, font, wordmark, motion };
      const query = Object.fromEntries(new URLSearchParams(queryOf(selection)));
      expect(Object.keys(query)).toEqual(['p', 'f', 'w', 'm']);
      expect(selectionFrom(query)).toEqual(selection);
    }
    expect(selectionFrom({ p: '9', f: 'z', w: '0', m: 'maybe', wallet: 'x' })).toEqual(DEFAULT_SELECTION);
    expect(selectionFrom({ p: ['1', '2'], f: 'ab' })).toEqual(DEFAULT_SELECTION);
    expect(DEFAULT_SELECTION).toMatchObject(RECOMMENDED);
  });
});
