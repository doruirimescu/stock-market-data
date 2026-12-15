#!/usr/bin/env python3
"""
Import InvestingPro screener exports as valuation records for the site.

InvestingPro has no API, so the data comes from the screener's Excel/CSV export
(a Pro+ feature), saved by hand into generated/investing-pro/. The export needs
these columns (names as InvestingPro writes them):

    Ticker, Name, Full Ticker, Index Membership, Fair Value,
    Overall Health Score, Price, Current

Every export whose file name carries the newest date (e.g.
"us500 - Screener Summary - 2026-12-15.xlsx") is read and merged by ticker. The
rows are matched to our own constituent lists, i.e. the keys of
generated/fairvalue/{index}_valuations.json from the daily Fair Value run, and
written as records in the same shape as the Fair Value ones:

    valuation_score   (Fair Value - price) / Fair Value x 100, floored at -100 as
                      in fvmodel (the raw gap is kept in valuation_score_raw);
                      InvestingPro's own "upside" is (FV - price) / price
    solvency_score    Overall Health Score (1-5) mapped linearly to 0-100
    intrinsic_value   InvestingPro Fair Value

Constituents missing from the exports get an error record, so the site skips them.

The raw exports and the JSON in generated/investing-pro/ are gitignored; the dated
snapshots published to docs/data/investingpro/ are committed and appear on the site
as the InvestingPro source and in Combined (averaged with Fair Value).

Usage:
    python scripts/investingpro_import.py                  # newest exports -> JSON + site snapshot
    python scripts/investingpro_import.py --date 2026-12-15
    python scripts/investingpro_import.py --no-publish     # JSON only
"""

import argparse
import csv
import datetime
import json
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC_DIR = os.path.join(ROOT, "generated", "investing-pro")
# index -> (site slug, constituent list from the Fair Value run)
INDICES = {
    "sp500": ("sp500", os.path.join(ROOT, "generated", "fairvalue", "sp500_valuations.json")),
    "nasdaq100": ("nasdaq", os.path.join(ROOT, "generated", "fairvalue", "nasdaq100_valuations.json")),
}
REQUIRED = ("Ticker", "Fair Value", "Price, Current")
DATE_IN_NAME = re.compile(r"(\d{4}-\d{2}-\d{2})")
SCORE_FLOOR = -100.0   # as fvmodel.indexrun.SCORE_FLOOR


def norm(ticker):
    """BRK.B, BRK-B and BRK/B all become BRK-B."""
    return re.sub(r"[./]", "-", str(ticker).strip().upper())


def num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def read_rows(path):
    """Rows of one export as dicts keyed by column name. The header is the first
    row that has every REQUIRED column; title rows above it are skipped."""
    if path.lower().endswith(".csv"):
        with open(path, newline="", encoding="utf-8-sig") as f:
            table = [[(c if c != "" else None) for c in r] for r in csv.reader(f)]
        table = [[_csv_value(c) for c in r] for r in table]
    else:
        import openpyxl  # only needed for Excel exports
        wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
        table = [list(r) for r in wb.active.iter_rows(values_only=True)]
    for i, row in enumerate(table):
        if all(c in row for c in REQUIRED):
            header = row
            break
    else:
        raise ValueError(f"{os.path.basename(path)}: no header row with {', '.join(REQUIRED)}")
    rows = []
    for r in table[i + 1:]:
        d = {h: v for h, v in zip(header, r) if h}
        if d.get("Ticker"):
            rows.append(d)
    return rows


def _csv_value(c):
    if c is None:
        return None
    try:
        return float(c.replace(",", "")) if re.fullmatch(r"-?[\d,]*\.?\d+(e-?\d+)?", c.strip()) else c
    except ValueError:
        return c


def pick_exports(src_dir, date=None):
    """(date, [paths]) for the exports of `date`, default the newest date in the file names."""
    files = [f for f in os.listdir(src_dir) if f.lower().endswith((".xlsx", ".csv")) and not f.startswith("~$")]
    dated = {}
    for f in files:
        m = DATE_IN_NAME.search(f)
        if m:
            dated.setdefault(m.group(1), []).append(os.path.join(src_dir, f))
    if not dated:
        raise SystemExit(f"[x] No InvestingPro exports with a YYYY-MM-DD date in their name in {src_dir}")
    day = date or max(dated)
    if day not in dated:
        raise SystemExit(f"[x] No exports dated {day} in {src_dir} (have: {', '.join(sorted(dated))})")
    return day, sorted(dated[day])


