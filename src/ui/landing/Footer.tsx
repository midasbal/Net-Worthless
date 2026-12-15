// The footer: one flat block of the accent, ink on it. Only links that exist. It carries what SPEC 5 and 10 ask of every footer:
// CoinGecko's attribution, "Powered by Jupiter" with the API's name, and the never-asks line.
import Link from 'next/link';

import { ATTRIBUTION, CHECK_PATH, FEEDBACK_URL, LICENSE_URL, PRODUCT_NAME, REPOSITORY_URL } from '@core/constants';
import { FOOTER_TEXT } from '@core/copy/landing';

export function Footer() {
  const { product, source, data } = FOOTER_TEXT.columns;
  return (
    <footer className="lp-footer">
      <div className="lp-footer-top">
        <div className="lp-footer-lead">
          <p className="lp-footer-tag">{FOOTER_TEXT.tagline}</p>
          <p>{FOOTER_TEXT.about}</p>
          <a className="btn btn-ink" href={CHECK_PATH}>
            {product.check}
          </a>
        </div>
        <nav aria-label={product.heading}>
          <h2>{product.heading}</h2>
          <ul>
            <li>
              <a href={CHECK_PATH}>{product.check}</a>
            </li>
            <li>
              <a href="#how-it-works">{product.how}</a>
            </li>
            <li>
              <a href="#proof">{product.proof}</a>
            </li>
            <li>
              <a href="#faq">{product.faq}</a>
            </li>
            <li>
              <Link href="/docs/introduction">{product.docs}</Link>
            </li>
          </ul>
        </nav>
        <nav aria-label={source.heading}>
          <h2>{source.heading}</h2>
          <ul>
            <li>
              <a href={REPOSITORY_URL} target="_blank" rel="noopener noreferrer">
                {source.repository}
              </a>
            </li>
            <li>
              <a href={LICENSE_URL} target="_blank" rel="noopener noreferrer">
                {source.licence}
              </a>
            </li>
            <li>
              <a href={FEEDBACK_URL} target="_blank" rel="noopener noreferrer">
                {source.feedback}
              </a>
            </li>
          </ul>
        </nav>
        <div className="lp-footer-data">
          <h2>{data.heading}</h2>
          <ul>
            <li>
              <a href={ATTRIBUTION.coingecko.url} target="_blank" rel="noopener noreferrer">
                {ATTRIBUTION.coingecko.text}
              </a>
            </li>
            <li>
              {ATTRIBUTION.jupiter.text} {'·'} {ATTRIBUTION.jupiter.apiLabel}
            </li>
          </ul>
        </div>
      </div>
      <div className="lp-footer-base">
        <p className="lp-live">
          <i aria-hidden="true" />
          {FOOTER_TEXT.status}
        </p>
        <ul>
          {FOOTER_TEXT.lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>
      {/* The name, set as wide as the page and cut by its edge: the Drop, "less" one step down and hollow. */}
      <svg className="lp-giant" viewBox="0 0 1000 148" role="img" aria-label={PRODUCT_NAME}>
        <text x="4" y="128" textLength="988" lengthAdjust="spacingAndGlyphs" aria-hidden="true">
          Net Worth
          <tspan dy="18">less</tspan>
        </text>
      </svg>
    </footer>
  );
}
