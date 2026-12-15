# Long Tail — Solana Pool Risk Dashboard

**Live demo:** https://raw.githack.com/rongjiexie264-debug/long-tail-solana-pool-risk/main/index.html

Most Solana DEX pools are long-tail: thin liquidity, young age, one-sided flow, and — critically — **missing data**.
This dashboard risk-scores trending and newly created Solana pools from live CoinGecko onchain data, and treats
missing data honestly instead of papering over it.

![Dashboard — trending Solana pools ranked by risk](docs/screenshot-trending.svg)

![Dashboard — newly created pools](docs/screenshot-new.svg)

## The insight

A risk score is only as honest as its handling of gaps. In long-tail pool data, FDV, volume and trade counts are
routinely absent. The naive implementations we started from had three bugs, each of which silently lied to the user:

| Bug | Before | After |
| --- | --- | --- |
| Missing metric averaged as **0** | Components `[80, missing]` averaged to **40.0**, making a healthy pool look risky | Missing components are excluded and weights renormalised → **80.0** |
| Hard-coded fallback score of **50** | A pool with only 20% data coverage displayed a confident-looking **50** | Below 50% weighted coverage the score is `null` and the UI says **“Insufficient data”** |
| Slow request overwrites fresh data | Switching tabs fast could leave stale results on screen, whichever response landed last | Abort + request-id guard: **latest request wins**, stale responses are dropped |

The fixes live in dependency-free ES modules (`risk/`) with **173 automated tests** covering the edge cases,
including adversarial ones (hostile getters, double-settling thenables, re-entrant cancellation).

## What it shows

- **Trending / New pools** tabs for Solana DEX pools (Raydium, PumpSwap, Meteora, …), sorted by risk score
- Summary insight cards: median liquidity, share of thin pools (<$10K), high-risk count, sell-heavy flow
- Per-pool liquidity, 24h volume, volume/liquidity turnover, 24h price change, buy/sell counts, pool age, FDV
- Token/DEX filter and a minimum-liquidity slider
- Pool addresses link out to Solscan
- A built-in before/after demo of the three bug fixes

### Risk model

Five components, each scaled 0–100 (higher = riskier), weighted: liquidity depth 30%, volume-to-liquidity
turnover 20%, buy/sell balance 20%, 24h price volatility 15%, pool age 15%. Missing components are dropped and
the remaining weights renormalised; below 50% weighted coverage no score is shown.

## How CoinGecko API is used

CoinGecko onchain data (the GeckoTerminal API, CoinGecko's onchain product) is the core data source:

- `GET https://api.geckoterminal.com/api/v2/networks/solana/trending_pools`
- `GET https://api.geckoterminal.com/api/v2/networks/solana/new_pools`

From each pool we use `reserve_in_usd` (liquidity), `volume_usd.h24`, `price_change_percentage.h24`,
`transactions.h24` (buys/sells), `pool_created_at`, `fdv_usd`, the DEX id and the pool address.
The public endpoint needs no key; if you have a CoinGecko API key you can point the dashboard at the Pro
onchain endpoints instead (see `.env.example`). Data is attributed in the page footer, per CoinGecko's
attribution guide. If the live API is unreachable, the page falls back to a clearly labelled snapshot captured
2026-12-15 so the demo never renders blank.

## How Solana is used

The product is entirely about Solana onchain market structure: every pool is a Solana DEX pool
(network id `solana`), pool addresses are Solana account addresses linked to Solscan for onchain verification,
and the risk model is tuned for Solana long-tail behaviour (launchpad pools, thin reserves, rapid turnover).

## Run it

No build step, no dependencies.

```sh
# Option A: just open the file
open index.html            # or double-click it

# Option B: serve it
python3 -m http.server 8000
# then visit http://localhost:8000
```

Run the test suite (Node.js 18+):

```sh
node --test tests/final.test.mjs
# 173 tests, all passing
```

## Project layout

```
index.html                  the dashboard (single file, live API + labelled snapshot fallback)
risk/risk-score.mjs         null-safe weighted risk scoring
risk/nullsafe.mjs           missing-value handling helpers
risk/fetchguard.mjs         latest-request-wins fetch guard (abort, timeout, supersede)
tests/final.test.mjs        173 tests for the three bug fixes
docs/                       screenshots
.env.example                optional CoinGecko API key configuration
```

## Built during the hackathon

Built from 1 Dec 2026 for the Superteam × CoinGecko “Long Tail” track: prototype dashboard (8 Dec),
three-bug hardening with the 173-test suite, live CoinGecko onchain integration, insight cards and filters.

## Licence

MIT — see [LICENSE](LICENSE). Data by [CoinGecko API](https://www.coingecko.com/en/api).
Risk scores are a screening aid, not financial advice.