def health_to_solvency(score):
    """Overall Health Score 1 (weak) .. 5 (excellent) -> 0..100."""
    s = num(score)
    return None if s is None else round(max(0.0, min(100.0, (s - 1) / 4 * 100)))


def to_record(symbol, company, row):
    fv, price = num(row.get("Fair Value")), num(row.get("Price, Current"))
    if fv is None or price is None or fv <= 0:
        return {"symbol": symbol, "company": company, "error": "No InvestingPro Fair Value"}
    raw = (fv - price) / fv * 100
    score = max(raw, SCORE_FLOOR)
    full = str(row.get("Full Ticker") or "")
    upside = num(row.get("Fair Value Upside"))
    page = os.path.join(ROOT, "docs", "fairvalue", "stocks", f"{symbol}.html")
    return {
        "symbol": symbol,
        "company": company or row.get("Name"),
        "exchange": full.split(":")[0] if ":" in full else None,
        "url": f"fairvalue/stocks/{symbol}.html" if os.path.exists(page)
               else f"https://www.investing.com/search/?q={symbol}",
        "valuation_type": "Undervalued" if score >= 0 else "Overvalued",
        "valuation_pct": round(abs(score), 1),
        "valuation_score": round(score, 1),
        "valuation_score_raw": round(raw, 1),
        "intrinsic_value": round(fv, 2),
        "current_price_approx": round(price, 2),
        "upside_pct": None if upside is None else round(upside * 100, 1),
        "solvency_score": health_to_solvency(row.get("Overall Health Score")),
        "health_grade": row.get("Overall Health Grade"),
        "health_label": row.get("Overall Health Label"),
        "price_date": str(row.get("Price Close Date") or "") or None,
        "error": None,
    }


def build(index, rows_by_ticker):
    with open(INDICES[index][1], encoding="utf-8") as f:
        constituents = json.load(f)
    out = {}
    for sym, rec in constituents.items():
        company = rec.get("company") if isinstance(rec, dict) else None
        row = rows_by_ticker.get(norm(sym))
        out[sym] = to_record(sym, company, row) if row else \
            {"symbol": sym, "company": company, "error": "Not in the InvestingPro export"}
    return out


def main():
    ap = argparse.ArgumentParser(description="Import InvestingPro screener exports for the site.")
    ap.add_argument("--src", default=SRC_DIR, help="Folder with the exports (default generated/investing-pro).")
    ap.add_argument("--date", help="Use the exports with this date in their name (default: newest).")
    ap.add_argument("--no-publish", action="store_true", help="Write the JSON only, no site snapshot.")
    args = ap.parse_args()

    day, paths = pick_exports(args.src, args.date)
    rows = {}
    for p in paths:
        got = read_rows(p)
        for r in got:
            rows.setdefault(norm(r["Ticker"]), r)
        print(f"[+] {os.path.basename(p)}: {len(got)} rows")
    print(f"[+] {len(rows)} distinct tickers for {day}")

    for index, (slug, _) in INDICES.items():
        data = build(index, rows)
        ok = sum(1 for r in data.values() if not r.get("error"))
        out = os.path.join(args.src, f"{index}_valuations.json")
        with open(out, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)
        missing = sorted(s for s, r in data.items() if r.get("error"))
        print(f"[✓] {index}: {ok}/{len(data)} valued -> {os.path.relpath(out, ROOT)}")
        if missing:
            print(f"    missing: {', '.join(missing[:40])}{' …' if len(missing) > 40 else ''}")
        if not args.no_publish:
            sys.stdout.flush()
            subprocess.run([sys.executable, os.path.join(ROOT, "scripts", "publish_site_data.py"),
                            "--source", "investingpro", "--index", slug, "--date", day, "--src", out],
                           check=True)


if __name__ == "__main__":
    main()
