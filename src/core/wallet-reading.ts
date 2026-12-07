// R1.1: from raw account and mint bytes to what each token account of a wallet is. Pure: no network, no clock of its own (the caller
// passes `nowMs`), no float. Whatever cannot be known exactly becomes an explicit state with a plain reason, never a guess.
import { address, mint, type Address } from './address';
import type { AccountCondition, AccountFlag, DisplayAmount, EmptyBlockedReason, EpochMs, TokenAccount, TokenProgramKind, UnreadableReason } from './domain';
import { baseUnits, lamports, type Lamports } from './money';
import { decodeMintData, decodeTokenAccountData, tokenProgramOf, type AccountExtensionData, type DecodeFailure, type MintExtensionData, type RawMint } from './solana';
import { runToEnd } from './steps';
import { displayAmount } from './ui-amount';
import { PROGRAM_IDS } from './constants';
import { CONDITION_TEXT, FLAG_TEXT, UNREADABLE_TEXT, WALLET_NOTICE } from './copy/accounts';

/** An account as the RPC returns it, with the lamports already made exact (null when they could not be). */
export interface RawChainAccount {
  /** The account's own address (token accounts and mints; absent for the wallet's own entry). */
  readonly pubkey?: string;
  /** The program that owns the account. */
  readonly owner: string;
  readonly lamports: bigint | null;
  readonly data: Uint8Array;
}

export type MintRead = { readonly ok: true; readonly mint: RawMint } | { readonly ok: false; readonly reason: 'missing' | DecodeFailure | 'not-a-token-program' };

function unreadable(account: Partial<TokenAccount> & { address: Address; program: TokenProgramKind; lamports: Lamports | null }, reason: UnreadableReason): TokenAccount {
  return {
    mint: null,
    owner: null,
    amount: null,
    decimals: null,
    delegate: null,
    delegatedAmount: null,
    closeAuthority: null,
    frozen: false,
    isNative: false,
    accountExtensions: [],
    mintExtensions: [],
    mintAuthorities: null,
    display: null,
    flags: [],
    ...account,
    condition: { kind: 'unreadable', reason },
    explanation: UNREADABLE_TEXT[reason],
  };
}

const unknownIds = (list: readonly (AccountExtensionData | MintExtensionData)[]): number[] => list.flatMap((e) => (e.kind === 'unknown' ? [e.typeId] : []));

function flagsOf(account: readonly AccountExtensionData[], mintList: readonly MintExtensionData[]): AccountFlag[] {
  const flags: AccountFlag[] = [];
  if (account.some((e) => e.kind === 'cpiGuard' && e.locked)) flags.push({ kind: 'cpi-guard', reason: FLAG_TEXT.cpiGuard });
  for (const e of mintList) {
    if (e.kind === 'permanentDelegate' && e.delegate !== null) flags.push({ kind: 'permanent-delegate', delegate: address(e.delegate), reason: FLAG_TEXT.permanentDelegate });
    if (e.kind === 'permissionedBurn' && e.authority !== null) flags.push({ kind: 'permissioned-burn', authority: address(e.authority), reason: FLAG_TEXT.permissionedBurn });
    if (e.kind === 'confidentialMintBurn') flags.push({ kind: 'confidential-mint-burn', reason: FLAG_TEXT.confidentialMintBurn });
  }
  if (account.some((e) => (e.kind === 'confidentialTransferAccount' || e.kind === 'confidentialTransferFeeAmount') && !e.closable)) {
    flags.push({ kind: 'confidential-balance', reason: FLAG_TEXT.confidentialBalance });
  }
  return flags;
}

