// The services the product's data and transactions depend on, one tile each. A logo is shown only where its owner publishes one for
// this use, unmodified and served from this site (public/logos; sources and rules in planning/LANDING.md); otherwise the name is
// set in our type.
import { BUILT_TEXT } from '@core/copy/landing';

export function BuiltOn() {
  const { solana, coingecko, jupiter, helius, publicnode } = BUILT_TEXT.tiles;
  return (
    <section className="lp-section lp-built" aria-labelledby="lp-built-h">
      <h2 id="lp-built-h" data-reveal>
        {BUILT_TEXT.line}
      </h2>
      <ul>
        <li data-reveal>
          <span className="lp-role">{solana.role}</span>
          <span className="lp-slot lp-wordname">{solana.name}</span>
        </li>
        <li data-reveal>
          <span className="lp-role">{coingecko.role}</span>
          <span className="lp-slot lp-wordname">{coingecko.name}</span>
        </li>
        <li data-reveal>
          <span className="lp-role">{jupiter.role}</span>
          <span className="lp-slot">
            {/* eslint-disable-next-line @next/next/no-img-element -- next/image writes a style attribute, which the CSP refuses */}
            <img src="/logos/jupiter-powered-by.svg" alt={jupiter.name} width="151" height="24" />
          </span>
        </li>
        <li data-reveal>
          <span className="lp-role">{helius.role}</span>
          <span className="lp-slot">
            {/* eslint-disable-next-line @next/next/no-img-element -- next/image writes a style attribute, which the CSP refuses */}
            <img src="/logos/helius.svg" alt={helius.name} width="133" height="28" />
          </span>
        </li>
        <li data-reveal>
          <span className="lp-role">{publicnode.role}</span>
          <span className="lp-slot lp-wordname">{publicnode.name}</span>
        </li>
      </ul>
    </section>
  );
}
