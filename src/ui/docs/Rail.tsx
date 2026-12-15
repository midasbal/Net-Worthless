'use client';

// "On this page": the page's headings, with the one being read marked. It follows the reader and moves nothing by itself.
import { useEffect, useState } from 'react';

import { DOCS_TEXT } from '@core/copy/docs';

export function Rail({ headings }: { readonly headings: readonly { readonly id: string; readonly text: string }[] }) {
  const [current, setCurrent] = useState(headings[0]?.id);

  useEffect(() => {
    let frame = 0;
    const read = () => {
      frame = 0;
      const ends = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      // The last heading above a line a third of the way down; at the very end, the last one.
      const line = window.innerHeight / 3;
      const passed = headings.filter((h) => (document.getElementById(h.id)?.getBoundingClientRect().top ?? Infinity) < line);
      setCurrent((ends && window.scrollY > 0 ? headings.at(-1) : (passed.at(-1) ?? headings[0]))?.id);
    };
    const later = () => {
      frame ||= requestAnimationFrame(read);
    };
    later();
    window.addEventListener('scroll', later, { passive: true });
    window.addEventListener('resize', later);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', later);
      window.removeEventListener('resize', later);
    };
  }, [headings]);

  const go = (id: string) => {
    const target = document.getElementById(id);
    if (!target) return;
    history.replaceState(history.state, '', `#${id}`);
    target.focus({ preventScroll: true });
    target.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  return (
    <nav className="dc-rail" aria-label={DOCS_TEXT.onThisPage}>
      <p>{DOCS_TEXT.onThisPage}</p>
      <ul>
        {headings.map((h) => (
          <li key={h.id}>
            <button type="button" aria-current={current === h.id ? 'location' : undefined} onClick={() => go(h.id)}>
              {h.text}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
