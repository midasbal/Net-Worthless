// The share card's wording (R5.2). `SHARE_CARD_WORDING` is the BUILDER'S, verbatim: change it only on the builder's word.
// {braces} are the typed fields. "my" is replaced by "this wallet's" when the viewed wallet is not the connected one; nothing else
// changes. A missing sentence means no card at all. check:copy reads this file with the card's own word list.

export const SHARE_CARD_WORDING = {
  s1Listed: 'CoinGecko lists my {symbol} at {listed}.',
  s1Pool: 'The pool behind that price holds {reserve} in SOL and stablecoins.',
  s1Sale: 'Jupiter quotes {sale} right now.',
  s1NoQuote: 'Jupiter has no quote for it right now.',
  s2: 'CoinGecko lists {count} of my tokens at {total}. Right now, Jupiter has no quote for any of them.',
  s3: 'Closed {accounts} accounts in {tx} transactions and got {sol} SOL in deposits back, before fees.',
  s4: 'CoinGecko lists my tokens at {listed}. Right now, Jupiter quotes {sale} for them.',
  s5Many: 'CoinGecko lists {count} of my tokens at {listed}. Right now, Jupiter has no quote to sell any of them in one go.',
  s5One: 'CoinGecko lists my {symbol} at {listed}. Right now, Jupiter has no quote to sell it in one go.',
  jupiterLine: 'Quotes: Powered by Jupiter',
} as const;

/** SPEC 4.7's own words for the card's numbers; not part of the builder's wording. */
export const SHARE_CARD_LABELS = {
  listed: 'CoinGecko lists {usd}',
  couldSell: 'Could sell {usd}',
  cannotSell: "Can't be sold {usd}",
  couldReclaim: 'Could reclaim {sol} SOL',
} as const;
