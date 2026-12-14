// TEMPORARY: the builder will give the header's design. Until then: the wordmark, and the way to the app.
import Link from 'next/link';

import { CHECK_PATH } from '@core/constants';
import { SITE } from '@core/copy/site';

import { Wordmark } from './Wordmark';

export function Header() {
  return (
    <header className="site-header">
      <a className="skip" href="#main">
        {SITE.skip}
      </a>
      <Link className="wm-link" href="/">
        <Wordmark />
      </Link>
      <a className="btn" href={CHECK_PATH}>
        {SITE.check}
      </a>
    </header>
  );
}
