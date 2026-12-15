// The words of connecting a wallet: the header's button and the list of wallets. Loaded with the page, so kept apart and small.
export const CONNECT_TEXT = {
  connect: 'Connect',
  disconnect: 'Disconnect',
  view: (address: string) => `Open your wallet, ${address}`,
  title: 'Connect a wallet',
  lead: 'Connecting shows the app your address. Nothing is signed until you have reviewed it and your wallet has asked you.',
  waiting: (wallet: string) => `Waiting for ${wallet}`,
  none: { title: 'No Solana wallet found', line: 'Install Phantom, Solflare, Backpack or another Wallet Standard wallet, then reload this page.' },
  unusable: 'This wallet cannot be used here',
  notice: {
    declined: 'You declined the connection. Nothing was shared.',
    'connect-failed': 'The wallet did not connect. Try again.',
    'locked-or-removed': 'The wallet was locked or removed, so it is no longer connected.',
  },
  failed: 'The wallet connection did not load. Check your connection and try again.',
  close: 'Close',
} as const;
