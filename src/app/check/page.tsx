import type { Metadata } from 'next';

import { PRODUCT_NAME } from '@core/constants';
import { SITE } from '@core/copy/site';
import { CheckApp } from '@ui/check/CheckApp';
import { HeaderConnect } from '@ui/check/connect/HeaderConnect';
import { Header } from '@ui/site/Header';

export const metadata: Metadata = {
  title: SITE.checkTitle,
  description: SITE.checkDescription,
  alternates: { canonical: '/check' },
  openGraph: { type: 'website', siteName: PRODUCT_NAME, title: SITE.checkTitle, description: SITE.checkDescription, url: '/check', images: '/opengraph-image' },
  twitter: { card: 'summary_large_image', title: SITE.checkTitle, description: SITE.checkDescription, images: '/opengraph-image' },
};

// The wallet app's address. The page itself is the same for everyone: the address to check never reaches the server with it.
export default function CheckPage() {
  return (
    <>
      <Header action={<HeaderConnect />} />
      <main id="main" tabIndex={-1}>
        <CheckApp />
      </main>
    </>
  );
}
