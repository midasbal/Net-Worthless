import { CHECK_PATH } from '@core/constants';
import { ENTER_TEXT } from '@core/copy/landing';

import { AddressForm } from './AddressForm';
import { Attribution } from './Attribution';
import { Dots } from './Dots';
import { ORCA } from './figures';
import { Mark } from './Mark';
import { PriceTag } from './PriceTag';
import { SectionLabel } from './SectionLabel';

export function Enter() {
  return (
    <section className="lp-section lp-enter" aria-labelledby="lp-enter-h">
      <Dots id="lp-dots-enter" />
      <div className="lp-enter-stage">
        <PriceTag>
          <div className="lp-tag">
            <div className="lp-tag-face">
              <i className="lp-eyelet" />
              <span className="lp-tag-was">{ORCA.value}</span>
              <span className="lp-tag-note">{ENTER_TEXT.tag.listed}</span>
              <span className="lp-tag-now">
                <b>{ORCA.poolMoney}</b>
                <span>{ENTER_TEXT.tag.real}</span>
              </span>
            </div>
          </div>
        </PriceTag>
      </div>
      <div className="lp-enter-way">
        <SectionLabel id="enter" />
        <h2 id="lp-enter-h" data-reveal>
          <Mark heading={ENTER_TEXT.heading} />
        </h2>
        <a className="btn btn-primary lp-enter-cta" href={CHECK_PATH}>
          {ENTER_TEXT.enter}
        </a>
        <p className="lp-or">{ENTER_TEXT.or}</p>
        <AddressForm />
        <p className="lp-foot">{ENTER_TEXT.footnote}</p>
        <Attribution />
      </div>
    </section>
  );
}
