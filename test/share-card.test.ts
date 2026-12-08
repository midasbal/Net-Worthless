// R5.2: the share card's text and fields. The wallets here are built from test inputs, but for 4mAeCB's recorded answers at the end.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { Mint } from '@core/address';
import { ATTRIBUTION, CARD_BANNED_WORDS } from '@core/constants';
import { SHARE_CARD_WORDING } from '@core/copy/share-card';
import type { QuoteResult, TokenAccount } from '@core/domain';
import type { MarketReading } from '@core/market';
import { parseDecimal } from '@core/money';
import type { Receipt, ReceiptTransaction } from '@core/receipt';
import { SOL_MINT } from '@core/sellable';
import { shareCard, shortAddress, type CardInput, type ShareCard, type Wording } from '@core/share-card';
import type { UntrustedText } from '@core/untrusted-text';

import { CARD_WORDS } from '../scripts/check/copy.mjs';
import { loadFixture } from './support/fixtures';
import { WALLETS } from './support/reader';
import { finishedQuotes, pricedWallets } from './support/recorded-wallets';
import { addressFrom } from './support/token-bytes';

const NOW = Date.parse('2026-12-08T12:00:00Z');
const OWNER = addressFrom(900);
const SOL_USD = '100';

interface Held {
  n: number;
  symbol?: string;
  /** The value of the holding (one token at this price). Null: not listed. */
  usd: string | null;
  /** What Jupiter answered: lamports for a quote, or a refusal, or no answer. */
  quote: bigint | 'no' | 'part' | 'pending' | 'error';
  /** With 'part': what Jupiter quoted for the part it would take. */
  partLamports?: bigint;
  /** Jupiter's quoted figure, when a transfer fee makes `quote` (what arrives) less than it. */
  quotedOut?: bigint;
  old?: boolean;
  pool?: string | null;
  frozen?: boolean;
  mint?: string;
}

const mintOf = (h: Pick<Held, 'n' | 'mint'>) => (h.mint ?? addressFrom(100 + h.n)) as Mint;

function wallet(held: readonly Held[], over: Partial<CardInput> = {}): CardInput {
  const accounts = held.map(
    (h) =>
      ({
        ...{ address: addressFrom(500 + h.n), program: 'token', mint: mintOf(h), owner: OWNER, amount: 1_000_000n, decimals: 6, lamports: 2_039_280n },
        ...{ delegate: null, delegatedAmount: null, closeAuthority: null, frozen: h.frozen ?? false, isNative: false, explanation: '' },
        ...{ condition: { kind: h.frozen ? 'frozen-holding' : 'holding' }, flags: [], accountExtensions: [], mintExtensions: [], mintAuthorities: null, display: null },
      }) as unknown as TokenAccount,
  );
  const readings = new Map<string, MarketReading>(
    held.map((h) => [
      mintOf(h),
      h.usd === null
        ? { marketData: 'unlisted', fetchedAt: NOW }
        : {
            marketData: 'read',
            fetchedAt: NOW,
            token: { name: 'N' as UntrustedText, symbol: (h.symbol ?? `T${h.n}`) as UntrustedText, imageUrl: null, decimals: 6, totalReserveUsd: parseDecimal('1000'), volume24hUsd: parseDecimal('0'), topPools: h.pool === null ? [] : ([{ address: 'p', money: { asset: 'USDC', usd: parseDecimal(h.pool ?? '12.409') } }] as never) },
            price: { usd: parseDecimal(h.usd), status: h.old ? 'old' : 'current', lastTradeAt: NOW / 1000 - 90_000 },
          },
    ]),
  );
  const quoteOf = (q: Held['quote'], partLamports?: bigint, quotedOut?: bigint): QuoteResult =>
    typeof q === 'bigint'
      ? { kind: 'ok', sellable: q as never, quotedOut: (quotedOut ?? q) as never, priceImpact: null, quotedAt: NOW as never, approximate: false }
      : q === 'no' || q === 'part'
        ? { kind: 'noQuote', scope: q === 'no' ? 'atAnySize' : 'atFullSize', part: partLamports ? { amount: 1n as never, sellable: partLamports as never } : null, quotedAt: NOW as never }
        : q === 'error'
          ? { kind: 'error', transient: true, code: 'timeout' }
          : { kind: 'pending' };
  return {
    ...{ reading: { accounts, pages: [] }, readings, quotes: new Map(held.map((h) => [mintOf(h) as string, quoteOf(h.quote, h.partLamports, h.quotedOut)])), solUsd: parseDecimal(SOL_USD), coingeckoUnavailable: false, nowMs: NOW },
    ...{ owner: OWNER, connected: null, receipt: null, showAddress: false, solPriceSource: 'coingecko' as const },
    ...over,
  };
}

