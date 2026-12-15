// TEMPORARY: the builder will give the header's design. Until then: the wordmark, and the way to the app.
import Link from 'next/link';
import type { ReactNode } from 'react';

import { CHECK_PATH } from '@core/constants';
import { SITE } from '@core/copy/site';

import { Wordmark } from './Wordmark';

/** `action`: what stands at the header's end; by default, the way to the app. */
export function Header({ action }: { readonly action?: ReactNode } = {}) {
  return (
    <header className="site-header">
      <a className="skip" href="#main">
        {SITE.skip}
      </a>
      <Link className="wm-link" href="/">
        <Wordmark />
      </Link>
      <div className="site-end">
        <Link className="site-docs" href="/docs/introduction">
          {SITE.docs}
        </Link>
        {action ?? (
          <a className="btn" href={CHECK_PATH}>
            {SITE.check}
          </a>
        )}
      </div>
    </header>
  );
}
