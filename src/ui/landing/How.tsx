import { HOW_TEXT } from '@core/copy/landing';

export function How() {
  return (
    <section className="lp-section lp-how" id="how-it-works" aria-labelledby="lp-how-h">
      <header className="lp-head" data-reveal>
        <h2 id="lp-how-h">{HOW_TEXT.heading}</h2>
      </header>
      <ol>
        {HOW_TEXT.steps.map((step, i) => (
          <li key={step.title} data-reveal>
            <span className="lp-step-n" aria-hidden="true">
              {i + 1}
            </span>
            <h3>{step.title}</h3>
            <p>{step.text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
