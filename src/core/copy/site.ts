// Wording shared by the site's pages.
export const SITE = {
  check: 'Check a wallet',
  skip: 'Skip to content',
  checkTitle: 'Check a wallet | Net Worthless',
  checkDescription: 'Paste a Solana address to see what each holding is listed at, what it would really sell for, and the evidence for any gap.',
  docs: 'Docs',
  /** The header: its landmark, the way into the app, and the landing page's sections as quiet links. */
  nav: 'Main',
  enter: 'Enter the app',
  home: 'Net Worthless, home',
  links: { how: 'How it works', proof: 'Proof', docs: 'Docs', faq: 'FAQ' },
} as const;

/** What a shared link says of the site: its description, and the words on its preview image. */
export const PREVIEW_TEXT = {
  description: 'See what your Solana wallet would really sell for, take back the SOL in empty accounts, and clear the junk safely.',
  headline: ['Net worth, less', 'the ', 'worthless.'],
  inPool: 'of USDC in the pool behind that price',
  footnote: "Balance read 6 Dec 2026; CoinGecko's onchain price and pool figure 7 Dec 2026.",
  alt: (value: string, pool: string) => `Net Worthless. A holding CoinGecko's onchain price puts at ${value}, struck through; the pool behind that price holds ${pool}.`,
} as const;

export const NOT_FOUND_TEXT = {
  code: '404',
  line: 'Nothing at this address. Not even a deposit to take back.',
  home: 'Back to the start',
  docs: 'Read the docs',
} as const;