type Card = Extract<ShareCard, { kind: 'card' }>;
function card(input: CardInput): Card {
  const result = shareCard(input);
  if (result.kind !== 'card') throw new Error(result.reason);
  return result;
}
const headline = (input: CardInput) => card(input).headline;
const slot = (input: CardInput) => headline(input)?.fields.slot;
/** Sells for its whole listed value: no gap. */
const fair = (n: number, usd = '1'): Held => ({ n, usd, quote: BigInt(parseDecimal(usd).times(10_000_000n).toFixed(0)) });

describe('which sentence', () => {
  it('S1: the largest gap, with the pool and the quote, rounded down', () => {
    const got = headline(wallet([{ n: 1, symbol: 'BIG', usd: '1240.009', quote: 3_199_999n }, { n: 2, usd: '9', quote: 'no' }]));
    expect(got?.text).toBe("CoinGecko lists this wallet's BIG at $1,240.00. The pool behind that price holds $12.40 in SOL and stablecoins. Jupiter quotes $0.31 right now.");
    expect(got?.fields).toMatchObject({ slot: 'S1', symbol: 'BIG' });
  });

  it('S1 without pool figures drops that sentence whole; with no quote it says so', () => {
    expect(headline(wallet([{ n: 1, symbol: 'A', usd: '5', quote: 'no', pool: null }]))?.text).toBe("CoinGecko lists this wallet's A at $5.00. Jupiter has no quote for it right now.");
  });

  it('the same wallet gives the same card, in any order; ties go to the larger listed value, then the lower address', () => {
    // Equal gaps of $4: the one listed higher wins.
    const byListed: Held[] = [{ n: 1, symbol: 'LOW', usd: '4', quote: 'no' }, { n: 2, symbol: 'HIGH', usd: '6', quote: 20_000_000n }];
    expect(headline(wallet(byListed))?.fields).toMatchObject({ symbol: 'HIGH' });
    expect(card(wallet([...byListed].reverse()))).toEqual(card(wallet(byListed)));
    // Equal in both: the lower address in byte order.
    const twins: Held[] = [{ n: 3, symbol: 'THREE', usd: '4', quote: 10_000_000n }, { n: 4, symbol: 'FOUR', usd: '4', quote: 10_000_000n }];
    const lower = addressFrom(103) < addressFrom(104) ? 'THREE' : 'FOUR';
    expect([headline(wallet(twins))?.fields, headline(wallet([...twins].reverse()))?.fields]).toEqual([expect.objectContaining({ symbol: lower }), expect.objectContaining({ symbol: lower })]);
  });

  it('a wallet with no gap gives S4', () => {
    expect(headline(wallet([fair(1, '3'), fair(2, '7')]))?.text).toBe("CoinGecko lists this wallet's tokens at $10.00. Right now, Jupiter quotes $10.00 for them.");
  });

  it('the biggest story wins: S2\u2019s total, S5\u2019s total or S1\u2019s gap; one refused holding is S1\u2019s', () => {
    const no = (n: number, usd: string): Held => ({ n, symbol: `E${n}`, usd, quote: 'no' });
    const part = (n: number, usd: string): Held => ({ n, symbol: `P${n}`, usd, quote: 'part' });
    const sells: Held = { n: 9, symbol: 'GAP', usd: '30', quote: 100_000_000n }; // quoted $10: a gap of $20
    expect(headline(wallet([no(1, '15'), no(2, '6'), sells]))?.text).toBe("CoinGecko lists 2 of this wallet's tokens at $21.00. Right now, Jupiter has no quote for any of them.");
    expect(slot(wallet([no(1, '13'), no(2, '6'), sells]))).toBe('S1');
    expect(headline(wallet([part(3, '21'), sells]))?.text).toBe("CoinGecko lists this wallet's P3 at $21.00. Right now, Jupiter has no quote to sell it in one go.");
    expect(headline(wallet([part(3, '11'), part(4, '11'), sells]))?.text).toBe("CoinGecko lists 2 of this wallet's tokens at $22.00. Right now, Jupiter has no quote to sell any of them in one go.");
    expect(headline(wallet([no(1, '25'), sells]))?.fields).toMatchObject({ slot: 'S1', symbol: 'E1', saleUsd: null });
  });

  it('a $700,000 gap is not buried by two tokens listed at $0.10 that nobody will quote', () => {
    const held: Held[] = [{ n: 1, symbol: 'BIG', usd: '1000000', quote: 3_000_000_000_000n }, { n: 2, usd: '0.10', quote: 'no' }, { n: 3, usd: '0.10', quote: 'no' }];
    expect(headline(wallet(held))?.fields).toMatchObject({ slot: 'S1', symbol: 'BIG' });
  });

  it('a tie between slots goes S2, then S5, then S1, in any order of the holdings', () => {
    const two: Held[] = [{ n: 1, usd: '2', quote: 'no' }, { n: 2, usd: '2', quote: 'no' }];
    const whole: Held = { n: 3, usd: '4', quote: 'part' };
    const gap: Held = { n: 4, usd: '6', quote: 20_000_000n }; // quoted $2: a gap of $4
    expect([slot(wallet([...two, whole, gap])), slot(wallet([gap, whole, ...two])), slot(wallet([whole, gap]))]).toEqual(['S2', 'S2', 'S5']);
    expect(slot(wallet([...two, gap]))).toBe('S2');
  });

  it('S5 competes with what is left after the quoted part', () => {
    const sells: Held = { n: 9, symbol: 'GAP', usd: '30', quote: 100_000_000n }; // a gap of $20
    const part = (partLamports: bigint): Held => ({ n: 3, usd: '50', quote: 'part', partLamports });
    expect(slot(wallet([part(290_000_000n), sells]))).toBe('S5'); // $29 of it quoted: $21 left
    expect(slot(wallet([part(310_000_000n), sells]))).toBe('S1'); // $31 quoted: $19 left
  });

  it('a headline needs a gap of at least $1 and a tenth of what it concerns; else S4', () => {
    const sells = (usd: string, lamports: bigint): Held => ({ n: 1, usd, quote: lamports });
    expect(slot(wallet([sells('5', 40_000_000n)]))).toBe('S1'); // $1 of $5
    expect(slot(wallet([sells('5', 40_100_000n)]))).toBe('S4'); // $0.99
    expect(slot(wallet([sells('100', 900_000_000n)]))).toBe('S1'); // exactly a tenth
    expect(slot(wallet([sells('100', 901_000_000n)]))).toBe('S4');
    expect(slot(wallet([{ n: 1, usd: '0.50', quote: 'no' }, { n: 2, usd: '0.49', quote: 'no' }, fair(3)]))).toBe('S4');
    expect(slot(wallet([{ n: 1, usd: '100', quote: 'part', partLamports: 950_000_000n }, fair(2)]))).toBe('S4');
    // A big gap under a tenth does not hide a smaller one that is a story.
    expect(headline(wallet([sells('1000', 9_100_000_000n), { n: 2, symbol: 'SMALL', usd: '20', quote: 10_000_000n }]))?.fields).toMatchObject({ slot: 'S1', symbol: 'SMALL' });
  });

  it('a transfer-fee token: S1 prints Jupiter\u2019s quote, "Could sell" what would arrive; a gap that is all fee is no headline', () => {
    // Listed $100; Jupiter quotes $60 and the token's own 10% fee leaves $54 to arrive.
    const fee = card(wallet([{ n: 1, symbol: 'FEE', usd: '100', quote: 540_000_000n, quotedOut: 600_000_000n }]));
    expect(fee.headline?.text).toContain('Jupiter quotes $60.00 right now.');
    expect(fee.figures).toContain('Could sell $54.00');
    // Quoted at what is listed, half of it kept by the fee: the sentence would show no gap.
    expect(slot(wallet([{ n: 1, usd: '100', quote: 500_000_000n, quotedOut: 1_000_000_000n }]))).toBe('S4');
  });

  it('the figures under the headline never contradict it', () => {
    const one = fc.record({ cents: fc.integer({ min: 6, max: 100_000 }), answer: fc.constantFrom('sells', 'no', 'part'), share: fc.integer({ min: 0, max: 100 }) });
    fc.assert(
      fc.property(fc.array(one, { minLength: 1, maxLength: 5 }), (list) => {
        // At a SOL price of $100, one cent is 100,000 lamports.
        const held = list.map((h, n): Held => ({ n, usd: (h.cents / 100).toFixed(2), quote: h.answer === 'sells' ? BigInt(Math.floor((h.cents * h.share) / 100)) * 100_000n : (h.answer as 'no' | 'part') }));
        const got = card(wallet(held));
        const figure = (label: string) => parseDecimal(got.figures.find((f) => f.startsWith(label))!.slice(label.length + 1).replace(/[$,]/g, ''));
        const [listed, couldSell, cannot] = [figure('CoinGecko lists'), figure('Could sell'), figure("Can't be sold")];
        const fields = got.headline!.fields;
        if (fields.slot === 'S2') expect(cannot.gte(fields.totalUsd)).toBe(true);
        if (fields.slot === 'S4') expect(couldSell.gte(fields.saleUsd)).toBe(true);
        // What sells only in parts is in neither figure.
        if (fields.slot === 'S5') expect(couldSell.plus(cannot).plus(fields.listedUsd).lte(listed)).toBe(true);
        if (fields.slot === 'S1') {
          expect(held.find((h) => mintOf(h) === fields.mint)!.quote).not.toBe('part');
          expect(fields.saleUsd ? couldSell.gte(fields.saleUsd) : cannot.gte(fields.listedUsd)).toBe(true);
        }
      }),
      { numRuns: 80, seed: 52 },
    );
  });

  it('never a holding Jupiter was not asked about, and never an old price as "lists"', () => {
    // Frozen, or an empty pool: no headline about it, and no neutral total that would take it in.
    expect(shareCard(wallet([{ n: 1, usd: '500', quote: 'no', frozen: true }, fair(2)]))).toEqual({ kind: 'none', reason: 'nothing-to-say' });
    const emptyPool = wallet([{ n: 1, usd: '500', quote: 'no' }, fair(2)]);
    (emptyPool.quotes as Map<string, QuoteResult>).set(mintOf({ n: 1 }), { kind: 'skipped', reason: 'zero-reserve' });
    expect(shareCard(emptyPool)).toEqual({ kind: 'none', reason: 'nothing-to-say' });
    expect(slot(wallet([{ n: 1, usd: '0.01', quote: 'pending' }, fair(2)]))).toBe('S4');
    const old = card(wallet([{ n: 1, usd: '500', quote: 'no', old: true }, fair(2, '2')]));
    expect([old.headline?.text, old.figures[0]]).toEqual(["CoinGecko lists this wallet's tokens at $2.00. Right now, Jupiter quotes $2.00 for them.", 'CoinGecko lists $2.00']);
  });

  it('waits for every quote; with a failed one there is no neutral sentence', () => {
    expect(shareCard(wallet([fair(1), { n: 2, usd: '5', quote: 'pending' }]))).toEqual({ kind: 'none', reason: 'still-quoting' });
    expect(shareCard(wallet([fair(1), { n: 2, usd: '5', quote: 'error' }]))).toEqual({ kind: 'none', reason: 'nothing-to-say' });
    expect(slot(wallet([{ n: 1, usd: '9', quote: 'no' }, { n: 2, usd: '5', quote: 'error' }]))).toBe('S1');
  });
});

