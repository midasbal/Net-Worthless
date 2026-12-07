// R1.5: can the wallet pay for what is about to be signed (planning/R15_DESIGN.md, decision 4). The runtime takes a transaction's
// fee before its instructions run, so the rent it returns cannot pay for it. Pure; the rent figure comes from the chain.
import { withComputeUnitLimit, type PlannedTransaction } from './batch-planner';
import { PRIORITY_FEE_CAP_LAMPORTS } from './constants';
import { BASE_FEE_LAMPORTS_PER_SIGNATURE } from './solana';
import { floorTo, fromDoubleExact, fromInteger, mul } from './money';

/** The Rent sysvar: lamports per byte-year (u64), exemption threshold in years (f64), burn percent (u8). */
const RENT_BYTES = 17;
/** Every account is charged for this many bytes besides its data. */
const ACCOUNT_OVERHEAD = 128n;

/** The rent-exempt minimum of an account of `dataBytes` (none: a wallet), from the sysvar's bytes; null if they cannot be read. */
export function walletRentMinimum(rentSysvar: Uint8Array, dataBytes = 0n): bigint | null {
  if (rentSysvar.length !== RENT_BYTES) return null;
  const view = new DataView(rentSysvar.buffer, rentSysvar.byteOffset, rentSysvar.byteLength);
  const perByteYear = view.getBigUint64(0, true);
  const years = view.getFloat64(8, true);
  if (!Number.isFinite(years) || years <= 0 || perByteYear === 0n) return null;
  // The runtime's own rule: (128 x per byte-year) x threshold, cut to a whole lamport.
  return BigInt(floorTo(mul(fromInteger((ACCOUNT_OVERHEAD + dataBytes) * perByteYear), fromDoubleExact(years)), 0).toFixed());
}

/**
 * The runtime's rule for a fee payer: the fee must be there, and what is left must be nothing or at least the rent-exempt
 * minimum (a wallet already under the minimum may stay under it).
 */
export function covers(balance: bigint, fee: bigint, rentMinimum: bigint): boolean {
  return balance >= fee && (balance === fee || balance - fee >= rentMinimum || balance < rentMinimum);
}

export type Funding =
  /** Every transaction of the wave can be paid for, in any order (each returns far more than any fee). */
  | { readonly kind: 'covered' }
  /** One transaction goes alone; the rest are prepared once it has confirmed and its rent is in the wallet. */
  | { readonly kind: 'bootstrap'; readonly transaction: PlannedTransaction }
  | { readonly kind: 'needs-sol'; readonly shortfallLamports: bigint; readonly feeLamports: bigint; readonly rentMinimumLamports: bigint };

export function fundingFor(wave: readonly PlannedTransaction[], balance: bigint, rentMinimum: bigint): Funding {
  // The fee that must be there is the one after a wallet has had its say about the compute limit.
  const payable = (t: PlannedTransaction): boolean => covers(balance, t.maxFeeLamports, rentMinimum);
  if (wave.every(payable)) return { kind: 'covered' };
  const affordable = wave.find(payable);
  if (affordable) return { kind: 'bootstrap', transaction: affordable };
  // Without a priority fee only the signature is paid: slower to land, but it lowers what the user has to find.
  const first = wave[0] as PlannedTransaction;
  const cheapest = withComputeUnitLimit(first, first.computeUnitLimit, null);
  if (covers(balance, cheapest.feeLamports, rentMinimum)) return { kind: 'bootstrap', transaction: cheapest };
  // A transfer may not leave an account under the minimum, so the wallet has to end up at the minimum plus the fee.
  return { kind: 'needs-sol', shortfallLamports: rentMinimum + cheapest.feeLamports - balance, feeLamports: cheapest.feeLamports, rentMinimumLamports: rentMinimum };
}

/**
 * For a wallet that cannot pay `needed` now: whether closing its empty accounts first would let it, and what that returns. The
 * closes must be payable with what is there, since their fees too are taken before any rent comes back; the fees are counted at
 * their ceiling. Null when closing would not do it. A burn never gets an offer from this: it needs only its fee, as a close does.
 */
export function closingCovers(closes: readonly PlannedTransaction[], balance: bigint, needed: bigint, rentMinimum: bigint): { readonly accounts: readonly string[]; readonly rentLamports: bigint } | null {
  if (closes.length === 0 || fundingFor(closes, balance, rentMinimum).kind === 'needs-sol') return null;
  const rentLamports = closes.reduce((n, t) => n + t.rentLamports, 0n);
  const mostFees = BigInt(closes.length) * (BASE_FEE_LAMPORTS_PER_SIGNATURE + BigInt(PRIORITY_FEE_CAP_LAMPORTS.closeOrBurn));
  return covers(balance + rentLamports - mostFees, needed, rentMinimum) ? { accounts: closes.flatMap((t) => t.accounts.map((a) => a.address as string)), rentLamports } : null;
}

