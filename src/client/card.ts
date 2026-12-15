// What the share card says for the wallet on screen, or why there is none. The words and figures are `shareCard`'s; this adds the
// one rule the screen has and the card must keep: nothing is made of figures that are not whole, and it says when each was read.
import { aggregate, ordinaryGap } from '@core/aggregate';
import { gt, ZERO } from '@core/money';
import type { Receipt } from '@core/receipt';
import { shareCard, type ShareCard } from '@core/share-card';

import type { ViewInputs } from './wallet-view';

export type CardRefusal = 'not-read' | 'still-quoting' | 'incomplete' | 'coingecko-paused' | 'no-sol-price' | 'nothing-to-say' | 'wording-missing';

export type CardState =
  | {
      readonly kind: 'card';
      readonly card: Extract<ShareCard, { kind: 'card' }>;
      /** CoinGecko lists more than would sell by more than an ordinary gap: the card strikes the listed figure, as the screen does. */
      readonly gapIsReal: boolean;
      /** When the figures were read, epoch ms. */
      readonly times: { readonly prices: number | null; readonly quotes: readonly [number, number] | null };
    }
  | { readonly kind: 'none'; readonly why: CardRefusal };

export interface CardChoices {
  /** The connected wallet's address; null when none is. */
  readonly connected: string | null;
  /** This session's receipt, for the sentence about what was closed. */
  readonly receipt: Receipt | null;
  readonly showAddress: boolean;
}

export function cardFor(inputs: ViewInputs | null, choices: CardChoices): CardState {
  const none = (why: CardRefusal): CardState => ({ kind: 'none', why });
  if (!inputs) return none('not-read');
  const valuation = aggregate(inputs);
  if (valuation.notCounted.pending.count > 0) return none('still-quoting');
  if (!inputs.coingeckoUnavailable && !(valuation.couldSell.complete && valuation.listed.complete)) return none('incomplete');
  const card = shareCard({ ...inputs, ...choices });
  if (card.kind === 'none') {
    if (inputs.coingeckoUnavailable) return none('coingecko-paused');
    return none(card.reason === 'not-read' ? 'not-read' : card.reason);
  }
  const listed = valuation.listed.usd;
  const gap = valuation.gap?.totalUsd;
  const gapIsReal = !!listed && !!gap && gt(gap, ZERO) && !ordinaryGap({ outcome: 'sells', gapUsd: gap, listedUsd: listed });
  return { kind: 'card', card, gapIsReal, times: { prices: inputs.pricedAt, quotes: valuation.couldSell.quotedBetween } };
}
