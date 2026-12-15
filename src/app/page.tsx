import type { Metadata } from 'next';

import { PRODUCT_NAME } from '@core/constants';
import { PREVIEW_TEXT } from '@core/copy/site';

import '@ui/landing/landing.css';

import { Landing } from '@ui/landing/Landing';

// The Open Graph block is written out because a page's own replaces the layout's whole; the preview image is the file beside the layout.
export const metadata: Metadata = {
  alternates: { canonical: '/' },
  openGraph: { type: 'website', siteName: PRODUCT_NAME, title: PRODUCT_NAME, description: PREVIEW_TEXT.description, url: '/' },
};

export default function Page() {
  return <Landing />;
}
