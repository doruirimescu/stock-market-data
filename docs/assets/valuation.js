/*
 * Renders a valuation snapshot from docs/data/.
 *
 * Page config lives on <body>:
 *   data-index = "nasdaq" | "sp500" | "stoxx600"   which docs/data/{source}/{index}/ to read
 *   data-mode  = "full"   | "summary"   full adds the chart and the all-stocks table
 *   data-sectors                        sector pages: a sector overview, and every
 *                                       section shows one GICS sector's stocks
 *                                       (?sector=<slug>, from docs/data/sp500_sectors.js)
 *   data-sectors-key                    the sector map's data key (default "sp500_sectors")
 *   data-sources = "fairvalue"          the sources this index has (default: all of them);
 *                                       with one, the source switch is hidden
 *
 * Records may carry their own index weight (`weight`, used for the cap-weighted
 * average) and price `currency` (shown before prices), as the STOXX 600 ones do.
 *
 * Valuation source (switch on the page, ?source=, remembered per browser):
 *   fairvalue     Fair Value and solvency score from our own Fair Value clone
 *   investingpro  InvestingPro Fair Value and Financial Health (imported exports)
 *   combined      per stock, the average valuation gap and solvency over the
 *                 sources that value it (Fair Value and InvestingPro)
 *
 * The newest date in docs/data/{source}/manifest.js is shown by default;
 * ?date=YYYY-MM-DD (kept in sync with the date picker) selects another snapshot.
 * In combined mode each source contributes its newest snapshot on or before the
 * chosen date (at most a week older).
 *
 * Data files are loaded with <script> tags rather than fetch() so the pages also
 * work when opened straight from disk (file://). Each file registers its JSON
 * payload under window.nexusData[key]; see scripts/publish_site_data.py.
 *
 * Sign convention (from scripts/visualize.py): valuation_score > 0 means the
 * stock trades below its intrinsic value (undervalued), < 0 means overvalued.
 */
