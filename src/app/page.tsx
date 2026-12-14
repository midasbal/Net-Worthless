import type { Metadata } from 'next';

import '@ui/landing/landing.css';

import { Landing } from '@ui/landing/Landing';

export const metadata: Metadata = { alternates: { canonical: '/' } };

export default function Page() {
  return <Landing />;
}
