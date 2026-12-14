import { REPOSITORY_URL } from '@core/constants';
import { FAQ_TEXT } from '@core/copy/landing';

import { FaqList } from './FaqList';
import { RUNS } from './figures';
import { Mark } from './Mark';
import { SectionLabel } from './SectionLabel';

export function Faq() {
  const { curious } = FAQ_TEXT;
  return (
    <section className="lp-section lp-faq" id="faq" aria-labelledby="lp-faq-h">
      <div className="lp-faq-side" data-reveal>
        <SectionLabel id="faq" />
        <h2 id="lp-faq-h">
          <Mark heading={FAQ_TEXT.heading} />
        </h2>
        <p className="lp-body">{FAQ_TEXT.sub}</p>
        <div className="lp-curious">
          <h3>{curious.title}</h3>
          <p>{curious.text}</p>
          <a className="btn" href={REPOSITORY_URL} target="_blank" rel="noopener noreferrer">
            {curious.button}
          </a>
        </div>
      </div>
      <FaqList>
        {FAQ_TEXT.items.map((item) => (
          <details key={item.q}>
            <summary>
              <span>{item.q}</span>
              <i aria-hidden="true" />
            </summary>
            <div className="lp-answer">
              <p>{typeof item.a === 'string' ? item.a : item.a(RUNS.close.sol, RUNS.close.accounts)}</p>
            </div>
          </details>
        ))}
      </FaqList>
    </section>
  );
}
