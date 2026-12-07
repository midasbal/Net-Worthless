// PROVISIONAL COPY (SPEC 8.3; planning/R33_DESIGN.md): the sentences of a market record. check:copy reads this folder. Each states
// a fact, names where it comes from and carries a date. None says why anything happened. Templates get formatted values only,
// never text from a token.
import { THRESHOLDS } from '../constants';

const ten = `$${THRESHOLDS.meaningfulDayUsd}`;
const days = (n: string, one: boolean) => `${n} ${one ? 'day' : 'days'}`;

export const RECORD = {
  noPool: (asOf: string) => `CoinGecko tracks no trading pool for this token (checked ${asOf}). It may never have had a market, or it traded only where CoinGecko doesn't look.`,

  partRead: (asOf: string) => `Part of CoinGecko's history could not be read on ${asOf}. Only what was seen is said here.`,
  unreadable: (asOf: string) => `CoinGecko's list of pools for this token could not be read on ${asOf}.`,
  unavailable: (asOf: string) => `CoinGecko could not be reached on ${asOf}.`,
  limit: (asOf: string) => `No market record was read on ${asOf}: the limit for this visit is reached.`,
  tooManyPools: (asOf: string) => `CoinGecko lists more pools for this token than the burn check reads, as of ${asOf}.`,

  /** Which pools a figure speaks of. */
  scope: {
    onePool: 'its one pool',
    allPools: (listed: string) => `its ${listed} pools`,
    checked: (checked: string, one: boolean, listed: string) => `the ${checked} ${one ? 'pool' : 'pools'} checked of ${listed}`,
    twentyOrMore: '20 or more',
  },

  quietSince: (day: string, scope: string) => `No trades since ${day} in CoinGecko's daily candles for ${scope}.`,
  stillTrading: (volume: string, traded: string, one: boolean, asOf: string, scope: string) => `Still trading: CoinGecko shows ${volume} traded on ${days(traded, one)} in the ${THRESHOLDS.windowDays} days to ${asOf} in ${scope}.`,
  elsewhere: (stamp: string, last: string) => `CoinGecko's last trade for this token, ${stamp}, is later than any in the pools checked, whose candles end ${last}.`,

  /** The value on the row, against every day's volume of every pool. */
  moreThanTraded: (shown: string, basis: 'current' | 'old', where: string, about: string, asOf: string) =>
    `The ${shown} ${basis === 'old' ? 'shown at old prices' : 'CoinGecko lists'} is more than everything ever traded in ${where}: about ${about} (CoinGecko daily candles, to ${asOf}).`,
  moreThanTradedSince: (shown: string, basis: 'current' | 'old', where: string, since: string, about: string, asOf: string) =>
    `The ${shown} ${basis === 'old' ? 'shown at old prices' : 'CoinGecko lists'} is more than everything traded in ${where} since ${since}: about ${about} (CoinGecko daily candles, to ${asOf}). Earlier trades may exist.`,

  jupiterNoQuote: (day: string) => `Jupiter had no quote for your amount on ${day}.`,
  jupiterNotAtOnce: (day: string) => `Jupiter would not take your whole amount at once on ${day}.`,

  lastMeaningful: (day: string, scope: string) => `The last day with at least ${ten} traded was ${day} (CoinGecko daily candles, ${scope}).`,
  neverMeaningful: (scope: string, asOf: string) => `No day with at least ${ten} traded in CoinGecko's daily candles for ${scope}, as of ${asOf}.`,
  /** Beside the last day: CoinGecko's own figure, which can be later (a smaller trade) or earlier (another pool). */
  stamp: (day: string) => `CoinGecko's own last-trade time: ${day}.`,

  peak: (price: string, to: string) => `Peak: ${price}, the highest ${THRESHOLDS.peakWindowDays}-day median of CoinGecko's daily closes, counting days with at least ${ten} traded (${THRESHOLDS.peakMinDays} or more), week to ${to}.`,
  atPeak: (balance: string, value: string) => `At that price your ${balance} tokens would be ${value}. You may not have held them then.`,
  overWeek: (volume: string, scope: string) => `That is more than the ${volume} traded in those ${THRESHOLDS.peakWindowDays} days in ${scope}.`,

  sincePeak: {
    under: (day: string, close: string, percent: string) => `On ${day}, the newest day with at least ${ten} traded, CoinGecko's close was ${close}: ${percent} % under the peak.`,
    at: (day: string, close: string) => `On ${day}, the newest day with at least ${ten} traded, CoinGecko's close was ${close}: at the peak.`,
    above: (day: string, close: string, percent: string) => `On ${day}, the newest day with at least ${ten} traded, CoinGecko's close was ${close}: ${percent} % above the peak.`,
  },

  firstTrade: (day: string, orEarlier: boolean, traded: string, one: boolean, scope: string) =>
    `CoinGecko's first candle in ${scope} is ${day}${orEarlier ? ' or earlier' : ''}; trades on ${orEarlier ? 'at least ' : ''}${days(traded, one)} since.`,

  coverage: (listed: string, one: boolean, checked: string, asOf: string) => `CoinGecko lists ${listed} ${one ? 'pool' : 'pools'}; ${checked} checked, as of ${asOf}.`,
} as const;
