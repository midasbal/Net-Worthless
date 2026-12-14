'use client';

// /check: what loads with the page. The address is kept in the fragment, which no server is ever sent. Nothing of the engine is
// imported here: the wallet view arrives with one import(), when there is an address to read.
import { useEffect, useState, type ComponentType } from 'react';

import { CHECK_PATH, EXAMPLE_WALLETS } from '@core/constants';
import { CHECK_TEXT } from '@core/copy/check';

import { judgeAddress } from '../landing/address-input';
import { AddressForm } from '../landing/AddressForm';
import { Mark } from '../landing/Mark';

import './check.css';

type Refusal = 'invalid' | 'phrase' | 'secret';
type Route = { readonly kind: 'front'; readonly refused?: Refusal } | { readonly kind: 'wallet'; readonly address: string };

/** The one that shows the most comes first. */
const EXAMPLES = [
  { id: 'spam-heavy', words: CHECK_TEXT.example.spamHeavy },
  { id: 'airdrop-heavy', words: CHECK_TEXT.example.airdropHeavy },
  { id: 'tidy', words: CHECK_TEXT.example.tidy },
] as const;

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** The screen the page's address asks for. Anything that is not an address is taken out of the address at once: it may be a secret. */
function useRoute(): Route | null {
  const [route, setRoute] = useState<Route | null>(null);
  useEffect(() => {
    let shown = '';
    const read = () => {
      const fragment = window.location.hash.slice(1);
      // The skip link's own fragment: the screen stays, and the address goes back where it was.
      if (fragment === 'main') {
        window.history.replaceState(window.history.state, '', shown ? `${CHECK_PATH}#${shown}` : CHECK_PATH);
        document.getElementById('main')?.focus();
        if (shown !== '') return;
      }
      const text = fragment === 'main' ? '' : decoded(fragment).trim();
      const verdict = judgeAddress(text);
      if (verdict.kind === 'ok') {
        shown = text;
        setRoute({ kind: 'wallet', address: text });
      } else {
        shown = '';
        if (verdict.kind !== 'empty') window.history.replaceState(window.history.state, '', CHECK_PATH);
        setRoute(verdict.kind === 'empty' ? { kind: 'front' } : { kind: 'front', refused: verdict.kind });
      }
      window.scrollTo(0, 0);
    };
    queueMicrotask(read);
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  return route;
}

type Screen = ComponentType<{ readonly address: string }>;

export function CheckApp() {
  const route = useRoute();
  const [view, setView] = useState<Screen | 'failed' | null>(null);
  const wanted = route?.kind === 'wallet';

  useEffect(() => {
    if (!wanted || view !== null) return;
    void import('./screen/WalletScreen').then(
      (loaded) => setView(() => loaded.WalletScreen),
      () => setView('failed'),
    );
  }, [wanted, view]);

  if (route === null) {
    return (
      <div className="ck ck-unread">
        <noscript>
          <p className="ck-noscript">{CHECK_TEXT.noScript}</p>
        </noscript>
      </div>
    );
  }

  if (route.kind === 'front') {
    return (
      <div className="ck ck-front">
        <h1 className="ck-title">
          <Mark heading={CHECK_TEXT.heading} />
        </h1>
        <p className="ck-lead">{CHECK_TEXT.lead}</p>
        <AddressForm key={route.refused ?? 'empty'} {...(route.refused ? { refused: route.refused } : {})} />
        <section className="ck-examples" aria-labelledby="ck-examples-h">
          <h2 id="ck-examples-h">{CHECK_TEXT.examples}</h2>
          <ul>
            {EXAMPLES.map(({ id, words }) => (
              <li key={id}>
                <button
                  type="button"
                  className="ck-chip"
                  onClick={() => {
                    window.location.hash = EXAMPLE_WALLETS.find((w) => w.id === id)?.address ?? '';
                  }}
                >
                  <b>{words.title}</b>
                  <span>{words.shows}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
        <div className="ck-said">
          <p>{CHECK_TEXT.directly}</p>
          <p>{CHECK_TEXT.travels}</p>
          <p className="ck-phone">{CHECK_TEXT.phone}</p>
        </div>
      </div>
    );
  }

  const Screen = view === 'failed' ? null : view;
  return (
    <div className="ck ck-wallet">
      <div className="ck-bar">
        <AddressForm key={route.address} label={CHECK_TEXT.another} />
      </div>
      {Screen ? (
        <Screen key={route.address} address={route.address} />
      ) : (
        <div className="ck-state" role="status">
          <p>{view === 'failed' ? CHECK_TEXT.loadFailed : CHECK_TEXT.loading}</p>
          {view === 'failed' && (
            <button type="button" className="btn" onClick={() => window.location.reload()}>
              {CHECK_TEXT.retry}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