(function () {
  "use strict";

  const BUCKETS = [
    { label: "Strongly undervalued (>30%)", type: "Undervalued", min: 30, max: Infinity, token: "--under", alpha: 1 },
    { label: "Moderately undervalued (10–30%)", type: "Undervalued", min: 10, max: 30, token: "--under", alpha: 0.75 },
    { label: "Slightly undervalued (<10%)", type: "Undervalued", min: -Infinity, max: 10, token: "--under", alpha: 0.5 },
    { label: "Slightly overvalued (<10%)", type: "Overvalued", min: -Infinity, max: 10, token: "--over", alpha: 0.5 },
    { label: "Moderately overvalued (10–30%)", type: "Overvalued", min: 10, max: 30, token: "--over", alpha: 0.75 },
    { label: "Strongly overvalued (>30%)", type: "Overvalued", min: 30, max: Infinity, token: "--over", alpha: 1 },
  ];

  const body = document.body;
  const INDEX = body.dataset.index;
  const MODE = body.dataset.mode || "full";
  const $ = (id) => document.getElementById(id);

  const SOURCES = {
    fairvalue: { label: "Fair Value", value: "Fair Value", note: 'Valuations from our <a href="fairvalue/index.html">Fair Value model</a> (SEC filings + market prices), refreshed daily' },
    // Imported by hand from InvestingPro screener exports (scripts/investingpro_import.py).
    investingpro: { label: "InvestingPro", value: "InvestingPro Fair Value", note: 'Valuations from <a href="https://www.investing.com/pro/" target="_blank" rel="noopener">InvestingPro</a> Fair Value; solvency from its Financial Health score. Updated when a new screener export is imported' },
    combined: { label: "Combined", value: "combined value", note: 'Average of our <a href="fairvalue/index.html">Fair Value model</a> and <a href="https://www.investing.com/pro/" target="_blank" rel="noopener">InvestingPro</a> Fair Value' },
  };
  const ALLOWED = (body.dataset.sources || Object.keys(SOURCES).join(",")).split(",").filter((k) => SOURCES[k]);
  for (const k of Object.keys(SOURCES)) if (!ALLOWED.includes(k)) delete SOURCES[k];
  const SECTORS_KEY = body.dataset.sectorsKey || "sp500_sectors";
  const COMBINE_MAX_LAG_DAYS = 7;
  const COMBINE_SOURCES = ["fairvalue", "investingpro"];
  let source = "fairvalue";
  let manifests = { fairvalue: {}, investingpro: {} };
  let combineInfo = null;

  let manifestDates = [];
  let weights = null;
  let records = [];

  // Sector pages: allRecords is the whole snapshot, records the selected sector's stocks.
  const SECTOR_MODE = "sectors" in body.dataset;
  const DEFAULT_SECTOR = "Information Technology";
  let sectorMap = null;
  let sector = null;
  let allRecords = [];
  let snapshotDate = null;
  let chartSort = "solvency";
  let tableSort = { key: "valuation_score", dir: -1 };

  // ---------- formatting ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v, d = 2) => (typeof v === "number" && isFinite(v) ? v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }) : "—");
  const longDate = (iso) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const shortDate = (iso) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const verdictWord = (score) => (score >= 0 ? "undervalued" : "overvalued");
  function verdictHTML(score, digits = 1) {
    if (typeof score !== "number" || !isFinite(score)) return '<span class="muted">—</span>';
    const cls = score >= 0 ? "under" : "over";
    const word = score >= 0 ? "Undervalued" : "Overvalued";
    return `<span class="verdict ${cls}">${word} ${Math.abs(score).toFixed(digits)}%</span>`;
  }

  const sectorSlug = (name) => name.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const sectorOf = (r) => (sectorMap && sectorMap[r.symbol]) || r.sector || "Unclassified";
  const money = (r, v) => (typeof v === "number" && isFinite(v) ? esc(r.currency || "") : "") + num(v);
  const scope = () => (SECTOR_MODE ? `the ${sector} sector` : "the index");

  // ---------- data ----------
  // fresh: append a cache-buster for files that change between runs (the manifest).
  function loadData(key, fresh) {
    const store = (window.nexusData = window.nexusData || {});
    if (store[key]) return Promise.resolve(store[key]);
    return new Promise((resolve, reject) => {
      const el = document.createElement("script");
      el.src = `data/${key}.js` + (fresh ? `?v=${Date.now()}` : "");
      el.onload = () => (el.remove(), store[key] ? resolve(store[key]) : reject(new Error(`data/${key}.js did not register its data`)));
      el.onerror = () => (el.remove(), reject(new Error(`data/${key}.js could not be loaded`)));
      document.head.appendChild(el);
    });
  }

  function clean(data) {
    return Object.values(data).filter((r) => r && r.symbol && !r.error && typeof r.valuation_score === "number");
  }

  // ---------- sources ----------
  function datesFor(src) {
    if (src !== "combined") return manifests[src][INDEX] || [];
    const all = new Set(COMBINE_SOURCES.flatMap((s) => (manifests[s] || {})[INDEX] || []));
    return [...all].sort().reverse();
  }

  // Newest snapshot of `src` on or before `date`, at most COMBINE_MAX_LAG_DAYS older.
  function snapshotOnOrBefore(src, date) {
    const lagMs = COMBINE_MAX_LAG_DAYS * 864e5;
    return (manifests[src][INDEX] || []).find((d) => d <= date && Date.parse(date) - Date.parse(d) <= lagMs) || null;
  }

  async function loadRecords(date) {
    if (source !== "combined") {
      combineInfo = null;
      return clean(await loadData(`${source}/${INDEX}/${date}`));
    }
    // Each source contributes its newest snapshot within the lag.
    const dates = {};
    for (const src of COMBINE_SOURCES) dates[src] = snapshotOnOrBefore(src, date);
    const used = COMBINE_SOURCES.filter((src) => dates[src]);
    const loaded = await Promise.all(used.map((src) => loadData(`${src}/${INDEX}/${dates[src]}`).then(clean)));
    const bySym = new Map();
    used.forEach((src, i) => {
      for (const r of loaded[i]) bySym.set(r.symbol, { ...(bySym.get(r.symbol) || {}), [src]: r });
    });
    const mean = (xs) => { const v = xs.filter((x) => typeof x === "number" && isFinite(x)); return v.length ? v.reduce((p, q) => p + q, 0) / v.length : null; };
    let all = 0;
    const out = [];
    for (const [sym, by] of bySym) {
      const rs = used.map((src) => by[src]).filter(Boolean);
      if (rs.length === used.length) all++;
      const fv = by.fairvalue, first = (k) => rs.map((r) => r[k]).find((v) => v != null);
      const score = mean(rs.map((r) => r.valuation_score));
      // Average the values only when every source quotes the same currency
      const oneCurrency = new Set(rs.map((r) => r.currency || "")).size === 1;
      const rec = {
        symbol: sym,
        company: first("company"),
        url: fv?.url || first("url"),
        valuation_score: score,
        valuation_type: score >= 0 ? "Undervalued" : "Overvalued",
        intrinsic_value: oneCurrency ? mean(rs.map((r) => r.intrinsic_value)) : (fv || rs[0]).intrinsic_value,
        current_price_approx: fv?.current_price_approx ?? first("current_price_approx"),
        currency: fv?.currency ?? first("currency"),
        weight: first("weight"),
        sector: first("sector"),
        country: first("country"),
        solvency_score: (() => { const v = mean(rs.map((r) => r.solvency_score)); return v === null ? null : Math.round(v); })(),
        market_cap: first("market_cap"),
        quality_score: fv?.quality_score ?? null,
      };
      for (const src of used) rec[`score_${src}`] = by[src]?.valuation_score ?? null;
      out.push(rec);
    }
    combineInfo = { dates, used, all, total: out.length };
    return out;
  }

  function sourceFromURL() {
    const q = new URLSearchParams(location.search).get("source");
    if (q && SOURCES[q]) return q;
    try { const s = localStorage.getItem("nexus-valuation-source"); if (s && SOURCES[s]) return s; } catch (e) { /* storage blocked */ }
    return ALLOWED[0];
  }

  // The switch in the page header, and its floating copy (#source-dock) that nexus.js
  // shows once the header scrolls away. Both render the same buttons and stay in sync.
  function setupSourceSwitch() {
    if (ALLOWED.length < 2) {
      ["source-switch", "source-dock"].forEach((id) => $(id) && $(id).remove());
      return;
    }
    const hasData = (k) => k === "combined" || Object.values(manifests[k] || {}).some((d) => d.length);
    const buttons = Object.entries(SOURCES).filter(([k]) => hasData(k))
      .map(([k, v]) => `<button class="btn" data-source="${k}" aria-pressed="false">${v.label}</button>`).join("");
    ["source-switch", "source-dock"].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.innerHTML = '<label>Source</label>' + buttons;
      el.addEventListener("click", (e) => {
        const b = e.target.closest("button[data-source]");
        if (b && b.dataset.source !== source) switchSource(b.dataset.source, true);
      });
    });
  }

  function syncSourceSwitch() {
    document.querySelectorAll("#source-switch button[data-source], #source-dock button[data-source]").forEach((b) => {
      const on = b.dataset.source === source;
      b.classList.toggle("primary", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.disabled = b.dataset.source !== "combined" && !(manifests[b.dataset.source][INDEX] || []).length;
    });
    syncChartSort();
    const note = $("source-note");
    if (note) note.innerHTML = `${SOURCES[source].note}. Not investment advice.`;
  }

  function switchSource(src, push) {
    const current = $("date-select").value;
    source = src;
    try { localStorage.setItem("nexus-valuation-source", src); } catch (e) { /* storage blocked */ }
    manifestDates = datesFor(src);
    fillPicker();
    syncSourceSwitch();
    if (!manifestDates.length) { showError(`No ${SOURCES[src].label} snapshots have been published for this index yet.`); return; }
    load(manifestDates.includes(current) ? current : manifestDates[0], push);
  }

  function summarize(rs) {
    const scores = rs.map((r) => r.valuation_score).sort((a, b) => a - b);
    const n = scores.length;
    const mean = n ? scores.reduce((a, b) => a + b, 0) / n : NaN;
    const median = n ? (n % 2 ? scores[(n - 1) / 2] : (scores[n / 2 - 1] + scores[n / 2]) / 2) : NaN;
    const solv = rs.map((r) => r.solvency_score).filter((v) => typeof v === "number");
    let wSum = 0, wScore = 0, wN = 0;
    for (const r of rs) {
      const w = r.weight || (weights && weights[r.symbol]) || r.market_cap;
      if (w) { wSum += w; wScore += w * r.valuation_score; wN++; }
    }
    return {
      n, mean, median,
      capWeighted: wSum ? wScore / wSum : NaN, capN: wN,
      under: rs.filter((r) => r.valuation_type === "Undervalued").length,
      over: rs.filter((r) => r.valuation_type === "Overvalued").length,
      avgSolvency: solv.length ? solv.reduce((a, b) => a + b, 0) / solv.length : NaN,
    };
  }

  // ---------- date picker ----------
  function currentDateFromURL() {
    const d = new URLSearchParams(location.search).get("date");
    return d && manifestDates.includes(d) ? d : manifestDates[0];
  }

  function fillPicker() {
    $("date-select").innerHTML = manifestDates
      .map((d, i) => `<option value="${d}">${shortDate(d)}${i === 0 ? " · latest" : ""}</option>`)
      .join("");
  }

  function setupPicker() {
    const sel = $("date-select");
    fillPicker();
    sel.addEventListener("change", () => go(sel.value));
    $("date-prev").addEventListener("click", () => step(1));
    $("date-next").addEventListener("click", () => step(-1));
    $("date-latest").addEventListener("click", () => go(manifestDates[0]));
    window.addEventListener("popstate", () => {
      const src = sourceFromURL();
      if (src !== source) { source = src; manifestDates = datesFor(src); fillPicker(); syncSourceSwitch(); }
      if (SECTOR_MODE) sector = sectorFromURL();
      load(currentDateFromURL(), false);
    });
  }

  function step(delta) {
    const i = manifestDates.indexOf($("date-select").value) + delta;
    if (i >= 0 && i < manifestDates.length) go(manifestDates[i]);
  }

  function go(date) { load(date, true); }

  function syncPicker(date) {
    const i = manifestDates.indexOf(date);
    $("date-select").value = date;
    $("date-prev").disabled = i >= manifestDates.length - 1;
    $("date-next").disabled = i <= 0;
    $("date-latest").disabled = i === 0;
  }

  // ---------- render ----------
  async function load(date, push) {
    syncPicker(date);
    if (push) {
      const url = new URL(location.href);
      if (date === manifestDates[0]) url.searchParams.delete("date");
      else url.searchParams.set("date", date);
      url.searchParams.set("source", source);
      if (SECTOR_MODE) url.searchParams.set("sector", sectorSlug(sector));
      history.pushState(null, "", url);
    }
    body.classList.add("loading");
    try {
      allRecords = await loadRecords(date);
    } catch (e) {
      showError(`Could not load the snapshot for ${date}. ${e.message}`);
      return;
    } finally {
      body.classList.remove("loading");
    }
    snapshotDate = date;
    renderAsOf(date);
    if (!allRecords.length) {
      showError(`The ${date} snapshot contains no valued stocks.`);
      return;
    }
    $("error").hidden = true;
    if (SECTOR_MODE) renderSectorOverview();
    render();
  }

  // Render every section from the loaded snapshot (sector pages: the selected sector's stocks).
  function render() {
    const date = snapshotDate;
    records = SECTOR_MODE ? allRecords.filter((r) => sectorOf(r) === sector) : allRecords;
    if (SECTOR_MODE) renderSectorHead();
    const s = summarize(records);
    renderKPIs(s);
    renderNarrative(s, date);
    renderDistribution();
    renderExtremes();
    if (MODE === "full") {
      renderChart(s);
      renderTable();
    }
  }

  function renderAsOf(date) {
    const latest = date === manifestDates[0];
    let combined = "";
    if (combineInfo) {
      const { used, dates } = combineInfo;
      const parts = used.map((src) => `${SOURCES[src]?.label || src} ${esc(shortDate(dates[src]))}`).join(" + ") || "no snapshots";
      combined = `<span class="muted small">${parts}` +
        (used.length > 1 ? ` · ${combineInfo.all} of ${combineInfo.total} stocks valued by ${used.length === 2 ? "both" : "all"}` : "") + "</span>";
    }
    $("as-of").innerHTML =
      `<span>Showing <span class="hl-accent">${esc(SOURCES[source].label)}</span> data for <mark>${esc(longDate(date))}</mark></span>` +
      (latest
        ? '<span class="badge live">Latest snapshot</span>'
        : `<span class="badge past">Historical — latest is ${esc(shortDate(manifestDates[0]))}</span>`) + combined;
    document.title = `${body.dataset.title} · ${date}`;
  }

  function kpiGap(score, note) {
    if (!isFinite(score)) return { value: "—", sub: note };
    const cls = score >= 0 ? "under" : "over";
    return { value: `${Math.abs(score).toFixed(1)}%`, sub: `<span class="verdict ${cls}">${score >= 0 ? "Undervalued" : "Overvalued"}</span> · ${note}` };
  }

  function renderKPIs(s) {
    const capNote = s.capN ? `${s.capN} / ${s.n} with market cap` : "market-cap data unavailable";
    $("kpis").innerHTML = [
      { label: "Stocks valued", value: s.n, sub: `<span class="verdict under">${s.under} under</span> &nbsp; <span class="verdict over">${s.over} over</span>` },
      { label: "Equal-weight", ...kpiGap(s.mean, "average gap") },
      { label: "Median stock", ...kpiGap(s.median, `middle of ${SECTOR_MODE ? "the sector" : "the index"}`) },
      { label: "Market-cap weighted", ...kpiGap(s.capWeighted, capNote) },
      { label: "Avg. solvency", value: isFinite(s.avgSolvency) ? `${s.avgSolvency.toFixed(0)}<span class="muted small"> / 100</span>` : "—", sub: "balance-sheet strength" },
    ]
      .map((k) => `<div class="panel kpi"><div class="label">${k.label}</div><div class="value">${k.value}</div><div class="sub">${k.sub}</div></div>`)
      .join("");
  }

  function renderNarrative(s, date) {
    const el = $("narrative");
    if (!el) return;
    const parts = [
      `On <mark>${esc(shortDate(date))}</mark>, <span class="hl-accent">${s.under} of ${s.n}</span> stocks${SECTOR_MODE ? ` in ${esc(scope())}` : ""} trade below their ${esc(SOURCES[source].value)}.`,
      `The equal-weight portfolio is <mark>${verdictWord(s.mean)} by ${Math.abs(s.mean).toFixed(1)}%</mark>`,
    ];
    if (isFinite(s.capWeighted)) {
      parts[1] += `, while the market-cap weighted portfolio is <mark>${verdictWord(s.capWeighted)} by ${Math.abs(s.capWeighted).toFixed(1)}%</mark>.`;
    } else {
      parts[1] += ".";
    }
    el.innerHTML = parts.join(" ");
  }

  function bucketOf(r) {
    const mag = Math.abs(r.valuation_score);
    return BUCKETS.findIndex((b) => b.type === r.valuation_type && mag > (b.min === -Infinity ? -1 : b.min) && mag <= b.max);
  }

  function renderDistribution() {
    const counts = BUCKETS.map(() => 0);
    for (const r of records) {
      const i = bucketOf(r);
      if (i >= 0) counts[i]++;
    }
    const max = Math.max(1, ...counts);
    $("distribution").innerHTML = BUCKETS.map(
      (b, i) => `<div class="dist-row">
          <div class="dist-label">${b.label}</div>
          <div class="dist-track"><div class="dist-bar" style="width:${(counts[i] / max) * 100}%;background:var(${b.token});opacity:${b.alpha}"></div></div>
          <div class="dist-count">${counts[i]}</div>
        </div>`
    ).join("");
  }

  const linkAttrs = (url) => (/^https?:/.test(url || "") ? ' target="_blank" rel="noopener"' : "");

  function extremesTable(rows) {
    return `<div class="table-wrap"><table class="data" data-list>
      <thead><tr><th data-list="title">Symbol</th><th data-list="subtitle">Company</th><th class="num" data-list="value">Valuation</th>
        <th class="num" data-list="note" data-list-prefix="Solvency">Solvency</th></tr></thead>
      <tbody>${rows
        .map((r) => `<tr><td><a class="sym" href="${esc(r.url)}"${linkAttrs(r.url)}>${esc(r.symbol)}</a></td>
          <td class="company">${esc(r.company)}</td><td class="num">${verdictHTML(r.valuation_score, 0)}</td>
          <td class="num">${r.solvency_score ?? "—"}</td></tr>`)
        .join("")}</tbody></table></div>`;
  }

  function renderExtremes() {
    const sorted = [...records].sort((a, b) => b.valuation_score - a.valuation_score);
    const k = MODE === "full" ? 10 : 8;
    $("most-under").innerHTML = extremesTable(sorted.slice(0, k));
    $("most-over").innerHTML = extremesTable(sorted.slice(-k).reverse());
  }

  // ---------- chart ----------
  // The Quality Score only exists in Fair Value data (and Combined, which takes it
  // from there), so that sort is grayed out in InvestingPro mode.
  const hasQuality = () => source !== "investingpro";

  function syncChartSort() {
    if (chartSort === "quality" && !hasQuality()) chartSort = "solvency";
    document.querySelectorAll("[data-chart-sort]").forEach((b) => {
      b.classList.toggle("primary", b.dataset.chartSort === chartSort);
      if (b.dataset.chartSort === "quality") b.disabled = !hasQuality();
    });
  }

  const CHART_SORTS = {
    solvency: { key: (r) => r.solvency_score, title: "Ticker (sorted by solvency ↑)" },
    quality: { key: (r) => r.quality_score, title: "Ticker (sorted by Fair Value score ↑)" },
  };

  function renderChart(s) {
    const C = Nexus.colors;
    if (!window.Plotly) return;
    const by = CHART_SORTS[chartSort];
    const rs = [...records].sort((a, b) =>
      by ? (by.key(a) ?? 0) - (by.key(b) ?? 0) || a.valuation_score - b.valuation_score : b.valuation_score - a.valuation_score
    );
    const custom = rs.map((r) => [
      r.company || r.symbol,
      `${r.valuation_type} by ${Math.abs(r.valuation_score).toFixed(0)}%`,
      money(r, r.intrinsic_value),
      money(r, r.current_price_approx),
      r.solvency_score ?? "n/a",
      r.quality_score ?? "n/a",
    ]);
    const trace = {
      type: "bar",
      x: rs.map((r) => r.symbol),
      y: rs.map((r) => r.valuation_score),
      marker: { color: rs.map((r) => (r.valuation_type === "Overvalued" ? C.negative : C.positive)), cornerradius: 3 },
      customdata: custom,
      hovertemplate:
        "<b>%{customdata[0]}</b> (%{x})<br>%{customdata[1]}<br>Intrinsic value: %{customdata[2]}<br>" +
        "Price: ~%{customdata[3]}<br>Solvency: %{customdata[4]}/100" +
        (hasQuality() ? "<br>Fair Value score: %{customdata[5]}/100" : "") + "<extra></extra>",
    };
    const traces = [trace];
    // Sorted by Fair Value score: draw the score itself on a right-hand 0–100 axis,
    // so valuation (bars) can be read against quality (line).
    if (chartSort === "quality") {
      traces.push({
        type: "scatter",
        mode: "lines",
        x: trace.x,
        y: rs.map((r) => r.quality_score ?? null),
        yaxis: "y2",
        line: { color: C.accent, width: 2 },
        hoverinfo: "skip",
      });
    }
    const avgColor = s.mean >= 0 ? C.positiveInk : C.negativeInk;
    const layout = Nexus.plotlyLayout({
      margin: { l: 56, r: 16, t: 16, b: 70 },
      bargap: 0.15,
      showlegend: false,
      xaxis: { tickangle: -90, tickfont: { size: rs.length > 150 ? 7 : 9 }, title: { text: by ? by.title : "Ticker (most undervalued → most overvalued)", standoff: 8 } },
      yaxis: { title: { text: "Valuation gap (%)" }, zeroline: true, ticksuffix: "%" },
      ...(chartSort === "quality" && {
        margin: { l: 56, r: 56, t: 16, b: 70 },
        yaxis2: { title: { text: "Fair Value score" }, overlaying: "y", side: "right", range: [0, 105], showgrid: false, zeroline: false },
      }),
      shapes: [{ type: "line", xref: "paper", x0: 0, x1: 1, y0: s.mean, y1: s.mean, line: { color: avgColor, width: 1.5, dash: "dash" } }],
      annotations: [{ xref: "paper", x: 1, y: s.mean, yanchor: "bottom", xanchor: "right", yshift: 2, showarrow: false, bgcolor: Nexus.rgba(C.surface, 0.9), borderpad: 3, text: `equal-weight avg ${s.mean >= 0 ? "+" : ""}${s.mean.toFixed(1)}%`, font: { color: avgColor, size: 12 } }],
    });
    Plotly.react("chart", traces, layout, Nexus.plotlyConfig);
  }

  // ---------- table ----------
  const BASE_COLUMNS = [
    { key: "symbol", label: "Symbol", list: "title" },
    { key: "company", label: "Company", list: "subtitle" },
    { key: "valuation_score", label: "Valuation", num: true, list: "value" },
    { key: "intrinsic_value", label: "Intrinsic value", num: true },
    { key: "current_price_approx", label: "Price", num: true, list: "note", prefix: "Price" },
    { key: "solvency_score", label: "Solvency", num: true },
  ];
  function columns() {
    if (source === "fairvalue") return [...BASE_COLUMNS, { key: "quality_score", label: "Quality Score", num: true }];
    if (source === "combined") return [...BASE_COLUMNS, ...(combineInfo?.used || []).map((src) => ({ key: `score_${src}`, label: SOURCES[src]?.label || src, num: true, verdict: true }))];
    return BASE_COLUMNS;
  }
  function extraCells(r) {
    if (source === "fairvalue") return `<td class="num">${r.quality_score ?? "—"}</td>`;
    if (source === "combined") return (combineInfo?.used || []).map((src) => `<td class="num">${verdictHTML(r[`score_${src}`], 0)}</td>`).join("");
    return "";
  }

  function highlight(text, q) {
    const s = esc(text);
    if (!q) return s;
    const re = new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "ig");
    return s.replace(re, "<mark>$1</mark>");
  }

  function renderTable() {
    const q = ($("search").value || "").trim();
    const filter = $("filter").value;
    const ql = q.toLowerCase();
    let rows = records.filter(
      (r) =>
        (!ql || r.symbol.toLowerCase().includes(ql) || (r.company || "").toLowerCase().includes(ql)) &&
        (filter === "all" || r.valuation_type === filter)
    );
    const { key, dir } = tableSort;
    rows.sort((a, b) => {
      const va = a[key], vb = b[key];
      if (typeof va === "number" || typeof vb === "number") return ((va ?? -Infinity) - (vb ?? -Infinity)) * dir;
      return String(va ?? "").localeCompare(String(vb ?? "")) * dir;
    });
    $("table-head").innerHTML =
      "<tr>" +
      columns().map(
        (c) => `<th class="sortable${c.num ? " num" : ""}" data-key="${c.key}"` +
          (c.list ? ` data-list="${c.list}"` : "") + (c.prefix ? ` data-list-prefix="${c.prefix}"` : "") +
          (c.key === key ? ` aria-sort="${dir > 0 ? "ascending" : "descending"}"` : "") + `>${c.label}${c.key === key ? `<span class="arrow">${dir > 0 ? "↑" : "↓"}</span>` : ""}</th>`
      ).join("") +
      "</tr>";
    $("table-body").innerHTML = rows
      .map(
        (r) => `<tr>
          <td><a class="sym" href="${esc(r.url)}"${linkAttrs(r.url)}>${highlight(r.symbol, q)}</a></td>
          <td class="company">${highlight(r.company, q)}</td>
          <td class="num">${verdictHTML(r.valuation_score, 0)}</td>
          <td class="num">${money(r, r.intrinsic_value)}</td>
          <td class="num">${money(r, r.current_price_approx)}</td>
          <td class="num">${r.solvency_score ?? "—"}</td>${extraCells(r)}
        </tr>`
      )
      .join("");
    $("table-count").innerHTML = `Showing <span class="hl-accent">${rows.length}</span> of ${records.length} stocks`;
  }

  function setupTable() {
    // On phones nexus.js shows this table as a list with a Sort menu (see data-list in nexus.js).
    $("table-body").closest("table").dataset.list = "";
    $("search").addEventListener("input", renderTable);
    $("filter").addEventListener("change", renderTable);
    $("table-head").addEventListener("click", (e) => {
      const th = e.target.closest("th[data-key]");
      if (!th) return;
      const k = th.dataset.key;
      tableSort = tableSort.key === k ? { key: k, dir: -tableSort.dir } : { key: k, dir: k === "symbol" || k === "company" ? 1 : -1 };
      renderTable();
    });
    document.querySelectorAll("[data-chart-sort]").forEach((b) =>
      b.addEventListener("click", () => {
        chartSort = b.dataset.chartSort;
        syncChartSort();
        renderChart(summarize(records));
      })
    );
  }

  // ---------- sectors ----------
  function sectorNames() {
    return [...new Set(Object.values(sectorMap || {}))].sort();
  }

  function sectorFromURL() {
    const q = new URLSearchParams(location.search).get("sector");
    const names = sectorNames();
    return names.find((n) => sectorSlug(n) === q) || (names.includes(DEFAULT_SECTOR) ? DEFAULT_SECTOR : names[0]);
  }

  function selectSector(name) {
    if (name === sector) return;
    sector = name;
    const url = new URL(location.href);
    url.searchParams.set("sector", sectorSlug(sector));
    history.pushState(null, "", url);
    renderSectorOverview();
    render();
  }

  function renderSectorHead() {
    $("sector-select").value = sector;
    document.querySelectorAll("[data-sector-name]").forEach((el) => (el.textContent = sector));
    document.title = `${sector} · ${body.dataset.title} · ${snapshotDate}`;
  }

  // One row per sector, most undervalued (equal-weight) first; a click selects the sector.
  function renderSectorOverview() {
    const groups = new Map(sectorNames().map((n) => [n, []]));
    for (const r of allRecords) {
      const k = sectorOf(r);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    const rows = [...groups].filter(([, rs]) => rs.length).map(([name, rs]) => ({ name, ...summarize(rs) }));
    rows.sort((a, b) => b.mean - a.mean);
    $("sector-overview").innerHTML = `<div class="table-wrap"><table class="data sector-table" data-list data-list-tap="native">
      <thead><tr><th data-list="title">Sector</th><th class="num" data-list="subtitle" data-list-suffix="stocks">Stocks</th>
        <th class="num" data-list="note">Under / over</th><th class="num" data-list="value">Equal-weight</th>
        <th class="num">Median</th><th class="num">Market-cap weighted</th><th class="num">Avg. solvency</th></tr></thead>
      <tbody>${rows
        .map((r) => `<tr data-sector="${esc(r.name)}"${r.name === sector ? ' class="selected" aria-selected="true"' : ""}>
          <td><a href="?sector=${sectorSlug(r.name)}">${esc(r.name)}</a></td>
          <td class="num">${r.n}</td>
          <td class="num"><span class="verdict under">${r.under}</span> <span class="verdict over">${r.over}</span></td>
          <td class="num">${verdictHTML(r.mean)}</td>
          <td class="num">${verdictHTML(r.median)}</td>
          <td class="num">${verdictHTML(r.capWeighted)}</td>
          <td class="num">${isFinite(r.avgSolvency) ? r.avgSolvency.toFixed(0) : "—"}</td></tr>`)
        .join("")}</tbody></table></div>`;
  }

  function setupSectors() {
    sector = sectorFromURL();
    $("sector-select").innerHTML = sectorNames().map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
    $("sector-select").addEventListener("change", (e) => selectSector(e.target.value));
    $("sector-overview").addEventListener("click", (e) => {
      const tr = e.target.closest("tr[data-sector]");
      if (!tr) return;
      e.preventDefault();
      selectSector(tr.dataset.sector);
      $("sector-detail").scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  function showError(msg) {
    const el = $("error");
    el.textContent = msg;
    el.hidden = false;
  }

  async function init() {
    try {
      const [mg, mi, w, sm] = await Promise.all([
        loadData("fairvalue/manifest", true).then((m) => m).catch(() => ({})),
        loadData("investingpro/manifest", true).then((m) => m).catch(() => ({})),
        loadData("sp500_weights").catch(() => null),
        SECTOR_MODE ? loadData(SECTORS_KEY) : null,
      ]);
      manifests = { fairvalue: mg || {}, investingpro: mi || {} };
      weights = w;
      sectorMap = sm;
      source = sourceFromURL();
      if (source !== "combined" && !datesFor(source).length) source = datesFor("fairvalue").length ? "fairvalue" : "investingpro";
      manifestDates = datesFor(source);
    } catch (e) {
      showError(`Could not load the list of available dates. ${e.message}`);
      return;
    }
    if (!manifestDates.length) {
      showError("No snapshots have been published for this index yet.");
      return;
    }
    setupSourceSwitch();
    syncSourceSwitch();
    setupPicker();
    if (SECTOR_MODE) setupSectors();
    if (MODE === "full") setupTable();
    load(currentDateFromURL(), false);
  }

  init();
})();
