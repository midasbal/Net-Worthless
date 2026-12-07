// R1.2: what can legally happen to each token account (planning/R12_DESIGN.md). Pure, over the reader's `TokenAccount`: the reader
// states the facts, this module takes the decisions. A snapshot: every transaction is still simulated before it is signed (R1.5).
import { VERIFIED_TRANSFER_HOOK_PROGRAMS } from './constants';
import type { AccountFlag, BlockedReason, EmptyBlockedReason, TokenAccount } from './domain';

/** Never put in a close or burn plan, although nothing about the account itself blocks it. */
export type KeepReason = 'native-sol' | 'collectible' | 'burn-refused';

export type Closability =
  /** Empty and nothing in the way: CloseAccount returns its lamports. */
  | { readonly kind: 'close' }
  /** Burning the whole balance and then closing would succeed. The burn gate (R3.4) and the user's consent still apply. */
  | { readonly kind: 'burn-close' }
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

const NOT_HERE = 'Sellable elsewhere, not offered here: ';
export const SALE_NOT_HERE = {
  cpiGuard: `${NOT_HERE}this account blocks transfers made through another program, which a Jupiter sale needs`,
  unknownExtension: `${NOT_HERE}this token uses an extension this app does not support`,
  transferHook: `${NOT_HERE}this token has a transfer hook`,
} as const;

/** The blockers this module words itself; for the other two the reader's sentence is the specific one. */
type OwnBlocker = Exclude<BlockedReason, 'unreadable' | 'unsupported-extension'>;
const BLOCKED_TEXT: Record<OwnBlocker, string> = {
  'frozen-with-balance': "The token's issuer froze it, so nothing can be moved or burned.",
  paused: 'The issuer has paused this token, so nothing can be moved or burned until it is unpaused.',
  'withheld-transfer-fee': 'It holds transfer fees that have to be moved out before it can be closed.',
  'foreign-close-authority': 'Someone else can close this account, and only they can.',
  'confidential-balance': 'It has a confidential balance or fee that has to be cleared before it can be closed.',
};

const FROM_EMPTY: Record<EmptyBlockedReason, OwnBlocker> = {
  'withheld-fees': 'withheld-transfer-fee',
  'foreign-close-authority': 'foreign-close-authority',
  'confidential-balance': 'confidential-balance',
};

const BURN_REFUSED: readonly AccountFlag['kind'][] = ['permissioned-burn', 'confidential-mint-burn', 'confidential-balance'];

const isPaused = (a: TokenAccount): boolean => a.mintExtensions.some((e) => e.kind === 'pausable' && e.paused);
const isNonTransferable = (a: TokenAccount): boolean => a.mintExtensions.some((e) => e.kind === 'nonTransferable') || a.accountExtensions.some((e) => e.kind === 'nonTransferableAccount');

function holdingBlockers(a: TokenAccount): OwnBlocker[] {
  const reasons: OwnBlocker[] = [];
  if (a.frozen) reasons.push('frozen-with-balance');
  if (isPaused(a)) reasons.push('paused');
  if (a.accountExtensions.some((e) => e.kind === 'transferFeeAmount' && e.withheldAmount > 0n)) reasons.push('withheld-transfer-fee');
  if (a.closeAuthority !== null && a.closeAuthority !== a.owner) reasons.push('foreign-close-authority');
  return reasons;
}

const blocked = (reasons: readonly OwnBlocker[]): { closability: Closability; explanation: string } => ({
  closability: { kind: 'blocked', reasons },
  explanation: reasons.map((r) => BLOCKED_TEXT[r]).join(' '),
});
const keep = (reason: KeepReason, explanation: string): { closability: Closability; explanation: string } => ({ closability: { kind: 'keep', reason }, explanation });

function closabilityOf(a: TokenAccount): { closability: Closability; explanation: string } {
  const { condition } = a;
  // The reader's own sentence is the most specific one for what it could not read or does not know.
  if (condition.kind === 'unreadable') return { closability: { kind: 'blocked', reasons: ['unreadable'] }, explanation: a.explanation };
  if (condition.kind === 'unknown-extension') return { closability: { kind: 'blocked', reasons: ['unsupported-extension'] }, explanation: a.explanation };
  if (a.isNative) return keep('native-sol', 'It is a wrapped-SOL account, which this app shows but does not close.');
  if (condition.kind === 'closable-empty' || condition.kind === 'frozen-empty') return { closability: { kind: 'close' }, explanation: a.explanation };
  if (condition.kind === 'empty-blocked') return blocked(condition.reasons.map((r) => FROM_EMPTY[r]));
  const reasons = holdingBlockers(a);
  if (reasons.length > 0) return blocked(reasons);
  if (a.decimals === 0) return keep('collectible', 'It has no decimals, so it may be a collectible or a credential; this app never burns it.');
  const refusal = a.flags.find((f) => BURN_REFUSED.includes(f.kind));
  if (refusal) return keep('burn-refused', refusal.reason);
  return { closability: { kind: 'burn-close' }, explanation: 'Burning the whole balance and closing the account returns its rent.' };
}

function saleOf(a: TokenAccount): SaleEligibility {
  if (a.condition.kind === 'unreadable' || a.isNative || a.amount === null || a.amount === 0n) return { kind: 'none' };
  if (a.frozen || isPaused(a) || isNonTransferable(a)) return { kind: 'none' };
  if (a.flags.some((f) => f.kind === 'cpi-guard')) return { kind: 'not-here', sentence: SALE_NOT_HERE.cpiGuard };
  if (a.condition.kind === 'unknown-extension') return { kind: 'not-here', sentence: SALE_NOT_HERE.unknownExtension };
  const hooked = a.mintExtensions.some((e) => e.kind === 'transferHook' && e.programId !== null && !VERIFIED_TRANSFER_HOOK_PROGRAMS.includes(e.programId));
  return hooked ? { kind: 'not-here', sentence: SALE_NOT_HERE.transferHook } : { kind: 'possible' };
}

export function analyzeAccount(account: TokenAccount): AccountAnalysis {
  return { ...closabilityOf(account), sale: saleOf(account) };
}
