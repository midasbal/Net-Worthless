// PROVISIONAL COPY (SPEC 4.6, 8; R4.3): selling one token. check:copy reads this folder.
import { ATTRIBUTION, THRESHOLDS } from '../constants';

const onePoint = `${THRESHOLDS.priceMovedBps / 100}%`;

export const SALE_TEXT = {
  notMainAccount: 'Not offered here: Jupiter sells from your main account for this token, and this balance is in another account.',
  heldEarlier: 'An earlier sale of this token may still land, so it is not offered again yet. Look again in a few minutes.',
  nothingToSell: 'There is nothing of this token to sell.',
  lessHeld: 'The wallet holds less of this token than that.',
  needsSol: (sol: string) => `Add at least ${sol} SOL to this wallet first: the sale needs it for the network fee and for a temporary account that is returned at once.`,
  needsSolOrClose: (sol: string, accounts: number, returns: string) =>
    `Add at least ${sol} SOL to this wallet, or close ${accounts === 1 ? 'its empty account' : `its ${accounts} empty accounts`} first: that returns ${returns} SOL, which covers it. Nothing is closed unless you choose to.`,
  partOnly: (share: string, kept: string, name: string) => `That is ${share} of what this account holds. The other ${kept} ${name} stays held, unsold.`,
  partGone: 'Jupiter no longer takes this part at once, so nothing was built. Check again for a new offer.',
  noQuote: 'Jupiter has no quote for this amount now, so nothing was built.',
  notAllAtOnce: 'Jupiter cannot take this much at once, so nothing was built.',
  quoteFailed: 'Jupiter could not be asked, so nothing was built. Try again.',
  routeShort: `The route Jupiter built pays more than ${onePoint} less than its own quote, so it is not offered. Try again.`,
  selling: (amount: string, name: string) => `Selling ${amount} ${name}.`,
  expected: (sol: string, usd: string | null) => (usd === null ? `Expected: ${sol} SOL.` : `Expected: ${sol} SOL, about ${usd}.`),
  atLeast: (sol: string, slippage: string) => `At least ${sol} SOL, or nothing is sold (slippage ${slippage}%).`,
  listed: (usd: string) => `CoinGecko lists this amount at ${usd}.`,
  oldListed: (usd: string) => `At CoinGecko's last, old price this amount was ${usd}.`,
  impact: (percent: string) => `Jupiter price impact: ${percent}%.`,
  impactUnknown: 'Jupiter price impact could not be measured.',
  confirmImpact: (percent: string, sol: string) => `Jupiter puts the price impact at ${percent}%: about ${sol} SOL less than the same amount at the mid price. Confirm to sell anyway.`,
  confirmImpactUnknown: 'The price impact of this sale could not be measured. Confirm to sell anyway.',
  priceMoved: (was: string, now: string) => `Price moved: you were shown ${was} SOL and Jupiter now offers ${now} SOL. Confirm to sell at the new price.`,
  fee: (about: string, most: string) => `Network fee: about ${about} SOL, and never more than ${most} SOL.`,
  route: (steps: number) => `Route: ${steps} ${steps === 1 ? 'step' : 'steps'}. Swap routing by ${ATTRIBUTION.jupiter.apiLabel} · ${ATTRIBUTION.jupiter.text}.`,
  wrapped: (sol: string) => `This sale also closes your wrapped SOL account: its ${sol} SOL comes back as plain SOL.`,
  quotedAt: (time: string) => `Quoted at ${time} UTC. Quotes move. You'll see a fresh quote before you sign.`,
  confirmFirst: 'The second confirmation is needed first. Nothing was signed.',
  outOfDate: 'That quote was too old to sign, so here is a new one.',
  reviewAgain: 'This sale is out of date. Review it again before confirming.',
  sold: (sol: string) => `Sold. ${sol} SOL received.`,
  soldUnread: 'Sold. The amount received could not be read from the network yet.',
  emptied: (sol: string) => `The sold account is now empty. You can close it, as a transaction of its own, to get its ${sol} SOL back.`,
} as const;
