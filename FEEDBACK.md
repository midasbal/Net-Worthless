# Feedback on the CoinGecko API

Written from building Net Worthless, for CoinGecko's team and for the judges. Net Worthless is an independent project; CoinGecko does not back or endorse it.

Every item below was checked again on **15 December 2026** with a read-only request (or by reading the reference page) unless it says otherwise. An item we could not reproduce that day is not here, or is marked. Where we saw something earlier and did not re-run it, the text says so. No item rests on a guess: where we do not know the cause, we say that.

## What we built, and what we used

Net Worthless reads a Solana wallet, sets CoinGecko's price for each holding beside what Jupiter would pay for it, and shows the pool, the last trade and the history behind any large gap. It also closes empty token accounts, burns tokens that have no market, and sells one token at a time, each only after the person confirms in their own wallet.

CoinGecko's Pro API is the evidence layer. Through our server we call:

- `/onchain/networks/solana/tokens/multi/{mints}`: price, reserve, volume, top pools, last trade.
- `/onchain/networks/solana/tokens/{mint}/info`: holders, authorities, GT score.
- `/onchain/networks/solana/tokens/{mint}/pools` and `/onchain/networks/solana/pools/multi/{pools}?include_composition=true`: the pools of a token and the money on each side.
- `/onchain/networks/solana/pools/{pool}/ohlcv/day`: the 90-day record that decides whether a burn is offered, paged backwards to a pool's first day for the market record.
- `/simple/price`: reference prices for SOL, USDC and USDT, and the SOL rate behind every dollar figure.
- `/coins/list`: which coins CoinGecko lists on Solana.

We keep to 450 calls a minute. The key ends on 31 December, so the app has a documented fallback mode that shows Jupiter's prices and switches burning off.

## Data quality

### 1. `reserve_in_usd` counts a side nobody can sell, and `total_reserve_in_usd` does not match its documented definition
- **What we saw.** For one look-alike token, `/tokens/multi/{mint}` gave `total_reserve_in_usd` of 2.15 while its only pool reported `reserve_in_usd` of 5,077,164,201.96. With `include_composition=true` the pool shows `base_token_liquidity_usd` 5,077,164,201.40 and `quote_token_liquidity_usd` 0.56 (the pool holds 0.536 USDC). So the pool figure is the sum of both sides at pool prices, and the token's total is neither that nor the token's own side. The same token's price is 1.21 against a total reserve of 2.15, so 17,000 units would look like about $21,000 in a price-times-balance sum. *(Verified 15 Dec 2026, one token. On 7 Dec we compared eight tokens against the documented definition, "the requested token only across all its pools", and none matched; that comparison was not re-run.)*
- **Why it matters.** A wallet app that sums price times balance, or ranks by `reserve_in_usd`, can present a token with no money behind it as holding billions. We read the SOL, USDC or USDT side from `include_composition` instead, and we no longer show `total_reserve_in_usd`.
- **Suggestion.** State how each figure is computed, and consider reporting the quote side separately by default.

### 2. The onchain price of wrapped SOL has been several percent off `/simple/price`, intermittently
- **What we saw.** On 8 December 2026, five reads of `/tokens/multi` for wrapped SOL over 25 minutes returned the same figure to nine digits, about 3% under `/simple/price` and under Jupiter's price. On 15 December the same request agreed with `/simple/price` to within 0.04% (56.34 against 56.36) in a single read. So the gap is not constant, and we do not know how often it happens or why. We have not found the cause. *(8 Dec observed; 15 Dec checked, did not reproduce in one read.)*
- **Why it matters.** It is the chain's own coin: every SOL amount and every wrapped SOL balance is converted with it. A 3% error on the base asset moves every figure.
- **What we did.** Every SOL amount is turned into dollars with `/simple/price`, and SOL, wrapped SOL, USDC and USDT are listed at CoinGecko's reference price from `/simple/price`, labelled as such. If no reference price can be read, they have no listed value, and no pool figure stands in.
- **Suggestion.** Price a chain's native coin from the same source as `/simple/price`, or document which pool sets the onchain figure and how it is chosen.

### 3. Token info can return `null` authorities for a mint that has both
- **What we saw.** `/tokens/{mint}/info` for Crema (`CRMaDAzKCWYbhUfsKYA8448vaA1qUzCETd7gNBDzQ1ks`) returned `mint_authority: null` and `freeze_authority: null`, with a GT score and holder figures filled in. The mint account read from a public node in the same minute has both authorities set. JUP, asked at the same time, returned `"no"` and `"no"`. We do not know why. *(Verified 15 Dec 2026; first seen 7 Dec.)*
- **Why it matters.** A client that reads a missing value as "no authority" would tell a person the opposite of the truth. We show the chain's value and say CoinGecko did not report it.
- **Suggestion.** Return `"yes"` or `"no"` whenever the mint can be read, and say on the reference page what `null` means.

