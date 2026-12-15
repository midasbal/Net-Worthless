'use client';

// What a run came to, told once. A success leaves by itself after five seconds; anything else stays until it is put away. Every
// fact here also stands on the screen, in the receipt. Only a refusal is said assertively.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import type { Notice } from '@client/close-flow';
import { CLOSE_SCREEN } from '@core/copy/close-screen';

import { Icon } from '../../landing/Icon';

export type Toast = Notice & { readonly id: number };

const STAY_MS = 5_000;

function One({ toast, onDismiss }: { readonly toast: Toast; readonly onDismiss: (id: number) => void }) {
  useEffect(() => {
    if (toast.tone !== 'good') return;
    const timer = setTimeout(() => onDismiss(toast.id), STAY_MS);
    return () => clearTimeout(timer);
  }, [toast, onDismiss]);
  return (
    <div className="ck-toast" data-tone={toast.tone}>
      <span className="ck-toast-mark" aria-hidden="true">
        <Icon name={toast.tone === 'good' ? 'tick' : 'alert'} />
      </span>
      <p>
        <b>{CLOSE_SCREEN.outcome[toast.outcome]}</b>
        <span>{toast.text}</span>
      </p>
      <button type="button" aria-label={CLOSE_SCREEN.dismiss} onClick={() => onDismiss(toast.id)}>
        <Icon name="cross" />
      </button>
    </div>
  );
}

/** `announced`: what else the screen says politely, so that there is one polite region. */
export function Toasts({ announced, toasts, onDismiss }: { readonly announced: string; readonly toasts: readonly Toast[]; readonly onDismiss: (id: number) => void }) {
  // In the body itself: inside the view, its own entrance would be what "fixed" is measured from.
  const [body, setBody] = useState<HTMLElement | null>(null);
  useEffect(() => queueMicrotask(() => setBody(document.body)), []);
  if (!body) return null;
  return createPortal(
    <div className="ck-toasts">
      {/* Both regions are there from the start, so that what arrives in them is announced. */}
      <div role="status">
        <p className="lp-sr">{announced}</p>
        {toasts.filter((t) => t.tone !== 'refused').map((t) => (
          <One key={t.id} toast={t} onDismiss={onDismiss} />
        ))}
      </div>
      <div role="alert">
        {toasts.filter((t) => t.tone === 'refused').map((t) => (
          <One key={t.id} toast={t} onDismiss={onDismiss} />
        ))}
      </div>
    </div>,
    body,
  );
}
