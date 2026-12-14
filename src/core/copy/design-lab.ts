// The wording of the temporary design preview (/design-lab, planning/DESIGN_OPTIONS.md): the hero concepts, the product slice under
// them and the switcher's labels. check:copy reads this folder. Removed with the page once the design is chosen.

export const LAB_TITLE = 'Design lab';

export const HERO = {
  pill: 'Live on Solana mainnet',
  /** The tagline in the lines a hero sets it in; the last one carries the accent and the hand-drawn line. */
  headline: ['Net worth,', 'less the', 'worthless.'],
  /** The body, split where the accent picks up key words. Joined, it is one sentence. */
  body: [
    { text: 'See what your Solana wallet would ' },
    { text: 'really sell for', key: true },
    { text: ', take back the ' },
    { text: 'SOL locked in empty accounts', key: true },
    { text: ', and clear the junk safely.' },
  ],
  primary: 'Check a wallet',
  secondary: 'How it works',
  safety: 'Read-only until you act. Never asks for your seed phrase.',
} as const;

/** Where each figure comes from and when: the recordings behind it, and no other date. */
export const FOOTNOTE = {
  quoted: 'Balances read 6 Dec 2026; prices and quotes 7 Dec 2026.',
  listing: "Balances read 6 Dec 2026; prices and quotes 7 Dec 2026; CoinGecko's coin list 10 Dec 2026.",
} as const;

export const STATEMENT = {
  title: 'Statement',
  subtitle: 'A real public wallet',
  columns: { token: 'Token', listed: 'CoinGecko lists', real: 'Jupiter quotes' },
} as const;

export const STRIKE = {
  above: "CoinGecko's price, from a trade 49 days old, puts one holding at",
  below: 'All the USDC in the pool that sets that price.',
  token: 'A token called Orca, in a real public wallet',
  chips: {
    trade: 'Last trade 49 days before 7 Dec',
    volume: '$0.00 traded in 24 h',
    other: 'CoinGecko lists a different token as Orca',
    pool: 'The pool on GeckoTerminal',
  },
} as const;

export const XRAY = {
  title: 'A real public wallet',
  listedHead: 'CoinGecko',
  realHead: 'Underneath',
  hintPointer: 'Point at a holding to see underneath.',
  hintTouch: 'Underneath, one holding at a time.',
} as const;

export const EVIDENCE_HERO = {
  kicker: 'Why the number is not the number',
  listedLabel: "CoinGecko's price puts it at",
  /** The evidence sentences are the app's own, as it writes them for this wallet's recorded data. */
  cases: [
    {
      key: 'orca',
      name: 'Orca',
      tab: 'Orca',
      lines: ['$21,216.17 at an old price, last trade 49 days ago', 'The pool behind this price holds $0.50 of USDC', '$0.00 traded in 24 h', 'CoinGecko lists a different token as Orca (ORCA), at orca…ktZE'],
      verdict: 'An old price is shown on its own, never added to your total.',
    },
    {
      key: 'epics',
      name: 'Epics Token',
      tab: 'Epics',
      lines: ['Jupiter: not this much at once; it quotes 43% of it for about $13.76', '$2.18 traded in 24 h', 'Last trade less than a day ago'],
      verdict: '$13.76, for 43% of the holding. The rest has no quote.',
    },
    {
      key: 'crema',
      name: 'Crema',
      tab: 'Crema',
      lines: ['The pool behind this price holds $0.21 of SOL', '$0.00 traded in 24 h', 'Last trade 6 days ago'],
      verdict: 'Jupiter quotes $0.12.',
    },
  ],
} as const;

