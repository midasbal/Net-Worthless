'use client';

// What the header and the wallet view both need to know of the connected wallet. Nothing of the wallet code is imported here:
// it arrives, once, when a visitor asks to connect (or a run has to be resumed).
import { useSyncExternalStore } from 'react';

import type { SessionState, WalletSession } from '@client/wallet/session';

export interface WalletStore {
  /** Null until the wallet code has been loaded. */
  readonly session: SessionState | null;
  /** The wallet list is open; `prefer` is the address to take if a wallet shares several. */
  readonly picker: { readonly prefer: string | undefined } | null;
}

let current: WalletStore = { session: null, picker: null };
const listeners = new Set<() => void>();
const set = (next: Partial<WalletStore>) => {
  current = { ...current, ...next };
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const SERVER: WalletStore = { session: null, picker: null };

export const useWallet = (): WalletStore => useSyncExternalStore(subscribe, () => current, () => SERVER);

let loading: Promise<WalletSession> | null = null;
let loaded: WalletSession | null = null;

/** The page's one wallet session. Throws if its code does not arrive; asking again tries again. */
export function loadSession(): Promise<WalletSession> {
  loading ??= import('./session-entry').then(
    ({ startSession }) => {
      loaded = startSession();
      loaded.subscribe((session) => set({ session }));
      set({ session: loaded.getState() });
      return loaded;
    },
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}
/** The session, once loaded. */
export const session = (): WalletSession | null => loaded;

export const openPicker = (prefer?: string): void => set({ picker: { prefer } });
export const closePicker = (): void => set({ picker: null });
