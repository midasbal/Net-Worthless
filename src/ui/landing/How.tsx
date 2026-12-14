// How it works, as two panels: a wallet as it is (a loose pile, deliberately untidy, inside its own frame), and the same wallet
// read by the app, in order. Every card is true in general or from the recordings; every step is what the code does.
import { HOW_TEXT } from '@core/copy/landing';

import { Icon } from './Icon';
import { LivelyPile } from './LivelyPile';
import { Mark } from './Mark';
import { SectionLabel } from './SectionLabel';

export function How() {
  const { today, ours } = HOW_TEXT;
  return (
    <section className="lp-section lp-how" id="how-it-works" aria-labelledby="lp-how-h">
      <header className="lp-head" data-reveal>
        <SectionLabel id="how" />
        <h2 id="lp-how-h">
          <Mark heading={HOW_TEXT.heading} />
        </h2>
      </header>
      <div className="lp-compare">
        <LivelyPile label={today.label}>
          {today.cards.map((card) => (
            <li key={card.text}>
              <Icon name={card.icon} />
              <span>{card.text}</span>
            </li>
          ))}
        </LivelyPile>
        <div className="lp-ours" data-reveal>
          <p className="lp-panel-label">{ours.label}</p>
          <h3>{ours.title}</h3>
          <p className="lp-ours-text">{ours.text}</p>
          <ol>
            {ours.steps.map((step) => (
              <li key={step.title}>
                <div>
                  <h4>{step.title}</h4>
                  <p>{step.text}</p>
                </div>
                <span className={`lp-status lp-status-${step.tone}`}>{step.pill}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
