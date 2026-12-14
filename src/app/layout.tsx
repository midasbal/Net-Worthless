import type { Metadata } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';

import { PRODUCT_NAME } from '@core/constants';

import '@ui/theme/tokens.css';

import { siteFonts } from './fonts';

export const metadata: Metadata = { title: PRODUCT_NAME };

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
