'use client';

// The header (the builder's design): a floating pill at the top, a hairline running out to the page edges on either side. At the top
// of the page it holds the mark and the wordmark, the landing page's sections as quiet links, and the way in. Scrolling down folds it
// into a compact pill, the mark and the way in; scrolling back to the top opens it again. Nothing in the page moves with it: the
// bar is fixed and a space of its own height stands in the flow.
import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { CHECK_PATH } from '@core/constants';
import { SITE } from '@core/copy/site';

import { Icon } from '../landing/Icon';

import { NMark } from './NMark';
import { Wordmark } from './Wordmark';

/** Past this far down the page the pill is compact; back above the lower mark it is whole again (a gap, so it never flickers). */
const FOLD_AT = 72;
const OPEN_AT = 20;

interface Props {
  /** What stands at the end of the pill; by default, the way into the app. */
  readonly action?: ReactNode;
  /** On the landing page the sections are on the page itself. */
  readonly home?: boolean;
}

export function Header({ action, home = false }: Props) {
  const [compact, setCompact] = useState(false);
  const nav = useRef<HTMLElement>(null);

  useEffect(() => {
    let frame = 0;
    const look = () => {
      frame = 0;
      const y = window.scrollY;
      // The pill stays whole while the keyboard is in its links: folding them away would drop the focus.
      const inside = nav.current?.querySelector('.nb-links')?.contains(document.activeElement) === true;
      setCompact((was) => (inside ? false : y > FOLD_AT ? true : y < OPEN_AT ? false : was));
    };
    const onScroll = () => {
      if (frame === 0) frame = requestAnimationFrame(look);
    };
    look();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('focusout', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('focusout', onScroll);
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, []);

  const L = SITE.links;
  return (
    <>
      <header className="nb" data-state={compact ? 'compact' : 'full'} data-action={action === undefined ? 'enter' : 'custom'}>
        <a className="skip" href="#main">
          {SITE.skip}
        </a>
        <span className="nb-rule" aria-hidden="true" />
        <nav className="nb-pill" aria-label={SITE.nav} ref={nav}>
          <span className="nb-shape" aria-hidden="true" />
          <Link className="nb-logo" href="/" aria-label={SITE.home}>
            <NMark />
            <span className="nb-word">
              <Wordmark />
            </span>
          </Link>
          <ul className="nb-links">
            <li>{home ? <a href="#how-it-works">{L.how}</a> : <Link href="/#how-it-works">{L.how}</Link>}</li>
            <li>{home ? <a href="#proof">{L.proof}</a> : <Link href="/#proof">{L.proof}</Link>}</li>
            <li>
              <Link href="/docs/introduction">{L.docs}</Link>
            </li>
            <li>{home ? <a href="#faq">{L.faq}</a> : <Link href="/#faq">{L.faq}</Link>}</li>
          </ul>
          <div className="nb-act">
            {action ?? (
              <a className="btn btn-primary nb-enter" href={CHECK_PATH}>
                {SITE.enter}
                <Icon name="right" />
              </a>
            )}
            {/* A phone folds the links away for good; where its slot has nothing to hold, the docs stay one tap away. */}
            {action !== undefined && (
              <Link className="nb-docs-m" href="/docs/introduction">
                {L.docs}
              </Link>
            )}
          </div>
        </nav>
      </header>
      <div className="nb-space" aria-hidden="true" />
    </>
  );
}
