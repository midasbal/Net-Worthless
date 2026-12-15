// The landing page.
import { TOP_TEXT } from '@core/copy/landing';
import { Header } from '@ui/site/Header';

import { BackToTop, TOP_ID } from './BackToTop';

import { BuiltOn } from './BuiltOn';
import { CoinGeckoSays } from './CoinGeckoSays';
import { Enter } from './Enter';
import { Faq } from './Faq';
import { Footer } from './Footer';
import { FragmentForward } from './FragmentForward';
import { How } from './How';
import { Proof } from './Proof';
import { Reveal } from './Reveal';
import { Safety } from './Safety';
import { Story } from './Story';

export function Landing() {
  return (
    <>
      <FragmentForward />
      {/* Where the back-to-top button puts the keyboard: before everything, and outside the pinned story, whose own focus handling
          would otherwise jump there at once. */}
      <span className="lp-sr" id={TOP_ID} tabIndex={-1}>
        {TOP_TEXT.target}
      </span>
      <Header home />
      <main className="lp" id="main" tabIndex={-1}>
        <Story />
        <BuiltOn />
        <Proof />
        <How />
        <CoinGeckoSays />
        <Safety />
        <Faq />
        <Enter />
        <BackToTop />
      </main>
      <Footer />
      <Reveal />
    </>
  );
}
