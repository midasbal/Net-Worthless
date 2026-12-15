// The landing page's wording. Every claim here is held to the code or to a record; where a proposal claimed more than the code
// does, the wording is narrower (planning/LANDING.md). Straight apostrophes, as in all product copy. Figures are not here: they
// are in src/ui/landing/figures.ts, computed again by test/landing.test.ts. A heading given in three parts has its middle word
// highlighted.

/** The label over each section after the hero, in page order: its number is its place here. */
export const SECTION_TEXT = {
  statement: 'Evidence',
  proof: 'Proof',
  how: 'Method',
  coingecko: 'Data',
  safety: 'Safety',
  faq: 'FAQ',
  enter: 'Enter',
} as const;

export const TOP_TEXT = {
  button: 'Back to top',
  /** Read out where the keyboard lands after the button. */
  target: 'Top of page',
} as const;

export const HERO_TEXT = {
  pill: 'Live on Solana mainnet',
  headline: ['Net worth, less the ', 'worthless.'],
  body: [
    { text: 'See what your Solana wallet would ', key: false },
    { text: 'really sell for', key: true },
    { text: ', take back the ', key: false },
    { text: 'SOL locked', key: true },
    { text: ' in empty accounts, and clear the ', key: false },
    { text: 'junk', key: true },
    { text: ' safely.', key: false },
  ],
  how: 'How it works',
  safety: 'Read-only until you act. Never asks for your seed phrase.',
  figure: {
    label: 'One holding in a real public wallet',
    name: 'A token named Orca',
    old: "CoinGecko's onchain price for it, from a trade 49 days earlier",
    real: 'of USDC in the pool behind that price',
    excluded: 'The app marks it an old price and leaves it out of your listed total.',
    other: 'CoinGecko lists a different token as Orca.',
    spoken: (old: string, real: string) => `CoinGecko's onchain price puts this holding at ${old}. The pool behind that price holds ${real} of USDC.`,
  },
  footnote: "Balance read 6 Dec 2026; CoinGecko's onchain price and pool figure 7 Dec 2026; CoinGecko's coin list 10 Dec 2026.",
} as const;

export const STATEMENT_TEXT = {
  heading: ['See what is behind the ', 'gap', '.'],
  body: "CoinGecko prices a holding; Jupiter quotes what it would sell for. Where the two are 3% or more apart, CoinGecko's own data sits beside the gap: the pool behind the price, the last trade, the day's volume.",
  hint: 'Open a row to see its evidence.',
  card: 'One public wallet',
  held: (all: number) => `${all} token holdings`,
  shown: (shown: number, all: number) => `${shown} of ${all} holdings shown`,
  columns: { name: 'Holding', listed: 'CoinGecko', real: 'Jupiter would pay' },
  notes: { oldPrice: 'old price', inPool: 'in its pool; no quote recorded', part: 'for 43% of it', fee: 'approximate: transfer fee' },
  plain: 'Within 3% of the listed value: the app adds no evidence line to such a row.',
  footnote: "Balances read 6 Dec 2026; CoinGecko prices and pool figures and Jupiter quotes 7 Dec 2026; CoinGecko's coin list 10 Dec 2026. Quotes are in SOL, shown in dollars at the SOL price recorded with them.",
} as const;

export const PROOF_TEXT = {
  heading: ['Run on mainnet. Check it ', 'yourself', '.'],
  body: "Three transactions from the project's own test wallet. The three changes to its balance add up to the figure.",
  centre: "added to the test wallet's SOL balance, from before the first transaction to after the third, network fees paid",
  close: { kind: 'Close', unit: 'accounts', detail: (sol: string) => `Empty, each holding a deposit: ${sol} SOL of deposits came back.` },
  burn: { kind: 'Burn', unit: 'tokens', detail: 'Confirmed by typing the last four characters of its address. The empty account closed with it.' },
  sale: { kind: 'Sale', unit: 'BONK', detail: (arrived: string, minimum: string) => `${arrived} SOL arrived, above the ${minimum} minimum.` },
  change: 'Balance',
  exact: (sol: string) => `Exactly +${sol} SOL`,
  open: 'See the transaction',
  disclosure: (date: string, bought: number, minted: number) => `The project set up this test wallet for the demonstration on ${date} (UTC): it bought ${bought} tokens on Jupiter and minted ${minted} test tokens of its own to stand in for junk.`,
  setup: 'See the first setup transaction',
  footnote: "Transactions of 10 Dec 2026, read from the chain on 14 Dec 2026, run through the app's own checks by a test script. Each balance change is after its network fee. The typed confirmation is from the project's run notes: the chain does not record it.",
} as const;

