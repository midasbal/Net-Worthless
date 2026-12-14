import { CHECK_PATH } from '@core/constants';
import { ENTER_TEXT } from '@core/copy/landing';
import { SITE } from '@core/copy/site';

import { Dots } from './Dots';
import { TAGS } from './figures';
import { TagPlay } from './TagPlay';

export function Enter() {
  return (
    <section className="lp-section lp-enter" aria-labelledby="lp-enter-h">
      <Dots id="lp-dots-enter" />
      <TagPlay>
        {TAGS.map((tag) => (
          <div key={tag.name} className="lp-hang">
            <div className="lp-swing" data-tag>
              <div className="lp-tag">
                <span>{tag.name}</span>
                <s>{tag.listed}</s>
              </div>
            </div>
          </div>
        ))}
      </TagPlay>
      <h2 id="lp-enter-h" data-reveal>
        {ENTER_TEXT.heading}
      </h2>
      <a className="btn btn-primary lp-enter-cta" href={CHECK_PATH}>
        {SITE.check}
      </a>
      <p className="lp-foot lp-foot-centre">{ENTER_TEXT.footnote}</p>
    </section>
  );
}
