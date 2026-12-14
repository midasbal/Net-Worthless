'use client';

// The app moved from `/` to `/check`. A link made before (`/#<address>`) still works: a fragment that is an address is carried
// over unchanged. The fragment never reaches a server, before or after. Any other fragment (a section of this page) stays.
import { useEffect } from 'react';

import { isAddress } from '@core/address';
import { CHECK_PATH } from '@core/constants';

/** Where a fragment on `/` belongs: the app, when it is an address; nowhere else (null) otherwise. */
export const appAddressFor = (hash: string): string | null => (hash.startsWith('#') && isAddress(hash.slice(1)) ? `${CHECK_PATH}${hash}` : null);

export function FragmentForward() {
  useEffect(() => {
    const forward = () => {
      const to = appAddressFor(window.location.hash);
      if (to !== null) window.location.replace(to);
    };
    forward();
    window.addEventListener('hashchange', forward);
    return () => window.removeEventListener('hashchange', forward);
  }, []);
  return null;
}
