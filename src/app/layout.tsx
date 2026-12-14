import type { Metadata, Viewport } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';

import { CANONICAL_ADDRESS, PRODUCT_NAME } from '@core/constants';
import { PREVIEW_TEXT } from '@core/copy/site';

import '@ui/theme/tokens.css';

import { siteFonts } from './fonts';

export const metadata: Metadata = {
  // The address link previews and the canonical link are written against.
  metadataBase: new URL(CANONICAL_ADDRESS),
  title: PRODUCT_NAME,
  description: PREVIEW_TEXT.description,
  openGraph: { type: 'website', siteName: PRODUCT_NAME, title: PRODUCT_NAME, description: PREVIEW_TEXT.description },
  twitter: { card: 'summary_large_image', title: PRODUCT_NAME, description: PREVIEW_TEXT.description },
};

// The browser's own bar takes the page's ground (--bg in ui/theme/tokens.css). The icons are the files beside this one.
export const viewport: Viewport = { themeColor: '#0b0b0a' };

// Every page renders per request: the Content-Security-Policy nonce (src/proxy.ts) exists only for a request, and a prerendered
// page would carry scripts without it, which the policy blocks (roadmap R0.8).
export default async function RootLayout({ children }: { children: ReactNode }) {
  await connection();
  return (
    <html lang="en" className={siteFonts}>
      <body>{children}</body>
    </html>
  );
}
