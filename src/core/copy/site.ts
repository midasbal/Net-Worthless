// Wording shared by the site's pages.
export const SITE = {
  check: 'Check a wallet',
  skip: 'Skip to content',
  checkTitle: 'Check a wallet | Net Worthless',
  /** TEMPORARY: /check holds no screens yet. */
  notBuilt: 'The wallet screens are not built yet, so nothing on this page reads a wallet.',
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
} as const;
