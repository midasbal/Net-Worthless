'use client';

// h=4. The evidence: one holding at a time, its listed figure struck, then CoinGecko's and Jupiter's facts arriving one line after
// another, then what follows. It moves on by itself, waits while pointed at or focused, and can be stepped by its tabs. Without
// motion every case is shown, one under another.
import { useEffect, useState } from 'react';

import { EVIDENCE_HERO, FOOTNOTE } from '@core/copy/design-lab';

import { Dots } from '../Dots';
import { HOLDING, ORCA_STORY } from '../figures';
import { reducedMotion } from '../useLoop';
import { Attribution } from './Attribution';
import { Actions, Body, Headline, Pill } from './text';

const HOLD_MS = 7200;
const LISTED: Readonly<Record<string, string>> = { orca: ORCA_STORY.oldValue, epics: HOLDING.listed, crema: '$2.57' };

export function EvidenceHero({ motion }: { readonly motion: boolean }) {
  const [active, setActive] = useState(0);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!motion || held || reducedMotion()) return;
    const timer = setTimeout(() => setActive((n) => (n + 1) % EVIDENCE_HERO.cases.length), HOLD_MS);
    return () => clearTimeout(timer);
  }, [motion, held, active]);

  return (
    <div className="dl-hero dl-hero-split">
      <div className="dl-hero-text">
        <Pill motion={motion} />
        <Headline motion={motion} />
        <Body motion={motion} />
        <Actions motion={motion} />
      </div>
      <div className={`dl-stagebox ${motion ? 'dl-from-right dl-d2' : ''}`}>
        <Dots id="dl-dots-evidence" />
      <figure className={`dl-panel-card dl-dossier ${motion ? '' : 'dl-still'}`} onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
        <figcaption>
          <span className="dl-card-title">{EVIDENCE_HERO.kicker}</span>
        </figcaption>
        <div className="dl-tabs">
          {EVIDENCE_HERO.cases.map((c, i) => (
            <button key={c.key} type="button" aria-pressed={active === i} onClick={() => setActive(i)}>
              {c.tab}
            </button>
          ))}
        </div>
        <div className="dl-cases">
          {EVIDENCE_HERO.cases.map((c, i) => (
            <article key={c.key} className="dl-case" data-on={!motion || active === i}>
              <h2>{c.name}</h2>
              <p className="dl-case-label">{EVIDENCE_HERO.listedLabel}</p>
              <p className="dl-case-figure">
                <s className="dl-mono dl-struck">{LISTED[c.key]}</s>
              </p>
              <ol>
                {c.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ol>
              <p className="dl-verdict">{c.verdict}</p>
            </article>
          ))}
        </div>
        <Attribution jupiter />
        <p className="dl-footnote">{FOOTNOTE.listing}</p>
      </figure>
      </div>
    </div>
  );
}
