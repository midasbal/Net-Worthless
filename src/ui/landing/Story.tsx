// The first screen (The Strike) and, carried into it by scrolling, the wallet statement. Server-rendered in its final state:
// every figure is in the page, struck and answered. StoryMotion adds the movement.
import { CHECK_PATH } from '@core/constants';
import { HERO_TEXT, STATEMENT_TEXT } from '@core/copy/landing';
import { SITE } from '@core/copy/site';
import { linkTo } from '@core/links';

import { Attribution } from './Attribution';
import { Dots } from './Dots';
import { Mark } from './Mark';
import { SectionLabel } from './SectionLabel';
import { HELD, ORCA, ROWS } from './figures';
import { StoryMotion } from './StoryMotion';

/** Where the first screen's figures come from. Written twice, shown once: beside the figure on a wide screen, after the safety
    line on a narrow one, so that the order read is the order seen at every width. */
function HeroSource() {
  return (
    <>
      <p className="lp-foot">{HERO_TEXT.footnote}</p>
      <Attribution />
    </>
  );
}

function Strike() {
  const f = HERO_TEXT.figure;
  return (
    <figure className="lp-strike">
      <p className="lp-strike-label" data-fade>
        {f.label}
      </p>
      <p className="lp-strike-name" data-fade>
        {f.name}
      </p>
      <p className="lp-sr">{f.spoken(ORCA.value, ORCA.poolMoney)}</p>
      <div className="lp-figures" aria-hidden="true">
        <div className="lp-fly lp-fly-old" data-fly="old">
          <span className="lp-old">
            <span className="lp-old-num">{ORCA.value}</span>
            <span className="lp-old-bright">{ORCA.value}</span>
            <i className="lp-old-line" />
          </span>
        </div>
        <p className="lp-old-note" data-fade>
          {f.old}. <span>{f.excluded}</span>
        </p>
        <span className="lp-falls" data-fade>
          {[...ORCA.value].map((c, i) => (
            <span key={`${c}-${i}`}>{c}</span>
          ))}
        </span>
        <div className="lp-fly lp-fly-real" data-fly="real">
          <span className="lp-new">{ORCA.poolMoney}</span>
        </div>
        <p className="lp-new-note" data-fade>
          {f.real}
        </p>
      </div>
      <figcaption data-fade>
        <p className="lp-strike-other">{f.other}</p>
        <div className="lp-source-beside">
          <HeroSource />
        </div>
      </figcaption>
    </figure>
  );
}

function Hero() {
  const [lead, last] = HERO_TEXT.headline;
  return (
    <section className="lp-hero" aria-labelledby="lp-h1">
      <p className="lp-pill" data-fade>
        <i aria-hidden="true" />
        {HERO_TEXT.pill}
      </p>
      <h1 id="lp-h1" data-fade>
        {lead}
        <span className="lp-last">
          {last}
          <svg viewBox="0 0 300 16" preserveAspectRatio="none" aria-hidden="true" focusable="false">
            <path d="M3 11 C 62 5, 128 3, 188 6 S 262 11, 297 5" />
          </svg>
        </span>
      </h1>
      <Strike />
      <p className="lp-lede" data-fade>
        {HERO_TEXT.body.map((part) => (part.key ? <b key={part.text}>{part.text}</b> : <span key={part.text}>{part.text}</span>))}
      </p>
      <div className="lp-actions" data-fade>
        <a className="btn btn-primary" href={CHECK_PATH}>
          {SITE.check}
        </a>
        <a className="btn" href="#how-it-works">
          {HERO_TEXT.how}
        </a>
      </div>
      <p className="lp-safety" data-fade>
        {HERO_TEXT.safety}
      </p>
      <div className="lp-source-below" data-fade>
        <HeroSource />
      </div>
    </section>
  );
}

function Statement() {
  const c = STATEMENT_TEXT.columns;
  return (
    <section className="lp-statement" aria-labelledby="lp-statement-h">
      <div className="lp-statement-text" data-statement>
        <SectionLabel id="statement" />
        <h2 id="lp-statement-h">
          <Mark heading={STATEMENT_TEXT.heading} />
        </h2>
        <p className="lp-body">{STATEMENT_TEXT.body}</p>
        <p className="lp-foot">{STATEMENT_TEXT.footnote}</p>
        <Attribution jupiter />
      </div>
      <div className="lp-card" data-statement data-card>
        <div className="lp-card-head">
          <span>{STATEMENT_TEXT.card}</span>
          <span>{STATEMENT_TEXT.held(HELD)}</span>
        </div>
        <div className="lp-cols" aria-hidden="true">
          <span>{c.name}</span>
          <span>{c.listed}</span>
          <span>{c.real}</span>
        </div>
        <div className="lp-rows">
          <i className="lp-scan" aria-hidden="true" />
          <ul>
            {ROWS.map((row) => (
              <li key={row.mint} className="lp-row" data-row>
                <button type="button" aria-expanded="false" aria-controls={`why-${row.mint}`}>
                  <span className="lp-name">{row.name}</span>
                  <span className="lp-listed">
                    <span className="lp-sr">{c.listed} </span>
                    <span className="lp-struck" data-listed>
                      {row.listed}
                      <i data-strike aria-hidden="true" />
                    </span>
                    {row.listedNote !== undefined && <small>{row.listedNote}</small>}
                  </span>
                  <span className="lp-real" data-real>
                    <span className="lp-sr">{c.real} </span>
                    <span data-real-figure>{row.real}</span>
                    {row.realNote !== undefined && <small>{row.realNote}</small>}
                  </span>
                </button>
                <div className="lp-why" id={`why-${row.mint}`}>
                  {row.facts.length === 0 ? (
                    <p>{STATEMENT_TEXT.plain}</p>
                  ) : (
                    <ul>
                      {row.facts.map((fact) => (
                        <li key={fact.id}>
                          {fact.text}
                          {fact.link !== undefined && (
                            <>
                              {' '}
                              {/* @ts-expect-error linkTo gives null for a target it refuses; React then writes no href. check:render takes this exact form. */}
                              <a href={linkTo(fact.link.kind, fact.link.target)} target="_blank" rel="noopener noreferrer">
                                {fact.link.label}
                              </a>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
        <p className="lp-hint">{STATEMENT_TEXT.hint}</p>
        <p className="lp-shown">{STATEMENT_TEXT.shown(ROWS.length, HELD)}</p>
      </div>
    </section>
  );
}

export function Story() {
  return (
    <StoryMotion>
      <div className="lp-stage">
        <Dots id="lp-dots-story" />
        <Hero />
        <Statement />
      </div>
    </StoryMotion>
  );
}