### 4. For tokens with a scaled amount, the onchain price and the coin price are per different units
- **What we saw.** For NFLXx (Netflix xStock, `XsEH7wWfJJu2ZT3UCFeVfALnVA6CP5ur7Ee11KmzVpL`), `/tokens/multi` gave `price_usd` 591.50 and `/simple/token_price/solana` gave 59.46. The ratio is 9.95. On 7 December we read a multiplier of 10 from the mint's scaled-amount extension and a Jupiter quote that agreed with the lower figure; neither was re-read today, so the match with the multiplier is from 7 Dec. *(Prices verified 15 Dec 2026.)*
- **Why it matters.** Multiplying the balance a wallet shows by the onchain price overstates the value tenfold; multiplying the raw amount by the coin price understates it. Neither reference page names the unit.
- **Suggestion.** State the unit on both pages, or return the multiplier or both prices.

### 5. The default simple token price has no staleness signal
- **What we saw.** `/onchain/simple/networks/solana/token_price/{addresses}` returns prices only. With `include_inactive_source=true` it adds `last_trade_timestamp`. In one read on 15 Dec, the pool behind USDC's price had last traded 66 minutes earlier, JUP's 7 minutes earlier and wrapped SOL's 25 seconds earlier; the default answer says none of that. On 6 December we polled the default for ten minutes and the values stayed identical while pool prices moved about 0.3%; that was not repeated. *(Verified 15 Dec 2026.)*
- **Why it matters.** An old price can be shown as current.
- **Suggestion.** Return the timestamp by default, or say on the reference page that the price is the last trade of one pool.

### 6. Pool 24-hour statistics can read zero while trades exist
- **What we saw.** For pool `661trVCzDWp114gy4PEK4etbjb3u3RNaP4aENa5uN8Vp` the pool detail showed `volume_usd.h24` of `0.0` and every `transactions.h24` count at 0, while `/pools/{pool}/trades` listed three trades inside the previous 24 hours (the newest about 1 h 36 min before the read). We do not know the cause. *(Verified 15 Dec 2026.)*
- **Why it matters.** A "no trades" filter built on the statistics excludes pools that did trade.

### 7. One token object mixes scopes
- **What we saw.** For USDC, `/tokens/{address}` gave `fdv_usd` 8.0 billion and `market_cap_usd` 69.6 billion, so the market cap (apparently global) is larger than the fully diluted value (the Solana supply). *(Verified 15 Dec 2026.)*
- **Suggestion.** Say which supply each field covers.

### 8. Holder PnL details are empty on the top-holders endpoint
- **What we saw.** `top_holders?holders=40&include_pnl_details=true` for USDC returned 40 holders with every PnL field `null`. On 6 December a sample of other tokens was 92% null. *(Verified 15 Dec 2026, one token.)*

### 9. There is no honeypot verdict for Solana
- **What we saw.** `is_honeypot` read `"unknown"` for both tokens we asked about on 15 Dec (CRM and JUP). On 6 December it was `"unknown"` for 15 of 15. The megafilter `checks=no_honeypot` option was not re-run. We use authorities, holder concentration and the GT score instead.

## API design: errors and parameters

### 10. HTTP 401 stands for three different problems
- **What we saw.** Authentication, plan restriction and validation all arrive as 401. `interval=5m` on `market_chart` returned 401 with `error_code` 10005 ("exclusive to Enterprise plan customers only"). `top_holders?holders=50` returned 401 with `error_code` 401 and "exceeds the allowed max number for holders for Solana network (40)". The errors page lists 401 as "Missing or invalid API key". *(Verified 15 Dec 2026.)*
- **Why it matters.** Retry and key-rotation logic keyed on 401 misfires. Our circuit breaker has to read `error_code` and the message to tell them apart, so that a validation error cannot switch the app into fallback.
- **Suggestion.** Use 403 or 400 for plan and validation problems, or document the status for each code.

### 11. A wrong key is reported as a missing key
- **What we saw.** A request with a key string that is not a key, and a request with no key header, both returned 401 `error_code` 10002, "API Key Missing". The errors page documents 10002 as "No API key provided" and lists 10010 and 10011 as "Invalid API Key"; a wrong string did not return either. *(Verified 15 Dec 2026. On 6 December the no-key case returned a different message, "Requests without API key are not allowed for this endpoint"; today it does not.)*
- **Why it matters.** A client cannot tell a mistyped or revoked key from an absent one.