const closing = (accounts: number, lamports: bigint) => ({ closed: Array.from({ length: accounts }, (_, i) => ({ account: addressFrom(i), lamports })) }) as unknown as ReceiptTransaction;
const receipt = (transactions: ReceiptTransaction[], owner = OWNER): Receipt => {
  const closed = transactions.flatMap((t) => t.closed);
  return { owner, transactions, closedAccounts: closed.length, grossReturnedLamports: closed.reduce((n, c) => n + c.lamports, 0n) } as unknown as Receipt;
};
const sale = { closed: [], sold: [{}] } as unknown as ReceiptTransaction;

describe('S3, the reclaimed line', () => {
  it('is added when this session closed accounts, counting only the transactions that did', () => {
    const got = card(wallet([fair(1)], { receipt: receipt([closing(17, 2_039_280n), sale, closing(2, 2_039_280n)]) }));
    expect(got.reclaimed?.text).toBe('Closed 19 accounts in 2 transactions and got 0.0387 SOL in deposits back, before fees.');
    expect([got.headline?.fields.slot, got.figures.some((f) => f.startsWith('Could reclaim'))]).toEqual(['S4', false]);
  });

  it('uses the singular for one, and is never there for a sale alone or another wallet’s receipt', () => {
    expect(card(wallet([fair(1)], { receipt: receipt([closing(1, 2_039_280n)]) })).reclaimed?.text).toBe('Closed 1 account in 1 transaction and got 0.0020 SOL in deposits back, before fees.');
    expect(card(wallet([fair(1)], { receipt: receipt([sale]) })).reclaimed).toBeNull();
    expect(card(wallet([fair(1)], { receipt: receipt([closing(3, 1n)], addressFrom(1)) })).reclaimed).toBeNull();
  });
});

