import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import { PRODUCT_NAME } from '@core/constants';

export const metadata: Metadata = { title: PRODUCT_NAME };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
