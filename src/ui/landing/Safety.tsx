// One card for each protection the code has (planning/LANDING.md lists where). The cards warm under the pointer and on focus.
import { SAFETY_TEXT } from '@core/copy/landing';

export function Safety() {
  return (
    <section className="lp-section lp-safety-section" aria-labelledby="lp-safety-h">
      <header className="lp-head" data-reveal>
        <h2 id="lp-safety-h">{SAFETY_TEXT.heading}</h2>
      </header>
      <ul>
        {SAFETY_TEXT.cards.map((card) => (
          <li key={card.title} tabIndex={0} data-reveal>
            <h3>{card.title}</h3>
            <p>{card.text}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