describe('fails closed', () => {
  it('with any sentence missing or blank there is no card at all', () => {
    for (const key of Object.keys(SHARE_CARD_WORDING) as (keyof typeof SHARE_CARD_WORDING)[]) {
      const missing: Wording = Object.fromEntries(Object.entries(SHARE_CARD_WORDING).filter(([k]) => k !== key));
      for (const wording of [missing, { ...SHARE_CARD_WORDING, [key]: '  ' }]) expect(shareCard(wallet([fair(1)], { wording })), key).toEqual({ kind: 'none', reason: 'wording-missing' });
    }
  });

  it('a sentence with a field nothing fills is not printed with its braces', () => {
    expect(shareCard(wallet([fair(1)], { wording: { ...SHARE_CARD_WORDING, s4: 'Lists {listed}, pays {nothing}.' } }))).toEqual({ kind: 'none', reason: 'wording-missing' });
  });

});

describe('symbols (decision E)', () => {
  const symbolOf = (symbol: string, over: Partial<Held> = {}, others: Held[] = []) => {
    const fields = headline(wallet([{ n: 1, symbol, usd: '50', quote: 'no', ...over }, ...others]))?.fields;
    return fields?.slot === 'S1' ? fields.symbol : undefined;
  };
  const short = shortAddress(mintOf({ n: 1 }));

  it('prints CoinGecko’s plain short symbol', () => {
    expect([symbolOf('WIF'), symbolOf('$WIF'), symbolOf('abc1234567')]).toEqual(['WIF', '$WIF', 'abc1234567']);
    expect(short).toMatch(/^.{4}….{4}$/);
  });

  it.each([
    ['a web address', 'claim-at-xyz.com'],
    ['an emoji', '🚀'],
    ['a Cyrillic look-alike', 'USDС'],
    ['eleven characters', 'ABCDEFGHIJK'],
    ['"SOL" on a token that is not SOL', 'SOL'],
    ['"sol" in any case', 'sol'],
    ['nothing', ''],
  ])('shortens the mint for %s', (_, symbol) => {
    expect(symbolOf(symbol)).toBe(short);
  });

  it('shortens the mint for a symbol another token of the wallet also has, and lets real SOL be SOL', () => {
    expect(symbolOf('USDC', {}, [fair(2), { n: 3, symbol: 'usdc', usd: '1', quote: 10_000_000n }])).toBe(short);
    expect(symbolOf('SOL', { mint: SOL_MINT })).toBe('SOL');
  });

  it('shortens the mint for every banned word, also after a dollar sign; the guard’s card words are all among them', () => {
    for (const word of [...CARD_WORDS, 'spam', 'official']) {
      for (const symbol of [word, word.toUpperCase(), `$${word.toUpperCase()}`].filter((s) => s.length <= 10)) expect(symbolOf(symbol), symbol).toBe(short);
    }
    expect(CARD_WORDS.filter((w) => !CARD_BANNED_WORDS.includes(w))).toEqual([]);
  });
});

