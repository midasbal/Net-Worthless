import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { TEXT_LIMITS } from '@core/constants';
import { sanitizeTokenName, sanitizeTokenSymbol, sanitizeUntrusted } from '@core/untrusted-text';

import { loadFixture } from './support/fixtures';

interface TokensBody {
  data: { attributes: { name: string; symbol: string } }[];
}

const UNWANTED = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u;

describe('untrusted text', () => {
  it('neutralises the hostile token names and symbols of the recorded-shape fixture', () => {
    const [hostile, emoji] = loadFixture<TokensBody>('coingecko', 'hostile-tokens-multi-names-and-numbers').response.body?.data ?? [];
    const name = sanitizeTokenName(hostile?.attributes.name);
    expect(name).not.toMatch(UNWANTED);
    expect(name).toBe('Free SOL <script>alert(1)</script><img src=x onerror=alert(1)>'.slice(0, TEXT_LIMITS.tokenName).trimEnd());
    expect(sanitizeTokenSymbol(hostile?.attributes.symbol)).toBe('SOL');
    expect(sanitizeTokenName(emoji?.attributes.name)).toBe('Gain Coin \u{1F4A9}');
  });

  it('removes bidi, zero-width and control characters, collapses white space, and handles non-strings', () => {
    expect(sanitizeUntrusted('a‮b⁦c​d­e﻿\u0000f g\u0085h')).toBe('abcdefgh');
    expect(sanitizeUntrusted('  two \t\n words  ')).toBe('two words');
    for (const value of [undefined, null, 5, {}, ['x']]) expect(sanitizeUntrusted(value)).toBe('');
  });

  it('caps by code points without splitting a surrogate pair', () => {
    const capped = sanitizeTokenName('\u{1F4A9}'.repeat(100));
    expect(Array.from(capped)).toHaveLength(TEXT_LIMITS.tokenName);
    expect(capped.isWellFormed()).toBe(true);
  });

  it('property: output has no unwanted characters, respects the cap, and sanitising twice changes nothing', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 300 }), fc.integer({ min: 1, max: 80 }), (input, cap) => {
        const once = sanitizeUntrusted(input, cap);
        expect(once).not.toMatch(UNWANTED);
        expect(Array.from(once).length).toBeLessThanOrEqual(cap);
        expect(sanitizeUntrusted(once, cap)).toBe(once);
      }),
    );
  });
});
