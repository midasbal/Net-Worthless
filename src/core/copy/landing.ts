// The landing page's wording (R: the builder's landing task). Every claim here is held to the code or to a record; where Claude
// Chat's proposal claimed more than the code does, the wording is narrower (planning/LANDING.md). Straight apostrophes, as in all
// product copy. Figures are not here: they are in src/ui/landing/figures.ts, computed again by test/landing.test.ts.

export const HERO_TEXT = {
  pill: 'Live on Solana mainnet',
  headline: ['Net worth, less the ', 'worthless.'],
  body: [
    { text: 'See what your Solana wallet would ', key: false },
    { text: 'really sell for', key: true },
    { text: ', take back the ', key: false },
    { text: 'SOL locked', key: true },
    { text: ' in empty accounts, and clear the ', key: false },
    { text: 'junk', key: true },
    { text: ' safely.', key: false },
  ],
  how: 'How it works',
  safety: 'Read-only until you act. Never asks for your seed phrase.',
  figure: {
    label: 'One holding in a real public wallet',
    name: 'A token named Orca',
    old: "CoinGecko's onchain price for it, from a trade 49 days earlier",
    real: 'of USDC in the pool behind that price',
    other: 'CoinGecko lists a different token as Orca.',
    spoken: (old: string, real: string) => `CoinGecko's onchain price puts this holding at ${old}. The pool behind that price holds ${real} of USDC.`,
  },
  footnote: "Balance read 6 Dec 2026; CoinGecko's onchain price and pool figure 7 Dec 2026; CoinGecko's coin list 10 Dec 2026.",
} as const;

export const STATEMENT_TEXT = {
  heading: 'See what is behind the gap.',
  body: "CoinGecko prices a holding; Jupiter quotes what it would sell for. Where the two are 3% or more apart, CoinGecko's own data sits beside the gap: the pool behind the price, the last trade, the day's volume.",
  hint: 'Open a row to see its evidence.',
  card: 'One public wallet',
  held: (all: number) => `${all} token holdings`,
  shown: (shown: number, all: number) => `${shown} of ${all} holdings shown`,
  columns: { name: 'Holding', listed: 'CoinGecko', real: 'Jupiter would pay' },
  notes: { oldPrice: 'old price', inPool: 'in its pool; no quote recorded', part: 'for 43% of it', fee: 'approximate: transfer fee' },
  plain: 'Within 3% of the listed value: the app adds no evidence line to such a row.',
  footnote: "Balances read 6 Dec 2026; CoinGecko prices and pool figures and Jupiter quotes 7 Dec 2026; CoinGecko's coin list 10 Dec 2026. Quotes are in SOL, shown in dollars at the SOL price recorded with them.",
} as const;

export const PROOF_TEXT = {
  heading: 'Run on mainnet. Check it yourself.',
  body: "Three transactions from the project's own test wallet. Each card opens its record on Solana's explorer.",
  centre: "added to the test wallet's SOL balance, from before the first transaction to after the third, network fees paid",
  close: { title: (accounts: number) => `${accounts} empty accounts closed`, detail: (sol: string) => `${sol} SOL came back to the wallet` },
  burn: { title: (amount: string) => `${amount} tokens burned`, detail: 'after the last four characters of the mint were typed' },
  sale: { title: (amount: string) => `${amount} BONK sold`, detail: (arrived: string, minimum: string) => `${arrived} SOL arrived, above its minimum of ${minimum}` },
  open: 'See the transaction',
  footnote: "Transactions of 10 Dec 2026, read from the chain on 14 Dec 2026, run through the app's own checks by a test script. The typed confirmation is from the project's run notes: the chain does not record it.",
  pause: 'Pause motion',
  play: 'Play motion',
} as const;

export const HOW_TEXT = {
  heading: 'How it works',
  steps: [
    { title: 'Look', text: 'Paste an address or connect a wallet. Reading needs no signature.' },
    { title: 'Compare', text: 'See what CoinGecko lists beside what Jupiter would pay, with the evidence wherever the two are 3% or more apart.' },
    { title: 'Clean up', text: 'Take back the deposit in empty accounts, burn what has no market after two checks and your confirmation, or sell one token at a time.' },
    { title: 'Keep the record', text: 'Each transaction is checked before you sign, then followed until it confirms or expires, and ends in a receipt.' },
  ],
} as const;

export const COINGECKO_TEXT = {
  heading: 'What CoinGecko tells us',
  body: 'The app reads these through the CoinGecko API. Each answers one question.',
  rows: [
    { path: '/onchain/networks/solana/tokens/multi', data: "A token's price and the time of its last trade", says: 'What a holding is listed at, and whether that price is old.' },
    { path: 'include=top_pools&include_composition=true', data: "The money on the other side of its pools, and the day's volume", says: 'How much SOL, USDC or USDT stands behind the price.' },
    { path: '/tokens/{mint}/pools, /pools/{pool}/ohlcv/day', data: 'Its pools and their daily history', says: 'Whether a day of $10 or more has traded in the last 90, before a burn is offered.' },
    { path: '/tokens/{mint}/info', data: 'Holders, authorities and GT score', says: 'Risk facts beside a token. Never a reason to burn it.' },
    { path: '/coins/list?include_platform=true', data: 'Coins and their Solana contract addresses', says: 'Whether a different token is listed under the same name.' },
    { path: '/simple/price', data: 'Reference prices of SOL, USDC and USDT', says: 'What the SOL you get back is worth in dollars.' },
    { path: 'coingecko.com, geckoterminal.com', data: 'The pages of a coin and a pool', says: 'A link beside the evidence, so you can check a figure at its source.' },
  ],
  independent: 'Net Worthless is an independent project: CoinGecko neither backs nor endorses it.',
} as const;

export const SAFETY_TEXT = {
  heading: 'What protects the wallet',
  cards: [
    { title: 'Read-only until you act', text: 'Looking takes an address, nothing else. Your wallet is asked for a signature only when you choose an action.' },
    { title: 'Checked before you sign', text: 'Each transaction is simulated and held to a fixed list of allowed instructions. Anything outside what you reviewed is refused.' },
    { title: 'Sales are checked twice', text: 'Your browser checks a sale again on its own, reading the chain through a second node. If that check fails twice, there is no sale.' },
    { title: 'Two signals before a burn', text: 'Jupiter must find no route at any size, and CoinGecko must show no market. Then you confirm, typing the symbol or the end of the address when it is worth $1 or more, or its value is unknown.' },
    { title: 'Never your seed phrase', text: 'Your wallet does the signing. The app never asks for a seed phrase and never sees a key.' },
    { title: 'Nothing kept about you', text: 'No account and no database. The server writes no wallet address to its logs.' },
  ],
} as const;

export const BUILT_TEXT = {
  names: ['Solana', 'CoinGecko', 'Jupiter', 'Helius', 'PublicNode', 'Vercel'],
  line: 'Built on these services. None of them backs or endorses this project.',
  pause: 'Pause motion',
  play: 'Play motion',
} as const;

export const ENTER_TEXT = {
  heading: 'What would your wallet really sell for?',
  footnote: "The hanging figures are CoinGecko's values of holdings in the same public wallet: balances read 6 Dec, prices 7 Dec 2026.",
} as const;