describe('voice, address and the lines every card carries', () => {
  const held = [{ n: 1, symbol: 'A', usd: '5', quote: 'no' as const }];

  it('says "my" only when the connected wallet is the one shown, and offers the address only then', () => {
    const mine = card(wallet(held, { connected: OWNER, showAddress: true }));
    expect([mine.voice, mine.headline?.text.startsWith('CoinGecko lists my A at'), mine.addressOffered, mine.address]).toEqual(['mine', true, true, shortAddress(OWNER)]);
    for (const connected of [addressFrom(901), null]) {
      const other = card(wallet(held, { connected, showAddress: true }));
      expect([other.voice, other.headline?.text.startsWith("CoinGecko lists this wallet's A at"), other.addressOffered, other.address]).toEqual(['this-wallet', true, false, null]);
      expect(other.lines.join(' ')).not.toContain(shortAddress(OWNER));
    }
    expect(card(wallet(held, { connected: OWNER })).address).toBeNull();
  });

  it('carries the tagline, both attributions, the address of the app and the day of the quotes', () => {
    const got = card(wallet(held));
    expect(got.coingecko).toEqual(ATTRIBUTION.coingecko);
    expect(got.lines.slice(-5)).toEqual(['2026-12-08', 'Net worth, less the worthless.', 'Powered by Coingecko API', 'Quotes: Powered by Jupiter', 'https://networthless.vercel.app']);
    expect(got.jupiter).toContain(ATTRIBUTION.jupiter.text);
  });
});