export const PREVIEW = {
  nav: ['How it works', 'Docs'],
  cardTitle: 'Take back the SOL in empty accounts',
  cardBody: 'Each empty token account holds a deposit. Closing it returns the deposit to you. Nothing is sold or burned.',
  chip: 'CoinGecko pool: $2.18 traded in 24 h',
  holdingStatus: "Can't sell now",
  holdingAmount: '67,156 EPCT',
  evidence: ['Jupiter: not this much at once; it quotes 43% of it for about $13.76', '$2.18 traded in 24 h', 'Last trade less than a day ago'],
} as const;

/** What a row's note says, beside the recorded figures. */
export const ROW_NOTES = { thinOld: 'thin pool, old price', part: 'for 43% of it', fee: 'takes a transfer fee', oldPrice: 'old price, 49 days', inPool: 'in its pool' } as const;

export const PANEL = {
  heading: 'Design lab',
  intro: 'A temporary page for choosing the foundations. Nothing here reads a wallet.',
  open: 'Options',
  close: 'Close',
  hero: 'Hero',
  palette: 'Palette',
  type: 'Type',
  wordmark: 'Wordmark',
  motion: 'Motion',
  on: 'On',
  off: 'Off',
  replay: 'Replay',
  recommended: 'Recommended',
  chosen: 'Chosen',
  contrast: 'Text on background',
  passes: 'AA',
  fails: 'below AA',
  selection: 'Selection',
  reduced: 'Your system asks for reduced motion, so the page stays still.',
} as const;

export const HERO_COPY = {
  statement: { name: 'The statement', reason: 'A scan passes down the wallet: each listed value is struck and the quote written beside it.' },
  strike: { name: 'The strike', reason: "One figure, very large: $21,216.17 struck through, and the fifty cents in its pool." },
  xray: { name: 'The x-ray', reason: 'A wallet card with price tags around it: point at one to see what is underneath.' },
  evidence: { name: 'The evidence', reason: 'One holding at a time, its listed figure struck and CoinGecko’s own facts for why, line by line.' },
} as const;

export const PALETTE_COPY = {
  ink: { name: 'Ink and gold', reason: 'Warm black and amber. The third text level is lifted so that it passes AA.' },
  gecko: { name: 'Gecko', reason: "CoinGecko's published brand colours. It can read as made by CoinGecko." },
  paper: { name: 'Paper ledger', reason: 'A light statement page with fountain-pen blue.' },
  carbon: { name: 'Carbon copy', reason: 'Neutral black with a carbon-paper blue.' },
  oxblood: { name: 'Oxblood', reason: 'A bound account book at night, parchment accent.' },
  'ink-gecko': { name: 'Ink and Gecko green', reason: "The ink ground with CoinGecko's exact green. It can read as theirs." },
  'ink-jade': { name: 'Ink and jade', reason: 'The ink ground with an assayer’s jade: one colour for what is real and verified, red for refused, amber for care.' },
} as const;

export const FONT_COPY = {
  schibsted: { name: 'Schibsted + Martian', reason: 'Schibsted Grotesk, Martian Mono figures, an Instrument Serif italic accent word.' },
  statement: { name: 'Statement', reason: 'Newsreader over IBM Plex Sans and Plex Mono.' },
  wide: { name: 'Wide', reason: 'Archivo stretched for display, Chivo Mono figures.' },
  gloock: { name: 'Gloock', reason: 'A high-contrast serif over Hanken Grotesk, Fragment Mono figures.' },
  familjen: { name: 'Familjen', reason: 'Familjen Grotesk, Spline Sans Mono figures.' },
} as const;

export const WORDMARK_COPY = {
  less: { name: 'Italic less', reason: 'NetWorth heavy, less in an accent italic.' },
  struck: { name: 'Struck', reason: 'A thin accent line strikes Worth.' },
  total: { name: 'Total rule', reason: "An accountant's double rule under less." },
  letter: { name: 'One letter', reason: 'Only the l of less in the accent.' },
  minus: { name: 'Minus', reason: 'An accent minus between Worth and less.' },
  drop: { name: 'Drop', reason: 'less sits a step lower: the part of the value that falls away.' },
} as const;
