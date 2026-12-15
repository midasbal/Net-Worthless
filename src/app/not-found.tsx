import type { Metadata } from 'next';
import Link from 'next/link';

import { CHECK_PATH } from '@core/constants';
import { NOT_FOUND_TEXT, SITE } from '@core/copy/site';
import { Header } from '@ui/site/Header';

export const metadata: Metadata = { title: `${NOT_FOUND_TEXT.code} | Net Worthless` };

// Our own, in place of the framework's: that one styles itself inline, which the Content-Security-Policy refuses.
export default function NotFound() {
  return (
    <>
      <Header />
      <main className="lost" id="main" tabIndex={-1}>
        <p className="lost-code">{NOT_FOUND_TEXT.code}</p>
        <h1>{NOT_FOUND_TEXT.line}</h1>
        <div className="lost-ways">
          <a className="btn btn-primary" href={CHECK_PATH}>
            {SITE.check}
          </a>
          <Link className="btn" href="/">
            {NOT_FOUND_TEXT.home}
          </Link>
          <Link className="btn" href="/docs/introduction">
            {NOT_FOUND_TEXT.docs}
          </Link>
        </div>
      </main>
    </>
  );
}
