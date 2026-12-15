<div align="center">

<a href="https://networthless.vercel.app"><img src="assets/readme/hero.svg" alt="Net Worthless. Net worth, less the worthless. Read the wallet, price it against CoinGecko and Jupiter, explain the gap, act with your own signature." width="100%"></a>

<p>
<a href="https://networthless.vercel.app"><img src="assets/readme/badge-mainnet.svg" alt="Live on Solana mainnet" height="32"></a>
<a href="https://networthless.vercel.app"><img src="assets/readme/badge-app.svg" alt="App: networthless.vercel.app" height="32"></a>
<a href="#testing-and-verification"><img src="assets/readme/badge-checks.svg" alt="7 guards and 1,856 offline tests" height="32"></a>
<a href="#how-solana-is-used"><img src="assets/readme/badge-stack.svg" alt="Built with Next.js 16 and TypeScript 6" height="32"></a>
<a href="LICENSE"><img src="assets/readme/badge-licence.svg" alt="Licence: MIT" height="32"></a>
</p>

</div>

**Net Worthless shows what a Solana wallet would really sell for, and lets you act on the difference: take back the SOL locked in empty accounts, burn tokens that have no market, or sell one token, each only after your own wallet signs.**

Wallets add up *price times balance*. For a token nobody trades, that total is not money you can get. Net Worthless reads any wallet from its address alone, sets **CoinGecko's listed value** beside **what Jupiter would pay today**, and explains every large gap with **CoinGecko's own data**: the pool behind the price, the last trade, the day's volume, the history. Then it offers the three safe actions, with the checks that make them safe.

