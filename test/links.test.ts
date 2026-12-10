// R-N2, candidate 4: the one function that makes a link to another site. Only a validated address, signature or coin id gives a URL.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { EXPLORER_TX_URL } from '@core/constants';
import { linkTo } from '@core/links';

import { SEND_SIGNATURE } from './support/api';

const POOL = '8VRxtBjtdA4t4WxqWVHqpoQTGLSLSPcGWtLw2P2XX7kj';
const UTM = '?utm_source=networthless&utm_medium=referral';

describe('linkTo', () => {
  it('a valid pool address, a valid coin id and a valid signature make the three links, SPEC’s parameters on CoinGecko’s own pages', () => {
    expect(linkTo('pool', POOL)).toBe(`https://www.geckoterminal.com/solana/pools/${POOL}${UTM}`);
    expect(linkTo('coin', 'orca')).toBe(`https://www.coingecko.com/en/coins/orca${UTM}`);
    expect(linkTo('coin', 'ni-hao-cat-2')).toBe(`https://www.coingecko.com/en/coins/ni-hao-cat-2${UTM}`);
    expect(linkTo('tx', SEND_SIGNATURE)).toBe(`${EXPLORER_TX_URL}${SEND_SIGNATURE}`);
  });

  it.each([
    ['a name', 'Orca'],
    ['a name with a space', 'orca coin'],
    ['an upper-case id', 'ORCA'],
    ['an underscore (four recorded ids have one)', 'dash_eats'],
    ['a web address', 'https://evil.example/claim'],
    ['a script URL', 'javascript:alert(1)'],
    ['a path climbing out', '../../x'],
    ['a query', 'orca?next=https://evil.example'],
    ['a fragment', 'orca#x'],
    ['a line break', 'orca\nx'],
    ['markup', '<img src=x onerror=alert(1)>'],
    ['a full-width look-alike', 'ｏｒｃａ'],
    ['nothing', ''],
    ['a hundred and one characters', 'a'.repeat(101)],
  ])('a coin id that is %s gives nothing', (_name, text) => {
    expect(linkTo('coin', text)).toBeNull();
  });

  it.each([
    ['a web address', 'https://evil.example/claim'],
    ['a pool address with something after it', `${POOL}/../x`],
    ['a pool address with a query', `${POOL}?x=1`],
    ['letters base58 does not have', '0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl'],
    ['a name', 'Orca'],
    ['a signature where an address goes', SEND_SIGNATURE],
    ['nothing', ''],
  ])('a pool address that is %s gives nothing', (_name, text) => {
    expect(linkTo('pool', text)).toBeNull();
  });

  it('a signature kind takes only a signature; a kind it does not know, or a target that is not text, gives nothing', () => {
    expect(linkTo('tx', POOL)).toBeNull();
    expect(linkTo('tx', null)).toBeNull();
    for (const target of [undefined, null, 5, {}, ['orca'], POOL.length]) for (const kind of ['pool', 'coin', 'tx']) expect(linkTo(kind, target)).toBeNull();
    for (const kind of ['', 'Pool', 'page', 'url', '__proto__']) expect(linkTo(kind, POOL)).toBeNull();
  });

  it('whatever the text, the result is null or one of three fixed hosts with the text only as the last path segment', () => {
    fc.assert(
      fc.property(fc.constantFrom('pool', 'coin', 'tx'), fc.oneof(fc.string(), fc.stringMatching(/^[a-z0-9-]{1,100}$/), fc.constantFrom(POOL, SEND_SIGNATURE)), (kind, text) => {
        const url = linkTo(kind, text);
        if (url === null) return;
        const parsed = new URL(url);
        expect(['www.geckoterminal.com', 'www.coingecko.com', 'explorer.solana.com']).toContain(parsed.hostname);
        expect([parsed.protocol, parsed.username, parsed.password, parsed.port, parsed.hash]).toEqual(['https:', '', '', '', '']);
        expect(parsed.pathname.endsWith(`/${text}`)).toBe(true);
        expect(parsed.pathname.split('/').slice(0, -1).join('/').includes(text)).toBe(false);
        expect(parsed.search).toBe(kind === 'tx' ? '' : UTM);
      }),
      { numRuns: 300, seed: 11 },
    );
  });
});
