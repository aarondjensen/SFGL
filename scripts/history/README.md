# League history rebuild

Pipeline that produced `scripts/history/data/<year>.json` (2015-2026) and the
Firestore `history_*` collections (layout: `api/_history.js`).

```
extract_sheets.py   season .xlsx  ->  <sheets>/<year>.json   (lineups + whatever values survive)
fetch-espn.mjs      ESPN          ->  <espn>/<year>.json     (full-field results; NODE_USE_ENV_PROXY=1)
reconstruct.mjs     both          ->  scripts/history/data/  (committed)
extract_league.py   season .xlsx  ->  <league>/<year>.league.json  (rosters, DRAFT, Transactions tabs)
build-league.mjs    + ESPN ids    ->  scripts/history/league/  (committed)
../import-history.mjs  data/ + league/  ->  Firestore          (dry run unless --apply)
```

`python3 -I scripts/history/extract_sheets.py <dir of YYYY.xlsx> <out> [years]`
Export each workbook from Drive as xlsx first. **Do not commit the exports:** the
2018/2020/2021 `Rosters` tabs hold plaintext logins in row 1.

## Why a rebuild was needed
Per-event tabs were live `IMPORTHTML` pulls from pgatour.com and decayed to
`#N/A` (2018 entirely, 2019 back half, 2023-2025). Lineups survive as names, so
results are recomputed from ESPN: value = earnings + round-leader bonuses.

## Rules applied (and checked against the healthy seasons)
- Bonuses 10/20/30k through 2023, 20/40/60k from 2024 (Schedule Data); majors x2.
- Round leader = ESPN per-round position 1 (ties pay); strokes fallback for old seasons.
- Cut rule via `cutRuleForfeit` (`api/_rules.js`): earnings zeroed, bonuses kept.
- Where the sheet still has a number it wins (`source: "sheet"`); the ESPN figure
  is kept beside it (`rebuilt`) and `disagrees` flags a difference > $2.

## Validation (healthy years, rebuild vs the league's own sheet totals)
Team-event totals matching: 2015 165/180, 2016 161/175, 2017 174/175, 2019 76/78,
2020 108/116, 2021 148/157, 2022 149/158, 2026 156/160 — misses are mostly match
play / team events and sheet-side typos. Season champions match the Records
workbook in every year checked (`scripts/test-history.mjs`).

## Known gaps
- (Resolved for 2018 via `manual-results.json`: Match Play and Zurich payouts sourced from the web, URLs recorded in the file. The league fielded no Zurich lineups in 2018.) Previously: WGC Match Play and Zurich team events: ESPN serves no competitors, so those
  events carry lineups but no values where the sheet is also gone (2018: both;
  2023: Match Play). 2018 Lutz is $824k short of the published total for this reason.
- 2023/2024 champions are +$60k and 2025 TJ -$40k / Josh +$60k vs published: one
  round-leader bonus each, almost certainly a mulligan forfeit the lineup tabs
  do not show.
- 2019 Tour Championship (and later) is a FedEx staggered start; flagged `staggered-start`.
- Rosters are the final roster only (not week by week); draft 2020 is a round grid with no overall order.
- A name no event field carries keeps `playerId: null` (about 5-10% of roster/transaction names, mostly keepers who never played that year).
- `records.json` (extract_records.py): the league's published record book, 2011-2026 — champions, wins / non-start wins / finish tables, swing totals 2013-2026. 2011-2014 exist only here. Stored as published; the rebuild is tested against it. The Swings tab's 2015 Josh Fano row is exactly $1,000,000 under the season workbook and ESPN (a typo there).
- Not yet archived: side-action sheets.
