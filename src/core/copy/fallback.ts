// Fallback mode (SPEC 11, R5.3): the banner, what the burn step says, and how Jupiter's prices are labelled. The banner's first two
// sentences are SPEC's; the date is said only when the hackathon key has ended. check:copy reads this folder.

export const FALLBACK_TEXT = {
  banner: (keyEnded: boolean) =>
    `CoinGecko insights are paused${keyEnded ? ' (the hackathon key ended 31 Dec)' : ''}. Prices below come from Jupiter. Closing empty accounts and selling still work; burning is off.`,
  /** The banner while the app reads, closes and burns (SPEC 11): it says nothing of selling until the app sells. */
  bannerClose: (keyEnded: boolean) => `CoinGecko insights are paused${keyEnded ? ' (the hackathon key ended 31 Dec)' : ''}. Prices below come from Jupiter. Closing empty accounts still works; burning is off.`,
  burnOff: 'Burning is off while CoinGecko data is unavailable. A burn cannot be undone, and it needs what CoinGecko knows about a token as well as what Jupiter quotes.',
  total: (usd: string, priced: number, held: number) => `At Jupiter's prices: ${usd}, for ${priced} of ${held} ${held === 1 ? 'token' : 'tokens'}.`,
  price: (usd: string) => `Jupiter's price: ${usd}`,
  noPrice: 'Jupiter has no price for it.',
  notRead: "Jupiter's price could not be read.",
} as const;
