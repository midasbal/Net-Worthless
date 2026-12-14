// The landing page. No FAQ and no footer yet: the builder will give their design.
import { Header } from '@ui/site/Header';

import { BuiltOn } from './BuiltOn';
import { CoinGeckoSays } from './CoinGeckoSays';
import { Enter } from './Enter';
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
      </main>
      <Reveal />
    </>
  );
}
