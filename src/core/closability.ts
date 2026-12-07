// R1.2 and R1.3: what can legally happen to each token account (planning/R12_DESIGN.md, R13_DESIGN.md). Pure, over the reader's
// `TokenAccount`: the reader states the facts, this module takes the decisions. A snapshot: every transaction is still simulated
// before it is signed (R1.5), and that simulation is the per-mint proof of a harvest (amendment A1).
import { VERIFIED_TRANSFER_HOOK_PROGRAMS } from './constants';
import { BLOCKED_TEXT, BURN_AND_CLOSE, FEES_STUCK_TOKEN_GONE, harvestText, KEEP_TEXT, RENT_STAYS, SALE_NOT_HERE } from './copy/accounts';
import type { AccountFlag, BlockedReason, EmptyBlockedReason, TokenAccount } from './domain';

/** Never put in a close or burn plan, although nothing about the account itself blocks it. */
export type KeepReason = 'native-sol' | 'non-transferable' | 'collectible' | 'burn-refused';

export type Closability =
  /** Empty and nothing in the way: CloseAccount returns its lamports. `harvest`: withheld fees are moved to the mint first. */
  | { readonly kind: 'close'; readonly harvest: boolean }
  /** Burning the whole balance and then closing would succeed. The burn gate (R3.4) and the user's consent still apply. */
  | { readonly kind: 'burn-close'; readonly harvest: boolean }
  /** Neither a close nor a burn, because of the account or its token. Every reason is listed. */
  | { readonly kind: 'blocked'; readonly reasons: readonly BlockedReason[] }
  | { readonly kind: 'keep'; readonly reason: KeepReason };

/** Whether this app may offer Sell (SPEC 4.6). `possible` still needs a quote; `none` means there is nothing that could be moved. */
export type SaleEligibility = { readonly kind: 'possible' } | { readonly kind: 'not-here'; readonly sentence: string } | { readonly kind: 'none' };

export interface AccountAnalysis {
  readonly closability: Closability;
  /** One plain sentence (or one per blocking reason) saying why. */
  readonly explanation: string;
  readonly sale: SaleEligibility;
}

export { SALE_NOT_HERE };

/** The blockers this module words itself; for the other two the reader's sentence is the specific one. */
type OwnBlocker = Exclude<BlockedReason, 'unreadable' | 'unsupported-extension'>;
const FROM_EMPTY: Record<EmptyBlockedReason, OwnBlocker> = {
  'withheld-fees': 'withheld-transfer-fee',
  'foreign-close-authority': 'foreign-close-authority',
  'confidential-balance': 'confidential-balance',
};

const BURN_REFUSED: readonly AccountFlag['kind'][] = ['permissioned-burn', 'confidential-mint-burn', 'confidential-balance'];

const withheld = (a: TokenAccount): boolean => a.accountExtensions.some((e) => e.kind === 'transferFeeAmount' && e.withheldAmount > 0n);
const feeConfig = (a: TokenAccount) => a.mintExtensions.find((e) => e.kind === 'transferFeeConfig');
/** HarvestWithheldTokensToMint needs no signature and ignores freeze and pause; it needs the mint and its fee setting. */
const harvestable = (a: TokenAccount): boolean => withheld(a) && feeConfig(a) !== undefined;

/** PROVISIONAL COPY (SPEC 4.2): whose the fees were not, where they go and that the rent comes back. */
const harvestSentence = (a: TokenAccount, purpose: 'close' | 'burn-close'): string => {
  const config = feeConfig(a);
  return harvestText(config?.kind === 'transferFeeConfig' && config.withdrawWithheldAuthority === a.owner, purpose);
};

const isPaused = (a: TokenAccount): boolean => a.mintExtensions.some((e) => e.kind === 'pausable' && e.paused);
const isNonTransferable = (a: TokenAccount): boolean => a.mintExtensions.some((e) => e.kind === 'nonTransferable') || a.accountExtensions.some((e) => e.kind === 'nonTransferableAccount');

/** The states in which the token program refuses to move a balance. */
export type TransferBlock = 'frozen' | 'paused' | 'non-transferable';
export function transferBlocks(a: TokenAccount): TransferBlock[] {
  const blocks: TransferBlock[] = [];
  if (a.frozen) blocks.push('frozen');
  if (isPaused(a)) blocks.push('paused');
  if (isNonTransferable(a)) blocks.push('non-transferable');
  return blocks;
}

