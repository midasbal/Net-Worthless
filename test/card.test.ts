// The share card on screen (client/card, ui/check/share/draw): what is drawn is what `shareCard` says, for each recorded wallet;
// the wallet's address only when chosen; nothing made of figures that are not whole.
import { beforeAll, describe, expect, it } from 'vitest';

import { cardFor, type CardState } from '@client/card';
import { createWalletView, type ViewInputs } from '@client/wallet-view';
import { shortAddress } from '@core/address';
import type { QuoteResult } from '@core/domain';
import { shareCard } from '@core/share-card';

import { drawCard, splitFigure, type Surface } from '../src/ui/check/share/draw';
import { finishedQuotes, pricedWallets } from './support/recorded-wallets';
import { WALLETS, type WalletId } from './support/reader';
import { recordedOrder, viewWorld } from './support/view-world';

const IDS: readonly WalletId[] = ['tidy', 't22', 'many'];
const inputs = new Map<WalletId, ViewInputs>();
const holed = new Map<WalletId, ViewInputs>();

beforeAll(async () => {
  const priced = await pricedWallets();
  for (const id of IDS) {
    const recorded = finishedQuotes(priced.wallets[id], id, priced.at).quotes;
    // The recording did not reach every holding; here those are refusals, so that the figures are whole.
    const whole = new Map([...recorded].map(([mint, q]): [string, QuoteResult] => [mint, q.kind === 'error' ? { kind: 'noQuote', scope: 'atAnySize', part: null, quotedAt: priced.at as never } : q]));
    // This app plans a few holdings the recorded run did not: a refusal when the figures are to be whole, an error when not.
    const refusing: typeof answers = async (request) => (['ok', 'noQuote'].includes(whole.get(request.inputMint)?.kind ?? '') ? answers(request) : { kind: 'noQuote', tooMuch: false, partial: null });
    const answers = recordedOrder(whole);
    for (const [store, order] of [[inputs, refusing], [holed, recordedOrder(recorded)]] as const) {
      const view = createWalletView({ fetch: viewWorld(id).fetch, clock: { now: () => priced.at }, sleep: async () => {}, random: () => 0.5, order });
      await view.open(WALLETS[id]);
      store.set(id, view.inputs()!);
    }
  }
});

/** A canvas that writes down what it is asked to write. */
function paper() {
  const written: string[] = [];
  const surface: Surface = {
    fillText: (text: string) => void written.push(text),
    measureText: (text: string) => ({ width: text.length * 11 }) as TextMetrics,
    fillRect: () => {},
    beginPath: () => {},
    arc: () => {},
    fill: () => {},
    font: '',
    fillStyle: '',
    textBaseline: 'alphabetic',
    textAlign: 'left',
  };
  return { surface, written };
}

const drawn = (state: CardState) => {
  if (state.kind !== 'card') throw new Error(`no card: ${state.why}`);
  const { surface, written } = paper();
  const colour = { bg: '#000', surface: '#111', line: '#222', text: '#fff', text2: '#bbb', text3: '#888', accent: '#0c9' };
  drawCard(surface, state, colour, { sans: 'sans', mono: 'mono' });
  return { written, all: written.join(' ') };
};

const nobody = { connected: null, receipt: null, showAddress: false };

describe.each(IDS)('the share card of the recorded wallet %s', (id) => {
  it('draws the sentence, every figure, the date, both attribution lines, the address of the app and when it was read', () => {
    const state = cardFor(inputs.get(id)!, nobody);
    const said = shareCard({ ...inputs.get(id)!, ...nobody });
    if (said.kind !== 'card' || state.kind !== 'card') throw new Error('no card');
    expect(state.card).toEqual(said);
    const { written, all } = drawn(state);
    expect(all).toContain(said.headline!.text);
    for (const figure of said.figures) {
      const [label, amount] = splitFigure(figure);
      expect(`${label} ${amount}`).toBe(figure);
      expect(written).toEqual(expect.arrayContaining([label, amount]));
    }
    for (const line of [said.date, said.coingecko!.text, said.jupiter, said.canonicalAddress.replace('https://', ''), said.tagline]) expect(all).toContain(line);
    expect(all).toMatch(/CoinGecko prices \d\d:\d\d:\d\d · Jupiter quotes \d\d:\d\d:\d\d/);
    expect(all).not.toContain(shortAddress(WALLETS[id]));
    expect(all).not.toContain(WALLETS[id]);
  });

  it('carries the wallet\u2019s address only when its owner chose it', () => {
    const mine = (showAddress: boolean) => drawn(cardFor(inputs.get(id)!, { connected: WALLETS[id], receipt: null, showAddress })).all;
    expect(mine(false)).not.toContain(shortAddress(WALLETS[id]));
    expect(mine(true)).toContain(shortAddress(WALLETS[id]));
    expect(mine(true)).not.toContain(WALLETS[id]);
    // Somebody else's wallet: never, chosen or not.
    expect(drawn(cardFor(inputs.get(id)!, { connected: null, receipt: null, showAddress: true })).all).not.toContain(shortAddress(WALLETS[id]));
    // The voice follows the connection.
    expect(mine(false)).toMatch(/\bmy\b/);
    expect(drawn(cardFor(inputs.get(id)!, nobody)).all).not.toMatch(/\bmy\b/);
  });
});

describe('when there is no card', () => {
  it('refuses figures that are not whole, quotes still out, and a wallet not yet read', () => {
    expect(cardFor(holed.get('many')!, nobody)).toEqual({ kind: 'none', why: 'incomplete' });
    const one = inputs.get('tidy')!;
    const [mint] = [...one.quotes].find(([, q]) => q.kind === 'ok')!;
    expect(cardFor({ ...one, quotes: new Map(one.quotes).set(mint, { kind: 'pending' }) }, nobody)).toEqual({ kind: 'none', why: 'still-quoting' });
    expect(cardFor(null, nobody)).toEqual({ kind: 'none', why: 'not-read' });
    expect(cardFor({ ...one, coingeckoUnavailable: true, readings: new Map() }, nobody)).toEqual({ kind: 'none', why: 'coingecko-paused' });
  });
});
