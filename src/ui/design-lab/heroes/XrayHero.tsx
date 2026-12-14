'use client';

// h=3. The x-ray: a wallet card with price tags drifting around it. Pointing at a tag or a row (or focusing it) shows what is
// underneath its listed value; on a touch screen the holdings are shown one after another on their own.
import { useEffect, useState } from 'react';

import { FOOTNOTE, XRAY } from '@core/copy/design-lab';

import { Dots } from '../Dots';
import { XRAY_ITEMS } from '../figures';
import { useLoop } from '../useLoop';
import { Attribution } from './Attribution';
import { Actions, Body, Headline, Pill } from './text';

const STEPS = [1200, ...XRAY_ITEMS.map(() => 2100)] as const;

export function XrayHero({ motion }: { readonly motion: boolean }) {
  const [touch, setTouch] = useState(false);
  const [pointed, setPointed] = useState<string | null>(null);
  useEffect(() => {
    const query = window.matchMedia('(hover: none)');
    const read = () => setTouch(query.matches);
    read();
    query.addEventListener('change', read);
    return () => query.removeEventListener('change', read);
  }, []);
  const phase = useLoop(motion && touch && pointed === null, STEPS);
  // Still (motion off): everything is shown. Otherwise what is pointed at, or, on touch, the next in turn.
  const shown = (key: string, i: number) => !motion || pointed === key || (touch && pointed === null && phase === i + 1);
  const point = (key: string) => ({ onPointerEnter: () => setPointed(key), onPointerLeave: () => setPointed(null), onFocus: () => setPointed(key), onBlur: () => setPointed(null), onClick: () => setPointed(key) });

  return (
    <div className="dl-hero dl-hero-split">
      <div className="dl-hero-text">
        <Pill motion={motion} />
        <Headline motion={motion} />
        <Body motion={motion} />
        <Actions motion={motion} />
      </div>
      <div className={`dl-stagebox ${motion ? 'dl-from-right dl-d2' : ''}`}>
        <Dots id="dl-dots-xray" />
        <div className="dl-xray-stage">
          <figure className="dl-panel-card dl-wallet">
            <figcaption>
              <span className="dl-card-title">{XRAY.title}</span>
              <span className="dl-note">{touch ? XRAY.hintTouch : XRAY.hintPointer}</span>
            </figcaption>
            <ul>
              {XRAY_ITEMS.map((item, i) => (
                <li key={item.key}>
                  <button type="button" className="dl-xrow" data-on={shown(item.key, i)} {...point(item.key)}>
                    <span className="dl-name">
                      {item.name}
                      {item.listedNote && <small>{item.listedNote}</small>}
                    </span>
                    <span className="dl-xvalues">
                      <span className="dl-xlisted">
                        <s className="dl-mono dl-struck">{item.listed}</s>
                      </span>
                      <span className="dl-xreal">
                        <span className="dl-mono dl-real">{item.real}</span>
                        {item.realNote && <small>{item.realNote}</small>}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </figure>
          {XRAY_ITEMS.map((item, i) => (
            <button key={item.key} type="button" tabIndex={-1} aria-hidden="true" className={`dl-tag dl-tag-${i + 1}`} data-on={shown(item.key, i)} {...point(item.key)}>
              <span className="dl-tag-name">{item.name}</span>
              <span className="dl-tag-prices">
                <s className="dl-mono dl-struck">{item.listed}</s>
                <span className="dl-mono dl-tag-real">{item.real}</span>
              </span>
            </button>
          ))}
        </div>
        <Attribution jupiter />
        <p className="dl-footnote">{FOOTNOTE.quoted}</p>
      </div>
    </div>
  );
}