describe('figures are never above the truth', () => {
  const dollars = (text: string) => parseDecimal(text.replace(/[$,]/g, ''));
  it('over random values and quotes', () => {
    fc.assert(
      // Listed at $2 or more and sold for $1 at most, so there is always a gap and an S1 sentence.
      fc.property(fc.integer({ min: 2_000, max: 2_000_000_000 }), fc.integer({ min: 1, max: 999 }), fc.bigInt({ min: 0n, max: 10_000_000n }), (units, pool, lamports) => {
        const value = parseDecimal(units.toString()).div(parseDecimal('1000'));
        const got = card(wallet([{ n: 1, usd: value.toFixed(), quote: lamports, pool: `${pool}.999` }]));
        const [, listed, reserve, quoted] = /at (\$[\d.,]+)\..*holds (\$[\d.,]+) .*quotes (\$[\d.,]+) /.exec(got.headline!.text)!;
        expect(dollars(listed!).lte(value)).toBe(true);
        expect(dollars(reserve!).lte(parseDecimal(`${pool}.999`))).toBe(true);
        expect(dollars(quoted!).lte(parseDecimal(lamports.toString()).times(parseDecimal(SOL_USD)).div(parseDecimal('1000000000')))).toBe(true);
        for (const line of got.figures.filter((f) => f.startsWith('CoinGecko lists') || f.startsWith("Can't be sold"))) expect(dollars(line.split(' ').at(-1)!).lte(value)).toBe(true);
      }),
      { numRuns: 60, seed: 53 },
    );
    const closed = card(wallet([fair(1)], { receipt: receipt([closing(1, 123_456_789n)]) }));
    expect(closed.reclaimed?.text).toContain('0.1234 SOL');
  });

  it('SOL always has four places, rounded down, in the reclaimed line and in "Could reclaim"', () => {
    const got = (lamports: bigint) => card(wallet([fair(1)], { receipt: receipt([closing(1, lamports)]) })).reclaimed!.text.match(/got (\S+) SOL/)![1];
    expect([2_039_280n, 11_999_999n, 500_000_000n, 1_234_567_890_123n].map(got)).toEqual(['0.0020', '0.0119', '0.5000', '1,234.5678']);
    // The one account of this wallet holds 2,039,280 lamports; it is empty, so it can be closed.
    const input = wallet([fair(1)]);
    const empty = { ...input.reading!.accounts[0]!, address: addressFrom(777), mint: addressFrom(778) as Mint, amount: 0n, condition: { kind: 'closable-empty' } } as TokenAccount;
    expect(card({ ...input, reading: { ...input.reading!, accounts: [...input.reading!.accounts, empty] } }).figures).toContain('Could reclaim 0.0020 SOL');
  });
});

