// R-N3, candidate C: selling what Jupiter takes now (SPEC 4.6). A holding Jupiter will not take whole, but has quoted a part of, can be
// offered that part. This is only the offer, as data: nothing is chosen, suggested or sent by it. The sale itself is the existing one
// (client/sale-controller), with every one of its checks, for the amount of the part.
import type { ClassifiedHolding } from './classify';
import { movableAccounts } from './sellable';

export interface PartSaleOffer {
  /** Raw units: the part Jupiter named (or the ladder step it quoted). */
  readonly amount: bigint;
  /** What the row showed for this part, so that "price moved" is measured against it: the amount and Jupiter's quoted output. */
  readonly rowQuote: { readonly amount: bigint; readonly outLamports: bigint };
}

/**
 * Only for a holding that is "not at once" with a quoted part strictly between nothing and all that can move, that the sale path
 * can sell at all (not wrapped SOL, nothing frozen, paused or "not offered here"). Null otherwise.
 */
export function partSaleOffer(holding: ClassifiedHolding): PartSaleOffer | null {
  const { quote } = holding;
  if (quote.kind !== 'noQuote' || quote.scope !== 'atFullSize' || quote.part === null) return null;
  if (holding.flags.wrappedSol || holding.flags.saleNotHere !== null || holding.status === 'Blocked') return null;
  const movable = movableAccounts(holding).reduce((total, a) => total + (a.amount ?? 0n), 0n);
  const amount: bigint = quote.part.amount;
  const out: bigint = quote.part.quotedOut ?? quote.part.sellable;
  if (amount <= 0n || amount >= movable || out <= 0n) return null;
  return { amount, rowQuote: { amount, outLamports: out } };
}
