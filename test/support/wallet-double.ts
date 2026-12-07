// A TEST DOUBLE of a Wallet Standard wallet and of the page's registry. It is not a wallet: it holds no key of its own and signs
// only with the published RFC 8032 test vectors (test/support/signing.ts). What a real wallet does is observed in R1.10.
import type { Wallet, WalletAccount } from '@wallet-standard/base';

import type { WalletRegistry } from '@client/wallet/session';
import { bytesOfAddress } from '@core/solana';

import { signerAddress, signWith } from './signing';

export interface SignRequest {
  readonly transaction: Uint8Array;
  readonly chain?: string;
}

export interface DoubleOptions {
  readonly name?: string;
  readonly addresses?: readonly string[];
  readonly chains?: readonly string[];
  readonly versions?: readonly (0 | 'legacy')[];
  readonly canSign?: boolean;
  /** What `standard:connect` throws. */
  readonly connectError?: unknown;
  /** Replaces signing: what the wallet returns for one call. */
  readonly sign?: (inputs: readonly SignRequest[], call: number) => Promise<{ signedTransaction: Uint8Array }[]>;
}

export const signedByOne = (inputs: readonly SignRequest[]) => Promise.resolve(inputs.map((i) => ({ signedTransaction: signWith('one', i.transaction) })));

export function walletDouble(options: DoubleOptions = {}) {
  const chains = options.chains ?? ['solana:mainnet', 'solana:devnet'];
  const account = (address: string): WalletAccount => ({ address, publicKey: bytesOfAddress(address), chains: chains as WalletAccount['chains'], features: options.canSign === false ? [] : ['solana:signTransaction'] });
  let accounts = (options.addresses ?? [signerAddress('one')]).map(account);
  const listeners = new Set<(change: unknown) => void>();
  const calls: (readonly SignRequest[])[] = [];
  let disconnected = 0;
  const wallet: Wallet = {
    version: '1.0.0',
    name: options.name ?? 'Phantom',
    icon: 'data:image/svg+xml;base64,AAAA',
    chains: chains as Wallet['chains'],
    get accounts() {
      return accounts;
    },
    features: {
      'standard:connect': {
        version: '1.0.0',
        connect: async () => {
          if (options.connectError !== undefined) throw options.connectError;
          return { accounts };
        },
      },
      'standard:disconnect': { version: '1.0.0', disconnect: async () => void (disconnected += 1) },
      'standard:events': {
        version: '1.0.0',
        on: (_event: 'change', listener: (change: unknown) => void) => {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
      },
      ...(options.canSign === false
        ? {}
        : {
            'solana:signTransaction': {
              version: '1.0.0',
              supportedTransactionVersions: options.versions ?? ['legacy', 0],
              signTransaction: (...inputs: SignRequest[]) => {
                calls.push(inputs);
                return (options.sign ?? signedByOne)(inputs, calls.length);
              },
            },
          }),
    },
  };
  return {
    wallet,
    calls,
    watchers: () => listeners.size,
    disconnects: () => disconnected,
    /** The user switches or locks accounts inside the wallet. */
    share(addresses: readonly string[]) {
      accounts = addresses.map(account);
      for (const listener of listeners) listener({ accounts });
    },
  };
}

export function registryDouble(initial: readonly Wallet[]) {
  let wallets = [...initial];
  const listeners = { register: new Set<() => void>(), unregister: new Set<() => void>() };
  const registry: WalletRegistry = {
    get: () => wallets,
    on: (event, listener) => {
      listeners[event].add(listener);
      return () => void listeners[event].delete(listener);
    },
  };
  return {
    registry,
    add(w: Wallet) {
      wallets = [...wallets, w];
      for (const l of listeners.register) l();
    },
    remove(w: Wallet) {
      wallets = wallets.filter((x) => x !== w);
      for (const l of listeners.unregister) l();
    },
  };
}
