// R1.2 and R1.3: what can legally happen to each token account (planning/R12_DESIGN.md, R13_DESIGN.md). Pure, over the reader's
// `TokenAccount`: the reader states the facts, this module takes the decisions. A snapshot: every transaction is still simulated
// before it is signed (R1.5), and that simulation is the per-mint proof of a harvest (amendment A1).
import { VERIFIED_TRANSFER_HOOK_PROGRAMS } from './constants';
import type { AccountFlag, BlockedReason, EmptyBlockedReason, TokenAccount } from './domain';

/** Never put in a close or burn plan, although nothing about the account itself blocks it. */
export type KeepReason = 'native-sol' | 'collectible' | 'burn-refused';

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

const NOT_HERE = 'Sellable elsewhere, not offered here: ';
export const SALE_NOT_HERE = {
  cpiGuard: `${NOT_HERE}this account blocks transfers made through another program, which a Jupiter sale needs`,
  unknownExtension: `${NOT_HERE}this token uses an extension this app does not support`,
  transferHook: `${NOT_HERE}this token has a transfer hook`,
} as const;

/** Every keep and blocked explanation says what happens to the rent. */
const RENT_STAYS = 'Its rent stays in the account.';

/** The blockers this module words itself; for the other two the reader's sentence is the specific one. */
type OwnBlocker = Exclude<BlockedReason, 'unreadable' | 'unsupported-extension'>;
const BLOCKED_TEXT: Record<OwnBlocker, string> = {
  'frozen-with-balance': "The token's issuer froze it, so nothing can be moved or burned.",
  paused: 'The issuer has paused this token, so nothing can be moved or burned until it is unpaused.',
  'withheld-transfer-fee': 'It holds transfer fees that cannot be moved out, because its token no longer has a transfer-fee setting.',
  'foreign-close-authority': 'Someone else can close this account, and only they can.',
  'confidential-balance': 'It has a confidential balance or fee that has to be cleared before it can be closed.',
};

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

/**
 * PROVISIONAL COPY (SPEC 4.2), to be settled with the frontend. Each says whose the fees were not, where they go and that the rent
 * comes back. For the token's own fee authority "never yours" would be untrue, so it says what is true of them too.
 */
function harvestText(a: TokenAccount, purpose: 'close' | 'burn-close'): string {
  const config = feeConfig(a);
  const own = config?.kind === 'transferFeeConfig' && config.withdrawWithheldAuthority === a.owner;
  const fees = own ? "They were never part of your balance and go to the token's mint, where you can still withdraw them as its fee authority" : "They were never yours and go to the token's mint";
  return purpose === 'close'
    ? `Closable after releasing the token's fees. ${fees}; then the account closes and your rent comes back.`
    : `Burn and close after releasing the token's fees. ${fees}; your tokens are burned, the account closes and your rent comes back.`;
}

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
  explanation: [...reasons.map((r) => (r === 'withheld-transfer-fee' && a.decimals === null ? 'It holds transfer fees that cannot be moved out, because its token no longer exists.' : BLOCKED_TEXT[r])), RENT_STAYS].join(' '),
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
  if (a.isNative) return keep('native-sol', 'It is a wrapped-SOL account, which this app shows but does not close, so its rent stays in the account.');
  if (condition.kind === 'closable-empty' || condition.kind === 'frozen-empty') return { closability: { kind: 'close', harvest: false }, explanation: a.explanation };
  const harvest = harvestable(a);
  if (condition.kind === 'empty-blocked') {
    const reasons = condition.reasons.filter((r) => !(r === 'withheld-fees' && harvest)).map((r) => FROM_EMPTY[r]);
    return reasons.length > 0 ? blocked(a, reasons) : { closability: { kind: 'close', harvest: true }, explanation: harvestText(a, 'close') };
  }
  const reasons = holdingBlockers(a);
  if (reasons.length > 0) return blocked(a, reasons);
  if (a.decimals === 0) return keep('collectible', 'Collectibles are never burned by this app, so its rent stays in the account.');
  const refusal = a.flags.find((f) => BURN_REFUSED.includes(f.kind));
  if (refusal) return keep('burn-refused', `${refusal.reason} ${RENT_STAYS}`);
  return { closability: { kind: 'burn-close', harvest }, explanation: harvest ? harvestText(a, 'burn-close') : 'Burning the whole balance and closing the account returns its rent.' };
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
