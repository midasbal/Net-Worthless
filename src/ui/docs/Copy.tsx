'use client';

// Puts a text on the clipboard and says whether it did. Nothing leaves the browser.
import { useEffect, useState } from 'react';

import { DOCS_TEXT } from '@core/copy/docs';

export function Copy({ text, label = DOCS_TEXT.copy, small = false }: { readonly text: string; readonly label?: string; readonly small?: boolean }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), 2500);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      className="dc-copy"
      data-small={small ? '' : undefined}
      onClick={() => void navigator.clipboard.writeText(text).then(() => setState('done'), () => setState('failed'))}
    >
      <span aria-live="polite">{state === 'done' ? DOCS_TEXT.copied : state === 'failed' ? DOCS_TEXT.copyFailed : label}</span>
    </button>
  );
}
