// The words of /check before a wallet is on screen: what loads with the page. The view's own words are in `wallet-screen`, which
// loads only with the view.
export const CHECK_TEXT = {
  /** The screen's title, with its one highlighted word. */
  heading: ['Check any ', 'wallet', ''],
  lead: 'Paste a Solana address to see what CoinGecko lists its tokens at, and what they would really sell for. Nothing is connected and nothing is signed.',
  another: 'Check another address',
  examples: 'Or open a real public wallet',
  /** Each says what the wallet shows, never whose it is. */
  example: {
    tidy: { title: 'A tidy wallet', shows: 'A few holdings, checked in moments' },
    airdropHeavy: { title: 'A long list of holdings', shows: 'Quotes arriving one by one, largest first' },
    spamHeavy: { title: 'Many holdings, thin markets', shows: 'Listed values that the pools cannot pay' },
  },
  /** SPEC 4.8: who sees what, said before the first quote. */
  directly:
    "Some requests leave your browser directly: Jupiter receives the quote requests and CoinGecko's image hosts receive the logo requests, so those services can see your IP address and which tokens are being checked.",
  travels: 'The address goes to our server and on to the Solana RPC provider, and is not stored or logged. CoinGecko is asked about tokens only, never about a wallet.',
  phone: 'Signing needs a desktop wallet extension.',
  noScript: 'This page needs JavaScript to read a wallet.',
  loading: 'Opening the wallet view',
  loadFailed: 'The wallet view did not load. Nothing was read. Check your connection and try again.',
  retry: 'Try again',
} as const;
