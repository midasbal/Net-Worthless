// Copy of the app itself (SPEC 1, 4.1, 8.4) and of its totals (SPEC 4.2). check:copy reads this folder.

export const TAGLINE = 'Net worth, less the worthless.';
export const SUBTITLE = 'See what your Solana wallet can really sell today, then take your rent back.';

/** Beside the canonical address in the footer and "How this works" (SPEC 4.1, TM GAP-7). */
export const NEVER_ASKS = 'This app never asks for a seed phrase or a private key.';

export const EXAMPLE_LABEL = {
  demo: "Example: the project's test wallet",
  airdropHeavy: 'Example: airdrop-heavy wallet',
  spamHeavy: 'Example: spam-heavy wallet',
} as const;

// SPEC 8.4. `{X}` is the rent to be returned, filled through core/money.
export const BURN_CONFIRMATION_TEMPLATE =
  "Burning permanently destroys these tokens. No market was found for them on CoinGecko or Jupiter, but that does not prove they are worthless: some tokens are receipts for something else (deposits, claims, memberships). If you aren't sure, keep them. Closing the account returns about {X} SOL.";

/** One sentence for the totals when Jupiter's quotes imply a SOL price that differs from CoinGecko's (R-N1): the reason, and what "approximate" means. */
export const SOL_PRICE_DIFFERS = (percent: string) => `Jupiter's SOL price differs from CoinGecko's by ${percent}%, so dollar figures from sales could be off by about that much.`;

/** Why a total reads "-". */
export const NO_TOTAL = {
  rpc: 'The wallet could not be read.',
  coingecko: 'CoinGecko is unavailable.',
  sol: 'The SOL price could not be read.',
  jupiter: 'Jupiter could not be reached.',
} as const;
