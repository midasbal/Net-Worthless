// A real slice of the product in the chosen options: the header, the chosen hero, then a proof chip, a warming card and one holding
// row with its evidence. Every figure is from the recordings (figures.ts); every sentence is in core/copy.
import { FOOTNOTE, PREVIEW, HERO } from '@core/copy/design-lab';
import { linkTo } from '@core/links';

import { HOLDING } from './figures';
import { Attribution } from './heroes/Attribution';
import { EvidenceHero } from './heroes/EvidenceHero';
import { StatementHero } from './heroes/StatementHero';
import { StrikeHero } from './heroes/StrikeHero';
import { XrayHero } from './heroes/XrayHero';
import type { HeroId, Selection } from './options';
import { Wordmark } from './Wordmark';

const POOL_LINK = linkTo('pool', HOLDING.pool) ?? undefined;
const HERO_OF: Readonly<Record<HeroId, (props: { motion: boolean }) => React.ReactNode>> = { statement: StatementHero, strike: StrikeHero, xray: XrayHero, evidence: EvidenceHero };

export function Preview({ selection }: { readonly selection: Selection }) {
  const Hero = HERO_OF[selection.hero];
  return (
    <div className="dl-preview">
      <header className="dl-header">
        <Wordmark id={selection.wordmark} className="dl-wm-header" />
        <nav aria-hidden="true">
          {PREVIEW.nav.map((item) => (
            <span key={item}>{item}</span>
          ))}
        </nav>
        <button type="button" className="dl-button dl-button-quiet">
          {HERO.primary}
        </button>
      </header>

      <Hero key={selection.hero} motion={selection.motion} />

      <div className="dl-lower">
        <article className="dl-card dl-action-card">
          <h2>{PREVIEW.cardTitle}</h2>
          <p>{PREVIEW.cardBody}</p>
          <a className="dl-chip dl-mono" href={POOL_LINK} target="_blank" rel="noopener noreferrer">
            {PREVIEW.chip}
          </a>
        </article>

        <article className="dl-card dl-holding">
          <div className="dl-holding-head">
            <span aria-hidden="true" className="dl-monogram">
              {HOLDING.name.charAt(0)}
            </span>
            <div>
              <h3>{HOLDING.name}</h3>
              <span className="dl-mono dl-muted">{PREVIEW.holdingAmount}</span>
            </div>
            <div className="dl-holding-value">
              <s className="dl-mono dl-struck">{HOLDING.listed}</s>
              <span className="dl-status">{PREVIEW.holdingStatus}</span>
            </div>
          </div>
          <ul className="dl-evidence">
            {PREVIEW.evidence.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <Attribution />
          <p className="dl-footnote">{FOOTNOTE.quoted}</p>
        </article>
      </div>
    </div>
  );
}
