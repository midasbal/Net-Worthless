// The pages for people who use the app. Every sentence here is about what the code does today; what is not built is said to be
// not built. Figures that are measurements come from the landing page's recorded ones and are passed in, never typed here.
import { CANONICAL_ADDRESS, BATCH, MARKET_RECORD, PRICE_IMPACT_CONFIRM_BPS, PRIORITY_FEE_CAP_LAMPORTS, PRICING, SALE, SLIPPAGE_BPS, THRESHOLDS } from '../../constants';

import type { DocPage } from './types';

/** Recorded figures the pages quote, computed again by test/landing.test.ts. */
export interface Recorded {
  readonly held: number;
  readonly orcaListed: string;
  readonly orcaPool: string;
  readonly closeAccounts: number;
  readonly closeSol: string;
}

/** Selling has its engine and its tests, and no screen yet. The pages about it say so while this is false. */
export const SELLING_SCREEN = true;

const quiet = THRESHOLDS.gateQuietDays;
const day = `$${THRESHOLDS.meaningfulDayUsd}`;
const oldDays = PRICING.oldAfterSeconds / 86_400;
const percent = (bps: number) => String(bps / 100);
const lamports = (n: number) => String(n / 1_000_000_000);

export const usingPages = (recorded: Recorded): readonly DocPage[] => [
  {
    slug: 'introduction',
    group: 'use',
    title: 'Introduction',
    summary: 'What your wallet lists, what it would really sell for, and what you can do about the difference.',
    icon: 'eye',
    related: ['check-a-wallet', 'reading-the-numbers', 'safety-and-privacy'],
    blocks: [
      { kind: 'h', id: 'the-question', text: 'A different question' },
      { kind: 'p', text: 'A wallet app multiplies each balance by a price and adds the results up. For a token that nobody trades, that total is not money you can get. Net Worthless asks what you could sell each holding for today, and shows the answer beside the listed figure.' },
      {
        kind: 'story',
        caption: 'One public wallet, from recordings made between 6 and 10 December 2026.',
        name: 'Orca',
        listedLabel: "At CoinGecko's old price",
        listed: recorded.orcaListed,
        realLabel: 'In the pool behind that price',
        real: recorded.orcaPool,
      },
      { kind: 'p', text: `That wallet holds ${recorded.held} tokens. This one is an extreme case, and it is why the app reads the market behind each price instead of trusting the price alone.` },
      { kind: 'h', id: 'steps', text: 'What you do with it' },
      {
        kind: 'steps',
        items: [
          { title: 'Look up a wallet', text: 'Paste an address, or connect your own. Looking needs no signature.' },
          { title: 'Read the two figures', text: 'What CoinGecko lists, what you could sell about, and the gap between them.' },
          { title: 'Read why', text: 'Each holding shows its facts: the money in its pool, the last trade, what Jupiter answered.' },
          { title: 'Take back deposits, clear the junk, sell one token', text: 'Close empty accounts to get their SOL back, burn tokens with no market one tick at a time, or sell one token into SOL.' },
        ],
      },
      { kind: 'note', tone: 'plain', title: 'Selling', text: 'Selling is one token at a time, from its row, with a fresh quote and a second check before your wallet is asked.' },
    ],
  },
  {
    slug: 'check-a-wallet',
    group: 'use',
    title: 'Check a wallet',
    summary: 'Paste an address, open an example, or connect your own wallet.',
    icon: 'wallet',
    related: ['reading-the-numbers', 'safety-and-privacy'],
    blocks: [
      { kind: 'h', id: 'three-ways', text: 'Three ways in' },
      {
        kind: 'tiles',
        items: [
          { icon: 'inbox', title: 'Paste an address', text: 'On the front page or on /check. The address goes after the # in the address bar, a part your browser does not send to the server.', tag: 'Read only' },
          { icon: 'eye', title: 'Open an example', text: 'The example wallets on /check are public addresses, read live like any other.', tag: 'Read only' },
          { icon: 'wallet', title: 'Connect your wallet', text: 'Connect in the header of /check. Only then, and only for that wallet, can anything be signed.', tag: 'Desktop' },
        ],
      },
      { kind: 'note', tone: 'warning', title: 'Never paste a recovery phrase or a private key', text: 'The app needs a public address and nothing else. If you paste something that looks like a phrase or a key, it is refused and not sent anywhere. If the phrase was real, move your funds to a new wallet.' },
      { kind: 'h', id: 'what-happens', text: 'What happens after you press Check' },
      {
        kind: 'flow',
        caption: 'A wallet check, in the order it runs.',
        nodes: [
          { icon: 'server', title: 'Read the wallet', text: 'Its SOL and every token account, from the Solana network.' },
          { icon: 'coin', title: 'Ask CoinGecko', text: 'A price, a pool and a last trade for each token.' },
          { icon: 'swap', title: 'Ask Jupiter', text: 'A sell quote for each holding, largest first.' },
          { icon: 'bars', title: 'Show the figures', text: 'Each one with where it came from and when.' },
        ],
      },
      { kind: 'p', text: "Jupiter limits requests made without a key, so a wallet with many tokens fills in over a while. The figures say when they are not complete yet." },
      { kind: 'h', id: 'phones', text: 'On a phone' },
      { kind: 'p', text: 'A phone can check any wallet. It cannot sign: signing needs a desktop wallet extension, so the panels that close, burn or sell are for the desktop.' },
    ],
  },
  {
    slug: 'reading-the-numbers',
    group: 'use',
    title: 'Reading the numbers',
    summary: 'Where each figure comes from, what is left out of it, and what the evidence lines mean.',
    icon: 'bars',
    related: ['check-a-wallet', 'burning-junk', 'data-sources'],
    blocks: [
      { kind: 'h', id: 'three-figures', text: 'The three figures' },
      {
        kind: 'lineage',
        caption: 'Where the three figures come from.',
        items: [
          { figure: 'CoinGecko lists', from: ['Your balances (Solana network)', 'Current prices (CoinGecko)'], how: 'Balance times current price, added up. Holdings with only an old price are not added. SOL, wrapped SOL, USDC and USDT take CoinGecko\'s reference price.' },
          { figure: 'You could sell about', tone: 'good', from: ['Sell quotes (Jupiter)', 'SOL price (CoinGecko)'], how: "The SOL Jupiter quotes for each holding that can move, less the token's own transfer fee, valued at CoinGecko's SOL price. Frozen, paused and non-transferable balances are left out." },
          { figure: 'The gap', tone: 'warning', from: ['The two figures above'], how: 'What CoinGecko lists less what you could sell, counted only where the answer is known. Holdings still unanswered, or needing smaller sales, are not counted, and the screen says so.' },
        ],
      },
      { kind: 'note', tone: 'plain', title: 'A quote is a reading, not a promise', text: 'Prices and quotes move. Each figure carries its time, and a quote from a minute ago may not be there now.' },
      { kind: 'h', id: 'old-prices', text: 'Old prices' },
      { kind: 'p', text: `A price is current if its pool traded in the last ${oldDays} days, or if CoinGecko's default answer still has one. Otherwise it is old: the holding shows it with the word old, and it is never added into what CoinGecko lists.` },
      {
        kind: 'scale',
        caption: 'What time since the last trade changes.',
        marks: [
          { at: `${oldDays} days`, label: 'The price is old: shown, not added', tone: 'warning' },
          { at: `${quiet} days`, label: `No day of ${day} traded for this long is one of the two burn signals`, tone: 'refused' },
        ],
      },
      { kind: 'h', id: 'evidence', text: 'Evidence lines' },
      { kind: 'p', text: 'Under a holding, each line states one measurement and names its source. No line says why something happened.' },
      {
        kind: 'table',
        caption: 'Examples of evidence lines and their sources.',
        head: ['A line like', 'Comes from'],
        rows: [
          ['The pool behind this price holds $0.50 of USDC', 'CoinGecko pool data'],
          ['Last trade 49 days ago', 'CoinGecko pool data'],
          ['Jupiter: no quote', 'Jupiter'],
          ["Frozen by the token's issuer", 'The account on the Solana network'],
          ['Top-10 holders own 92%', 'CoinGecko token information, a risk fact'],
        ],
      },
      { kind: 'p', text: 'Risk facts, such as holder concentration or a mint authority, are shown as facts. They decide nothing: they are never a reason to burn.' },
      { kind: 'h', id: 'market-record', text: 'The market record' },
      { kind: 'p', text: `Open a holding to read its history from CoinGecko's daily candles: since when it has been quiet, the last day with at least ${day} traded, and whether the value on the row is more than everything ever traded. The peak is the highest median of daily closes over ${THRESHOLDS.peakWindowDays} days, so one spike cannot set it.` },
      { kind: 'note', tone: 'plain', title: 'Small holdings', text: `A holding listed under $${THRESHOLDS.dustUsd} is not quoted. Its line says so.` },
    ],
  },
  {
    slug: 'closing-empty-accounts',
    group: 'use',
    title: 'Closing empty accounts',
    summary: 'Every token account holds a SOL deposit. An empty one still holds it until it is closed.',
    icon: 'empty',
    related: ['burning-junk', 'safety-and-privacy', 'transaction-safety'],
    blocks: [
      { kind: 'h', id: 'deposit', text: 'What the deposit is' },
      { kind: 'p', text: 'Holding a token on Solana takes a token account, and the account is created with a deposit of SOL, called rent. When the token is gone the account stays, with the deposit inside. Closing it sends the deposit to your wallet.' },
      {
        kind: 'flow',
        caption: 'Closing an empty account.',
        nodes: [
          { icon: 'box', title: 'Empty account', text: 'No tokens, deposit still inside.' },
          { icon: 'eye', title: 'You review it', text: 'The accounts, the total, the fee.' },
          { icon: 'key', title: 'Your wallet signs', text: 'It shows you the transaction first.' },
          { icon: 'check', title: 'SOL in your wallet', text: 'The receipt is read from the network.', tone: 'good' },
        ],
      },
      {
        kind: 'stats',
        items: [
          { value: String(recorded.closeAccounts), label: 'accounts closed in the recorded run' },
          { value: recorded.closeSol, label: 'SOL their deposits held, 10 December 2026, test wallet', tone: 'good' },
          { value: lamports(PRIORITY_FEE_CAP_LAMPORTS.closeOrBurn), label: 'SOL, the most priority fee one close or burn transaction may carry' },
        ],
      },
      { kind: 'h', id: 'review', text: 'What the review shows' },
      {
        kind: 'list',
        items: [
          'Each account that will be closed, and the SOL it holds.',
          'The network fee, about and never more than, and what you get back after it.',
          'What does not happen: no token is moved, sold or burned, no approval is given, and nothing is paid to this app.',
          'Accounts that stay, each with the reason.',
          'How many transactions there are, and in how many wallet requests.',
        ],
      },
      { kind: 'h', id: 'which-stay', text: 'Which accounts stay' },
      { kind: 'p', text: 'An account is left alone when it cannot be closed safely: it holds a balance, someone else is its close authority, it has a confidential balance, it uses a token extension the app does not know, or closing it would cost more than it returns. A frozen empty account can still be closed. Withheld transfer fees are moved to the token first, in the same transaction.' },
      { kind: 'note', tone: 'warning', title: 'Approvals end with the account', text: 'If an account you close has approved another address to move its token, closing it ends that approval. The review says how many accounts this is true of.' },
      { kind: 'h', id: 'interrupted', text: 'If the page is interrupted' },
      { kind: 'p', text: 'While transactions are unresolved, the page asks before you leave. If you reload anyway, it reads what became of them from the network and shows the receipt. A transaction nobody can account for yet is called unknown, never a success.' },
    ],
  },
  {
    slug: 'burning-junk',
    group: 'use',
    title: 'Burning junk',
    summary: 'Destroy tokens with no market, and only after two independent signals agree there is none.',
    icon: 'flame',
    related: ['closing-empty-accounts', 'reading-the-numbers', 'transaction-safety'],
    blocks: [
      { kind: 'note', tone: 'refused', title: 'A burn cannot be undone', text: 'A token with no market may still stand for something: a receipt, a membership, a claim. If you are not sure what it is, keep it.' },
      { kind: 'h', id: 'gate', text: 'The burn check' },
      { kind: 'p', text: `The check runs when you ask, on up to ${MARKET_RECORD.maxGateEvaluationsPerRun} tokens at a time. A token must pass every step. A missing answer is never treated as a no.` },
      {
        kind: 'gate',
        caption: 'The burn check, as a series of questions.',
        pass: 'No',
        stops: 'Kept',
        steps: [
          { ask: 'Is it frozen, paused or non-transferable?', by: 'The network', stop: 'Yes: it cannot be moved' },
          { ask: 'Is it wrapped SOL or a collectible, or is the wallet controlled by a program?', by: 'The network', stop: 'Yes: never burned here' },
          { ask: 'Can a program still create more of it?', by: 'The network', stop: 'Yes: pool shares and receipts look like this' },
          { ask: 'Does Jupiter quote a sale of it?', by: 'Jupiter', stop: 'Yes, or no answer' },
          { ask: `Did a day of ${day} or more trade in the last ${quiet} days?`, by: 'CoinGecko', stop: 'Yes, or not fully readable' },
        ],
        end: { icon: 'flame', title: 'May be burned', text: 'Only if you tick it. Nothing is preselected and there is no select all.', tone: 'refused' },
      },
      { kind: 'h', id: 'typing', text: 'When you have to type' },
      { kind: 'p', text: `A tick is enough only for a token worth under $${THRESHOLDS.typedConsentUsd}. Worth more, or of unknown value, which every unlisted token is, you type its symbol if that names it without doubt, and otherwise the last ${THRESHOLDS.mintTailChars} characters of its mint address. The full address is shown above the field. Nothing is filled in for you.` },
      { kind: 'h', id: 'run', text: 'What happens when you confirm' },
      {
        kind: 'list',
        items: [
          'The review has already said how many times your wallet will ask.',
          `Each burn closes its account in the same transaction, so the deposit comes back. Up to ${BATCH.maxBurnClosePairsPerTransaction} such pairs fit in one transaction.`,
          'Each transaction is checked and simulated before your wallet is asked. If a simulation refuses, the wallet never opens.',
          'If you decline in the wallet, that is final: the app does not ask again.',
          'A receipt, read from the network, says what was burned.',
        ],
      },
      { kind: 'h', id: 'limits', text: 'What the check cannot see' },
      { kind: 'p', text: 'A deposit receipt or a ticket whose mint authority was given up, or belongs to an ordinary wallet, has no market by its nature and can pass the check. That is why the tick and the typing are yours.' },
      { kind: 'note', tone: 'plain', title: 'If CoinGecko cannot be reached', text: 'Burning is off. One of the two signals would be missing, and the screen says so. Closing empty accounts still works.' },
    ],
  },
  {
    slug: 'selling-one-token',
    group: 'use',
    title: 'Selling one token',
    summary: 'One token into SOL, checked in your browser before your wallet is asked to sign.',
    icon: 'swap',
    related: ['reading-the-numbers', 'transaction-safety', 'safety-and-privacy'],
    blocks: [
      { kind: 'h', id: 'what', text: 'What a sale is' },
      { kind: 'p', text: "A sale takes one token from your main account for it and turns it into SOL through Jupiter's routing. Each sale starts from one row, with its Sell button, and there is no batch selling." },
      { kind: 'p', text: 'The transaction holds the sale and the small steps it needs: a temporary wrapped-SOL account that is opened and closed again, and the fee settings. Nothing else is allowed in it.' },
      {
        kind: 'flow',
        caption: 'From asking to sell to the receipt.',
        nodes: [
          { icon: 'swap', title: 'A fresh quote', text: 'Asked of Jupiter now, from your browser.' },
          { icon: 'server', title: 'A transaction', text: 'Jupiter builds it through our server.' },
          { icon: 'twice', title: 'Checked again', text: 'Your browser decodes it and simulates it with a second network provider.' },
          { icon: 'key', title: 'You confirm, your wallet signs', text: 'Exactly the bytes that were checked.' },
        ],
      },
      { kind: 'h', id: 'minimum', text: 'The least you will get' },
      { kind: 'p', text: `The review states an amount of SOL: at least that, or nothing is sold. You choose the slippage in the review itself: ${SLIPPAGE_BPS.options.map(percent).join(' percent, ')} percent, and ${percent(SLIPPAGE_BPS.default)} percent unless you choose. Another choice asks Jupiter again, and gives a new review. If the route built would pay more than one point under Jupiter's own quote, it is not offered.` },
      { kind: 'h', id: 'second', text: 'When it asks a second time' },
      {
        kind: 'tiles',
        items: [
          { icon: 'alert', title: 'High price impact', text: `Jupiter puts the impact above ${percent(PRICE_IMPACT_CONFIRM_BPS)} percent, or it cannot be measured.`, tone: 'warning' },
          { icon: 'clock', title: 'The price moved', text: `The fresh figure is more than ${percent(THRESHOLDS.priceMovedBps)} percent worse than the one you saw.`, tone: 'warning' },
        ],
      },
      { kind: 'h', id: 'partial', text: 'Selling a part' },
      { kind: 'p', text: 'When Jupiter will not take a holding all at once but quotes a part of it, that part can be offered, with the share it is and what stays unsold. The part is never chosen for you, and if Jupiter no longer takes it, nothing smaller is tried.' },
      { kind: 'h', id: 'checks', text: 'Why a sale can be refused' },
      {
        kind: 'list',
        items: [
          'The independent check fails: it is tried once more with a fresh build, and after a second failure the sale is blocked. There is no weaker fallback.',
          'The wallet has too little SOL for the fee and a temporary account. If closing empty accounts would cover it, that is offered first, and nothing is closed unless you choose to.',
          'Jupiter has no quote for the amount now.',
          `A review older than ${SALE.reviewMaxAgeMs / 1000} seconds is not signed. The review says when to press Sell by. A new one is made and shown, and anything you had ticked on the old one starts again.`,
        ],
      },
      { kind: 'p', text: `After a sale, the emptied account can be closed as a transaction of its own to get its deposit back. The review shows the network fee and the most it can be: the priority fee of a sale is capped at ${lamports(PRIORITY_FEE_CAP_LAMPORTS.swap)} SOL.` },
    ],
  },
  {
    slug: 'safety-and-privacy',
    group: 'use',
    title: 'Safety and privacy',
    summary: 'What the app can never do, who sees what, and how to know you are on the real site.',
    icon: 'lock',
    related: ['transaction-safety', 'security-model', 'check-a-wallet'],
    blocks: [
      { kind: 'h', id: 'never', text: 'What it never does' },
      {
        kind: 'tiles',
        items: [
          { icon: 'key', title: 'Never asks for a recovery phrase', text: 'Or a private key. No page, no support message, no exception. Anyone who asks for one in this name is not us.', tone: 'refused' },
          { icon: 'lock', title: 'Never holds your keys', text: 'Signing happens in your wallet. The app can only ask, and you can say no.' },
          { icon: 'eye', title: 'Never signs while you look', text: 'Checking a wallet asks for no signature and no approval.' },
          { icon: 'coin', title: 'Never charges', text: 'There is no fee to this app. Network fees go to the network.' },
        ],
      },
      { kind: 'h', id: 'who', text: 'Who sees what' },
      { kind: 'who' },
      { kind: 'p', text: 'Our server does not store or log wallet addresses. The company that hosts it records that the server made outgoing calls, and we cannot see how much of each call it keeps.' },
      { kind: 'h', id: 'browser', text: 'Kept in your browser' },
      { kind: 'p', text: 'While a run is unfinished, your browser keeps the addresses and signatures needed to resume it after a reload. The receipt is kept for the tab. Nothing of this is sent to us.' },
      { kind: 'h', id: 'real-site', text: 'Know the real site' },
      { kind: 'address', label: 'The only address', address: CANONICAL_ADDRESS, text: 'A copy of this site can look exactly the same. Check the address bar before you connect, and read what your wallet shows before you sign.' },
      { kind: 'p', text: "Wallets warn about sites that are new or unknown to their lists, and this one is new. A warning is the wallet's decision to make. Check that the address above is the one in your address bar, read the transaction your wallet shows, and stop if it differs from the review." },
    ],
  },
  {
    slug: 'whats-next',
    group: 'use',
    title: "What's next",
    summary: 'What we plan after the hackathon. Plans, not promises.',
    icon: 'clock',
    related: ['introduction', 'safety-and-privacy'],
    blocks: [
      { kind: 'h', id: 'phones', text: 'Signing on phones' },
      {
        kind: 'tiles',
        items: [
          { icon: 'wallet', title: 'Mobile Wallet Adapter', text: 'Let a phone close, burn and sell through its own wallet app, with the same checks as the desktop. It is not supported today.', tag: 'Planned' },
        ],
      },
      { kind: 'h', id: 'approvals', text: 'Approvals you forgot about' },
      {
        kind: 'tiles',
        items: [
          { icon: 'key', title: 'Revoke one approval', text: 'The app already shows that an account has approved another address. The plan is to let you end that approval, one at a time, never ticked for you and never all at once.', tag: 'Planned' },
        ],
      },
      { kind: 'h', id: 'sooner', text: 'Knowing sooner' },
      {
        kind: 'tiles',
        items: [
          { icon: 'alert', title: 'When a market dies', text: 'Tell you that a holding has stopped trading, if you ask to be told. Today there is no database and no account, so this needs a design that stays as close to that as it can.', tag: 'Idea to design' },
        ],
      },
      { kind: 'h', id: 'wider', text: 'Wider, only if it stays honest' },
      {
        kind: 'tiles',
        items: [
          { icon: 'signals', title: 'Other chains', text: 'Only where a sell quote and a market history can both be had, so that the figures and the burn check mean what they mean here.', tag: 'Open question' },
        ],
      },
    ],
  },
];
