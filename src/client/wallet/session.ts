// R1.6: the wallet session (planning/R16_DESIGN.md). Headless, over the Wallet Standard: who is connected, whether it may act on the
// address being viewed, and signing, which keeps only what passes the comparison with what was prepared. It never sends. The
// registry is injected (browser-registry.ts is the real one). Sentences are provisional copy; wallet names are untrusted text.
import type { Wallet, WalletAccount } from '@wallet-standard/base';
import { StandardConnect, StandardDisconnect, StandardEvents, type StandardConnectFeature, type StandardDisconnectFeature, type StandardEventsFeature } from '@wallet-standard/features';

import { isAddress } from '@core/address';
import { checkSignedAgainstPrepared, decodeTransaction, DecodeError, signatureProblem, SolanaSignTransaction, type ChainLookupTables, type Purpose, type SolanaSignTransactionFeature, type SolanaSignTransactionInput } from '@core/solana';
import { sanitizeUntrusted, type UntrustedText } from '@core/untrusted-text';
import type { OwnerKind } from '@core/wallet-reading';

export interface WalletRegistry {
  get(): readonly Wallet[];
  on(event: 'register' | 'unregister', listener: () => void): () => void;
}

/** The wallets this app names (SPEC 4.1). A label, not a proof: any wallet can call itself anything. */
const SUPPORTED_NAMES: ReadonlySet<string> = new Set(['Phantom', 'Solflare', 'Backpack']);
/** `solana:mainnet` is the Wallet Standard's name; the others are forms some wallets use (CAIP-2 is the genesis hash, cut to 32). */
const MAINNET_CHAINS: ReadonlySet<string> = new Set(['solana:mainnet', 'solana:mainnet-beta', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp']);

export interface WalletOption {
  /** What `connect` takes. */
  readonly id: string;
  readonly name: UntrustedText;
  readonly supported: boolean;
}

export type Problem = 'no-account' | 'wrong-chain' | 'cannot-sign';
export type DisconnectNotice = 'declined' | 'connect-failed' | 'locked-or-removed';

export type SessionState =
  | { readonly status: 'disconnected'; readonly wallets: readonly WalletOption[]; readonly notice: DisconnectNotice | null }
  | { readonly status: 'connecting'; readonly wallets: readonly WalletOption[]; readonly wallet: string }
  | { readonly status: 'unusable'; readonly wallets: readonly WalletOption[]; readonly wallet: string; readonly problem: Problem; readonly explanation: string }
  | {
      readonly status: 'connected';
      readonly wallets: readonly WalletOption[];
      readonly wallet: string;
      readonly address: string;
      /** Every Solana account the wallet shares; `select` picks one. */
      readonly addresses: readonly string[];
      /** `batch` until the wallet is seen to sign fewer than it was asked: the standard offers no way to ask beforehand. */
      readonly signing: 'batch' | 'one-at-a-time';
    };

export type Permission = { readonly allowed: true } | { readonly allowed: false; readonly reason: 'not-connected' | 'unusable' | 'another-address' | 'program-owned'; readonly explanation: string };

export interface ViewedWallet {
  readonly address: string;
  /** From the wallet reading. */
  readonly ownerKind: OwnerKind;
}

export interface Prepared {
  /** The unsigned transaction, exactly as the wallet is to see it. */
  readonly bytes: Uint8Array;
  readonly purpose: Purpose;
  /** Read from the chain, for a transaction that uses lookup tables. */
  readonly tables?: ChainLookupTables;
}

export type SignRefusal = 'not-allowed' | 'declined' | 'wallet-failed' | 'changed' | 'bad-signature' | 'account-changed';
export type SignResult =
  | { readonly kind: 'signed'; readonly transactions: readonly Uint8Array[] }
  /** Nothing of the batch is kept. `details` are our own codes. */
  | { readonly kind: 'refused'; readonly reason: SignRefusal; readonly explanation: string; readonly details: readonly string[] };

const PROBLEM: Record<Problem, string> = {
  'no-account': 'This wallet shared no Solana account.',
  'wrong-chain': 'This wallet account is not on Solana mainnet, and this app works on mainnet only.',
  'cannot-sign': 'This wallet cannot sign the kind of transaction this app builds.',
};
const REFUSED: Record<SignRefusal, string> = {
  'not-allowed': 'This wallet cannot act on the address you are looking at.',
  declined: 'You declined in your wallet. Nothing was sent.',
  'wallet-failed': 'Your wallet could not sign. Nothing was sent.',
  changed: 'Your wallet changed the transaction in a way this app does not accept. Nothing was sent.',
  'bad-signature': 'The signature that came back is not valid for this wallet. Nothing was sent.',
  'account-changed': 'The wallet or account changed while it was signing, so what came back was discarded. Nothing was sent.',
};

type SignFeature = SolanaSignTransactionFeature[typeof SolanaSignTransaction];
const feature = <T>(wallet: Wallet, name: string): T | undefined => (wallet.features as Readonly<Record<string, unknown>>)[name] as T | undefined;
const isSolanaWallet = (w: Wallet): boolean => feature(w, StandardConnect) !== undefined && (w.chains.some((c) => c.startsWith('solana:')) || feature(w, SolanaSignTransaction) !== undefined);
const chainsOf = (wallet: Wallet, account: WalletAccount): readonly string[] => (account.chains.length > 0 ? account.chains : wallet.chains);
const solanaAccounts = (wallet: Wallet, accounts: readonly WalletAccount[]): WalletAccount[] => accounts.filter((a) => isAddress(a.address) && chainsOf(wallet, a).some((c) => c.startsWith('solana:')));

/** A wallet's way of saying no (EIP-1193's 4001, which Solana wallets use too), as against failing. */
const declined = (error: unknown): boolean => {
  const { code, message } = (typeof error === 'object' && error !== null ? error : {}) as { code?: unknown; message?: unknown };
  return code === 4001 || (typeof message === 'string' && /reject|declin|denied|cancel/i.test(message));
};

export interface WalletSession {
  getState(): SessionState;
  subscribe(listener: (state: SessionState) => void): () => void;
  /** `prefer`: the address to take if the wallet shares several (the one being viewed). */
  connect(id: string, prefer?: string): Promise<void>;
  select(address: string): void;
  disconnect(): Promise<void>;
  mayAct(viewed: ViewedWallet): Permission;
  /** Asks the wallet to sign, and returns the signed bytes only if every one passes. Never retries a refusal or a failure. */
  sign(prepared: readonly Prepared[], viewed: ViewedWallet): Promise<SignResult>;
  dispose(): void;
}

export function createWalletSession(registry: WalletRegistry): WalletSession {
  const listeners = new Set<(state: SessionState) => void>();
  let wallet: Wallet | null = null;
  let account: WalletAccount | null = null;
  let unwatch: (() => void) | null = null;
  /** Counts every change of wallet or account: a result that was asked for under an older one is dropped. */
  let generation = 0;

  const options = (): WalletOption[] =>
    registry
      .get()
      .filter(isSolanaWallet)
      .map((w) => ({ id: w.name, name: sanitizeUntrusted(w.name, 64), supported: SUPPORTED_NAMES.has(w.name) }))
      .sort((a, b) => (a.supported === b.supported ? 0 : a.supported ? -1 : 1));
  let state: SessionState = { status: 'disconnected', wallets: options(), notice: null };
  const set = (next: SessionState) => {
    state = next;
    for (const listener of listeners) listener(state);
  };

  const drop = (notice: DisconnectNotice | null) => {
    generation += 1;
    unwatch?.();
    unwatch = null;
    wallet = null;
    account = null;
    set({ status: 'disconnected', wallets: options(), notice });
  };

  /** From the accounts a wallet shares to the state they mean. */
  function take(w: Wallet, accounts: readonly WalletAccount[], prefer: string | undefined, signing: 'batch' | 'one-at-a-time'): void {
    const solana = solanaAccounts(w, accounts);
    const chosen = solana.find((a) => a.address === prefer) ?? solana[0];
    const sign = feature<SignFeature>(w, SolanaSignTransaction);
    const problem: Problem | null = !chosen
      ? 'no-account'
      : !sign || !sign.supportedTransactionVersions.includes(0) || (chosen.features.length > 0 && !chosen.features.includes(SolanaSignTransaction))
        ? 'cannot-sign'
        : !chainsOf(w, chosen).some((c) => MAINNET_CHAINS.has(c))
          ? 'wrong-chain'
          : null;
    wallet = w;
    account = problem === null ? (chosen ?? null) : null;
    if (problem !== null || !chosen) set({ status: 'unusable', wallets: options(), wallet: w.name, problem: problem ?? 'no-account', explanation: PROBLEM[problem ?? 'no-account'] });
    else set({ status: 'connected', wallets: options(), wallet: w.name, address: chosen.address, addresses: solana.map((a) => a.address), signing });
  }

  const watch = (w: Wallet) => {
    unwatch =
      feature<StandardEventsFeature[typeof StandardEvents]>(w, StandardEvents)?.on('change', () => {
        const current = account?.address;
        const shared = solanaAccounts(w, w.accounts);
        if (shared.length === 0) return drop('locked-or-removed');
        if (shared.some((a) => a.address === current)) {
          // The same account: take it again, in case what it can do changed.
          take(w, w.accounts, current, state.status === 'connected' ? state.signing : 'batch');
        } else {
          generation += 1; // the user switched accounts in the wallet
          take(w, w.accounts, undefined, 'batch');
        }
      }) ?? null;
  };

  const unregister = [
    registry.on('register', () => set({ ...state, wallets: options() })),
    registry.on('unregister', () => {
      if (wallet && !registry.get().includes(wallet)) drop('locked-or-removed');
      else set({ ...state, wallets: options() });
    }),
  ];

  function mayAct(viewed: ViewedWallet): Permission {
    const no = (reason: Exclude<Permission, { allowed: true }>['reason'], explanation: string): Permission => ({ allowed: false, reason, explanation });
    if (viewed.ownerKind === 'program-owned') return no('program-owned', 'This address is controlled by a program, not a key, so it cannot sign here. It is shown read-only.');
    if (state.status === 'unusable') return no('unusable', state.explanation);
    if (state.status !== 'connected') return no('not-connected', 'Connect the wallet you are looking at to act on it.');
    if (state.address !== viewed.address) return no('another-address', 'The connected wallet is a different address from the one on screen. Switch accounts in your wallet, or view the connected address.');
    return { allowed: true };
  }

  const refused = (reason: SignRefusal, details: readonly string[] = []): SignResult => ({ kind: 'refused', reason, explanation: REFUSED[reason], details });

  async function sign(prepared: readonly Prepared[], viewed: ViewedWallet): Promise<SignResult> {
    const permission = mayAct(viewed);
    if (!permission.allowed) return refused('not-allowed', [permission.reason]);
    const signer = account;
    const using = wallet;
    if (!signer || !using || prepared.length === 0) return refused('not-allowed', ['nothing-to-sign']);
    const ours = prepared.map((p) => decodeTransaction(p.bytes, p.tables));
    if (ours.some((t) => t.feePayer !== signer.address)) return refused('not-allowed', ['another-fee-payer']);

    const asked = generation;
    const method = feature<SignFeature>(using, SolanaSignTransaction) as SignFeature;
    const chain = chainsOf(using, signer).find((c): c is 'solana:mainnet' => MAINNET_CHAINS.has(c)) ?? 'solana:mainnet';
    const inputs: SolanaSignTransactionInput[] = prepared.map((p) => ({ account: signer, transaction: p.bytes, chain }));
    const returned: Uint8Array[] = [];
    try {
      // All at once; a wallet that signs only some is asked for the rest one at a time.
      for (let next = inputs; next.length > 0; next = inputs.slice(returned.length, returned.length + 1)) {
        const outputs = await method.signTransaction(...next);
        if (generation !== asked) return refused('account-changed');
        if (outputs.length === 0 || outputs.length > next.length) return refused('wallet-failed', ['wrong-count']);
        returned.push(...outputs.map((o) => o.signedTransaction));
        if (outputs.length < next.length && state.status === 'connected') set({ ...state, signing: 'one-at-a-time' });
        if (returned.length === inputs.length) break;
      }
    } catch (error) {
      if (generation !== asked) return refused('account-changed');
      return refused(declined(error) ? 'declined' : 'wallet-failed');
    }

    for (const [i, signed] of returned.entries()) {
      const p = prepared[i] as Prepared;
      let decoded;
      try {
        decoded = decodeTransaction(signed, p.tables);
      } catch (error) {
        if (error instanceof DecodeError) return refused('changed', ['undecodable']);
        throw error;
      }
      const verdict = checkSignedAgainstPrepared(ours[i] as (typeof ours)[number], decoded, p.purpose);
      if (!verdict.ok) return refused('changed', [...new Set(verdict.violations.map((v) => v.code))]);
      const problem = await signatureProblem(signed, signer.address);
      if (problem !== null) return refused('bad-signature', [problem]);
    }
    return generation === asked ? { kind: 'signed', transactions: returned } : refused('account-changed');
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async connect(id, prefer) {
      const target = registry.get().find((w) => w.name === id && isSolanaWallet(w));
      if (!target) return drop('connect-failed');
      drop(null);
      const asked = generation;
      set({ status: 'connecting', wallets: options(), wallet: target.name });
      try {
        const { accounts } = await (feature<StandardConnectFeature[typeof StandardConnect]>(target, StandardConnect) as StandardConnectFeature[typeof StandardConnect]).connect();
        if (generation !== asked) return; // another connect or a disconnect came first
        watch(target);
        take(target, accounts.length > 0 ? accounts : target.accounts, prefer, 'batch');
      } catch (error) {
        if (generation === asked) drop(declined(error) ? 'declined' : 'connect-failed');
      }
    },
    select(address) {
      if (!wallet || state.status !== 'connected' || address === state.address || !state.addresses.includes(address)) return;
      generation += 1;
      take(wallet, wallet.accounts, address, state.signing);
    },
    async disconnect() {
      const leaving = wallet;
      drop(null);
      if (!leaving) return;
      try {
        await feature<StandardDisconnectFeature[typeof StandardDisconnect]>(leaving, StandardDisconnect)?.disconnect();
      } catch {
        // Our side is already disconnected; the wallet's own state is its business.
      }
    },
    mayAct,
    sign,
    dispose() {
      unwatch?.();
      for (const off of unregister) off();
      listeners.clear();
    },
  };
}
