// The words of /check before a wallet is on screen: what loads with the page. The view's own words are in `wallet-screen`, which
// loads only with the view.
export const CHECK_TEXT = {
  /** The screen's title, with its one highlighted word. */
  heading: ['Check any ', 'wallet', ''],
  lead: 'Paste a Solana address to see what CoinGecko lists its tokens at, and what they would really sell for. Nothing is connected and nothing is signed.',
  another: 'Check another address',
  examples: 'Or open a real wallet',
  /** An address that arrived and was not one: the screen says which, and what to do. */
  refused: {
    invalid: { title: ['That is not an ', 'address', ''], line: 'A Solana address is 32 to 44 letters and numbers. Nothing was read: paste it again.', after: null },
    phrase: {
      title: ['That looked like a ', 'seed phrase', ''],
      line: 'It was cleared and sent nowhere. Never paste a seed phrase into a website, including this one.',
      after: 'If it arrived in a link, your browser history may still hold that link. If the phrase was real, move your funds to a new wallet.',
    },
    secret: {
      title: ['That looked like a ', 'private key', ''],
      line: 'It was cleared and sent nowhere. Never paste a private key into a website, including this one.',
      after: 'If it arrived in a link, your browser history may still hold that link. If the key was real, move your funds to a new wallet.',
    },
  },
  /** Each says what the wallet shows, never whose it is. */
  example: {
    demo: { title: "The project's test wallet", shows: 'Our own, set up for this demonstration' },
    airdropHeavy: { title: 'A long list of holdings', shows: 'Quotes arriving one by one, largest first' },
    spamHeavy: { title: 'Many holdings, thin markets', shows: 'Listed values that the pools cannot pay' },
  },
  /** SPEC 4.8: who sees what, said before the first quote. */
  directly:
    "Some requests leave your browser directly: Jupiter receives the quote requests and CoinGecko's image hosts receive the logo requests, so those services can see your IP address and which tokens are being checked.",
  /** The same facts, party by party, with what each is never given. */
  who: {
    title: 'Who sees what',
    sees: 'Sees',
    never: 'Never',
    direct: 'From your browser',
    relayed: 'Through our server',
    parties: [
      { id: 'jupiter', icon: 'swap', direct: true, name: 'Jupiter', host: 'api.jup.ag', sees: 'Your IP address, and the tokens and amounts quoted', never: 'Your wallet address' },
      { id: 'logos', icon: 'picture', direct: true, name: "CoinGecko's image hosts", host: 'coin-images.coingecko.com, assets.geckoterminal.com', sees: 'Your IP address, and which tokens are being checked', never: 'Your wallet address' },
      { id: 'rpc', icon: 'server', direct: false, name: 'Our server and the Solana RPC provider', host: null, sees: 'Your wallet address, which we do not store or log', never: 'Your keys or seed phrase' },
      { id: 'coingecko', icon: 'coin', direct: false, name: 'CoinGecko API', host: null, sees: 'The tokens and pools our server asks about', never: 'Your wallet address' },
    ],
  },
  phone: 'Signing needs a desktop wallet extension.',
  noScript: 'This page needs JavaScript to read a wallet.',
  loading: 'Opening the wallet view',
  loadFailedTitle: 'The wallet view did not load',
  loadFailed: 'Nothing was read. Check your connection and try again.',
  retry: 'Try again',
} as const;
