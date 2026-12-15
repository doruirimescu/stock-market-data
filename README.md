# stock-market-data

Data, reports and writing split out of
[python-trading](https://github.com/doruirimescu/python-trading). Most of the
producing code still lives there. Two self-contained parts live here: the
**Fair Value valuation model** ([`fairvalue/`](fairvalue/)) and the
**calculator backend** ([`server/`](server/)), which serves the stock calculators
and loan tools.

## Layout

| Path         | Contents |
| ------------ | -------- |
| `scripts/`   | Site and data helpers: `publish_site_data.py` (dated snapshots for the site), `serve_site.py` (the local server behind `mise run site`), the sector maps, Fed and bond data. See [`scripts/README.md`](scripts/README.md). |
| `fairvalue/` | Fair Value valuation model (`fvmodel`): Fair Value, Quality Score, solvency and the full Fair Value summary metrics from SEC EDGAR filings and Yahoo prices. See [`fairvalue/README.md`](fairvalue/README.md). |
| `allweather/` | All-Weather gauges: buy/sell gauges for 22 asset classes, a gauge-tilted all-weather allocation, and its tradelab backtest (strategy, configs, exporter). Feeds `docs/allweather.html`. |
| `server/`    | FastAPI backend for the calculators (PVGO, IV15, dividend sustainability) and loan tools. Fetches live data from Yahoo Finance. |
| `tests/`     | Unit tests for the backend. |
| `docs/`      | The published site — dashboards, calculators and articles. Served by GitHub Pages. |
| `docs/basket/` | Basket Rotation: results of the ratio-basket mean-reversion strategy (pages + run data). |
| `generated/` | Raw output of the daily and monthly analysis runs: `alphaspread/` (history to 2026-11-24, no longer on the site), `fairvalue/` (dated valuation JSON per index), `macro/`, and the shared `sp500_weights.json`. |
| `papers/`    | Trading notes and papers, in Markdown and PDF. |

## Running locally

Everything runs through [mise](https://mise.jdx.dev). It installs Python and uv,
creates `.venv/` and installs the dependencies the first time a task needs them,
and again only when a requirements file changes. `mise run` lists the tasks.

```bash
mise run start      # site on http://localhost:8080 + backend on http://localhost:8000; Ctrl-C stops both
mise run site       # just the site (mise run site -- --hosted: use the published nexus-design)
mise run backend    # just the calculators' backend
mise run test       # backend unit tests
```

Both servers bind to `127.0.0.1` only. The ports are fixed: the pages call the
backend on 8000, and the backend accepts requests only from known origins
(`localhost:8080`, `file://` and the GitHub Pages site).

When a calculator page is opened on `localhost` or from disk it calls the local
backend, which needs no API token. On GitHub Pages it calls the hosted backend on
Render, which needs the token pasted into the page. The backend checks a token
only if the `API_TOKEN` environment variable is set; `mise run backend` unsets it.

Interactive API docs are at <http://localhost:8000/docs>.

## Generating the data

```bash
# Fair Value: value every constituent → generated/fairvalue/ JSON and
# docs/fairvalue/stocks/<TICKER>.html summary pages (needs SEC_USER_AGENT;
# uses the environment and tasks in fairvalue/mise.toml)
mise run fairvalue sp500            # or nasdaq100

# InvestingPro: import the newest screener exports saved in generated/investing-pro/
# (gitignored) -> docs/data/investingpro/ snapshot, shown as its own source and in
# Combined. Needs columns Ticker, Fair Value, Overall Health Score, Price, Current.
mise run investingpro

# Publish a run as today's dated snapshot for the site
mise run publish fairvalue sp500    # index: nasdaq100|sp500|stoxx600

# S&P 500 GICS sectors (Wikipedia) → generated/sp500_sectors.json + docs/data/sp500_sectors.js
mise run sectors

# STOXX Europe 600 sectors (iShares ETF holdings) → generated/stoxx600_sectors.json + docs/data/stoxx600_sectors.js
mise run stoxx600-sectors

# Treasury Timing gauges (FRED macro data + Yahoo UCITS ETF prices) → docs/data/bonds.js
# Runs every weekday in .github/workflows/macro-gauges.yml
mise run bonds

# All-Weather gauges (Yahoo prices + FRED, cached in generated/allweather/cache/) → docs/data/allweather.js
# Also runs every weekday in .github/workflows/macro-gauges.yml
mise run allweather

# All-Weather backtest with tradelab (the trading repo's Trading/backtest; set TRADELAB_DIR
# if it lives elsewhere): causality check, runs, optimize, walk-forward → docs/data/allweather_backtest.js
mise run allweather-backtest            # add --skip-robust for just the runs
```

The PNG export (kaleido) renders with a Chrome or Chromium it finds on the system.

The runs are rate-limit-safe and resumable. Full usage, flags and the
one-company lookup are documented in [`scripts/README.md`](scripts/README.md).

## Site

<https://doruirimescu.github.io/stock-market-data/>

Pages is served from the `master` branch, `/docs` folder. `docs/.nojekyll`
disables Jekyll so the HTML is published verbatim.

The valuation pages (`nasdaq_today.html`, `sp500_today.html`,
`sp500_valuation.html`) render client-side from dated snapshots in
`docs/data/{source}/{nasdaq,sp500}/YYYY-MM-DD.js`, listed in
`docs/data/{source}/manifest.js`, where source is `fairvalue` or `investingpro`
(each is the day's JSON wrapped in one line of JavaScript so it can be loaded
with a `<script>` tag).
They open the newest date and offer a date picker (`?date=YYYY-MM-DD` links to a
specific day), plus a source switch (`?source=fairvalue|investingpro|combined`).
Combined averages each stock's valuation gap and solvency over the sources that
value it, pairing each source's newest snapshot on or before the chosen date.
Both sources use the same record shape: a signed valuation gap, positive when
undervalued, and a 0–100 solvency score. Fair Value is the default source;
InvestingPro (imported from screener exports, `mise run investingpro`) is the
second, and Combined averages the two. (AlphaSpread was a source until it started
refusing the scraper on 2026-11-25; it has been removed from the site, and its raw
history stays in `generated/alphaspread/`.)

The STOXX Europe 600 has the same pages (`stoxx600_today.html`,
`stoxx600_sectors.html`), with both sources: Fair Value comes from Yahoo Finance
statements, since European companies don't file with the SEC (see
[`fairvalue/README.md`](fairvalue/README.md#europe-stoxx-europe-600)). There is
also `stoxx600_analysis.html`, switchable between the two models: a
full analysis of the latest (or `?date=`) snapshot against the S&P 500 of the
same day, by country and sector, a country × sector heatmap, size quintiles,
valuation vs solvency, two screens and a stock-by-stock comparison of the two
models. Its constituents, sectors, countries and
index weights come from the holdings of the iShares STOXX Europe 600 UCITS ETF
(`scripts/stoxx600.py`). Prices are in each
stock's trading currency.

`sp500_sectors.html` gives the same breakdown per GICS sector: a sector
comparison table (equal-weight, median and market-cap-weighted gap, solvency),
then the KPIs, chart, distribution, extremes and table for the selected sector
(`?sector=energy`, `?sector=information-technology`, …). The sector of each
stock comes from `docs/data/sp500_sectors.js` (`mise run sectors`, refreshed by
the daily workflow).

`docs/fairvalue/` holds a Fair Value summary page per stock
(`stocks/<TICKER>.html`), an index of them, and the validation of the model
against values the reference provider published (`validation.html`). The daily workflow publishes each run with
`scripts/publish_site_data.py`, which skips runs where most lookups failed.
Page logic shared by the valuation pages lives in `docs/assets/`. The pages work
when opened directly from disk (`file://`) as well as when served.

### Design system

Every page takes its look from
[nexus-design](https://github.com/doruirimescu/nexus-design): each `<head>` links
`nexus.css` and `nexus.js` from `https://doruirimescu.github.io/nexus-design/`.
That gives the components, the themes and the theme panel (the tab at the bottom
right), and `Nexus.colors` / `Nexus.plotlyLayout()` for charts. Nothing here
defines a colour: project stylesheets such as `docs/basket/assets/basket.css`
only add layout on top of the theme tokens, and reusable components belong in
nexus-design.

To preview changes to nexus-design before pushing them, keep a clone next to this
repo (`../nexus-design`). `mise run start` (or `mise run site`) then serves the
site with every nexus-design link rewritten to that clone; `mise run site -- --hosted`
uses the published version instead. Push
nexus-design before publishing pages here that rely on something new in it.

## Basket Rotation

<https://doruirimescu.github.io/stock-market-data/basket/>

Results of the ratio-basket mean-reversion strategy (the `mrscore` engine in
`python-trading/Trading/basket`). Every pair of disjoint equal-weight baskets
from a 9-ticker universe becomes a ratio series. The engine scores how reliably
each ratio reverts to its mean, and the best ratios are backtested as an
all-in rotation between the two baskets.

| Page | Shows |
| ---- | ----- |
| `basket/index.html` | Leaderboard of the top baskets, the score distribution over every scanned ratio, ticker membership, universe returns and correlations |
| `basket/basket.html` | One ratio in depth: events, rotation signal and leg held, equity vs buy & hold, drawdown, trade blotter, event diagnostics |
| `basket/lab.html` | Strategy Lab: edit the config and re-run the whole scan and backtests in the browser (a JavaScript port of the engine, checked against the Python run), a 2-D parameter sweep, and `config.yaml` export |
| `basket/algorithm.html` | The pipeline, event lifecycle and rotation rules, with the selected run's parameters |
| `basket/trend.html` | Sector Trend research: nine sector ETFs with a 10-month trend filter vs the S&P 500 since 2000 (growth, drawdowns, calendar years, allocation history, lookback robustness, current allocation). Data: `docs/basket/data/trend_research.js` |

Each run is one file, `docs/basket/data/runs/<run_id>.js`, listed newest-first in
`docs/basket/data/manifest.js` (key `basket_manifest`). Every page has a run picker
(`?run=<run_id>` links to one). The runs are produced and published from
`python-trading/Trading/basket`:

```bash
./web.sh export    # run config.yaml, write a new run into docs/basket/data
./web.sh trend     # run config_trend.yaml, refresh docs/basket/data/trend_research.js
./web.sh start     # preview at http://127.0.0.1:8765/basket/  (./web.sh stop to stop)
./web.sh publish   # commit docs/basket/ here and push
```

The pages also work from disk and under `mise run start` (`/basket/`). Like the
rest of the site they use nexus-design (see Design system above).

## DCA Timing

<https://doruirimescu.github.io/stock-market-data/dca/>

Can a $2,000-a-month S&P 500 saver beat plain monthly DCA by borrowing on margin
(at the 10-year yield, Reg T margin) or holding payments back, using the VIX,
rates, news and the trend? Every rule is scored on every start month since 1928
against plain DCA, on final wealth and on drawdown.

| Page | Shows |
| ---- | ----- |
| `dca/index.html` | The report: account-sized rules (exposure targets) and six-payment rules, ranked by edge over plain DCA and by drawdown |
| `dca/rules/mega-strategy.html` | The Mega strategy, outside the DCA rules: a 3x S&P 500 fund in uptrends sized by volatility, Treasuries, gold or T-bills otherwise; by era against the S&P 500 (growth, Sharpe, deepest fall), today's holdings, and every variant tried |
| `dca/rules/combined-strategy.html` | The four combined strategies side by side, and the first in depth (optimism, never sells): a continuous Kelly function of the VIX, the 200-day trend and the 10-year / 3-month rates; its formula, an exposure map, today's calculation, and a leave-one-era-out test |
| `dca/rules/combined-pessimism.html`, `combined-optimism-sells.html`, `combined-pessimism-sells.html` | The other three: pessimism borrows in dips (and when yields fall), the `-sells` versions sell to reach their target; the pessimism pages split the edge into its dip and rate parts |
| `dca/rules/<rule>.html` | One rule in depth: what it does and why, what it held, growth and drawdown vs plain DCA, edge by start month, crashes and decades |

The pages are static (data embedded) and produced in
`python-trading/Trading/perfectshape` (`mise run dca-report`, then
`research/dca/kelly4_cv.py`, `dip_ablation.py` and `combined_page.py` for the combined pages);
the run folder is copied here with the top bar pointed at the site.

## Updating

The Fair Value model writes into `generated/fairvalue/` and `docs/fairvalue/`,
daily, in `.github/workflows/fairvalue.yml`; the sector maps refresh daily in
`.github/workflows/sectors.yml`. (The AlphaSpread scraper and its
`daily-analysis.yml` workflow were removed after AlphaSpread started refusing
it on 2026-11-25.) The Fair Value workflow needs the
`SEC_USER_AGENT` repository secret (`"Your Name you@example.com"`) and fails
until it is set. The
remaining analysis scripts (macro, SP500 weights, the `docs/` calculators) still
live in `python-trading` and, as of the split, write into their old in-repo
paths — refreshing those means copying the new output over until that pipeline is
repointed here.
