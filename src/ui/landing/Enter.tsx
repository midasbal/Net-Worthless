import { ENTER_TEXT } from '@core/copy/landing';

import { AddressForm } from './AddressForm';
import { Dots } from './Dots';
import { Mark } from './Mark';

export function Enter() {
  return (
    <section className="lp-section lp-enter" aria-labelledby="lp-enter-h">
      <Dots id="lp-dots-enter" />
      <h2 id="lp-enter-h" data-reveal>
        <Mark heading={ENTER_TEXT.heading} />
      </h2>
      <AddressForm />
    </section>
  );
}
