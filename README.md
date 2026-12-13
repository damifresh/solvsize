# SolvSize

**Position sizing & slippage for Solana DEX pools.** Give it a token, it reads the top
on-chain pool from Coingecko, pulls 100 days of OHLC + USD volume, and tells you how big
you can get in before the pool moves against you. One command, two artifacts,
zero runtime dependencies, no UI server.

Built for the [Coingecko API × Superteam "Long Tail"](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data)
hackathon — **Trading & Financial Markets** track.

```
$ node analyze.js --token DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263
…
  entry          spot-move   ~fill-cost
  $  1,000       2.21%       $1,011
  $  5,000      11.30%       $5,283
  $ 10,000      23.21%      $11,160
  $ 25,000      62.55%      $32,819
  $ 50,000     140.22%      $85,055
  $ 100,000    340.92%     $270,462
```

The honest read of that table for Bonk/SOL today: **size up to ~$1k and you're
transparent; above $10k you're paying >20% in price impact and the right move is
limit orders or deeper pools.**

## How Coingecko is used (the actual data path)

| Endpoint | Why |
|---|---|
| `GET /onchain/networks/solana/tokens/{addr}/pools` | Resolve a base58 mint → the one pool that holds the most `reserve_in_usd` for that token. This is the "which pool does the market actually trade in" step — `reserve_in_usd` is a live on-chain number, not a CEX market-cap heuristic. |
| `GET /onchain/networks/solana/pools/{addr}/ohlcv/day` | 100 days of OHLC + USD volume per pool. The raw OHLC is what the chart shows; the price series is the token in its pool's quote unit. |

The **Analyst** tier (free for hackathon builders until 31 Dec 2026) is sufficient.
No paid-end-point required. Set `COINGECKO_API_KEY` in `.env`.

## How Solana is used (not just "it's a Solana pool")

- The **input** is a base58 mint (or pool) address — a real Solana identifier.
- The **resolution** step calls the on-chain Solana pools list, filtering by
  `reserve_in_usd`. Solana IS the source of truth for which pool is active.
- The **artifact** carries both addresses (mint + pool) so judges can independently
  verify the pool's current reserves via a Solana RPC and compare to our `reserve_in_usd`.

## The math — and why it's right

Constant-product AMM, one-sided, exact for one-shot market orders.

```
Pool total reserves R (USD), single side R/2 = y₀
Entry S (USD, in the quote token)

y₁ = y₀ + S
x₁ = k / y₁           where k = x₀·y₀

Spot-price move:
  ΔP = (y₁/x₁) / (y₀/x₀) − 1
     = (1 + S/y₀)² − 1
     = 2·(S/y₀) + (S/y₀)²   (exact expansion)

Fill cost ≈ S × (1 + ΔP/2)   (mid-fill assumption, standard AMM)
```

### What the model captures

- **Actual pool depth, not a volume average.** The "S/V" volume-proxy models that
  dominate most DEX tools are wrong by construction: volume tells you what moved
  yesterday, not what today's pool can absorb. We use the actual reserves.
- **The quadratic blow-up.** At small size, the `2·(S/y₀)` linear term dominates.
  Past ~5% of a side, `(S/y₀)²` starts to matter. This is *the* honest signal that
  "buying $50k from a $180k pool" is a bad idea — the model says 140% impact, which
  is the right number to dissuade you.
- **Monotone in size, monotone decreasing in reserves.** The table's *shape* is
  correct even when the absolute values drift with real multi-pool liquidity.

### What it does NOT capture (the honest limits, stated in the report)

1. **Multi-pool routing.** Real execution aggregates across multiple pools + CEX
   spot. A $181k single-pool model over-states impact for large orders because
   the rest of the market liquidity buffer is external. This tool is an
   **upper bound of execution risk on this specific pool** — useful for
   "what does *this* pool alone do to me", not a global quote.
2. **Market rebalance.** MMs re-quote in seconds; our price is the pool price at
   fetch time, potentially stale.
3. **Fees.** Real DEX swaps add a 0.25–0.3% fee on top of impact. Add it on.
4. **The price unit is the pool's quote token** (e.g. SOL per Bonk for Bonk/SOL),
   not USD. The shape is correct; multiply by the quote's USD price for a $ chart.
   The slippage numbers are in $ and don't depend on this.

## Quick start

```sh
cd solvsize
cp .env.example .env      # paste your Coingecko Analyst key
node analyze.js --token DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263
# → data/DezXAZ8z_report.html  (open in a browser, zero CDN calls)
# → data/DezXAZ8z_data.json    (every raw input + all the computed rows)
```

Flags:
- `--token <base58-mint>` — resolve top pool by `reserve_in_usd`
- `--pool <base58-pool>` — skip resolution, use this pool (reserves unknown → table shows n/a for slippage)
- `--cache <8-char-prefix>` — offline, reuse a previous fetch
- `--json` — also print the result as JSON on stdout

## Tests

`npm test` runs 11 pure-math tests in `test/slippage.test.js` covering the exact
formula, monotonicity, and stats helpers. No network, no Coingecko.

## Verify the numbers

Every number in the report is derived from two files on disk. Judges can
independently recompute:

```sh
node --input-type=module -e "
  import { sweep } from './src/slippage.js';
  import { readFileSync } from 'node:fs';
  const d = JSON.parse(readFileSync('data/DezXAZ8z_data.json','utf8'));
  console.log(JSON.stringify(sweep(d.reserveUsd, d.cfg.sweepUsd), null, 2));
"
```

Compare to `data/DezXAZ8z_data.json → .rows`. They should be identical to FP
precision.

## Layout

```
solvsize/
  analyze.js            # CLI entry
  src/
    coingecko.js        # Pro API fetch + disk cache
    slippage.js         # pure math (no IO, no Coingecko)
    render.js           # SVG + HTML report (no CDN)
  config/sweep.json     # default size buckets
  data/                 # (gitignored) ohlcv cache + report + data.json
  public/index.html     # landing page
  test/
    slippage.test.js    # 11 pure-math tests
  .env.example
  vercel.json
```

## Deploy

`public/index.html` is the Vercel static target. The report itself is generated
locally by `analyze.js` — Vercel serves the landing page and the data directory
as static assets.

Live: https://solversize.vercel.app

## License

MIT