import { COINGECKO_TEXT } from '@core/copy/landing';

import { Attribution } from './Attribution';
import { Icon } from './Icon';
import { Mark } from './Mark';
import { SectionLabel } from './SectionLabel';

export function CoinGeckoSays() {
  return (
    <section className="lp-section lp-cg" aria-labelledby="lp-cg-h">
      <header className="lp-head" data-reveal>
        <SectionLabel id="coingecko" />
        <h2 id="lp-cg-h">
          <Mark heading={COINGECKO_TEXT.heading} />
        </h2>
        <p className="lp-body">{COINGECKO_TEXT.body}</p>
        <Attribution />
        <p className="lp-foot">{COINGECKO_TEXT.independent}</p>
      </header>
      <ul className="lp-bento">
        {COINGECKO_TEXT.cards.map((card) => (
          <li key={card.id} className={`lp-bento-${card.id}`} data-reveal>
            <Icon name={card.icon} />
            <h3>{card.title}</h3>
            <p>{card.body}</p>
            {'figure' in card && <p className="lp-figure">{card.figure}</p>}
            {card.example !== null && <p className="lp-example">{card.example}</p>}
            <div className="lp-source">
              <span>{card.source}</span>
              <code>{card.pill}</code>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