/** Classifies one token account against its mint. `wallet` is the owner the query was for. */
export function classifyTokenAccount(input: {
  readonly pubkey: string;
  readonly program: TokenProgramKind;
  readonly chain: RawChainAccount;
  readonly wallet: string;
  readonly mintRead: (mintAddress: string) => MintRead;
  readonly nowMs: EpochMs;
}): TokenAccount {
  const { pubkey, program, chain, wallet, nowMs } = input;
  const base = { address: address(pubkey), program, lamports: chain.lamports === null ? null : lamports(chain.lamports) };
  if (tokenProgramOf(chain.owner) !== program) return unreadable(base, 'wrong-program');
  const decoded = decodeTokenAccountData(chain.data, program);
  if (!decoded.ok) return unreadable(base, 'malformed-account');
  const raw = decoded.value;
  if (raw.owner !== wallet) return unreadable(base, 'wrong-owner');
  if (chain.lamports === null) return unreadable(base, 'inexact-number');
  const read = input.mintRead(raw.mint);
  // CloseAccount takes no mint (deployed Token and Token-2022), so an empty account whose mint was closed can still be closed.
  // Only a Token-2022 mint can be closed; a classic mint that is not found is a bad read.
  const mintClosed = !read.ok && read.reason === 'missing' && program === 'token-2022' && raw.amount === 0n && raw.nativeReserve === null;
  if (!read.ok && !mintClosed) return unreadable(base, read.reason === 'missing' ? 'mint-missing' : read.reason === 'not-a-token-program' ? 'mint-program-mismatch' : 'malformed-mint');
  if (read.ok && read.mint.program !== program) return unreadable(base, 'mint-program-mismatch');
  const mintData = read.ok ? read.mint : null;
  const mintExtensions = mintData?.extensions ?? [];
  const frozen = raw.state === 'frozen';
  const closeAuthority = raw.closeAuthority;
  const common = {
    ...base,
    mint: mint(raw.mint),
    owner: address(raw.owner),
    amount: baseUnits(raw.amount),
    decimals: mintData?.decimals ?? null,
    delegate: raw.delegate === null ? null : address(raw.delegate),
    delegatedAmount: baseUnits(raw.delegatedAmount),
    closeAuthority: closeAuthority === null ? null : address(closeAuthority),
    frozen,
    isNative: raw.nativeReserve !== null,
    accountExtensions: raw.extensions,
    mintExtensions,
    mintAuthorities: mintData === null ? null : { mint: mintData.mintAuthority !== null, freeze: mintData.freezeAuthority !== null, mintByProgram: mintData.mintByProgram },
    flags: flagsOf(raw.extensions, mintExtensions),
  };
  const display: DisplayAmount | null = mintData === null ? null : displayAmount(raw.amount, mintData.decimals, mintExtensions, nowMs);

  const unknownAccount = unknownIds(raw.extensions);
  const unknownMint = unknownIds(mintExtensions);
  if (unknownAccount.length > 0 || unknownMint.length > 0) {
    const where = unknownAccount.length > 0 && unknownMint.length > 0 ? 'both' : unknownAccount.length > 0 ? 'account' : 'mint';
    return { ...common, display, condition: { kind: 'unknown-extension', where, typeIds: [...unknownAccount, ...unknownMint] }, explanation: CONDITION_TEXT.unknownExtension(where) };
  }

  if (raw.amount === 0n) {
    const reasons: EmptyBlockedReason[] = [];
    if (raw.extensions.some((e) => e.kind === 'transferFeeAmount' && e.withheldAmount > 0n)) reasons.push('withheld-fees');
    if (closeAuthority !== null && closeAuthority !== raw.owner) reasons.push('foreign-close-authority');
    if (common.flags.some((f) => f.kind === 'confidential-balance')) reasons.push('confidential-balance');
    if (reasons.length > 0) {
      return { ...common, display, condition: { kind: 'empty-blocked', reasons }, explanation: `${reasons.map((r) => CONDITION_TEXT.emptyBlocked[r]).join('; ')}.` };
    }
    const gone = mintClosed ? CONDITION_TEXT.mintGone : null;
    if (frozen) return { ...common, display, condition: { kind: 'frozen-empty' }, explanation: gone ?? CONDITION_TEXT.frozenEmpty };
    return { ...common, display, condition: { kind: 'closable-empty' }, explanation: gone ?? (raw.nativeReserve !== null ? CONDITION_TEXT.emptyWrappedSol : CONDITION_TEXT.empty) };
  }
  if (frozen) return { ...common, display, condition: { kind: 'frozen-holding' }, explanation: CONDITION_TEXT.frozenHolding };
  // A pause blocks transfer and burn but not close (the close instruction does not read the mint), so empty accounts are unaffected.
  if (mintExtensions.some((e) => e.kind === 'pausable' && e.paused)) return { ...common, display, condition: { kind: 'paused-holding' }, explanation: CONDITION_TEXT.pausedHolding };
  const nonTransferable = mintExtensions.some((e) => e.kind === 'nonTransferable') || raw.extensions.some((e) => e.kind === 'nonTransferableAccount');
  if (nonTransferable) return { ...common, display, condition: { kind: 'non-transferable' }, explanation: CONDITION_TEXT.nonTransferable };
  return { ...common, display, condition: { kind: 'holding' }, explanation: raw.nativeReserve !== null ? CONDITION_TEXT.wrappedSol : CONDITION_TEXT.holding };
}

