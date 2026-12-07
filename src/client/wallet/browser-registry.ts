// The Wallet Standard registry of the page: wallet extensions announce themselves to it (R1.6). Browser only.
import { getWallets } from '@wallet-standard/app';

import type { WalletRegistry } from './session';

export function browserRegistry(): WalletRegistry {
  const wallets = getWallets();
  return { get: () => wallets.get(), on: (event, listener) => wallets.on(event, listener) };
}
