// One card for each protection the code has (planning/LANDING.md lists where). The cards warm under the pointer; only the one with a
// link takes the keyboard's focus, and warms with it.
import { REPOSITORY_URL } from '@core/constants';
import { SAFETY_TEXT } from '@core/copy/landing';

import { Icon } from './Icon';
import { Mark } from './Mark';
import { SectionLabel } from './SectionLabel';

export function Safety() {
  const { open } = SAFETY_TEXT;
  return (
    <section className="lp-section lp-safety-section" aria-labelledby="lp-safety-h">
      <header className="lp-head" data-reveal>
        <SectionLabel id="safety" />
        <h2 id="lp-safety-h">
          <Mark heading={SAFETY_TEXT.heading} />
        </h2>
      </header>
      <ul>
        {SAFETY_TEXT.cards.map((card) => (
          <li key={card.title} data-reveal>
            <Icon name={card.icon} />
            <h3>{card.title}</h3>
            <p>{card.text}</p>
          </li>
        ))}
        <li className="lp-safe-open" data-reveal>
          <Icon name={open.icon} />
          <div>
            <h3>{open.title}</h3>
            <p>{open.text}</p>
          </div>
          <a className="btn" href={REPOSITORY_URL} target="_blank" rel="noopener noreferrer">
            {open.link}
          </a>
        </li>
      </ul>
    </section>
  );
}