> **Live:** [networthless.vercel.app](https://networthless.vercel.app) · [Docs](https://networthless.vercel.app/docs/introduction) · [Try the project's own test wallet](https://networthless.vercel.app/check#HFMsAo7e8euZUpPr2bRPYj1GRwictFXoQUzQHVSZqcvX) · [Mainnet proof](#the-mainnet-proof)
>
> Built for the **Superteam Long Tail hackathon** (CoinGecko). Read-only until you act. Never asks for a seed phrase or a private key.

**Jump to:** [Evaluate in two minutes](#evaluate-in-two-minutes) · [The story](#the-story) · [How it works](#how-it-works) · [CoinGecko's API](#how-coingeckos-api-is-used) · [Solana](#how-solana-is-used) · [Safety](#safety) · [Screenshots](#screenshots) · [Run it](#run-it-yourself) · [Testing](#testing-and-verification) · [Fallback](#fallback-and-the-31-december-change) · [Disclosures](#disclosures) · [What's next](#whats-next) · [Hackathon rules](#hackathon-rules) · [Repo layout](#repo-layout) · [Feedback for CoinGecko](#feedback-for-coingecko) · [Licence](#licence-and-attribution)

---

## Evaluate in two minutes

| Criterion | Open this | What you will see | Evidence in the repository |
|---|---|---|---|
| **Usefulness** | [The test wallet in the app](https://networthless.vercel.app/check#HFMsAo7e8euZUpPr2bRPYj1GRwictFXoQUzQHVSZqcvX), no wallet needed | Three figures with their sources and times: what CoinGecko lists, what you could sell about, the gap. Rent in empty accounts to take back. Each holding opens to its evidence. | [`src/core/aggregate.ts`](src/core/aggregate.ts), [`src/core/evidence.ts`](src/core/evidence.ts), [`test/aggregate.test.ts`](test/aggregate.test.ts) |
| **CoinGecko data at work** | Open any row, then [Reading the numbers](https://networthless.vercel.app/docs/reading-the-numbers) | The pool behind a price, the last trade, 24 h volume, a market record drawn from daily candles, risk facts, and a burn gate that needs a CoinGecko signal. Six endpoints, [listed below](#how-coingeckos-api-is-used). | [`src/server/clients/coingecko.ts`](src/server/clients/coingecko.ts), [`src/core/market-record.ts`](src/core/market-record.ts), [`src/core/gate/evaluator.ts`](src/core/gate/evaluator.ts) |
| **Execution** | [The mainnet proof](#the-mainnet-proof) and the [14 docs pages](https://networthless.vercel.app/docs/introduction) | Close, burn and sale transactions on mainnet from the test wallet. Receipts read from the network. Seven repository guards, [71 offline test files](#testing-and-verification), CI on every push. | [`.github/workflows/ci.yml`](.github/workflows/ci.yml), [`scripts/check/`](scripts/check), [`test/`](test) |
| **Solana integration** | [Transaction safety](https://networthless.vercel.app/docs/transaction-safety) | Accounts read in bulk, rent and empty accounts, Token and Token-2022 rules, transactions decoded and judged by a policy, simulated, a sale checked a second time through another RPC provider, Wallet Standard signing. | [`src/core/solana/`](src/core/solana), [`src/client/sale-check.ts`](src/client/sale-check.ts), [`src/client/wallet/session.ts`](src/client/wallet/session.ts) |
| **Design and demo** | [The landing page](https://networthless.vercel.app), then the [docs](https://networthless.vercel.app/docs/introduction) | One design language end to end: ink and jade, hairlines, mono figures, no gradients, flat drawn icons, reduced motion respected, phones first-class. The docs carry diagrams drawn in the same language. | [`src/ui/theme/tokens.css`](src/ui/theme/tokens.css), [`src/ui/landing/`](src/ui/landing), [`src/ui/docs/`](src/ui/docs) |
| **Shareability** | "Make a share card" on any wallet; paste the app's link anywhere | A card drawn in your browser on a canvas: the sentence, the figures, the date, both attribution lines. The address is off by default. Nothing is uploaded. The link preview carries the Orca figures. | [`src/core/share-card.ts`](src/core/share-card.ts), [`src/ui/check/share/`](src/ui/check/share), [`src/app/opengraph-image.ts`](src/app/opengraph-image.ts) |

---

## The story

<p align="center"><img src="assets/readme/story.svg" alt="A token named Orca. CoinGecko's onchain price times the balance gives $21,216.17, from a trade 49 days earlier. The pool behind that price holds $0.50 of USDC. CoinGecko lists a different token as Orca." width="100%"></p>

In one real public wallet (174 token holdings), a token named **Orca** is listed by CoinGecko's onchain price at **$21,216.17**. The same price comes from a trade **49 days earlier**, in a pool that holds **$0.50 of USDC**. And CoinGecko lists a **different token** as Orca, by contract address. Nobody could sell that balance for anything close to $21,216.17. A wallet that adds up price times balance would count it anyway.

| Holding | CoinGecko lists | Jupiter would pay | What the evidence line says |
|---|---|---|---|
| Orca (look-alike) | $21,216.17 | $0.50 in the pool | Old price, last trade 49 days ago. CoinGecko lists a different token as Orca. |
| Epics Token | $69.76 | $13.76 for part | Jupiter will not take it all at once; 43% sells. |
| Crema | $2.57 | $0.12 | The pool holds $0.21 of SOL. Last trade 6 days ago, $0 traded in 24 hours. |
| sHYUSD | $4,565.09 | $4,552.74 | Within 3%: nothing to explain. |

Figures from recordings: balances read 6 Dec 2026, CoinGecko's onchain price and pool figures and Jupiter's quotes 7 Dec, CoinGecko's coin list 10 Dec. They are held in [`src/ui/landing/figures.ts`](src/ui/landing/figures.ts), and [`test/landing.test.ts`](test/landing.test.ts) computes each one again from the recordings. They are history, not a live read.

**Why price times balance is not a net worth.** A price is the last trade of one pool. It says nothing about how much money is on the other side of that pool, whether anyone traded this week, or whether the token is even the one you think. Net Worthless keeps the listed figure (it is CoinGecko's data) and puts a second figure beside it, what you could sell it for, so the gap is the story.

---

## How it works

### The data flow

```mermaid
flowchart LR
  You([You]) --> App["Browser<br/>the app"]
  App -- "address in a POST body" --> Srv["Our server<br/>holds the three keys"]
  Srv --> CG["CoinGecko Pro API<br/>prices, pools, candles"]
  Srv --> Hel["Helius<br/>Solana RPC"]
  Srv --> JB["Jupiter build<br/>sale instructions"]
  App -- "quotes, no key" --> JQ["Jupiter order<br/>quotes only"]
  App -- "second check of a sale" --> PN["PublicNode<br/>independent RPC"]
  App -- "token logos" --> Img["CoinGecko image hosts"]
  App <-- "you sign here" --> Wal["Your wallet<br/>Wallet Standard"]
  Hel --> Net[("Solana mainnet")]
```

The browser asks our server for CoinGecko and Helius, because those keys must never reach it. It asks Jupiter's quote endpoint and PublicNode directly, because neither needs a key and a second check should not depend on our server. A wallet address travels only in request bodies, never in a URL, and in the browser's address bar only after the `#`. Details and pacing: [Data sources](https://networthless.vercel.app/docs/data-sources).

### Closing empty accounts

```mermaid
sequenceDiagram
  autonumber
  actor U as You
  participant B as Browser
  participant S as Our server
  participant H as Helius
  participant W as Your wallet
  U->>B: Review closing
  B->>S: read the wallet
  S->>H: token accounts
  H-->>B: balances and states
  Note over B: plan only accounts that are empty and closable
  B->>S: simulate the transaction
  S->>H: simulateTransaction
  H-->>B: balance changes
  Note over B: policy check, then compare the simulation with the plan
  B-->>U: the review: accounts, SOL back, fee and its cap
  U->>B: Confirm
  B->>W: the exact bytes that were checked
  W-->>B: signed transaction (or you decline: final)
  Note over B: compare what was signed with what was prepared
  B->>S: send
  Note over S: relay guard judges it again
  S->>H: sendTransaction
  B->>S: ask what became of it
  S->>H: signature status
  B-->>U: receipt read from the network
```

### Burning

```mermaid
sequenceDiagram
  autonumber
  actor U as You
  participant B as Browser
  participant S as Our server
  participant C as CoinGecko
  participant J as Jupiter
  participant W as Your wallet
  U->>B: Check what can be burned
  B->>J: a quote for each token, at any size
  B->>S: pools and 90 days of candles
  S->>C: tokens/pools and ohlcv/day
  C-->>B: the market record
  Note over B: the burn gate: both signals, or the token is kept
  B-->>U: offered tokens, nothing ticked, the evidence for each
  U->>B: tick each token, type what is asked
  Note over B: the gate runs again just before building
  B->>S: simulate burn and close together
  B-->>U: the review: what is destroyed, deposits back, requests
  U->>B: Confirm
  B->>W: the checked transaction
  W-->>B: signed (or declined: final)
  B->>S: send, then read the receipt
```

### Selling one token

```mermaid
sequenceDiagram
  autonumber
  actor U as You
  participant B as Browser
  participant J as Jupiter order
  participant S as Our server
  participant JB as Jupiter build
  participant P as PublicNode
  participant W as Your wallet
  U->>B: Sell on one row
  B->>J: a fresh quote, now
  B->>S: build the sale at this slippage
  S->>JB: build
  JB-->>B: the instructions
  Note over B: decode it and judge it by the transaction policy
  B->>P: lookup tables, account states
  B->>P: simulate
  P-->>B: the balance changes
  Note over B: second check: input falls by at most the amount, SOL rises by at least the minimum, nothing else moves. Two failures block the sale.
  B-->>U: the review: you get about, at least, impact, fee and its cap, expiry
  U->>B: tick the extra confirmations if asked, then Sell
  Note over B: a review older than 45 seconds is never signed
  B->>W: the exact bytes that were checked
  W-->>B: signed (or declined: final)
  B->>S: send, then read the receipt
```

Every transaction is judged against the same policy before a wallet is asked: [Transaction safety](https://networthless.vercel.app/docs/transaction-safety).

---

## How CoinGecko's API is used

All calls go through our server with the Pro key, which never reaches the browser. Answers are checked against a schema; a row that cannot be read is called unreadable, never guessed. The client is [`src/server/clients/coingecko.ts`](src/server/clients/coingecko.ts), kept to 450 calls a minute ([`src/core/constants.ts`](src/core/constants.ts)).

| Endpoint | What it answers | What the app says because of it | A real example |
|---|---|---|---|
| `/onchain/networks/solana/tokens/multi/{mints}` with `include=top_pools&include_composition=true` | Price, reserves, volume, top pools, last trade, and the money on each side of the price pool | The listed value, the "old price" label, the pool line ("holds $0.50 of USDC"), the last-trade age | The Orca case above: a price from a trade 49 days old, a pool with $0.50 of USDC |
| `/onchain/networks/solana/tokens/{mint}/info` | Holders, top-10 share, GT score, mint and freeze authority | Risk facts, shown as facts and never as a reason to burn | 15 Dec 2026: JUP reported no mint and no freeze authority. When CoinGecko reports none, the app shows the chain's own value and says so. |
| `/onchain/networks/solana/tokens/{mint}/pools` | The pools of one token | How many pools the burn check must read (at most 6) | A token with more than 6 pools is never offered for burning. |
| `/onchain/networks/solana/pools/{pool}/ohlcv/day` | Daily candles, paged back to a pool's first day | The market record chart, the last day with $10 or more traded, the peak, and the second burn signal (a day of $10 or more in the last 90) | [`test/market-record.test.ts`](test/market-record.test.ts) pages three pools back to their creation, with the repeated boundary candle removed |
| `/simple/price` | Reference prices of SOL, USDC and USDT | The dollar value of every SOL amount, and the listed value of those four assets | 15 Dec 2026: SOL at $56.36 |
| `/coins/list?include_platform=true` | Which coins CoinGecko lists on Solana | "CoinGecko lists this token as Orca": the look-alike fact | The Orca look-alike, from the 10 Dec coin list |

**The burn gate needs CoinGecko.** A token is offered for burning only if Jupiter finds no route at any size *and* CoinGecko shows no pool, or no day of $10 or more traded in 90 days. With CoinGecko unreachable, burning is off, not weaker ([fallback](#fallback-and-the-31-december-change)). Evidence for every figure sits beside it, from the same data: [Reading the numbers](https://networthless.vercel.app/docs/reading-the-numbers). What we found while building on the API is in [FEEDBACK.md](FEEDBACK.md).

---

## How Solana is used

| Topic | What the app does | Where |
|---|---|---|
| **Reading accounts** | Every token account of the Token and Token-2022 programs, paged by owner, and the mints behind them, decoded in the browser. | [`src/client/account-reader.ts`](src/client/account-reader.ts), [`src/core/solana/token-data.ts`](src/core/solana/token-data.ts) |
| **Rent and empty accounts** | A token account holds a deposit (2,039,280 lamports, 0.00203928 SOL, for a plain 165-byte account). An empty one keeps it until closed. The deposit is read from each account; what a wallet must keep and what a sale needs come from the Rent sysvar, never a constant. | [`src/core/closability.ts`](src/core/closability.ts), [`src/core/funding.ts`](src/core/funding.ts) |
| **Token and Token-2022 rules** | Frozen, paused and non-transferable balances are left alone. A transfer-fee account's withheld fees are harvested in the same transaction, then it closes. Unknown extensions, confidential balances and a close authority that is not yours stop a close. Permissioned burns are refused. | [`src/core/closability.ts`](src/core/closability.ts) |
| **Burning** | `BurnChecked` for the planned mint, amount and decimals, then the account closes in the same transaction; up to 10 pairs per transaction. | [`src/core/solana/policy.ts`](src/core/solana/policy.ts), [`src/core/batch-planner.ts`](src/core/batch-planner.ts) |
| **Building** | Closes and burns are built here. Sales are built by Jupiter's `/build` and then taken apart and judged here. | [`src/core/solana/builders.ts`](src/core/solana/builders.ts), [`src/server/sale-builder.ts`](src/server/sale-builder.ts) |
| **Simulation** | Every transaction is simulated and what it would change in your wallet and token accounts must equal what was agreed. A refusal means the wallet never opens. | [`src/client/simulation-gate.ts`](src/client/simulation-gate.ts), [`src/core/solana/delta.ts`](src/core/solana/delta.ts) |
| **The independent check of a sale** | Lookup tables, account states and a simulation from PublicNode, a provider our server has no part in. If it fails twice the sale is blocked; there is no weaker fallback. | [`src/client/sale-check.ts`](src/client/sale-check.ts), [`src/client/publicnode.ts`](src/client/publicnode.ts) |
| **Wallet Standard** | Wallets are found with the Wallet Standard, not a vendor SDK. The app asks to sign a transaction and never holds a key. A wallet that cannot sign versioned transactions is shown as unusable. | [`src/client/wallet/`](src/client/wallet) |
| **Confirming** | One signature per wallet request, sent through our relay, then watched until the network says confirmed, failed or expired. A result nobody can establish is called unknown. | [`src/client/executor.ts`](src/client/executor.ts), [`src/core/confirmation.ts`](src/core/confirmation.ts) |
| **The Lighthouse allowance** | Some wallets add guard instructions from the Lighthouse program before signing. The comparison allows its read-only assertions (15 instruction numbers, [`LIGHTHOUSE`](src/core/constants.ts)), a higher compute-unit limit, another price within the cap, and a newer blockhash. Nothing else. | [`src/core/solana/signed.ts`](src/core/solana/signed.ts) |
| **Its upgrade-authority finding** | On 15 Dec 2026, at slot 481595989, the program data of Lighthouse (`L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95`) showed **no upgrade authority**: the deployed program cannot be replaced, so the instructions allowed today keep doing what they do today. Check it yourself on [the explorer](https://explorer.solana.com/address/L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95). | [Transaction safety](https://networthless.vercel.app/docs/transaction-safety) |

Libraries: `@solana/kit`, `@solana-program/token`, `@solana-program/token-2022`, `@solana-program/compute-budget`, `@wallet-standard/*` (exact versions under [Hackathon rules](#hackathon-rules)). Solana code is imported only inside [`src/core/solana`](src/core/solana), enforced by a lint rule.

---

## Safety

### What binds every transaction

A close pays its deposit to you. A burn names the planned mint, amount and decimals, once. A sale spends exactly the amount you asked from the one account, pays wrapped SOL to a temporary account of yours that the same transaction closes, takes no platform fee, and enforces at least the minimum you agreed. Only compute budget, Token, Token-2022, associated token and Jupiter programs may appear, and never the System program at top level. You are the only signer and the fee payer. Priority fee caps: 0.00005 SOL for a close or burn, 0.0005 SOL for a sale. At most 8 transactions in one wallet request. The code: [`src/core/solana/policy.ts`](src/core/solana/policy.ts), [`verify.ts`](src/core/solana/verify.ts). The relay on our server judges the same policy again before sending: [`src/server/relay-guard.ts`](src/server/relay-guard.ts).

### The burn gate

```mermaid
flowchart TD
  A([A token the check may consider]) --> Q1{"Frozen, paused or<br/>non-transferable?"}
  Q1 -- yes --> K1([Kept: it cannot be moved])
  Q1 -- no --> Q2{"Wrapped SOL, a collectible,<br/>or a program-controlled wallet?"}
  Q2 -- yes --> K2([Kept: never burned here])
  Q2 -- no --> Q3{"Can a program still<br/>create more of it?"}
  Q3 -- yes --> K3([Kept: pool shares and receipts look like this])
  Q3 -- no --> Q4{"Does Jupiter quote a sale,<br/>at any size?"}
  Q4 -- "yes, or no answer" --> K4([Kept])
  Q4 -- "no route at any size" --> Q5{"Did a day of $10 or more trade<br/>in the last 90 days? CoinGecko"}
  Q5 -- "yes, or not fully readable" --> K5([Kept])
  Q5 -- "no" --> Offer["Offered: nothing is ticked,<br/>no select all"]
  Offer --> T{"Worth $1 or more,<br/>or value unknown?"}
  T -- "yes: type the symbol, or the<br/>last 4 characters of the mint" --> C([You confirm in your wallet])
  T -- "no: the tick is enough" --> C
```

A missing answer is never treated as a no. Thresholds are data in [`src/core/constants.ts`](src/core/constants.ts) and judged in [`src/core/gate/evaluator.ts`](src/core/gate/evaluator.ts); [`test/burn-gate.test.ts`](test/burn-gate.test.ts) walks every branch. Declining in the wallet is final: the app does not ask again. More: [Burning junk](https://networthless.vercel.app/docs/burning-junk).

### The guards

`pnpm check` runs seven repository guards over the code and the build. A finding fails it. They run in [CI](.github/workflows/ci.yml) on every push.

| Guard | Prevents |
|---|---|
| [`check:render`](scripts/check/render.mjs) | Raw HTML, inline styles, and links built from anything a token could set |
| [`check:copy`](scripts/check/copy.mjs) | Judging words, product wording outside its folder, wrong attribution |
| [`check:bundle`](scripts/check/bundle.mjs) | Server code, keys or test keys in the browser build; a page over its 186 KB gzip budget |
| [`check:secrets`](scripts/check/secrets.mjs) | A key, a keypair or a private key anywhere in the files |
| [`check:deps`](scripts/check/deps.mjs) | A version range, an unused dependency |
| [`check:docs`](scripts/check/docs.mjs) | Planning notes finding their way into the repository |
| [`check:harness`](scripts/check/harness.mjs) | A developer tool that signs, left in a production build |

Also: a strict Content-Security-Policy with a per-request nonce, no framing and no referrer ([`src/core/security-headers.ts`](src/core/security-headers.ts)); token names are untrusted text and reach the page only as text; every dependency version is pinned exactly.

### Who sees what

| Who | Sees | Never sees |
|---|---|---|
| Jupiter (from your browser) | Your IP address, and the tokens and amounts quoted | Your wallet address |
| CoinGecko's image hosts (from your browser) | Your IP address, and which tokens are being checked | Your wallet address |
| Our server and the Solana RPC provider | Your wallet address, which we do not store or log | Your keys or seed phrase |
| CoinGecko API (through our server) | The tokens and pools our server asks about | Your wallet address |
| PublicNode (only when you sell) | Your address and the sale transaction, to check it | Your keys |

### Know the real site

The only address of this app is **https://networthless.vercel.app**. A copy of the site can look exactly the same. Check the address bar before you connect, and read what your wallet shows before you sign. Net Worthless **never asks for a recovery phrase or a private key**. Anyone who asks for one in its name is not us. More: [Safety and privacy](https://networthless.vercel.app/docs/safety-and-privacy), [Security model](https://networthless.vercel.app/docs/security-model).

---

## Screenshots

<p align="center">
<img src="assets/readme/screenshot-landing.png" alt="The landing page: the headline, a struck-through $21,216.17 and the $0.50 in the pool behind it, and the floating header." width="100%">
</p>

<p align="center"><sub>The landing page. The header floats and folds to a compact pill as you scroll.</sub></p>

<p align="center">
<img src="assets/readme/screenshot-wallet.png" alt="The project's test wallet in the app: the holdings list with the dogwifhat row open, showing its market record chart from CoinGecko's daily candles and the evidence lines." width="100%">
</p>

<p align="center"><sub>The project's own test wallet, a holding opened: CoinGecko's market record and the evidence lines. Read 15 Dec 2026.</sub></p>

<table align="center"><tr>
<td width="62%"><img src="assets/readme/screenshot-docs.png" alt="The docs page Burning junk, with the burn check drawn as a series of questions." width="100%"></td>
<td width="38%" valign="top"><img src="assets/readme/screenshot-phone.png" alt="The same test wallet on a phone: the three figures stacked, read-only." width="100%"></td>
</tr></table>

<p align="center"><sub>A docs page, and the same wallet on a phone (phones read and explain; signing needs a desktop wallet extension).</sub></p>

All four were captured from the production build with live data on 15 Dec 2026, read-only. Only the project's own test wallet is shown.


---

## Run it yourself

**Requirements.** Node `22.12` or newer, below 23 (`.nvmrc` names 22.23.3). pnpm `12.25.1`, the version `package.json` names. Three keys, never committed: [`.env.example`](.env.example) lists their names with empty values.

| Name | What it is |
|---|---|
| `COINGECKO_API_KEY` | CoinGecko Pro API key |
| `HELIUS_API_KEY` | Helius key for Solana reads and sending |
| `JUPITER_API_KEY` | Jupiter key, for building sales |
| `COINGECKO_FORCE_UNAVAILABLE` | Optional. `true` serves the fallback, to see it |

The server reads the keys; the browser never gets them. It does not start if one is missing, and says which by name.

```sh
cp .env.example .env.local     # then fill in the three keys
pnpm install
pnpm dev                       # development server
```

```sh
pnpm build
pnpm start                     # as in production
```

```sh
pnpm typecheck
pnpm lint
pnpm test                      # offline: no network, no key
pnpm build                     # pnpm check reads the production build
pnpm check                     # the seven guards
pnpm audit
```

Every command above was run on 15 Dec 2026 with Node 22.23.3 and pnpm 12.25.1: `typecheck`, `lint`, `build`, `check` and `audit` pass, `pnpm test` passes (71 files, 1,856 tests), and `pnpm dev` starts and reads `.env.local`. `pnpm test:live` calls the real services with real keys; some of its files sign real transactions with a test wallet whose key is not in this repository, so it is not for judges.

<details>
<summary><b>The offline suite and the replay</b></summary>

`pnpm test` needs no network and no key. It replays answers that were recorded once, live, from CoinGecko, Jupiter, Helius and the Solana network, and committed with anything secret removed ([`test/fixtures/`](test/fixtures), 130 files). The code under test is the code that runs in the app: [`test/support/replay-fetch.ts`](test/support/replay-fetch.ts) answers its requests from the files. The wallet views, the three headline figures and the landing page's own numbers are computed again from them. Capture scripts: [`scripts/capture/`](scripts/capture).

Closing, burning and selling are tested against a model of the chain and fake wallets that sign with the published RFC 8032 test keys ([`test/support/signing.ts`](test/support/signing.ts)): declined, expired, altered and unknown outcomes included.
</details>

---

## Testing and verification

| What | Count | Where |
|---|---|---|
| Offline test files | 71 (1,856 tests on 15 Dec 2026) | [`test/`](test) |
| Recorded files the tests replay | 130 | [`test/fixtures/`](test/fixtures) |
| Live test files, run by hand | 31 | [`test/live/`](test/live) |
| Repository guards | 7 | [`scripts/check/`](scripts/check) |
| First-load budget per page | 186 KB gzip | [`scripts/check/bundle-budget.json`](scripts/check/bundle-budget.json) |

The counts of files, recordings and guards are read at build time ([`next.config.mjs`](next.config.mjs)) and shown on the [Testing](https://networthless.vercel.app/docs/testing) and [Architecture](https://networthless.vercel.app/docs/architecture) pages; the test total is from the last full run. The landing page's figures are recomputed from the recordings by a test, so none is typed twice. The transaction check is proved by [`test/sale-controller.test.ts`](test/sale-controller.test.ts) (an altered route, slippage or lookup table is refused before the wallet opens; two failed checks block the sale), [`test/sale-screen.test.ts`](test/sale-screen.test.ts) (the two confirmations, expiry, double confirm, declined is final) and [`test/burn-controller.test.ts`](test/burn-controller.test.ts) (nothing preselected, typing rules).

---

## The mainnet proof

Two sets of transactions from the project's own test wallet, both read back from the chain.

### Through the deployed app, 15 Dec 2026

Run by the builder on the deployed site with a real wallet. Every row below was read from the chain on 16 Dec 2026 (read-only RPC): each is confirmed and finalized, and the wallet's history shows no other transaction between the first close and the last sale. "Net" is the wallet's SOL change over that transaction, fee included. "Paid" is what a sale paid, with the fee put back: the receipt's definition.

| Action | Wallet | What happened | Transaction |
|---|---|---|---|
| **Close** | Phantom | 15 empty accounts closed; net +0.011471146 SOL | [`3wG6wnSV…6zpm`](https://explorer.solana.com/tx/3wG6wnSVDCo8wsrRDw6FTwLVb4bXvYYnYuej4HZNQgah9NQEpuDrpv2hbjYThbTRpND7Z14jEQqtS3sjk4L66zpm) |
| **Close** | Phantom | 6 more closed in the second transaction of the same run; net +0.004521663 SOL | [`327Fsojy…KcT`](https://explorer.solana.com/tx/327FsojyhfD4rj8M7mNJ5MEpK8fKe96pviLexr96nYn9L6A6uhX77VgxVaqFwfFAsxrEpq852bL1xgXfNSncVKcT) |
| **Burn** | Phantom | 998.01 of one test token and 1,000,000 of another burned, their two accounts closed in the same transaction; net +0.001547261 SOL | [`2SfkN5Ez…cpZ7`](https://explorer.solana.com/tx/2SfkN5EzSpXKPr9iXLJunmHnJEL6S95dKdd8P51YJbez9K8LaAHjbfASxp9VvpMp1e8pyywwCn8zZCDE4fTgcpZ7) |
| **Sale** | Backpack | 4,542.934818 GRAPE sold; paid 0.006734687 SOL (quote 0.006735299, minimum 0.006667946) | [`3eshMQSf…fGHJ`](https://explorer.solana.com/tx/3eshMQSfxj3Hmn1e2qCChVwAUpZgeFMfDRKYUYk8TpTBDd4JiC5SUamFcobDS4jpB5HXGEn6CyAf94GCR3CpfGHJ) |
| **Sale** | Backpack | 8.229348 $WIF sold; paid 0.014770022 SOL | [`3A82sJA2…XoZ`](https://explorer.solana.com/tx/3A82sJA2ThYKScqmVQB958KtA2HHveRVXwQvqd3h5z1PYnzX6YnQdrcJ52gKQr5mvzQuQwjJ7hnCYdevP77tYXoZ) |

The two closes took 21 accounts back in all; the burn's two accounts make 23 in the session's receipt. Along the way, as the builder saw them and as the app's own screens said: a close request declined in the wallet ended with "Nothing was sent" and no second prompt; a first burn attempt expired before it landed, so nothing happened and no fee was charged (the chain shows no transaction for it); and Phantom changed the swap transaction after approval twice, which the app refused ([see the wallet warnings below](#disclosures)). The quote and minimum of the first sale are the builder's receipt figures; the chain confirms what it paid. The amounts of tokens and SOL above are from the chain; the burn also ended an old approval on one of the two accounts, which Phantom showed (not checked here).

### The engine's runs, 10 Dec 2026

Three transactions from the same wallet, made with the project's own test scripts before the screens existed. Their balance changes add up to the figure on the landing page.

| Action | What happened | Transaction |
|---|---|---|
| **Close** | 5 empty accounts closed; 0.0038419 SOL of deposits came back | [`u2Myj1b6…rqA`](https://explorer.solana.com/tx/u2Myj1b6UTCKU7gYpqHLWWKCEWq7uGu9MtGjZ8dC9tFjQM7jBkWk4b4YMnbLDqCziXH5M9jZu9zhsc7B4Z59rqA) |
| **Burn** | 998.01 tokens burned, confirmed by typing the last four characters (`66ia`); the empty account closed with it | [`31x91vzz…EV75`](https://explorer.solana.com/tx/31x91vzzqQn2nkhdYMTKtCxTfWtcQYLDPoMp6N647nVPPTMrPntmodwHGHdwMMfe65qAjEdpk24iajxcvqMCEV75) |
| **Sale** | 510,492.91668 BONK sold; 0.016355703 SOL arrived, above the 0.016200243 minimum | [`2Yq3fdc8…bdXe`](https://explorer.solana.com/tx/2Yq3fdc82XKtWpdbYLL8XX4rZruGCVNayyj3LButxhy7EcWpmWky4bXCeu48SfsADvx8sUMeYU5ouxgX53WJbdXe) |

Together: **+0.020978115 SOL** in the test wallet, network fees paid. The record is in [`test/fixtures/solana-rpc/`](test/fixtures/solana-rpc) (`run-close.json`, `run-burn.json`, `run-sale.json`).

---

## Fallback and the 31 December change

The hackathon's CoinGecko key ends on **31 December 2026**. The app is built for that day, and for any day CoinGecko cannot be reached.

- After **3 counted failures in a row within 60 seconds**, the server runs its own fixed health probe; only if that fails too does it answer "CoinGecko is unavailable" and probe periodically until it recovers. Validation errors, plan restrictions and rate limits never count, so a bad request cannot switch the app off ([`src/core/breaker.ts`](src/core/breaker.ts), [`test/fallback.test.ts`](test/fallback.test.ts)).
- The app then shows a permanent banner: *CoinGecko insights are paused. Prices below come from Jupiter. Closing empty accounts and selling still work; burning is off.* (with "the hackathon key ended 31 Dec" added when that is the cause).
- **Still works:** reading balances and account states, Jupiter quotes, closing empty accounts, selling, receipts, the share card (without CoinGecko lines or attribution), the SOL price from Jupiter.
- **Stops:** paper values from CoinGecko, the evidence lines, the market record, and **burning**, because the burn gate needs both signals. Nothing from CoinGecko is shown, and no mocked CoinGecko data ever stands in.
- A manual override, `COINGECKO_FORCE_UNAVAILABLE=true`, takes effect with the next deployment, because that is how the host applies environment changes.

Judging evidence was captured while the key is active, because the degraded mode cannot reproduce the CoinGecko-driven screens.

---

## Disclosures

**The demo wallet.** This demo wallet was created and funded by the builder on 10 Dec 2026. It contains 5 real tokens bought on Jupiter and 8 tokens the builder minted himself to stand in for junk, since real worthless tokens can't be bought. Every transaction is on-chain: [the first setup transaction](https://explorer.solana.com/tx/49gpFAx7G1p22zMZaBtCda48EzNb7Xv3ASrWvBeBYmhgDdgQGbSprw6Ld7pwPJN6EgZb1LbxM5sbERy36MbK2NPK). The valuation numbers elsewhere in the demo come from real public wallets. The minted tokens carry neutral names (DEMO-DEAD-1 and so on) and none is presented as something received. The date and both counts are computed from the recorded setup transactions ([`test/fixtures/solana-rpc/seed-transactions.json`](test/fixtures/solana-rpc/seed-transactions.json)).

**The example wallets** (the chips on [/check](https://networthless.vercel.app/check)):

| Chip | What it shows | Address |
|---|---|---|
| The project's test wallet | Our own, set up for this demonstration | `HFMsAo7e8euZUpPr2bRPYj1GRwictFXoQUzQHVSZqcvX` |
| Many holdings, thin markets | Listed values that the pools cannot pay | `4mAeCBbUuRotXviibCCUQb6suij7fWoVv7sZvwvyG5XW` |
| A long list of holdings | Quotes arriving one by one, largest first | `PEwvWiXaDwAN5yDJ18AYn8y892U1KkdqRSwE1UfJzqi` |

The last two are public wallets of other people, read with their addresses alone; nothing is written to them.

**Warnings seen in wallets.** The three wallets the builder tried all raised a warning about this site. They are each wallet's own decision, shown here word for word and without comment on them:

| Wallet | What it showed |
|---|---|
| **Phantom** | "This dApp may be malicious" (the request was blocked, with a "proceed anyway" option). Later, "This domain is new. Only continue if you trust this site." Closing and burning then worked. |
| **Solflare** | "[…] site detected. We blocked the transaction to protect your assets. Your funds are safe." The first word, which labels the site as a fraud, is left out here because this project's own wording rules keep it out of the repository. There was no option to continue, so the flows were not run with Solflare. |
| **Backpack** | "Backpack has blocked this origin from wallet connections due to malicious or suspicious activity." with an "Ignore and Proceed" option. Both sales were made through Backpack. |

What this is: the domain is new, and the wallets' threat lists flag new or unknown domains. The project will file a review request with each wallet's security team. Until a wallet clears it, **check the address bar: the only address of this app is https://networthless.vercel.app**, and read the transaction your wallet shows before you approve it.

**Why the app refuses a transaction a wallet changed.** The app signs and sends only what it checked. After your wallet signs, it compares the signed transaction with the one it prepared, and allows only a short list of differences: a wallet's read-only Lighthouse guard instructions, a higher compute-unit limit, another price within the cap, and a newer blockhash ([`src/core/solana/signed.ts`](src/core/solana/signed.ts), [Transaction safety](https://networthless.vercel.app/docs/transaction-safety)). Anything else is refused and nothing is sent. Twice Phantom changed the swap transaction after approval in a way outside that list; the app refused both with "Your wallet changed the transaction in a way this app does not accept. Nothing was sent." So **selling works with Backpack today; closing and burning worked with Phantom.** This write-up does not say what Phantom changed, and the app will not loosen its check to make it pass.

**Not advice.** This is not tax, legal or investment advice. Quotes move; a quote is a reading, not a promise. A burn cannot be undone, and "no market" does not mean "worth nothing".

---

## What's next

What we plan after the hackathon. Plans, not promises.

**Signing on phones.** *Mobile Wallet Adapter (planned).* Let a phone close, burn and sell through its own wallet app, with the same checks as the desktop. It is not supported today.

**Approvals you forgot about.** *Revoke one approval (planned).* The app already shows that an account has approved another address. The plan is to let you end that approval, one at a time, never ticked for you and never all at once.

**Knowing sooner.** *When a market dies (idea to design).* Tell you that a holding has stopped trading, if you ask to be told. Today there is no database and no account, so this needs a design that stays as close to that as it can.

**Wider, only if it stays honest.** *Other chains (open question).* Only where a sell quote and a market history can both be had, so that the figures and the burn check mean what they mean here.

---

## Hackathon rules

| Rule | Answer | Evidence |
|---|---|---|
| **Code window** (1 to 15 December 2026) | The first commit is `d8ae787`, dated 2026-12-06 19:02:18 +0300, inside the window. | `git show -s --format='%h %ci' d8ae787` |
| **An existing product on another chain** | None. Net Worthless is new and exists on Solana only. | This repository from its first commit |
| **Templates** | No template, UI kit or starter is built on: the design system is this project's own and the code is written for it. | [`src/ui/theme/tokens.css`](src/ui/theme/tokens.css), [`src/`](src) |
| **Libraries behind each claim** | Next.js 16.5.0 and React 19.3.1 (the app); TypeScript 6.0.3 (strict); `@solana/kit` 8.6.0, `@solana-program/token` 0.18.0, `@solana-program/token-2022` 0.20.2, `@solana-program/compute-budget` 0.20.0 (transactions); `@wallet-standard/app`, `base`, `features` 1.1.1 and `@solana/wallet-standard-features` 1.5.0 (wallets); `big.js` 7.0.1 (all decimal money, only through `src/core/money`); `zod` 4.6.7 (every upstream answer is validated); `vitest` 5.1.2 and `fast-check` 4.11.0 (tests). The two typefaces, Familjen Grotesk and Spline Sans Mono, are self-hosted. All pinned exactly. | [`package.json`](package.json), [`pnpm-lock.yaml`](pnpm-lock.yaml) |
| **Keys in this repository** | None. [`.env.example`](.env.example) has names and empty values. The only secrets in the tree are the published RFC 8032 test vectors used by the tests. | [`scripts/check/secrets.mjs`](scripts/check/secrets.mjs), [`test/support/signing.ts`](test/support/signing.ts) |
| **Licence** | MIT | [`LICENSE`](LICENSE) |
| **Independence** | CoinGecko, Jupiter and Helius do not back or endorse this project. | [Licence and attribution](#licence-and-attribution) |

---

## Repo layout

```text
src/
  app/        routes: the landing page, /check, /docs, the API routes, the preview image
  ui/         screens and sheets (landing, check, docs, header): never imports server code
  client/     headless orchestration: reading, quoting, gating, signing, receipts
  server/     API routes' logic, upstream clients, the keys, the relay guard
  core/       pure rules: money, classification, the burn gate, the transaction policy, all wording (core/copy)
test/         offline suite; fixtures/ (recorded answers), support/ (the chain model, fake wallets), live/ (run by hand)
scripts/      check/ (the seven guards), capture/ (record answers), verify/ (a deployment), ops/ (usage)
assets/readme the pictures in this file
public/       the two attribution logos
.github/      CI: guards, typecheck, lint, tests, build, bundle budget
```

Imports point one way (UI and client above server and core; core imports nothing), and a lint rule refuses the wrong direction: [`eslint.config.mjs`](eslint.config.mjs).

---

## Feedback for CoinGecko

[**FEEDBACK.md**](FEEDBACK.md) is feedback on the CoinGecko API from building this app: 19 items grouped as data quality, API design, documentation and limits, each with what we saw, why it matters and a suggestion, each marked with the date it was re-checked (15 Dec 2026), followed by what worked well.

---

## Licence and attribution

MIT, see [`LICENSE`](LICENSE).

- Data from [**Powered by Coingecko API**](https://www.coingecko.com/en/api/?utm_source=networthless&utm_medium=referral), shown once above each section of CoinGecko data.
- **Powered by Jupiter**, Swap routing by Metis.
- Solana reads and sending through Helius; the independent sale check through PublicNode.

Net Worthless is an independent project. CoinGecko neither backs nor endorses it, and neither do Jupiter, Helius or PublicNode.
