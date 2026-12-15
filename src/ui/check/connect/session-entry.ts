// The wallet code, one module: the Wallet Standard registry of the page and the session over it.
import { browserRegistry } from '@client/wallet/browser-registry';
import { createWalletSession, type WalletSession } from '@client/wallet/session';

export { Picker } from './Picker';

export const startSession = (): WalletSession => createWalletSession(browserRegistry());
