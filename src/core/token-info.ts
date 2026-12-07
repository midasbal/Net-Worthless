// R2.5: CoinGecko's token information for the rows with the largest gaps (planning/R25_DESIGN.md). These are RISK FACTS: they are
// shown beside a row and are no input to a total, a status, a gap mark or the burn gate.
import type { Mint } from './address';
import { ordinaryGap, type Valuation } from './aggregate';
import { PRICING } from './constants';
import type { Decimal } from './money';

export type Authority = 'yes' | 'no' | 'unknown';

export interface RiskFacts {
  /** CoinGecko's GT score, 0 to 100. */
  readonly gtScore: number | null;
  readonly holderCount: number | null;
  /** When the holder figures were counted (epoch ms): older than the fetch, sometimes by days. */
  readonly holdersAsOf: number | null;
  /** Percent of supply held by the ten largest holders. */
  readonly top10SharePercent: Decimal | null;
  readonly mintAuthority: Authority;
  readonly freezeAuthority: Authority;
}

export type InfoReading =
  | { readonly state: 'read'; readonly facts: RiskFacts; readonly fetchedAt: number }
  /** CoinGecko has no information about the token. */
  | { readonly state: 'none'; readonly fetchedAt: number }
  /** Not asked, or no answer that can be used. */
  | { readonly state: 'unchecked' };

/**
 * The mints to ask about: the first eight gap rows, those that owe an evidence line first. Nothing until every quote asked has
 * answered, because the rows reshuffle while quotes arrive.
 */
export function infoTargets(valuation: Pick<Valuation, 'progress' | 'gap'>): Mint[] {
  const { progress, gap } = valuation;
  if (!gap || progress.done < progress.asked) return [];
  return [...gap.rows.filter((row) => !ordinaryGap(row)), ...gap.rows.filter(ordinaryGap)].slice(0, PRICING.infoRows).map((row) => row.mint);
}
