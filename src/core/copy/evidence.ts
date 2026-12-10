// PROVISIONAL COPY (SPEC 4.2, 8.1; planning/R26_DESIGN.md): every sentence an evidence line can say. check:copy reads this folder,
// so a forbidden word here fails the build. A template gets formatted numbers and fixed values, never text from a token. Each
// says one measurement and no cause.

const ago = (days: number): string => (days < 1 ? 'less than a day ago' : days === 1 ? '1 day ago' : `${days} days ago`);
const counted = (days: number | null): string => (days === null || days < 1 ? '' : ` (counted ${ago(days)})`);

export const EVIDENCE = {
  poolMoney: (usd: string, asset: string) => `The pool behind this price holds ${usd} of ${asset}`,
  poolPair: 'The pool behind this price pairs it with another token, not with SOL, USDC or USDT',
  volume24h: (usd: string) => `${usd} traded in 24 h`,
  lastTrade: (days: number) => `Last trade ${ago(days)}`,
  oldPrice: (usd: string, days: number | null) => (days === null ? `${usd} at an old price` : `${usd} at an old price, last trade ${ago(days)}`),
  notListed: 'Not listed on CoinGecko',
  unreadable: "CoinGecko's answer for this token could not be read",
  unchecked: 'CoinGecko was not reached for this token',
  listedCoin: (name: string) => `CoinGecko lists this token as ${name}`,
  // Names what CoinGecko lists; it does not say the two names are the same (they match once spaces and punctuation are set aside).
  otherListing: (name: string, symbol: string, shortAddress: string) => `CoinGecko lists a different token as ${name} (${symbol}), at ${shortAddress}`,
  referencePrice: "CoinGecko's reference price",
  noQuote: 'Jupiter: no quote',
  notAtOnce: 'Jupiter: not this much at once',
  notAtOncePart: (percent: string, usd: string | null) => `Jupiter: not this much at once; it quotes ${percent}% of it${usd === null ? '' : ` for about ${usd}`}`,
  jupiterValue: (usd: string) => `Jupiter values this amount at ${usd}`,
  priceImpact: (percent: string) => `Jupiter price impact ${percent}%`,
  transferFee: "Approximate: the token takes its own fee from a transfer",
  emptyPool: 'CoinGecko reports no reserve in any pool; Jupiter was not asked',
  notAskedUnlisted: 'Jupiter not asked yet',
  dust: 'Under $0.05: not quoted',
  waiting: 'Asking Jupiter',
  quoteError: 'Jupiter could not be asked',
  frozen: "Frozen by the token's issuer",
  paused: "Paused by the token's issuer",
  nonTransferable: 'This token cannot be transferred',
  // An approval the owner gave (an account's own delegate), apart from the issuer's permanent delegate below. A fact, with no word on why.
  accountDelegate: (shortAddress: string, amount: string) => `${shortAddress} is approved to move up to ${amount} of this token from this account. It stays until it is revoked or the account is closed.`,
  permanentDelegate: "The issuer can move or burn anyone's tokens of this mint at any time",
  top10: (percent: string, days: number | null) => `Top-10 holders own ${percent}%${counted(days)}`,
  holders: (count: string, days: number | null) => `${count} holders${counted(days)}`,
  gtScore: (score: string) => `GT score ${score} of 100`,
  noTokenInfo: 'CoinGecko has no token information for it',
  authority: {
    mint: 'Mint authority',
    freeze: 'Freeze authority',
    plain: (name: string, value: string) => `${name}: ${value}`,
    fromChain: (name: string, value: string) => `${name}: ${value} (from the chain; CoinGecko didn't report it)`,
    disagrees: (name: string, value: string, reported: string) => `${name}: ${value} (from the chain; CoinGecko says ${reported})`,
    fromCoinGecko: (name: string, value: string) => `${name}: ${value} (from CoinGecko)`,
    unknown: (name: string) => `${name}: unknown`,
  },
} as const;

/** The label over authority and holder facts (SPEC 8.1). */
export const RISK_LABEL = 'Risk facts';

/** The row of an unlisted collectible, and the name of its group. */
export const COLLECTIBLE_ROW = 'Collectible: not valued here (this app checks token markets, not NFT marketplaces) and never burned';
export const COLLECTIBLE_GROUP = 'Collectibles, not valued here';

/** On a Blocked row that is not a non-transferable one, which has its own sentence (`KEEP_TEXT.nonTransferable`). */
export const BLOCKED_NOTE = 'It cannot be sold or moved, and this app does not burn it.';

/** What a link on an evidence fact or a receipt line says: the plain name of where it goes (candidate 4). */
export const LINK_LABEL = {
  pool: 'Check this pool on GeckoTerminal',
  coin: 'Check this coin on CoinGecko',
  tx: 'View this transaction on Solana Explorer',
} as const;
