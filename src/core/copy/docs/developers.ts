// The pages for developers: how the code is arranged, what it calls, what it checks and how to run it. Every limit comes from
// the constants the code runs on; counts of files are taken at build; sizes are measured in a browser. check:copy reads this folder.
import {
  API, BATCH, BREAKER, INDEPENDENT_RPC_ORIGIN, LIGHTHOUSE, MARKET_RECORD, PRIORITY_FEE_CAP_LAMPORTS, REPOSITORY_URL, UPSTREAM,
} from '../../constants';

import type { DocPage } from './types';

/** Counted when the app is built (next.config.mjs). */
export interface BuildCounts {
  readonly testFiles: number;
  readonly liveFiles: number;
  readonly recordings: number;
  readonly guards: number;
  readonly budgetKb: number;
}

/** JavaScript that arrives only when its part is first used, gzip: what a browser downloaded at each step of one production
 * build, in the order below. Measured, not computed: measure again when a part changes. */
export const LAZY_PARTS = [
  { part: 'The wallet view', when: 'An address is opened', kb: 93 },
  { part: 'Wallet connection', when: 'Connect is pressed', kb: 7 },
  { part: 'Closing accounts', when: 'A close is first reviewed', kb: 28 },
  { part: 'Burning, beyond what closing loaded', when: 'The burn check is first opened', kb: 17 },
  { part: 'Selling, beyond what closing loaded', when: 'Sell is first pressed on a row', kb: 10 },
  { part: 'Share card', when: 'A card is first made', kb: 6 },
] as const;

const lamports = (n: number) => String(n / 1_000_000_000);
const seconds = (ms: number) => ms / 1000;

