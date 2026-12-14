'use client';

// Parts marked data-reveal rise into place as the page reaches them. Only what is still below the screen is hidden, after the page
// has loaded, so nothing that was seen disappears; without script or with reduced motion everything is simply there.
import { useEffect } from 'react';

export function Reveal() {
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || typeof IntersectionObserver === 'undefined') return;
    const waiting = [...document.querySelectorAll<HTMLElement>('[data-reveal]')].filter((element) => element.getBoundingClientRect().top > window.innerHeight);
    for (const element of waiting) element.dataset['reveal'] = 'waiting';
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          // Also what was jumped past (an anchor, the End key): it must not stay hidden.
          if (!entry.isIntersecting && entry.boundingClientRect.top > 0) continue;
          observer.unobserve(entry.target);
          (entry.target as HTMLElement).dataset['reveal'] = 'shown';
        }
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0 },
    );
    for (const element of waiting) observer.observe(element);
    return () => {
      observer.disconnect();
      for (const element of waiting) element.dataset['reveal'] = '';
    };
  }, []);
  return null;
}
