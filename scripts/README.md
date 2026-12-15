# scripts/ — site and data helpers

Small scripts (standard library, plus openpyxl for the InvestingPro import) that publish data for the site in
[`../docs/`](../docs/). Run them through mise (`mise run` lists the tasks).

| File | Role |
| ---- | ---- |
| `publish_site_data.py` | Wrap a valuation JSON as a dated snapshot `docs/data/{source}/{index}/YYYY-MM-DD.js` and rebuild that source's `manifest.js` (`mise run publish fairvalue sp500`). Refuses runs where most records failed. Also publishes the sector maps and S&P 500 weights. |
| `investingpro_import.py` | Import InvestingPro screener exports saved in `generated/investing-pro/` as a dated snapshot for the site's InvestingPro source and Combined view (`mise run investingpro`). The raw exports stay gitignored. |
| `sp500_sectors.py` | S&P 500 GICS sector map (Wikipedia) → `generated/sp500_sectors.json` (`mise run sectors`). |
| `stoxx600.py` | STOXX Europe 600 constituents, sectors, countries and weights from the iShares ETF holdings. Used by the Fair Value STOXX 600 run and `mise run stoxx600-sectors`. |
| `fed_data.py` | Federal Reserve data (FRED) for the Learn › Money and the Fed lecture (`mise run fed`). |
| `bond_signals.py` | Treasury Timing gauges (FRED + Yahoo) → `docs/data/bonds.js` (`mise run bonds`). |
| `serve_site.py` | Local server behind `mise run site`. |
| `common.py` | Polite HTTP GET helpers (gzip-aware, 429 backoff). |

## AlphaSpread (removed)

Until 2026-11-24 an AlphaSpread scraper here (`alphaspread.py`,
`alphaspread_index.py`, `visualize.py`) valued every index constituent daily.
From 2026-11-25 AlphaSpread answered every request with HTTP 403, so the scraper
and its workflow were removed, and on 2026-12-15 AlphaSpread was taken off the
site. The raw run history is still in `generated/alphaspread/` (and git history).
