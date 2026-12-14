import { COINGECKO_TEXT } from '@core/copy/landing';

import { Attribution } from './Attribution';

export function CoinGeckoSays() {
  return (
    <section className="lp-section lp-cg" aria-labelledby="lp-cg-h">
      <header className="lp-head" data-reveal>
        <h2 id="lp-cg-h">{COINGECKO_TEXT.heading}</h2>
        <p className="lp-body">{COINGECKO_TEXT.body}</p>
        <Attribution />
        <p className="lp-foot">{COINGECKO_TEXT.independent}</p>
      </header>
      <ul>
        {COINGECKO_TEXT.rows.map((row) => (
          <li key={row.path} data-reveal>
            <code>{row.path}</code>
            <p className="lp-cg-data">{row.data}</p>
            <p className="lp-cg-says">{row.says}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
