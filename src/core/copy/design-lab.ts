// The wording of the temporary design preview (/design-lab, planning/DESIGN_OPTIONS.md): the product slice it previews and the
// switcher's labels. check:copy reads this folder. Removed with the page once the design is chosen.

export const LAB_TITLE = 'Design lab';

export const PREVIEW = {
  pill: 'Live on Solana mainnet',
  /** The tagline in the two lines the hero sets it in. */
  headline: ['Net worth,', 'less the worthless.'],
  /** The one word the accent serif pairing sets apart. */
  accentWord: 'less',
  body: 'See what your Solana wallet would really sell for, take back the SOL locked in empty accounts, and clear the junk safely.',
  primary: 'Check a wallet',
  secondary: 'See an example',
  safety: 'Read-only until you act. Never asks for your seed phrase.',
  nav: ['How it works', 'Docs'],
  ledgerTitle: 'Statement',
  ledgerColumns: { token: 'Token', listed: 'CoinGecko lists', real: 'Jupiter would pay' },
  ledgerTotal: '73 listed tokens',
  ledgerFootnote: 'From a real wallet, read on 7 Dec',
  cardTitle: 'Take back the SOL in empty accounts',
  cardBody: 'Each empty token account holds a deposit. Closing it returns the deposit to you. Nothing is sold or burned.',
  chip: 'CoinGecko pool: $2.18 traded in 24 h',
  holdingStatus: "Can't sell now",
  holdingAmount: '67,156 EPCT',
  evidence: ['Jupiter: not this much at once; it quotes 43% of it for about $13.76', '$2.18 traded in 24 h', 'Last trade less than a day ago'],
} as const;

/** What a row's note says, beside the recorded figures. */
export const ROW_NOTES = { thinOld: 'thin pool, old price', part: 'for 43% of it', fee: 'the token takes a transfer fee' } as const;

export const PANEL = {
  heading: 'Design lab',
  intro: 'A temporary page for choosing the foundations. Nothing here reads a wallet.',
  open: 'Options',
  close: 'Close',
  palette: 'Palette',
  type: 'Type',
  wordmark: 'Wordmark',
  motion: 'Motion',
  on: 'On',
  off: 'Off',
  replay: 'Replay',
  recommended: 'Recommended',
  contrast: 'Text on background',
  passes: 'AA',
  fails: 'below AA',
  selection: 'Selection',
  reduced: 'Your system asks for reduced motion, so the page stays still.',
} as const;

export const PALETTE_COPY = {
  ink: { name: 'Ink and gold', reason: 'Warm black and amber. The third text level is lifted so that it passes AA.' },
  gecko: { name: 'Gecko', reason: "CoinGecko's published brand colours. It can read as made by CoinGecko." },
  paper: { name: 'Paper ledger', reason: 'A light statement page with fountain-pen blue: editorial, calm, rare in crypto.' },
  carbon: { name: 'Carbon copy', reason: 'Neutral black with a carbon-paper blue that never competes with the verdict colours.' },
  oxblood: { name: 'Oxblood', reason: 'A bound account book at night: parchment accent, warm and unlike a trading screen.' },
} as const;

export const FONT_COPY = {
  schibsted: { name: 'Schibsted + Martian', reason: 'Schibsted Grotesk, Martian Mono figures, an Instrument Serif italic accent word.' },
  statement: { name: 'Statement', reason: 'Newsreader over IBM Plex Sans and Plex Mono: reads like a bank statement with a voice.' },
  wide: { name: 'Wide', reason: 'Archivo stretched for display, normal for text, Chivo Mono figures: one family, two widths.' },
  gloock: { name: 'Gloock', reason: 'A sharp high-contrast serif over Hanken Grotesk, Fragment Mono figures: magazine weight.' },
  familjen: { name: 'Familjen', reason: 'Familjen Grotesk and Spline Sans Mono: a plain, slightly odd grotesk with character.' },
} as const;

export const WORDMARK_COPY = {
  less: { name: 'Italic less', reason: 'NetWorth heavy, less in an accent italic; a line draws under it on hover.' },
  struck: { name: 'Struck', reason: 'A thin accent line strikes Worth, as the ledger strikes a listed value.' },
  total: { name: 'Total rule', reason: "An accountant's double rule under less: the figure that is left." },
  letter: { name: 'One letter', reason: 'Only the l of less in the accent.' },
  minus: { name: 'Minus', reason: 'A raised accent minus between Worth and less: the product subtracts.' },
  drop: { name: 'Drop', reason: 'less sits a step lower: the part of the value that falls away.' },
} as const;