export const HOW_TEXT = {
  heading: ['How it ', 'works', ''],
  today: {
    label: 'Your wallet today',
    cards: [
      { icon: 'tag', text: '$21,216.17 on paper. $0.50 in the pool behind it.' },
      { icon: 'twins', text: "A token sharing a famous token's name." },
      { icon: 'box', text: 'Empty accounts, each holding a SOL deposit.' },
      { icon: 'clock', text: 'A price from a trade 49 days old.' },
      { icon: 'key', text: 'An approval you gave once, still on the account.' },
      { icon: 'inbox', text: 'Tokens that turned up uninvited.' },
    ],
  },
  ours: {
    label: 'Net Worthless',
    title: 'Look first. Sign only what you choose.',
    text: "Give it an address. It reads what is there, sets CoinGecko's price beside what Jupiter would pay, and changes nothing until you do.",
    steps: [
      { title: 'Look', text: 'Paste an address or connect a wallet. Reading needs no signature.', pill: 'Read only', tone: 'plain' },
      { title: 'Compare', text: 'See listed value beside what would sell, with evidence where the two are 3% or more apart.', pill: 'Explained', tone: 'good' },
      { title: 'Clean up', text: 'Sell one token at a time, take back deposits in empty accounts, and burn what has no market.', pill: 'Your call', tone: 'care' },
      { title: 'Keep the record', text: 'Each transaction is checked before you sign, then followed until it confirms or expires.', pill: 'Receipt', tone: 'good' },
    ],
  },
} as const;

export const COINGECKO_TEXT = {
  heading: ['What ', 'CoinGecko', ' tells us'],
  body: 'The app reads these through the CoinGecko API. Each answers one question.',
  cards: [
    { id: 'money', source: 'Pool reserves', icon: 'pool', title: 'How much money is behind the price?', body: 'The SOL, USDC or USDT on the other side of the pool a price comes from.', figure: '$0.50', example: 'Of USDC, behind the price that put one holding at $21,216.17.', pill: 'include_composition=true' },
    { id: 'name', source: 'Coin list', icon: 'twins', title: 'Is it the token you think it is?', body: 'Whether CoinGecko lists a different token under the same name, by contract address.', example: 'It lists a different token as Orca.', pill: '/coins/list?include_platform=true' },
    { id: 'trade', source: 'Token prices', icon: 'clock', title: 'When did it last trade?', body: 'The price of a holding, and how old the trade behind it is.', example: "Orca's: 49 days before it was read.", pill: '/tokens/multi' },
    { id: 'history', source: 'Pool history', icon: 'bars', title: 'Has anyone traded it lately?', body: 'Before a burn is offered: whether a day of $10 or more has traded in the last 90.', example: null, pill: '/pools/{pool}/ohlcv/day' },
    { id: 'authority', source: 'Token info', icon: 'key', title: 'Who can still mint or freeze it?', body: 'Holders, authorities and GT score. Risk facts, never a reason to burn.', example: null, pill: '/tokens/{mint}/info' },
    { id: 'reference', source: 'Reference price', icon: 'coin', title: 'What is a SOL worth?', body: 'The reference price of SOL, USDC and USDT, for the dollar figures.', example: null, pill: '/simple/price' },
  ],
  independent: 'Net Worthless is an independent project: CoinGecko neither backs nor endorses it.',
} as const;

export const SAFETY_TEXT = {
  heading: ['What ', 'protects', ' the wallet'],
  cards: [
    { icon: 'eye', title: 'Read-only until you act', text: 'Looking takes an address and nothing else.' },
    { icon: 'check', title: 'Checked before you sign', text: 'Anything outside what you reviewed is refused.' },
    { icon: 'twice', title: 'Sales are checked twice', text: 'Your browser checks each sale again, through a second node.' },
    { icon: 'signals', title: 'Two signals before a burn', text: 'No route at any size on Jupiter, no market on CoinGecko, then your confirmation.' },
    { icon: 'lock', title: 'Never your seed phrase', text: 'Your wallet does the signing. The app never sees a key.' },
    { icon: 'empty', title: 'Nothing kept about you', text: 'No account, no database, and no wallet address in our server logs.' },
  ],
  open: { icon: 'code', title: 'Open source', text: 'MIT licensed. Every check above is there to read.', link: 'Read it on GitHub' },
} as const;

