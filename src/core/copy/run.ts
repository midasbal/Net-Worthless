// PROVISIONAL COPY: what the app says while it plans, signs, sends and reports (SPEC 9; R1.4 to R1.8). check:copy reads this folder.

/** What became of one transaction. */
export const OUTCOME_TEXT = {
  confirmed: 'Confirmed.',
  expired: 'It did not land before its time ran out, so nothing in it happened and no fee was charged.',
  refused: 'It was refused before it reached the network, so nothing happened.',
  unresolved: 'It could not be checked. It may still have landed: look again before doing anything else with these accounts.',
  held: 'An earlier transaction for this may still land, so it is not offered again yet.',
} as const;

export const RUN_TEXT = {
  heldReason: 'An earlier transaction for it may still land.',
  checkLapsed: 'The burn check ran out or no longer matches, so nothing was burned for it. Check it again.',
  notRecorded: 'This browser could not keep a record of the sale, so it was not sent.',
  noNetwork: 'The network could not be reached. Nothing more was asked of your wallet.',
  /** Ends every run that did not finish. */
  signAgain: 'To continue, start again: your wallet will ask you to sign again.',
  saleElsewhere: 'A sale is already in progress in another tab of this browser.',
  lessThanSale: 'The wallet now holds less of this token than the sale is for, so it was not offered. Read the wallet again.',
  notSentUnchecked: 'It was signed but not sent: the network could not be reached to check how long it stays valid.',
  walletGuardStopped: 'A safety check your wallet added stopped it. ',
  ranAndFailed: (why: string) => `The network ran it and it failed. ${why}Nothing in it happened, and its fee was charged.`,
  waitingOnEarlier: 'Some accounts are waiting for an earlier transaction that may still land. Look again in a few minutes.',
  partial: 'Part of it did not go through.',
  done: 'Done.',
  nothingToDo: 'There is nothing to take back here.',
  alreadyClosed: (closed: number, remaining: number) => `You've already closed ${closed} ${closed === 1 ? 'account' : 'accounts'}; ${remaining} ${remaining === 1 ? 'remains' : 'remain'}.`,
  /** After a reload, of the sales that had been signed: what the network says of them. Never the wording of a close. */
  salesResumed: (sold: number, notSold: number, unknown: number): string => {
    if (sold + notSold + unknown === 1) {
      if (sold === 1) return 'Your sale went through.';
      return notSold === 1 ? 'Your sale did not go through; nothing was sold.' : 'Your sale could not be checked and may still have landed. Look again before selling that token.';
    }
    const sales = (n: number) => `${n} ${n === 1 ? 'sale' : 'sales'}`;
    const said = [sold > 0 ? `${sales(sold)} went through.` : null, notSold > 0 ? `${sales(notSold)} did not go through.` : null, unknown > 0 ? `${sales(unknown)} could not be checked and may still have landed. Look again before selling.` : null];
    return said.filter((s) => s !== null).join(' ');
  },
} as const;

/** Why nothing is offered for signing. */
export const STOPPED_TEXT = {
  'kept-failing': 'The wallet kept changing, or the network kept refusing, so nothing was prepared. Read the wallet again in a moment.',
  mismatch: 'A simulated transaction did not do exactly what was planned, so nothing is offered for signing.',
  unexpected: 'The network answered in a way this app does not expect, so nothing is offered for signing.',
  network: 'The network could not be reached. Try again in a moment.',
} as const;

export const PLAN_NOTICE = {
  bootstrap: 'This wallet has little SOL, so one transaction goes first. The rent it returns pays for the rest, which are prepared after it confirms.',
  firstWithoutPriority: 'The first transaction carries no priority fee and may take longer to land.',
  slower: 'Some transactions may take longer to land: the network is asking for a higher priority fee than this app pays.',
  noEstimate: 'The priority fee could not be estimated, so none is added; transactions may take longer to land.',
} as const;

export const needsSol = (shortfall: string, fee: string, rentMinimum: string): string =>
  `Add at least ${shortfall} SOL to this wallet. The first transaction costs ${fee} SOL, and the network requires a wallet that pays a fee to keep at least ${rentMinimum} SOL. The rent you get back covers everything after that.`;

/** Why an account was left out, by the program's error code; a new read of the wallet usually says more. */
export const REFUSAL_TEXT = {
  lowerBalance: 'Its balance is lower than when the wallet was read.',
  holdsTokens: 'It holds tokens again, so it cannot be closed.',
  frozen: "The token's issuer froze it.",
  withheldFees: 'It holds transfer fees that were not moved out.',
  refusedClose: 'The network refused to close it.',
  changed: 'It changed since the wallet was read.',
} as const;
export const ALREADY_CLOSED = 'It was already closed.';

/** The receipt, from the network's record. */
export const RECEIPT_TEXT = {
  overruledConfirmed: "The network's record shows it did go through.",
  overruledFailed: "The network's record shows it ran and failed. Nothing in it happened, and its fee was charged.",
  notReached: 'The run stopped before it got to this one.',
  stillThere: 'It is still there. Read the wallet again to see whether it can be closed.',
  notSigned: 'It was never signed, so nothing happened.',
  figuresNotRead: 'The network says it went through, but its record could not be read yet, so none of its figures are counted.',
  failedNotRead: 'The network says it ran and failed, but its record could not be read yet.',
  /** The one line over the receipt. Only the first says everything went through. */
  headline: {
    complete: 'Everything planned went through.',
    partial: 'Only part of this went through. What did not is listed below.',
    nothing: 'Nothing went through.',
    unknown: 'Not everything could be checked, so this receipt is not finished. Read it again in a moment.',
  },
  gross: 'Gross returned: the SOL held by the accounts that were closed, as the network recorded it.',
  net: "Net change: how much the wallet's SOL changed over these transactions, fees included, and anything a sale paid.",
  unwrapped: (sol: string) => `Your wallet's SOL grew by more than this sale paid: ${sol} SOL that was already wrapped came back with it.`,
} as const;

export const SALE_BLOCKED_MESSAGE = "Couldn't verify this sale right now. Please try again later.";
