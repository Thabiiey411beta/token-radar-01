# Token Radar — every protocol with no token yet

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Thabiiey411beta/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Thabiiey411beta/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar built for the make.fun bounty
[token-radar-01](https://make.fun/bounty/token-radar-01): it reads a sealed
snapshot of every protocol DefiLlama tracks, finds the ones that record no
token, ranks them by expected launch value, and shows a reader how to farm
each one.

## What it does

`main.ts` (Node 22, standard library only) reads `snapshot.json`, scores all
342 pre-token protocols with model **radar-4**, writes the ranked board to
`/output/board.json`, the dashboard's data to `/output/data.js`, copies
`dashboard/` and `screenshots/` to `/output`, and writes `/output/dossier.json`
with the vendored make.fun library.

## The model (radar-4)

Expected value follows only from the snapshot's own figures — no protocol
name is special-cased, and both fitted terms are fitted inside the program,
on the sealed snapshot, every time it runs:

```
expected = implied × odds
implied  = curve(TVL) × growth × maturity × farmability × breadth
curve    = exp(6.4624 + 0.5517 × log TVL)   fitted on 128 live peers (Huber, k = 1.345)
growth   = 1 + clamp(change_7d, −60, +150) / 100 × 0.6
maturity = 0.70 + 0.30 × min(age_days, 1095) / 1095   (age unknown: 365 days)
breadth  = 1 + 0.02 × min(chains − 1, 5)
odds     = logistic on log TVL, age, age², chain count, 7-day change, TVL
           percentile in category, log TVL × age, and one indicator per
           category — fitted on all 758 protocols
```

Farmability is the model's answer to the snapshot's trap: the biggest
pre-token protocols by TVL are exchanges, bridges and wrapped products that
record no token only because they are products of tokens that already trade.
A CEX, a bridge or a liquid-staking product scores 0.02, while a standard
protocol scores 1.00 — so the board's top is the protocols that could
actually launch, not the exchanges that never will. Only rows with
farmability ≥ 0.50 are ranked (197 of 342); the other 145 are set aside on
their own tab, and all 416 live protocols on another, so every one of the
snapshot's 758 protocols is accounted for. Ties are broken by $1 so the
board is strictly ranked.

## Validation (radar-4)

Every term is tested, and the tests run on every build
(`lib/validation.ts`):

- **Launch odds, held out twice** — hash split: AUC 0.753, Brier 0.201;
  alphabet split: AUC 0.756, Brier 0.200. (Full fit, for reference only:
  AUC 0.774, Brier 0.195.)
- **Size curve, walk-forward** — fit the Huber curve on protocols listed
  before the median listing date, score it on the later-listed half:
  R² 0.001, RMSE 2.136 log points, against R² −0.284, RMSE 2.422 for the
  fixed 0.30 rule. The curve beats the fixed rule out of sample — and the
  R² near zero says plainly that TVL alone barely predicts a market cap.
- **Leave-one-out stability** — rebuild the board 40 times, once per
  watchlist protocol removed: mean rank move 0.16 places, worst 1, mean
  Kendall tau 1.0.
- **Bootstrap rank ranges** — 200 resamples: the top 20's ranges are 9.1
  places wide on average, and the top 10 hold their places in 90.3% of
  resamples. Every row carries its own range on the board.
- **Tested but not kept** — a table of the variants tried (fixed 0.30
  multiple, no odds, growth weights 0.4 and 0.8, maturity off, farm floor
  0.05) with their walk-forward R² and LOO numbers, and why each was kept
  out.

## Farm verdicts

Every row carries six steps built from its own record — category, chain,
TVL tier and age — each with what it costs and how long it takes. The
verdict is costed too: the expected value per farmer assumes a 5% farmer
allocation split equally among 1,000 qualifying wallets — both numbers are
assumptions, stated on the dashboard and in the detail view, so the verdicts
rescale with them. FARM when that value covers the plan's cost five times
over, MARGINAL when it covers it once, SKIP below: 23 FARM, 126 MARGINAL,
48 SKIP of the 197 ranked rows. Farming the whole top 10 costs $1,451 of
capital and gas, by the plans' own prices.

## The dashboard

A static page, no network: a sortable, filterable board of the 197 ranked
protocols (watchlist starred, rank ranges and verdicts on every row), a
detail view per protocol with the value breakdown, its bootstrap range, its
six farm steps and its costed farm economics, a live-tokens tab that sets
all 416 traded protocols aside with the market's own values, a set-aside
tab for the 145 protocols that cannot farm, a model tab stating the formula
in full, and a Validation tab showing the checks above. Run it locally with:

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

then open `out/dashboard/index.html` in a browser.

## Honest limits

“Records no token” means the protocol's DefiLlama record carries no token —
it is not proof the protocol has none. The implied value is this entry's own
claim about what a launch would be worth if the protocol's record stayed as
it is; it does not predict whether or when a token is issued. The odds are
the peers' own record of which protocols trade and which do not, not a
promise a token launches.
