// The landing page.
import { Header } from '@ui/site/Header';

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
      <Header />
      <main className="lp">
        <Story />
        <Proof />
        <How />
        <CoinGeckoSays />
        <Safety />
        <BuiltOn />
        <Enter />
        <Faq />
      </main>
      <Footer />
      <Reveal />
    </>
  );
}
