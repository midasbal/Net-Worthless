// PROVISIONAL COPY (SPEC 4.4; R4.1): what the user reads before and during a cleanup. check:copy reads this folder. SPEC's button
// text holds a long dash, which no file here may, so it is written with a colon.

const some = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export const CLOSE_TEXT = {
  button: (sol: string, accounts: number) => `Take back about ${sol} SOL: close ${some(accounts, 'empty account')}. Nothing is sold or burned.`,
  returned: (sol: string) => `The accounts hold ${sol} SOL, and all of it goes to your wallet.`,
  fees: (about: string, most: string) => `Network fees: about ${about} SOL, and never more than ${most} SOL.`,
  requests: (transactions: number, requests: number) => `${some(transactions, 'transaction')} in ${some(requests, 'wallet request')}. Some wallets ask once for each transaction.`,
  checkedLater: 'Transactions after the first request are checked just before your wallet is asked to sign them.',
  walletRequest: (number: number, of: number, accounts: number, sol: string) => `Wallet request ${number} of ${of}: close ${some(accounts, 'account')}, about ${sol} SOL back.`,
  released: (accounts: number, why: string) => `For ${some(accounts, 'account')}: ${why}`,
  nothingSent: 'Nothing was sent, so nothing changed.',
  reviewAgain: 'This list is out of date. Review it again before confirming.',
  approval: (n: number) => (n === 1 ? '1 of these accounts has an approval for another address; closing it ends the approval.' : `${n} of these accounts have an approval for another address; closing them ends the approvals.`),
  costsMore: 'Closing it would cost more in fees than it returns.',
} as const;