function holdingBlockers(a: TokenAccount): OwnBlocker[] {
  const reasons: OwnBlocker[] = [];
  if (a.frozen) reasons.push('frozen-with-balance');
  if (isPaused(a)) reasons.push('paused');
  if (withheld(a) && !harvestable(a)) reasons.push('withheld-transfer-fee');
  if (a.closeAuthority !== null && a.closeAuthority !== a.owner) reasons.push('foreign-close-authority');
  return reasons;
}

type Outcome = { readonly closability: Closability; readonly explanation: string };

const blocked = (a: TokenAccount, reasons: readonly OwnBlocker[]): Outcome => ({
  closability: { kind: 'blocked', reasons },
  // A closed mint leaves no decimals: that, not a missing fee setting, is then why the fees are stuck.
  explanation: [...reasons.map((r) => (r === 'withheld-transfer-fee' && a.decimals === null ? FEES_STUCK_TOKEN_GONE : BLOCKED_TEXT[r])), RENT_STAYS].join(' '),
});
const keep = (reason: KeepReason, explanation: string): Outcome => ({ closability: { kind: 'keep', reason }, explanation });

/**
 * For an account holding a balance whose rent cannot come back because of the account itself (fees that cannot be released, or
 * someone else may close it): the plain reason. It says nothing about whether the tokens can be sold.
 */
export function rentNote(a: TokenAccount): string | null {
  const reasons = holdingBlockers(a).filter((r) => r === 'withheld-transfer-fee' || r === 'foreign-close-authority');
  return reasons.length > 0 ? blocked(a, reasons).explanation : null;
}

function closabilityOf(a: TokenAccount): Outcome {
  const { condition } = a;
  // The reader's own sentence is the most specific one for what it could not read or does not know.
  if (condition.kind === 'unreadable') return { closability: { kind: 'blocked', reasons: ['unreadable'] }, explanation: `${a.explanation} ${RENT_STAYS}` };
  if (condition.kind === 'unknown-extension') return { closability: { kind: 'blocked', reasons: ['unsupported-extension'] }, explanation: `${a.explanation} ${RENT_STAYS}` };
  if (a.isNative) return keep('native-sol', KEEP_TEXT.nativeSol);
  if (condition.kind === 'closable-empty' || condition.kind === 'frozen-empty') return { closability: { kind: 'close', harvest: false }, explanation: a.explanation };
  const harvest = harvestable(a);
  if (condition.kind === 'empty-blocked') {
    const reasons = condition.reasons.filter((r) => !(r === 'withheld-fees' && harvest)).map((r) => FROM_EMPTY[r]);
    return reasons.length > 0 ? blocked(a, reasons) : { closability: { kind: 'close', harvest: true }, explanation: harvestSentence(a, 'close') };
  }
  const reasons = holdingBlockers(a);
  if (reasons.length > 0) return blocked(a, reasons);
  // The burn gate has nothing to go on for a token that can never be quoted or traded, and such a token is often a receipt.
  if (isNonTransferable(a)) return keep('non-transferable', KEEP_TEXT.nonTransferable);
  if (a.decimals === 0) return keep('collectible', KEEP_TEXT.collectible);
  const refusal = a.flags.find((f) => BURN_REFUSED.includes(f.kind));
  if (refusal) return keep('burn-refused', `${refusal.reason} ${RENT_STAYS}`);
  return { closability: { kind: 'burn-close', harvest }, explanation: harvest ? harvestSentence(a, 'burn-close') : BURN_AND_CLOSE };
}

function saleOf(a: TokenAccount): SaleEligibility {
  if (a.condition.kind === 'unreadable' || a.isNative || a.amount === null || a.amount === 0n) return { kind: 'none' };
  if (transferBlocks(a).length > 0) return { kind: 'none' };
  if (a.flags.some((f) => f.kind === 'cpi-guard')) return { kind: 'not-here', sentence: SALE_NOT_HERE.cpiGuard };
  if (a.condition.kind === 'unknown-extension') return { kind: 'not-here', sentence: SALE_NOT_HERE.unknownExtension };
  const hooked = a.mintExtensions.some((e) => e.kind === 'transferHook' && e.programId !== null && !VERIFIED_TRANSFER_HOOK_PROGRAMS.includes(e.programId));
  return hooked ? { kind: 'not-here', sentence: SALE_NOT_HERE.transferHook } : { kind: 'possible' };
}

export function analyzeAccount(account: TokenAccount): AccountAnalysis {
  return { ...closabilityOf(account), sale: saleOf(account) };
}
