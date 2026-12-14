// PROVISIONAL COPY: connecting and signing (SPEC 4.1; R1.6). check:copy reads this folder.

export const WALLET_PROBLEM = {
  'no-account': 'This wallet shared no Solana account.',
  'wrong-chain': 'This wallet account is not on Solana mainnet, and this app works on mainnet only.',
  'cannot-sign': 'This wallet cannot sign the kind of transaction this app builds.',
} as const;

export const SIGN_REFUSED = {
  'not-allowed': 'This wallet cannot act on the address you are looking at.',
  declined: 'You declined in your wallet. Nothing was sent.',
  'wallet-failed': 'Your wallet could not sign. Nothing was sent.',
  changed: 'Your wallet changed the transaction in a way this app does not accept. Nothing was sent.',
  'bad-signature': 'The signature that came back is not valid for this wallet. Nothing was sent.',
  'account-changed': 'The wallet or account changed while it was signing, so what came back was discarded. Nothing was sent.',
} as const;

export const MAY_NOT_ACT = {
  programOwned: 'This address is controlled by a program, not a key, so it cannot sign here. It is shown read-only.',
  notConnected: 'Connect the wallet you are looking at to act on it.',
  anotherAddress: 'The connected wallet is a different address from the one on screen. Switch accounts in your wallet, or view the connected address.',
} as const;

/** The same refusal, said when something of this run had already been sent: "nothing" would no longer be true. */
export const afterSomeWasSent = (why: string): string => why.replace('Nothing was sent.', 'Nothing more was sent.');