### 12. Validation errors use `error_code` 400 where the reference documents 10014
- **What we saw.** An invalid OHLCV `aggregate` returned HTTP 400 with `error_code` 400 and a helpful message ("Allowed values: 1, 15, 30"). The errors page documents `10014` for an invalid query parameter. *(Verified 15 Dec 2026.)*

### 13. An error code that is not in the table, and several not-found shapes
- **What we saw.** `/companies/public_treasury/cardano` returned 404 with `error_code` 10015 ("Coin not supported"), which the errors page does not list. `/coins/not-a-real-coin` returned 404 with `{"error": "coin not found"}`, a different shape. *(Verified 15 Dec 2026.)*

### 14. Some invalid parameters look like valid results
- **What we saw.** `top_holders?holders=max` returned 10 rows. `/simple/price?ids=solana&vs_currencies=notacurrency` returned 200 with `{"solana": {}}`. `/coins/markets?per_page=1000` returned 100 rows, while the reference gives the valid range as 1 to 250. *(Verified 15 Dec 2026.)*
- **Why it matters.** An invalid request can pass as a short or empty answer.

## Documentation

### 15. The "Cache / Update Frequency" section is empty
- **What we saw.** On the `simple-price` and `onchain-simple-price` reference pages the section lists "Paid API" and "Demo / Keyless API" with no interval. *(Two pages checked 15 Dec 2026. On 6 December we counted 105 of 133 pages this way; that count was not repeated.)*
- **Why it matters.** Polling rates and cache lifetimes have to be measured.

### 16. What makes a pool "inactive" is not on the pages that use the word
- **What we saw.** The `include_inactive_source` description reads "Include token price data from inactive pools using the most recent swap", and the `onchain-simple-price` page adds "recently active pools (up to 1 year)". Neither says how long without trades makes a pool inactive. On 7 December we found a 7-day definition only in a changelog entry; we did not re-read the changelog. *(Pages verified 15 Dec 2026.)*
- **Suggestion.** Put the definition beside the parameter.

### 17. `/key` reports the plan as "Other"
- **What we saw.** `/key` returned `plan: "Other"`, 500 requests per minute and 500,000 monthly credits for the hackathon key, while the Analyst-level endpoints we use answered 200. *(Verified 15 Dec 2026.)* The label cannot be used to detect features.

## Limits

### 18. Wallet transfers and trades are limited to 30-day windows
- **What we saw.** A 90-day range on `/wallets/{address}/transfers` returned 400, "Invalid range: window cannot exceed 30 days"; a 29-day range returned 200. *(Verified 15 Dec 2026, one example wallet.)* A year of history needs at least twelve calls per feed. We do not use these endpoints in the app, so we have not measured the rest of what we noted on 6 December about them.

### 19. Responses carry no rate-limit headers
- **What we saw.** A 200 answer lists these headers: `accept-ranges`, the `access-control-*` family, `cache-control`, `cf-*`, `content-*`, `cross-origin-*`, `date`, `etag`, `permissions-policy`, `referrer-policy`, `server`, `vary`, `x-content-type-options`, `x-frame-options`, `x-permitted-cross-domain-policies`, `x-request-id`, `x-runtime`, `x-xss-protection`. None says how much of the minute or month remains. The errors page says every request counts toward the limit, errors included. We did not provoke a 429. *(Verified 15 Dec 2026.)*
- **Why it matters.** A client has to count its own calls. We cap ourselves below the limit.
- **Suggestion.** Send the remaining quota and the reset time (and `retry-after` on 429).

## What worked well

- **The onchain data reaches the long tail.** `tokens/multi` and `tokens/{mint}/info` gave a price, reserve, last trade, holder distribution and GT score for the small and look-alike tokens that other sources skip. That is what made a "no market" judgement possible at all.
- **`include_composition=true` is the most useful parameter we found.** It shows what is on each side of a pool, which is how we tell real liquidity from a figure inflated by a token nobody can sell.
- **`before_timestamp` paging on daily candles** let us read a pool back to its first day. We saw on 7 December that the reference documents the parameter as inclusive, so each page repeats one candle; we de-duplicate by timestamp.
- **`/simple/price` is a dependable reference** for SOL, USDC and USDT, and we use it as the source of truth for the dollar value of the chain's own assets.
- **Error bodies say what is wrong.** The `status.error_message` text names the limit or the allowed values, which made our validation and fallback logic simple to write.
- **Consistent response shape** across the onchain endpoints let us validate every answer against a schema and say "unreadable" rather than guess.