export const BUILT_TEXT = {
  line: 'Built on these services. None of them backs or endorses this project.',
  tiles: {
    solana: { name: 'Solana', role: 'The chain' },
    coingecko: { name: 'CoinGecko', role: 'Prices and evidence' },
    jupiter: { name: 'Powered by Jupiter', role: 'Quotes and routes' },
    helius: { name: 'Helius', role: 'Reading and sending' },
    publicnode: { name: 'PublicNode', role: 'The second check' },
  },
} as const;

export const ENTER_TEXT = {
  heading: ['What would your wallet ', 'really', ' sell for?'],
  enter: 'Enter the app',
  or: 'or check any address',
  label: 'Solana address',
  placeholder: 'Paste a Solana address',
  button: 'Check',
  safety: 'Read-only. Never asks for your seed phrase.',
  tag: { listed: "CoinGecko's onchain price", real: 'in the pool behind it' },
  footnote: "The tag shows one holding of a real public wallet: balance read 6 Dec 2026; CoinGecko's onchain price and pool figure 7 Dec 2026.",
  refused: {
    empty: 'Paste an address first.',
    invalid: 'That is not a Solana address.',
    phrase: 'That looks like a seed phrase. It was cleared. Never paste one into a website, including this one.',
    secret: 'That is too long for an address: it may be a private key. It was cleared. Never paste one into a website.',
  },
} as const;

export const FAQ_TEXT = {
  heading: ['Go on, be ', 'suspicious', '.'],
  sub: 'It is your wallet. Here is what the code can back up.',
  curious: { title: 'Still curious?', text: 'Every answer here can be checked in the source.', button: 'Read it on GitHub' },
  items: [
    { q: 'Why is my number smaller here?', a: 'A total built from listed prices assumes every holding can be sold at them. This one asks Jupiter what each holding would fetch, and puts the evidence beside the large gaps. Bad news, with receipts.' },
    { q: 'Do you need my seed phrase?', a: 'No. Reading a wallet takes only its address, and signing happens inside your own wallet. A website that asks for your seed phrase is not your friend.' },
    { q: 'Can it move anything without me?', a: 'No. It holds no key, so it cannot sign. Each change is a transaction your wallet signs, checked first against what you reviewed. It can ask; you can say no.' },
    { q: 'What happens when I close an empty account?', a: (sol: string, accounts: number) => `Its SOL deposit comes back to your wallet and the account stops existing. It held no tokens, so nothing leaves with it. On 10 Dec, ${accounts} of ours gave back ${sol} SOL. If that token finds you again, someone pays a new deposit.` },
    { q: 'Why will it not let me burn this token?', a: 'Because something might still want it. A burn needs Jupiter to find no route at any size, and CoinGecko to show no pool, or 90 days without a trade worth the name. Frozen and non-transferable tokens, pool shares, collectibles and wrapped SOL stay. A missing answer also means it stays.' },
    { q: 'Is CoinGecko wrong?', a: "No. It reports what the market did. Sometimes the market's last word was a trade 49 days old, in a pool holding fifty cents. We show that part too." },
    { q: 'Does it cost anything?', a: 'We take no fee and add no tip; a route carrying a platform fee is refused. Solana charges its network fee, and some tokens take their own cut when they move. The chain is less generous than we are.' },
    { q: 'Do you keep my data?', a: 'There is no account and no database, and our server logs no wallet address. Reading sends your address to Helius; a sale also sends it to Jupiter and PublicNode. CoinGecko is asked about tokens, never about you.' },
    { q: 'Can I undo a burn or a sale?', a: 'No. A transaction that lands is final, which is why it asks before you sign. The chain has no returns desk.' },
    { q: 'What about my NFTs?', a: 'They are not valued and never burned: this app reads token markets, not NFT marketplaces. Your cartoon ape is safe, and unappraised.' },
  ],
} as const;

export const FOOTER_TEXT = {
  tagline: 'Net worth, less the worthless.',
  about: 'See what your Solana wallet would really sell for, take back the SOL in empty accounts, and clear out the rest safely.',
  columns: {
    product: { heading: 'Product', check: 'Check a wallet', how: 'How it works', proof: 'Proof', faq: 'FAQ', docs: 'Docs' },
    source: { heading: 'Source', repository: 'GitHub repository', licence: 'MIT licence', feedback: 'Feedback for CoinGecko' },
    data: { heading: 'Data' },
  },
  status: 'Solana mainnet',
  lines: ['Built for the Long Tail hackathon', 'Not financial advice', 'Never asks for your seed phrase or private key'],
} as const;
