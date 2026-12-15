// PROVISIONAL COPY (SPEC 4.5, 8.4; R4.2): the burn step. check:copy reads this folder. The confirmation is SPEC 8.4's own text.

const some = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export const BURN_TEXT = {
  section: 'Tokens with no market',
  explains: ['Burning destroys tokens, and the emptied account then returns its rent to you.', 'It is permanent: a burned token cannot be brought back.'],
  notChecked: 'Not checked',
  unlisted: 'No market anywhere we can see. It may still represent something, like a receipt or a membership. Burn it only if you know what it is.',
  confirmation: (sol: string) =>
    `Burning permanently destroys these tokens. No market was found for them on CoinGecko or Jupiter, but that does not prove they are worthless: some tokens are receipts for something else (deposits, claims, memberships). If you aren't sure, keep them. Closing the account returns about ${sol} SOL.`,
  typeSymbol: (symbol: string) => `Type ${symbol} to burn it.`,
  typeMint: (characters: number | 'all') => (characters === 'all' ? 'Type its whole mint address to burn it.' : `Type the last ${characters} characters of its mint address to burn it.`),
  closeFirst: (accounts: number, sol: string, requests: number) => `First, ${some(accounts, 'empty account')} will be closed (${sol} SOL, ${some(requests, 'wallet request')}). The burns come after.`,
  fees: (most: string) => `Network fees: never more than ${most} SOL.`,
  /** Said before the wallet opens. */
  requests: (n: number) =>
    `Your wallet will ask ${n === 1 ? 'once' : `${n} times`}. It asks once more if the checks lapse before you approve, or if the wallet has too little SOL for the first fee and one transaction has to go first.`,
  walletRequest: (number: number, of: number, accounts: number, sol: string, burning: boolean) =>
    `Wallet request ${number} of ${of}: ${burning ? 'burn and close' : 'close'} ${some(accounts, 'account')}, about ${sol} SOL back.`,
  nothingTicked: 'Nothing is ticked.',
  mismatch: 'What was typed does not match, so nothing was signed.',
  reviewAgain: 'This list is out of date. Review it again before confirming.',
  changed: 'It changed since you ticked it, so it was not burned. Check it and tick it again.',
  sellsNow: 'It can be sold now, so it was not burned.',
  closesUnfinished: 'The empty accounts were not all closed, so nothing was burned.',
  done: 'Done.',
  nothingBurned: 'Nothing was burned.',
  partly: 'Some of the tokens were not burned.',
} as const;