export const developerPages = (counts: BuildCounts): readonly DocPage[] => [
  {
    slug: 'architecture',
    group: 'dev',
    title: 'Architecture',
    summary: 'Four layers with one direction of imports, and code that arrives when it is needed.',
    icon: 'box',
    related: ['data-sources', 'transaction-safety', 'testing'],
    blocks: [
      { kind: 'h', id: 'layers', text: 'The layers' },
      { kind: 'p', text: 'A Next.js app in strict TypeScript. The rules that decide anything about money or a transaction live in `src/core` and know nothing of the network. A lint rule refuses an import in the wrong direction.' },
      {
        kind: 'layers',
        caption: 'The layers of the code, from what you see to the rules underneath.',
        items: [
          { name: 'UI', path: 'src/ui', text: 'Screens, sheets and these pages. The routes in src/app put them at their addresses.', rule: 'Never imports server code' },
          { name: 'Client', path: 'src/client', text: 'Headless orchestration: reading, quoting, gating, signing, receipts.', rule: 'Never imports server code' },
          { name: 'Server', path: 'src/server', text: 'API routes, upstream clients, keys, the relay.', rule: 'Never imports client or UI code' },
          { name: 'Core', path: 'src/core', text: 'Pure rules: money, classification, the burn gate, the transaction policy, all wording.', rule: 'Imports no other layer' },
        ],
      },
      { kind: 'p', text: 'Two more fences: decimals go through `src/core/money` only, and Solana libraries are imported inside `src/core/solana` only.' },
      { kind: 'h', id: 'lazy', text: 'What loads when' },
      { kind: 'p', text: `A page's first JavaScript must stay under ${counts.budgetKb} KB gzip, or the build check fails. The parts below arrive the first time they are used.` },
      {
        kind: 'table',
        caption: 'Parts loaded on first use, gzip, measured in a browser on 15 December 2026.',
        head: ['Part', 'Loads when', 'About'],
        rows: LAZY_PARTS.map((p) => [p.part, p.when, `${p.kb} KB`]),
      },
      { kind: 'h', id: 'rendering', text: 'Rendering' },
      { kind: 'p', text: 'Every page is rendered per request, because the Content-Security-Policy carries a nonce made for that request. The wallet address is never part of it: it stays after the # in your browser.' },
      { kind: 'p', text: `The source is at [the repository](repo), under the MIT licence.` },
    ],
  },
  {
    slug: 'data-sources',
    group: 'dev',
    title: 'Data sources',
    summary: 'What is asked, of whom, through which path, and how fast.',
    icon: 'server',
    related: ['architecture', 'reading-the-numbers', 'security-model'],
    blocks: [
      { kind: 'h', id: 'flow', text: 'The paths' },
      {
        kind: 'wires',
        caption: 'Who asks what of whom. A path with our server in it uses a key that never reaches the browser.',
        lanes: [
          { path: ['Browser', 'Our server', 'CoinGecko'], what: 'Prices, pools, candles, token information' },
          { path: ['Browser', 'Our server', 'Helius'], what: 'Reading the wallet, simulating, sending' },
          { path: ['Browser', 'Our server', 'Jupiter'], what: 'Building a sale' },
          { path: ['Browser', 'Jupiter'], what: 'Sell quotes, without a key' },
          { path: ['Browser', 'PublicNode'], what: 'A second, independent check of a sale' },
          { path: ['Browser', "CoinGecko's image hosts"], what: 'Token logos' },
        ],
      },
      { kind: 'h', id: 'coingecko', text: 'CoinGecko' },
      { kind: 'p', text: 'All through our server, from the Pro API. Answers are checked against a schema, and a row that cannot be read is said to be unreadable rather than guessed.' },
      {
        kind: 'table',
        caption: 'CoinGecko endpoints and what each answers.',
        head: ['Endpoint', 'Answers'],
        rows: [
          ['`/onchain/networks/solana/tokens/multi/{mints}`', 'Price, reserve, volume, top pools and last trade, up to 50 mints a call'],
          ['`/onchain/networks/solana/tokens/{mint}/info`', 'Holders, top-10 share, GT score, authorities: the risk facts'],
          ['`/onchain/networks/solana/tokens/{mint}/pools`', 'The pools of one token'],
          ['`/onchain/networks/solana/pools/{pool}/ohlcv/day`', 'Daily candles: the market record and the burn check'],
          ['`/simple/price`', 'Reference prices of SOL, USDC and USDT'],
          ['`/coins/list`', 'Which coins CoinGecko lists on Solana, for the facts about names'],
        ],
      },
      { kind: 'h', id: 'jupiter', text: 'Jupiter' },
      {
        kind: 'table',
        caption: 'Jupiter endpoints and what each is for.',
        head: ['Endpoint', 'For'],
        rows: [
          ['`/swap/v2/order`', 'A quote only, without a taker, asked by your browser'],
          ['`/swap/v2/build`', 'The instructions of a sale, asked by our server with its key'],
          ['`/price/v3`', 'A value for each holding, only while CoinGecko cannot be reached'],
        ],
      },
      { kind: 'h', id: 'rpc', text: 'Helius and PublicNode' },
      { kind: 'p', text: `Helius is our server's door to the Solana network. The route accepts a fixed list of methods, and sends only transactions this app could have built. PublicNode, at \`${INDEPENDENT_RPC_ORIGIN}\`, is asked directly by your browser to check a sale, so that the check does not rest on our server.` },
      { kind: 'h', id: 'pacing', text: 'Pacing' },
      {
        kind: 'table',
        caption: 'The limits the code keeps to.',
        head: ['Upstream or route', 'Kept to'],
        rows: [
          ['CoinGecko', `${UPSTREAM.coingecko.perMinute} calls a minute, bursts of ${UPSTREAM.coingecko.burst}`],
          ['Helius', `${UPSTREAM.helius.perSecond} requests a second, ${UPSTREAM.helius.sendPerSecond} send a second`],
          ['Jupiter quotes', `${UPSTREAM.jupiter.orderPacing.documentedLimit} each ${seconds(UPSTREAM.jupiter.orderPacing.documentedWindowMs)} seconds without a key`],
          ['Our CoinGecko and RPC routes', `${API.perMinute.coingecko} and ${API.perMinute.rpc} requests a minute for each client, on each server instance`],
          ['Our send and build routes', `${API.perMinute.send} and ${API.perMinute.build} a minute`],
          ['Burn check', `At most ${MARKET_RECORD.maxGateCallsPerToken} CoinGecko calls a token, ${MARKET_RECORD.maxGateEvaluationsPerRun} tokens a run`],
        ],
      },
      { kind: 'h', id: 'fallback', text: 'When CoinGecko is down' },
      { kind: 'p', text: `After ${BREAKER.consecutiveFailures} counted failures in a row within ${seconds(BREAKER.windowMs)} seconds, the server answers that CoinGecko is unavailable and probes until it is back. The app says so, shows what it can from the network and Jupiter, and turns burning off.` },
    ],
  },
  {
    slug: 'transaction-safety',
    group: 'dev',
    title: 'Transaction safety',
    summary: 'What has to be true before a wallet is asked to sign, and before anything is sent.',
    icon: 'check',
    related: ['security-model', 'closing-empty-accounts', 'burning-junk'],
    blocks: [
      { kind: 'h', id: 'pipeline', text: 'The pipeline' },
      { kind: 'p', text: 'Closing, burning and selling go through the same checks. Each stage can only stop a transaction; none repairs one.' },
      {
        kind: 'pipeline',
        caption: 'The checks a transaction passes, in order.',
        stages: [
          { title: 'Plan from a fresh read', where: 'Browser', text: 'Only the accounts and amounts you agreed to, from what the chain says now.' },
          { title: 'Policy', where: 'Browser', text: 'Every program, instruction, account and amount is named or refused. You are the only signer and the fee payer.' },
          { title: 'Simulate and compare balances', where: 'Browser', text: 'The transaction is simulated, and what it would change in your wallet and token accounts must match what was agreed.' },
          { title: 'Independent check, for a sale', where: 'Browser and PublicNode', text: 'Lookup tables, reads and a simulation from a provider our server has no part in. Two failures block the sale.' },
          { title: 'Your wallet', where: 'Wallet', text: 'It shows the transaction and signs it, or you decline.', tone: 'good' },
          { title: 'Compare what was signed', where: 'Browser', text: 'The signed transaction may differ from the prepared one only in the ways listed below.' },
          { title: 'Relay guard', where: 'Server', text: 'Size, one valid signature, the policy again and the comparison again. An abuse control, not the thing you rely on.' },
          { title: 'Send, confirm, read the receipt', where: 'Network', text: 'A result is what the chain says. What cannot be established is called unknown.' },
        ],
      },
      { kind: 'h', id: 'policy', text: 'What the policy binds' },
      {
        kind: 'list',
        items: [
          'Only compute budget, Token, Token-2022, associated token and Jupiter programs, and never the System program at top level.',
          'A close pays its deposit to you. A burn names the planned mint, amount and decimals, once.',
          'A sale spends exactly the amount you asked from the one account, pays wrapped SOL to a temporary account of yours that the same transaction closes, takes no platform fee, and enforces at least the minimum you agreed.',
          `A priority fee of at most ${lamports(PRIORITY_FEE_CAP_LAMPORTS.closeOrBurn)} SOL for a close or burn and ${lamports(PRIORITY_FEE_CAP_LAMPORTS.swap)} SOL for a sale.`,
          `At most ${BATCH.maxTransactionsPerWave} transactions in one wallet request.`,
        ],
      },
      { kind: 'h', id: 'wallet-changes', text: 'What a wallet may change' },
      { kind: 'p', text: 'Some wallets add their own guard instructions, from a program called Lighthouse, before signing. The comparison allows its assertions that only read, a higher compute-unit limit, another price within the cap, and a newer blockhash. Nothing else.' },
      {
        kind: 'stats',
        items: [
          { value: String(LIGHTHOUSE.readOnlyAssertions.length), label: 'read-only Lighthouse instructions allowed, by number' },
          { value: 'None', label: "upgrade authority on Lighthouse's program data, read on 15 December 2026 at slot 481595989", tone: 'good' },
        ],
      },
      { kind: 'note', tone: 'plain', title: 'What the finding means', text: 'With no upgrade authority the deployed program cannot be replaced, so the instructions allowed today keep doing what they do today.' },
    ],
  },
  {
    slug: 'security-model',
    group: 'dev',
    title: 'Security model',
    summary: 'Who could try to harm a user, what stands in the way, and what nothing here can stop.',
    icon: 'lock',
    related: ['transaction-safety', 'safety-and-privacy', 'testing'],
    blocks: [
      { kind: 'h', id: 'actors', text: 'Who, and what stands in the way' },
      {
        kind: 'tiles',
        items: [
          { icon: 'tag', title: 'A token issuer', text: 'Picks a name, a logo and extensions, and airdrops into any wallet. Its text is only ever shown as text; a burn needs two signals, a tick and typing.' },
          { icon: 'picture', title: 'A hostile page', text: 'Cannot frame the app. It can copy how it looks, which is why the address matters.' },
          { icon: 'alert', title: 'An abusive client', text: 'Meets fixed parameters, size caps and rate limits. The relay only sends what this app could have built.' },
          { icon: 'server', title: 'A wrong server or upstream', text: 'The browser checks each transaction itself, and a sale against an independent provider as well.' },
          { icon: 'wallet', title: 'A mistake of your own', text: 'Nothing is preselected, the review comes before the wallet, and a reload finds the receipt again.' },
          { icon: 'box', title: 'A dependency', text: 'Every version is pinned exactly, and a check fails on a range or an unused package.' },
        ],
      },
      { kind: 'h', id: 'guards', text: 'The guards' },
      { kind: 'p', text: `\`pnpm check\` runs ${counts.guards} of them over the code and the build. A finding fails it.` },
      {
        kind: 'table',
        caption: 'Each repository check and what it prevents.',
        head: ['Check', 'Prevents'],
        rows: [
          ['`check:render`', 'Raw HTML, inline styles, and links built from anything a token could set'],
          ['`check:copy`', 'Judging words, product wording outside its folder, wrong attribution'],
          ['`check:bundle`', 'Server code, keys or test keys in the browser build; a page over its size budget'],
          ['`check:secrets`', 'A key, a keypair or a private key anywhere in the files'],
          ['`check:deps`', 'A version range, an unused dependency'],
          ['`check:docs`', 'Planning notes finding their way into the repository'],
          ['`check:harness`', 'A developer tool that signs, left in a production build'],
        ],
      },
      { kind: 'h', id: 'headers', text: 'The browser policy' },
      { kind: 'p', text: `The Content-Security-Policy starts from nothing: scripts and styles only from us with the request's nonce, connections only to us, Jupiter and PublicNode, images only from us and CoinGecko's two hosts, no framing, no plugins. Referrers are never sent.` },
      { kind: 'h', id: 'residual', text: 'What remains' },
      {
        kind: 'list',
        items: [
          'A compromised deployment defeats the checks, since they run in the code the attacker would control. Your wallet\'s own preview is then the last line.',
          'A compromised browser or wallet extension is outside what a web page can defend.',
          'A copy of the site cannot be prevented.',
          '"No market" does not mean "worth nothing". Keeping is the default.',
          'The independent check of a sale rests on a third party. If it is down, sales are blocked rather than checked less.',
          'Shared provider limits mean a determined client could slow the app for everyone.',
        ],
      },
    ],
  },
  {
    slug: 'running-it',
    group: 'dev',
    title: 'Running it yourself',
    summary: 'What you need, three keys, and the commands.',
    icon: 'code',
    related: ['testing', 'architecture'],
    blocks: [
      { kind: 'h', id: 'needs', text: 'What you need' },
      {
        kind: 'list',
        items: [
          'Node 22.12 or newer, below 23.',
          'pnpm 12.25.1, the version the project names.',
          'A CoinGecko Pro API key, a Helius key and a Jupiter key.',
        ],
      },
      { kind: 'h', id: 'keys', text: 'The keys' },
      { kind: 'p', text: 'Copy `.env.example` to `.env.local` and fill in the three keys. The server reads them; the browser never gets them. It does not start if one is missing, and says which by name.' },
      {
        kind: 'table',
        caption: 'The environment variables.',
        head: ['Name', 'What it is'],
        rows: [
          ['`COINGECKO_API_KEY`', 'CoinGecko Pro API key'],
          ['`HELIUS_API_KEY`', 'Helius key for Solana reads and sending'],
          ['`JUPITER_API_KEY`', 'Jupiter key, for building sales'],
          ['`COINGECKO_FORCE_UNAVAILABLE`', 'Optional. true serves the fallback, to see it'],
        ],
      },
      { kind: 'h', id: 'run', text: 'Run it' },
      { kind: 'code', label: 'Install and start for development', lines: ['pnpm install', 'pnpm dev'] },
      { kind: 'code', label: 'Build and start as in production', lines: ['pnpm build', 'pnpm start'] },
      { kind: 'h', id: 'checks', text: 'Check it' },
      { kind: 'code', label: 'What a change has to pass', lines: ['pnpm typecheck', 'pnpm lint', 'pnpm test', 'pnpm build', 'pnpm check', 'pnpm audit'] },
      { kind: 'note', tone: 'plain', title: 'Order', text: '`pnpm check` reads the production build, so build first.' },
      { kind: 'p', text: `The repository is at [${REPOSITORY_URL.replace('https://', '')}](repo).` },
    ],
  },
  {
    slug: 'testing',
    group: 'dev',
    title: 'Testing',
    summary: 'An offline suite over recorded answers, and live tests run by hand.',
    icon: 'twice',
    related: ['running-it', 'transaction-safety'],
    blocks: [
      {
        kind: 'stats',
        items: [
          { value: String(counts.testFiles), label: 'offline test files', tone: 'good' },
          { value: String(counts.liveFiles), label: 'live test files, run by hand' },
          { value: String(counts.recordings), label: 'recorded files the offline tests replay' },
          { value: String(counts.guards), label: 'repository checks' },
        ],
      },
      { kind: 'h', id: 'offline', text: 'The offline suite' },
      { kind: 'p', text: '`pnpm test` needs no network and no key. It replays answers recorded from CoinGecko, Jupiter, Helius and the Solana network, and it includes the guards themselves.' },
      {
        kind: 'flow',
        caption: 'How a recorded answer becomes a test.',
        nodes: [
          { icon: 'server', title: 'Ask once, live', text: 'A capture script writes the answer to a file.' },
          { icon: 'inbox', title: 'Keep it', text: 'The file is committed, with anything secret removed.' },
          { icon: 'twice', title: 'Replay it', text: 'The same code that runs in the app reads it.' },
          { icon: 'check', title: 'Assert', text: 'Including the figures the front page shows.', tone: 'good' },
        ],
      },
      { kind: 'h', id: 'signing', text: 'Signing without a wallet' },
      { kind: 'p', text: 'Closing, burning and selling are tested against a model of the chain and fake wallets that sign with published test keys: declined, expired, altered and unknown outcomes included. The front page says the same about its figures: a test computes each one again from the recordings.' },
      { kind: 'h', id: 'live', text: 'Live tests' },
      { kind: 'p', text: '`pnpm test:live` calls the real services with real keys. Some of those files were used to make the recorded runs with a test wallet, whose key is not in the repository.' },
    ],
  },
];