// ---- the whole wallet -----------------------------------------------------------------------------------------------

export type OwnerKind = 'wallet' | 'unfunded' | 'program-owned';

export interface PageInfo {
  readonly program: TokenProgramKind;
  readonly pages: number;
  readonly slots: readonly number[];
  /** A page held an address not above every address of the pages before it, which the cursor order rules out. */
  readonly outOfOrder: boolean;
  /** The cap was reached and the provider still had more: the rest of this program's accounts are not in the reading. */
  readonly truncated: boolean;
}

export interface WalletReading {
  readonly owner: Address;
  readonly ownerKind: OwnerKind;
  /** The wallet's own SOL balance; null when it could not be read exactly. */
  readonly solLamports: Lamports | null;
  readonly readAt: EpochMs;
  readonly accounts: readonly TokenAccount[];
  readonly pages: readonly PageInfo[];
  /** False when the pages contradict each other (an address out of cursor order, or twice). Pages are never a snapshot: their slots differ in any case. */
  readonly consistent: boolean;
  /** Addresses the provider returned more than once (the list shifted under the cursor); each is kept once. */
  readonly duplicates: number;
  readonly counts: ReadingCounts;
  /** Plain sentences the screen shows: a read-only wallet, a partial read. */
  readonly notices: readonly string[];
}

export interface ReadingCounts {
  readonly total: number;
  readonly byProgram: Readonly<Record<TokenProgramKind, number>>;
  readonly byCondition: Readonly<Record<AccountCondition['kind'], number>>;
  /** Accounts with a zero token balance (whatever their condition). */
  readonly zeroBalance: number;
  readonly frozen: number;
  /** Accounts that carry withheld transfer fees above zero. */
  readonly withheldFees: number;
  /** Accounts with a close authority set. */
  readonly closeAuthorities: number;
  readonly nativeSol: number;
}

const CONDITIONS: readonly AccountCondition['kind'][] = ['closable-empty', 'frozen-empty', 'empty-blocked', 'holding', 'frozen-holding', 'paused-holding', 'non-transferable', 'unknown-extension', 'unreadable'];

export function countAccounts(accounts: readonly TokenAccount[]): ReadingCounts {
  const byCondition = Object.fromEntries(CONDITIONS.map((k) => [k, 0])) as Record<AccountCondition['kind'], number>;
  const byProgram: Record<TokenProgramKind, number> = { token: 0, 'token-2022': 0 };
  for (const a of accounts) {
    byCondition[a.condition.kind] += 1;
    byProgram[a.program] += 1;
  }
  return {
    total: accounts.length,
    byProgram,
    byCondition,
    zeroBalance: accounts.filter((a) => a.amount === 0n).length,
    frozen: accounts.filter((a) => a.frozen).length,
    withheldFees: accounts.filter((a) => a.accountExtensions.some((e) => e.kind === 'transferFeeAmount' && e.withheldAmount > 0n)).length,
    closeAuthorities: accounts.filter((a) => a.closeAuthority !== null).length,
    nativeSol: accounts.filter((a) => a.isNative).length,
  };
}

/** How many accounts are worked on between two places where the page may be given a turn. */
export const ACCOUNTS_PER_STEP = 250;

/** Accounts classified, of the accounts read. */
export interface ReadingProgress {
  readonly done: number;
  readonly total: number;
}

