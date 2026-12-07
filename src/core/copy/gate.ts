// PROVISIONAL COPY (SPEC 4.5, 6; R3.4): why a holding is kept. check:copy reads this folder. Each says what was or was not
// established; none calls a token anything.

import { THRESHOLDS } from '../constants';

const ten = `$${THRESHOLDS.meaningfulDayUsd}`;

export const KEEP_REASON = {
  frozen: "The token's issuer froze it.",
  paused: "The token's issuer paused it.",
  'non-transferable': 'Non-transferable tokens are never burned here: they are often receipts or credentials.',
  collectible: 'Collectibles are never burned here.',
  'wrapped-sol': 'Wrapped SOL is SOL and is never burned.',
  account: 'This account cannot be burned and closed by this app.',
  'program-minted': 'Minted by a program: it may be a pool share or a receipt. Withdraw it through the app that issued it instead.',
  'program-owned': 'This address cannot sign, so nothing is burned for it.',
  'account-stale': 'The wallet was read too long ago to burn from.',
  'no-market-data': "CoinGecko's data for this token was not read.",
  'not-asked': 'Jupiter has not been asked about the whole balance.',
  'quote-error': 'Jupiter could not be asked.',
  sells: 'Jupiter quotes it: it can be sold.',
  'not-at-once': 'Jupiter can take part of it: there is a market for less.',
  'quote-stale': "Jupiter's answer is too old to burn on.",
  'quote-other-amount': 'The balance changed since Jupiter was asked.',
  'record-not-read': "CoinGecko's pools were not checked.",
  'record-unavailable': "CoinGecko's pools could not be read.",
  'record-stale': "CoinGecko's answers are too old to burn on.",
  'run-limit': 'No more tokens are checked in this run.',
  'pools-unreadable': "CoinGecko's list of pools could not be read whole.",
  'too-many-pools': 'It has more pools than this check reads.',
  'pools-unread': 'Not every pool was read.',
  'page-missing': 'The recent days of a pool could not be read.',
  'traded-recently': `A pool traded ${ten} or more in a day within the last ${THRESHOLDS.windowDays} days.`,
  fading: `A pool traded ${ten} or more in a day within the last ${THRESHOLDS.gateQuietDays} days: its market is fading, not gone.`,
  'no-stamp': 'CoinGecko gives no last-trade time to confirm the quiet.',
  'stamp-recent': `CoinGecko's last trade is within the last ${THRESHOLDS.gateQuietDays} days.`,
  'trading-elsewhere': "CoinGecko's last trade is later than any in the pools read.",
  'answers-disagree': "CoinGecko's own answers about this token disagree.",
} as const;

/** What a row says once the burn step has checked it (SPEC 4.2, 6). */
export const CHECKED_ROW = {
  noMarket: (day: string) => `No market: Jupiter had no quote and CoinGecko shows no market, checked ${day}.`,
  unclear: "Can't sell now: still trading or unclear.",
} as const;
