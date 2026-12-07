// R1.8: the browser's storage, broadcast channel and Web Locks, as the executor takes them. Any of them may be missing or refuse
// (private mode, blocked site data, an embedded view): storage then throws where the record catches it, the others are null.
import type { RecordStore, TabChannel } from '@core/run-record';

import type { TabLocks } from './executor';

export interface BrowserScope {
  readonly localStorage?: Storage;
  readonly BroadcastChannel?: typeof BroadcastChannel;
  readonly navigator?: { readonly locks?: LockManager };
}

export function browserStore(scope: BrowserScope = globalThis): { readonly storage: RecordStore; readonly channel: TabChannel | null; readonly tabLocks: TabLocks | null } {
  // Looked up at each use: reading the property itself throws when site data is blocked.
  const local = (): Storage => {
    const storage = scope.localStorage;
    if (!storage) throw new Error('no storage');
    return storage;
  };
  const storage: RecordStore = {
    getItem: (key) => local().getItem(key),
    setItem: (key, value) => local().setItem(key, value),
    removeItem: (key) => local().removeItem(key),
  };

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

  return { storage, channel, tabLocks };
}
