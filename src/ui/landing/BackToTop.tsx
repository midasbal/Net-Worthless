'use client';

// Back to top. It is the last thing in <main> and sticks to the foot of the screen (position: sticky, landing.css), so it comes to
// rest above the footer by itself and never covers the footer's links. It shows once the hero story has scrolled past. On a wide
// screen it lives in the margin beside the column; where there is no margin it shows only while the visitor is scrolling up, so it
// is never over what is being read. Pressing it scrolls to the top (at once under reduced motion) and puts the keyboard there.
import { useEffect, useRef } from 'react';

import { TOP_TEXT } from '@core/copy/landing';

import { Icon } from './Icon';

export const TOP_ID = 'top';

/** A scroll smaller than this changes no one's direction. */
const JITTER = 6;
/** The hero has been passed once its story's foot is above this share of the screen. */
const PASSED = 0.45;

export function BackToTop() {
  const dock = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = dock.current;
    const hero = document.querySelector('.lp-story');
    if (!root || !hero) return;
    let from = window.scrollY;
    let frame = 0;
    const apply = () => {
      frame = 0;
      const at = window.scrollY;
      if (Math.abs(at - from) >= JITTER) {
        root.toggleAttribute('data-up', at < from);
        from = at;
      }
      root.toggleAttribute('data-past', hero.getBoundingClientRect().bottom < window.innerHeight * PASSED);
    };
    const onScroll = () => {
      if (frame === 0) frame = requestAnimationFrame(apply);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    apply();
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);

  const toTop = () => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.getElementById(TOP_ID)?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: still ? 'auto' : 'smooth' });
  };

  return (
    <div className="lp-dock" ref={dock}>
      <button type="button" className="lp-top" aria-label={TOP_TEXT.button} onClick={toTop}>
        <Icon name="up" />
      </button>
    </div>
  );
}
