'use client';

// h=1. The statement: a scan passes down the wallet's rows; as it passes each one the listed value is struck and Jupiter's quote
// is written beside it. It holds the finished page, fades back and starts again. Recorded figures only (figures.ts).
import { FOOTNOTE, STATEMENT } from '@core/copy/design-lab';

import { Dots } from '../Dots';
import { LEDGER } from '../figures';
import { useLoop } from '../useLoop';
import { Attribution } from './Attribution';
import { Actions, Body, Headline, Pill } from './text';

// Start, one step a row, then the finished statement held.
const STEPS = [1400, ...LEDGER.map(() => 620), 4800] as const;

export function StatementHero({ motion }: { readonly motion: boolean }) {
  const phase = useLoop(motion, STEPS);
  const scanned = Math.min(phase, LEDGER.length);
  return (
    <div className="dl-hero dl-hero-split">
      <div className="dl-hero-text">
        <Pill motion={motion} />
        <Headline motion={motion} />
        <Body motion={motion} />
        <Actions motion={motion} />
      </div>
      <div className={`dl-stagebox ${motion ? 'dl-from-right dl-d2' : ''}`}>
        <Dots id="dl-dots-statement" />
      <figure className="dl-panel-card dl-statement">
        <figcaption>
          <span className="dl-card-title">{STATEMENT.title}</span>
          <span className="dl-note">{STATEMENT.subtitle}</span>
        </figcaption>
        <div className="dl-srow dl-shead" aria-hidden="true">
          <span>{STATEMENT.columns.token}</span>
          <span>{STATEMENT.columns.listed}</span>
          <span>{STATEMENT.columns.real}</span>
        </div>
        <div className="dl-scan-area">
          <div className={`dl-scan dl-scan-${scanned}`} data-on={phase > 0 && phase <= LEDGER.length} aria-hidden="true" />
          <ul>
            {LEDGER.map((row, i) => (
              <li key={row.mint} className="dl-srow" data-on={phase > i}>
                <span className="dl-name">
                  {row.name}
                  {row.note && <small>{row.note}</small>}
                </span>
                <s className="dl-mono dl-struck">{row.listed}</s>
                <span className="dl-mono dl-real">{row.real}</span>
              </li>
            ))}
          </ul>
        </div>
        <Attribution jupiter />
        <p className="dl-footnote">{FOOTNOTE.quoted}</p>
      </figure>
      </div>
    </div>
  );
}
