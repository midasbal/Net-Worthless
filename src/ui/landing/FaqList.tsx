'use client';

// The questions are native details elements, which open and close without any script. This only lets an answer fade out before it
// closes; with reduced motion it closes at once.
import { useEffect, useRef, type ReactNode } from 'react';

export function FaqList({ children }: { readonly children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = list.current;
    if (!root) return;
    const onClick = (event: MouseEvent) => {
      const summary = event.target instanceof Element ? event.target.closest('summary') : null;
      const item = summary?.parentElement;
      if (!(item instanceof HTMLDetailsElement) || !item.open || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const answer = item.querySelector<HTMLElement>('.lp-answer');
      if (!answer) return;
      event.preventDefault();
      item.dataset['closing'] = '';
      const fade = answer.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-6px)' }], { duration: 170, easing: 'ease-in', fill: 'forwards' });
      void fade.finished.then(() => {
        item.open = false;
        delete item.dataset['closing'];
        fade.cancel();
      });
    };
    root.addEventListener('click', onClick);
    return () => root.removeEventListener('click', onClick);
  }, []);

  return (
    <div className="lp-faq-list" ref={list}>
      {children}
    </div>
  );
}
