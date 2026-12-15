// A link to a docs page. One case a page, so that every href is a literal (check:render) and a new page without a case fails
// the type check.
import Link from 'next/link';
import type { ReactNode } from 'react';

import type { DocSlug } from '@core/copy/docs/types';

interface Props {
  readonly to: DocSlug;
  readonly children: ReactNode;
  readonly rel?: 'prev' | 'next';
  readonly 'aria-current'?: 'page' | undefined;
  readonly onClick?: (() => void) | undefined;
}

export function DocLink({ to, children, onClick, ...attributes }: Props) {
  const rest = { ...attributes, children, ...(onClick === undefined ? {} : { onClick }) };
  switch (to) {
    case 'introduction':
      return <Link {...rest} href="/docs/introduction" />;
    case 'check-a-wallet':
      return <Link {...rest} href="/docs/check-a-wallet" />;
    case 'reading-the-numbers':
      return <Link {...rest} href="/docs/reading-the-numbers" />;
    case 'closing-empty-accounts':
      return <Link {...rest} href="/docs/closing-empty-accounts" />;
    case 'burning-junk':
      return <Link {...rest} href="/docs/burning-junk" />;
    case 'selling-one-token':
      return <Link {...rest} href="/docs/selling-one-token" />;
    case 'safety-and-privacy':
      return <Link {...rest} href="/docs/safety-and-privacy" />;
    case 'whats-next':
      return <Link {...rest} href="/docs/whats-next" />;
    case 'architecture':
      return <Link {...rest} href="/docs/architecture" />;
    case 'data-sources':
      return <Link {...rest} href="/docs/data-sources" />;
    case 'transaction-safety':
      return <Link {...rest} href="/docs/transaction-safety" />;
    case 'security-model':
      return <Link {...rest} href="/docs/security-model" />;
    case 'running-it':
      return <Link {...rest} href="/docs/running-it" />;
    case 'testing':
      return <Link {...rest} href="/docs/testing" />;
  }
}
