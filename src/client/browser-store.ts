// R1.8, R5.1: the browser's storage, session storage, broadcast channel and Web Locks, as the executor takes them. Any may be missing or refuse
// (private mode, blocked site data, an embedded view): storage then throws where the record catches it, the others are null.
import type { RecordStore, TabChannel } from '@core/run-record';

import type { TabLocks } from './executor';

export interface BrowserScope {
  readonly localStorage?: Storage;
  readonly sessionStorage?: Storage;
  readonly BroadcastChannel?: typeof BroadcastChannel;
  readonly navigator?: { readonly locks?: LockManager };
}

export function browserStore(scope: BrowserScope = globalThis): { readonly storage: RecordStore; readonly receipts: RecordStore; readonly channel: TabChannel | null; readonly tabLocks: TabLocks | null } {
  // Looked up at each use: reading the property itself throws when site data is blocked.
  const over = (name: 'localStorage' | 'sessionStorage'): RecordStore => {
    const found = (): Storage => {
      const storage = scope[name];
      if (!storage) throw new Error('no storage');
      return storage;
    };
    return { getItem: (key) => found().getItem(key), setItem: (key, value) => found().setItem(key, value), removeItem: (key) => found().removeItem(key) };
  };
  const storage = over('localStorage');
  // The receipt's list lives and ends with the tab (planning/R51_DESIGN.md).
  const receipts = over('sessionStorage');

  let channel: TabChannel | null = null;
  try {
    const Channel = scope.BroadcastChannel;
    if (Channel) {
      const broadcast = new Channel('net-worthless.locks');
      channel = {
        post: (message) => broadcast.postMessage(message),
        listen: (handler) => {
          broadcast.onmessage = (event) => handler(event.data);
        },
      };
    }
  } catch {
    channel = null;
  }

  let tabLocks: TabLocks | null = null;
  try {
    const locks = scope.navigator?.locks;
    if (locks) tabLocks = { tryHold: (name, work, busy) => locks.request(name, { ifAvailable: true }, (lock) => (lock ? work() : busy())) };
  } catch {
    tabLocks = null;
  }

  return { storage, receipts, channel, tabLocks };
}
