// What a sale review calls the token: CoinGecko's symbol when plain, else the shortened address; never a raw 44-character mint.
import { describe, expect, it } from 'vitest';

import { shortAddress } from '@core/address';
import { SALE_TEXT } from '@core/copy/sale';
import { plainSymbol, tokenLabel } from '@core/token-label';

import { MINT, saleWorld } from './support/sale-world';

const SOL = 'So11111111111111111111111111111111111111112';

describe('the label', () => {
  it('is a plain symbol, or the shortened address', () => {
    expect(tokenLabel(MINT, 'TKN')).toBe('TKN');
    expect(tokenLabel(MINT, '$WIF')).toBe('$WIF');
    for (const bad of [null, undefined, '', 'WAY-TOO-LONG-TICKER', 'two words', 'a‮b', '<b>', 'SOL', 'sol']) expect(tokenLabel(MINT, bad)).toBe(shortAddress(MINT));
    expect(tokenLabel(SOL, 'SOL')).toBe('SOL'); // only the real thing may be called SOL
    expect(plainSymbol('TKN', MINT)).toBe('TKN');
    expect(shortAddress(MINT)).toHaveLength(9);
  });
});

describe('the sale review', () => {
  const say = async (symbol: string | null, over: Parameters<Awaited<ReturnType<typeof saleWorld>>['review']>[0] = {}) => {
    const w = await saleWorld({ outOrder: 1_000_000n });
    const result = await w.review({ holding: w.holding('2', symbol), ...over });
    if (result.kind !== 'review') throw new Error(result.explanation);
    return result.review.lines;
  };

  it('names the token by its symbol when CoinGecko names it plainly', async () => {
    expect((await say('TKN'))[0]).toBe(SALE_TEXT.selling('5', 'TKN'));
  });

  it('names an unlisted token by its shortened address, never the mint', async () => {
    const lines = await say(null);
    expect(lines[0]).toBe(SALE_TEXT.selling('5', shortAddress(MINT)));
    expect(lines.join('\n')).not.toContain(MINT);
  });

  it('does the same for a symbol that is not plain, and in the part-sale line', async () => {
    const lines = await say('SOL');
    expect(lines[0]).toBe(SALE_TEXT.selling('5', shortAddress(MINT)));
    const part = await say(null, { amount: 2n * 1_000_000n, offeredPart: true, rowQuote: { amount: 2_000_000n, outLamports: 400_000n } });
    expect(part.join('\n')).not.toContain(MINT);
    expect(part[1]).toBe(SALE_TEXT.partOnly('40%', '3', shortAddress(MINT)));
  });
});
