'use client';

// h=2. The strike: one figure, very large. CoinGecko's price (from a trade 49 days old) is struck by a drawn line and what is in the
// pool behind it settles beneath. The headline is set around that moment; four facts drift beside it, two of them links to proof.
import { FOOTNOTE, HERO, STRIKE } from '@core/copy/design-lab';
import { linkTo } from '@core/links';

import { ORCA_STORY } from '../figures';
import { useLoop } from '../useLoop';
import { Attribution } from './Attribution';
import { Actions, Body, enter, Pill, Worthless } from './text';

const ORCA_POOL_LINK = linkTo('pool', ORCA_STORY.pool) ?? undefined;
const ORCA_COIN_LINK = linkTo('coin', ORCA_STORY.otherId) ?? undefined;
// The figure alone, the strike, then the settled figure held.
const STEPS = [1700, 1000, 6000] as const;

export function StrikeHero({ motion }: { readonly motion: boolean }) {
  const phase = useLoop(motion, STEPS);
  return (
    <div className="dl-hero dl-hero-strike">
      <Pill motion={motion} />
      <h1 className="dl-sr">{HERO.headline.join(' ')}</h1>
      <p className={`dl-h1 ${enter(motion, 'dl-from-right dl-d1')}`} aria-hidden="true">
        {HERO.headline[0]}
      </p>

      <div className="dl-moment-wrap">
        <div className="dl-moment" data-struck={phase >= 1} data-settled={phase >= 2}>
          <p className="dl-moment-label">{STRIKE.above}</p>
          <p className="dl-giant">
            <s className="dl-mono">{ORCA_STORY.oldValue}</s>
            <svg className="dl-giant-line" viewBox="0 0 600 40" preserveAspectRatio="none" aria-hidden="true" focusable="false">
              <path d="M4 27 C 130 17, 260 30, 380 18 S 540 12, 596 16" />
            </svg>
          </p>
          <div className="dl-settle">
            <p className="dl-mono dl-settle-figure">{ORCA_STORY.poolMoney}</p>
            <p className="dl-moment-label">{STRIKE.below}</p>
          </div>
          <p className="dl-note">{STRIKE.token}</p>
        </div>
        <ul className="dl-facts">
          <li className="dl-fact dl-fact-1">{STRIKE.chips.trade}</li>
          <li className="dl-fact dl-fact-2">{STRIKE.chips.volume}</li>
          <li className="dl-fact dl-fact-3">
            <a href={ORCA_COIN_LINK} target="_blank" rel="noopener noreferrer">
              {STRIKE.chips.other}
            </a>
          </li>
          <li className="dl-fact dl-fact-4">
            <a href={ORCA_POOL_LINK} target="_blank" rel="noopener noreferrer">
              {STRIKE.chips.pool}
            </a>
          </li>
        </ul>
      </div>

      <p className={motion ? 'dl-h1 dl-draws' : 'dl-h1'} aria-hidden="true">
        <span className={`dl-line ${enter(motion, 'dl-from-right dl-d2')}`}>{HERO.headline[1]}</span> <Worthless motion={motion} delay="dl-d3" />
      </p>

      <div className="dl-strike-foot">
        <Body motion={motion} />
        <Actions motion={motion} />
        <Attribution />
        <p className="dl-footnote">{FOOTNOTE.listing}</p>
      </div>
    </div>
  );
}
