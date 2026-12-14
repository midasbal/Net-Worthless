import type { Metadata } from 'next';

import { PRODUCT_NAME } from '@core/constants';
import { SITE } from '@core/copy/site';
import { Header } from '@ui/site/Header';

export const metadata: Metadata = { title: SITE.checkTitle, alternates: { canonical: '/check' } };

// The wallet app's address. TEMPORARY content: the screens are a later plan.
export default function CheckPage() {
  return (
    <>
      <Header />
      <main className="check-placeholder" id="main" tabIndex={-1}>
        <h1>{PRODUCT_NAME}</h1>
        <p>{SITE.notBuilt}</p>
      </main>
    </>
  );
}