/** The distinct mint addresses of a set of raw token accounts, in first-seen order (what must be read next). Accounts that do not decode have none. */
export function* mintSteps(accounts: readonly { readonly program: TokenProgramKind; readonly chain: RawChainAccount }[]): Generator<ReadingProgress, string[], void> {
  const seen = new Set<string>();
  for (const [n, { program, chain }] of accounts.entries()) {
    if (n % ACCOUNTS_PER_STEP === 0) yield { done: 0, total: accounts.length };
    const decoded = decodeTokenAccountData(chain.data, program);
    if (decoded.ok) seen.add(decoded.value.mint);
  }
  return [...seen];
}
export const mintsOf = (accounts: readonly { readonly program: TokenProgramKind; readonly chain: RawChainAccount }[]): string[] => runToEnd(mintSteps(accounts));

export interface ReadingInput {
  readonly owner: string;
  /** The wallet's own account; null when it does not exist (never funded). */
  readonly ownerAccount: RawChainAccount | null;
  readonly tokenAccounts: readonly { readonly program: TokenProgramKind; readonly pubkey: string; readonly chain: RawChainAccount }[];
  /** Mint accounts by address; an address with no entry, or null, was not found. */
  readonly mints: ReadonlyMap<string, RawChainAccount | null>;
  readonly pages: readonly PageInfo[];
  readonly nowMs: EpochMs;
}

/** Builds the reading of a wallet from what the RPC returned, in steps. */
export function* readingSteps(input: ReadingInput): Generator<ReadingProgress, WalletReading, void> {
  const { nowMs } = input;
  const mintCache = new Map<string, MintRead>();
  const mintRead = (mintAddress: string): MintRead => {
    const cached = mintCache.get(mintAddress);
    if (cached) return cached;
    const chain = input.mints.get(mintAddress);
    let result: MintRead;
    if (!chain) result = { ok: false, reason: 'missing' };
    else {
      const program = tokenProgramOf(chain.owner);
      // SOL sent to a closed mint's address leaves an empty System account there: the mint is still gone.
      if (chain.owner === PROGRAM_IDS.system && chain.data.length === 0) result = { ok: false, reason: 'missing' };
      else if (program === null) result = { ok: false, reason: 'not-a-token-program' };
      else {
        const decoded = decodeMintData(chain.data, program);
        result = decoded.ok ? { ok: true, mint: decoded.value } : { ok: false, reason: decoded.reason };
      }
    }
    mintCache.set(mintAddress, result);
    return result;
  };

  const seen = new Set<string>();
  let duplicates = 0;
  const accounts: TokenAccount[] = [];
  for (const [n, entry] of input.tokenAccounts.entries()) {
    if (n % ACCOUNTS_PER_STEP === 0) yield { done: n, total: input.tokenAccounts.length };
    if (seen.has(entry.pubkey)) {
      duplicates += 1;
      continue;
    }
    seen.add(entry.pubkey);
    accounts.push(classifyTokenAccount({ pubkey: entry.pubkey, program: entry.program, chain: entry.chain, wallet: input.owner, mintRead, nowMs }));
  }

  const ownerAccount = input.ownerAccount;
  const ownerKind: OwnerKind = ownerAccount === null ? 'unfunded' : ownerAccount.owner === PROGRAM_IDS.system ? 'wallet' : 'program-owned';
  const solLamports: Lamports | null = ownerAccount === null ? lamports(0n) : ownerAccount.lamports === null ? null : lamports(ownerAccount.lamports);
  const consistent = input.pages.every((p) => !p.outOfOrder);
  const notices: string[] = [];
  if (ownerKind === 'program-owned') notices.push(WALLET_NOTICE.programOwned);
  for (const p of input.pages) if (p.truncated) notices.push(WALLET_NOTICE.truncated[p.program]);
  if (!consistent) notices.push(WALLET_NOTICE.changed);
  const inexact = accounts.filter((a) => a.condition.kind === 'unreadable' && a.condition.reason === 'inexact-number').length;
  if (inexact > 0) notices.push(WALLET_NOTICE.inexactAccounts(inexact));
  if (solLamports === null) notices.push(WALLET_NOTICE.inexactBalance);

  return {
    owner: address(input.owner),
    ownerKind,
    solLamports,
    readAt: nowMs,
    accounts,
    pages: input.pages,
    consistent,
    duplicates,
    counts: countAccounts(accounts),
    notices,
  };
}

/** The same, without stopping. */
export const buildWalletReading = (input: ReadingInput): WalletReading => runToEnd(readingSteps(input));