describe('the recorded wallet 4mAeCB', () => {
  const recorded = async () => {
    const { at, wallets } = await pricedWallets();
    const { quotes, solUsd } = finishedQuotes(wallets.many, 'many', at);
    const input: CardInput = {
      ...{ reading: wallets.many.reading, readings: new Map(wallets.many.valued.map((h) => [h.mint, h.reading])), quotes, solUsd, coingeckoUnavailable: false, nowMs: at },
      ...{ owner: WALLETS.many, connected: null, receipt: null, showAddress: false, solPriceSource: 'coingecko' },
    };
    return { at, quotes, input };
  };
  const EPCT = 'CvB1ztJvpYQPvdPBePtRzjL4aQidjydtUz61NWgcgQtP';

  it('EPCT, quoted in part, is never told as "no quote for it"', async () => {
    const { quotes, input } = await recorded();
    expect(quotes.get(EPCT)).toMatchObject({ kind: 'noQuote', scope: 'atFullSize', part: { amount: 28_950_750_591n, sellable: 222_488_216n } });
    const alone = { ...input, reading: { ...input.reading!, accounts: input.reading!.accounts.filter((a) => a.mint === EPCT) } };
    for (const one of [input, alone]) expect(headline(one)?.text).toBe("CoinGecko lists this wallet's EPCT at $69.75. Right now, Jupiter has no quote to sell it in one go.");
    // Neither of the figures counts it: "Could sell" is the same without it, and it is not among what can't be sold.
    const without = { ...input, reading: { ...input.reading!, accounts: input.reading!.accounts.filter((a) => a.mint !== EPCT) } };
    const couldSell = (one: CardInput) => card(one).figures.find((f) => f.startsWith('Could sell'));
    expect(couldSell(input)).toBe(couldSell(without));
    expect(card(input).figures).toContain("Can't be sold $0.00");
  });

  it('with D10\u2019s refusals laid over (a stitched test input), three refused tokens are the story', async () => {
    const { at, quotes, input } = await recorded();
    const d10 = (loadFixture('jupiter', 'd10-holdings').response.body as { holdings: { mint: string; quote: string }[] }).holdings;
    for (const r of d10.filter((h) => h.quote === 'no-quote')) quotes.set(r.mint, { kind: 'noQuote', scope: 'atAnySize', part: null, quotedAt: at as never });
    const got = card(input);
    expect(got.headline?.text).toBe("CoinGecko lists 3 of this wallet's tokens at $130.03. Right now, Jupiter has no quote for any of them.");
    expect(got.figures).toContain("Can't be sold $130.03");
  });
});

describe('fallback mode (SPEC 11)', () => {
  const down = { coingeckoUnavailable: true };
  const held = [{ n: 1, symbol: 'A', usd: '5', quote: 'no' as const }, fair(2, '3')];
  const reading = receipt([closing(2, 2_039_280n)]);

  it('drops every CoinGecko line and the CoinGecko attribution; what the chain and Jupiter say stays', () => {
    const got = card(wallet(held, { ...down, receipt: reading }));
    expect([got.headline, got.coingecko, got.figures]).toEqual([null, null, []]);
    expect(got.lines.join(' ')).not.toMatch(/coingecko/i);
    expect(got.reclaimed?.fields.slot).toBe('S3');
    expect(card(wallet(held, { ...down, receipt: reading, solPriceSource: 'jupiter' })).figures).toEqual(['Could sell $3.00']);
  });

  it('with nothing closed there is no slot left, and no card', () => {
    expect(shareCard(wallet(held, down))).toEqual({ kind: 'none', reason: 'nothing-to-say' });
  });
});
