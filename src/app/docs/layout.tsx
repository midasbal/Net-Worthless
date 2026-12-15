import type { ReactNode } from 'react';

import '@ui/docs/docs.css';

import { searchIndex } from '@core/copy/docs';
import { Chrome } from '@ui/docs/Chrome';
import { DOCS } from '@ui/docs/pages';

export default function DocsLayout({ children }: { readonly children: ReactNode }) {
  return (
    <div className="dc">
      <Chrome index={searchIndex(DOCS)} />
      {children}
    </div>
  );
}
