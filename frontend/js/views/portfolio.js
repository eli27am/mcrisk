// Portfolio: holdings, lookup, manual assets, cash, rebalancing, allocation and concentration.
import { state, savePortfolio } from "../app.js";
import { api, esc, money, pct, num, toast, modal, parseNum, fromPctInput, toPctInput, ICONS, logo, alertBox } from "../util.js";
import { hbars, donut, concentrationCurve, catColor, C } from "../charts.js";
import { skeleton, openMenu, confirmedClick } from "../motion.js";

const SECTORS = ["Technology", "Communication Services", "Consumer Cyclical", "Consumer Defensive", "Financial Services",
  "Healthcare", "Industrials", "Energy", "Basic Materials", "Real Estate", "Utilities", "Fixed Income", "Commodities", "Other"];

let draft = null;          // editable copy of holdings
let draftFor = null;       // updated_at of the portfolio the draft belongs to
let addOpen = false;
let addTab = "market";
let lookup = null;         // last lookup result
let tab = "holdings";      // holdings | sector | asset_class | concentration
let groupBy = "sector";    // inside the Sectors tab: sector | industry
let trades = null;
let advanced = localStorage.getItem("mcrisk.advEdit") === "1";
let query = "";
let kindFilter = "all";
let facet = null;          // { kind: "sector" | "asset_class" | "industry", name }

const clone = (o) => JSON.parse(JSON.stringify(o));
const dirty = () => JSON.stringify(draft) !== JSON.stringify(state.pf.holdings);

function ensureDraft() {
  if (!draft || draftFor !== state.pf.updated_at + state.pid) {
    draft = clone(state.pf.holdings || []);
    draftFor = state.pf.updated_at + state.pid;
    trades = null;
  }
}

/** Called from the Overview allocation chart: show holdings in one sector / asset class. */
export function setFilter(kind, name) { facet = { kind, name }; tab = "holdings"; query = ""; kindFilter = "all"; }
/** Called by the global search: make sure the row is visible. */
export function focusHolding() { tab = "holdings"; query = ""; kindFilter = "all"; facet = null; }

const qtyDisplay = (h) => (h.input_mode === "weight" ? toPctInput(h.quantity, 3) : h.quantity);
const unit = (m) => ({ shares: "sh", value: "$", weight: "%" }[m]);

export function render(main) {
  ensureDraft();
  advanced = localStorage.getItem("mcrisk.advEdit") === "1";
  const v = state.valuation;
  const rows = v ? v.rows : [];
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  const valued = rows.filter((r) => r.value > 0);
  const largest = [...valued].sort((a, b) => b.value - a.value)[0];
  const cash = valued.filter((r) => r.kind === "cash").reduce((s, r) => s + r.weight, 0);
  const effN = valued.length ? 1 / valued.reduce((s, r) => s + r.weight ** 2, 0) : null;

  main.innerHTML = `
  <div class="view-head"><div class="titles"><span class="eyebrow">Portfolio</span><h1>Holdings &amp; allocation</h1><span class="sub">${esc(state.pf.name)}</span></div><span class="spacer"></span>
    <div class="actions"><label class="switch-row" title="Show input mode, target weights and rebalancing tools"><input type="checkbox" id="adv" ${advanced ? "checked" : ""}> Advanced editing</label>
    <button class="btn primary" data-a="toggle-add">${addOpen ? ICONS.x + " Close" : ICONS.plus + " Add holding"}</button></div></div>
  ${(v?.warnings || []).length ? alertBox("warn", `<b>Data warnings</b><ul>${v.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>`) : ""}
  <div class="kpis">
    <div class="kpi hero"><div class="k">Market value</div><div class="v">${money(v?.total)}</div><div class="s">prices as of ${esc(v?.as_of || "–")}</div></div>
    <div class="kpi"><div class="k">Holdings</div><div class="v">${valued.length}</div><div class="s">${rows.length - valued.length ? (rows.length - valued.length) + " not valued" : "all valued"}</div><div class="ico">${ICONS.layers}</div></div>
    <div class="kpi"><div class="k">Largest position</div><div class="v">${largest ? pct(largest.weight, 1) : "–"}</div><div class="s">${esc(largest?.label || "")}${largest?.name ? " · " + esc(largest.name) : ""}</div><div class="ico">${ICONS.target}</div></div>
    <div class="kpi"><div class="k">Cash</div><div class="v">${pct(cash, 1)}</div><div class="s">${money(cash * (v?.total || 0))}</div><div class="ico">${ICONS.cash}</div></div>
    <div class="kpi" title="1 / Σw² — the number of equally weighted holdings with the same concentration"><div class="k">Effective holdings</div><div class="v">${effN ? num(effN, 1) : "–"}</div><div class="s">by weight · 1 / Σw²</div><div class="ico">${ICONS.compare}</div></div>
  </div>

  ${addOpen ? `<div class="panel mb"><div class="ph"><h2>Add holding</h2><span class="spacer"></span>
      <div class="tabs">${["market", "manual", "cash"].map((t) => `<button data-a="addtab" data-t="${t}" class="${addTab === t ? "on" : ""}">${{ market: "Stock / ETF", manual: "Manual asset", cash: "Cash" }[t]}</button>`).join("")}</div></div>
    <div class="pb">${addForm()}</div></div>` : ""}

  <div class="panel mb">
    <div class="ph"><div class="tabs" id="pf-tabs">${[["holdings", "Holdings"], ["sector", "Sectors"], ["asset_class", "Asset classes"], ["concentration", "Concentration"]]
      .map(([k, l]) => `<button data-a="tab" data-t="${k}" class="${tab === k ? "on" : ""}">${l}</button>`).join("")}</div></div>
    ${tab === "holdings" ? holdingsTab(byId) : tab === "concentration" ? concentrationTab(valued) : groupTab(tab === "sector" ? groupBy : "asset_class")}
  </div>

  ${trades ? tradesPanel() : ""}

  <details class="x panel"><summary><span class="chev">${ICONS.chevRight}</span><b>Data provenance</b><span class="hint">every price used, with source and date</span></summary>
    <div class="xb tbl-wrap" style="max-height:380px">${provenanceTable(v)}</div></details>

  ${dirty() ? `<div class="unsaved"><span class="dot"></span><span class="grow">Unsaved changes to holdings</span>
    <button class="btn sm ghost" data-a="discard">Discard</button><button class="btn sm primary" data-a="save">Save changes</button></div>` : ""}`;

  if (tab === "concentration") drawConcentration(valued);
  else if (tab !== "holdings") drawGroup(tab === "sector" ? groupBy : "asset_class");
  wire(main, byId);
}

// ------------------------------------------------------------- add form
function addForm() {
  if (addTab === "market") {
    return `<div class="form-row">
      <label class="f">Ticker<input type="text" id="add-ticker" placeholder="e.g. AAPL, VOO, ASML.AS" style="width:180px;text-transform:uppercase" value="${esc(lookup?.ticker || "")}"></label>
      <button class="btn" data-a="lookup">${ICONS.search} Look up</button>
      ${qtyInputs()}
      <button class="btn primary" data-a="add-market" ${lookup && !lookup.error && !lookup.loading ? "" : "disabled"}>Add to portfolio</button></div>
      <div class="lookup-card" id="lookup-card" data-handoff="lookup" style="margin-top:14px">${lookupCard()}</div>`;
  }
  if (addTab === "manual") {
    return `<p class="note" style="margin:0 0 12px">For assets the provider cannot price (private funds, unlisted equity, structured products). Every assumption here is <span class="badge user">user</span>-defined; correlation with other holdings is implied through the asset's correlation with the S&amp;P 500 (single-index model).</p>
    <div class="form-grid">
      <label class="f">Name<input type="text" id="m-name" placeholder="Private credit fund"></label>
      <label class="f">Identifier (optional)<input type="text" id="m-ticker" placeholder="e.g. PCF-A"></label>
      <label class="f">Sector / class<select id="m-sector">${SECTORS.map((s) => `<option>${s}</option>`).join("")}</select></label>
      <label class="f">Input<select id="m-mode"><option value="value">Value ($)</option><option value="shares">Units × price</option><option value="weight">Weight (%)</option></select></label>
      <label class="f">Quantity<input type="text" id="m-qty" placeholder="value, units or %"></label>
      <label class="f">Unit price ($)<input type="text" id="m-price" placeholder="units mode only"></label>
      <label class="f">Expected return (% p.a.)<input type="text" id="m-er" placeholder="required"></label>
      <label class="f">Volatility (% p.a.)<input type="text" id="m-vol" placeholder="required"></label>
      <label class="f">Correlation with S&amp;P 500<input type="text" id="m-corr" placeholder="−1 to 1, required"></label>
    </div><div style="margin-top:14px"><button class="btn primary" data-a="add-manual">Add manual asset</button></div>`;
  }
  return `<div class="form-row">
    <label class="f">Label<input type="text" id="c-name" value="USD Cash" style="width:180px"></label>
    <label class="f">Input<select id="c-mode"><option value="value">Amount ($)</option><option value="weight">Weight (%)</option></select></label>
    <label class="f">Amount<input type="text" id="c-qty" placeholder="e.g. 50000" style="width:140px"></label>
    <button class="btn primary" data-a="add-cash">Add cash</button></div>
    <p class="note">Cash earns the cash rate set under Assumptions (default: risk-free rate) with zero volatility.</p>`;
}

const qtyInputs = () => `<label class="f">Input<select id="add-mode"><option value="shares">Shares</option><option value="value">Value ($)</option><option value="weight">Weight (%)</option></select></label>
  <label class="f">Quantity<input type="text" id="add-qty" placeholder="shares / $ / %" style="width:130px"></label>`;

function lookupCard() {
  if (!lookup) return `<span class="muted">Look up a ticker to retrieve the company name, sector and latest close from Yahoo Finance.</span>`;
  if (lookup.loading) return skeleton("lookup", "", "Querying Yahoo Finance…");
  if (lookup.error) return `<span class="neg">${esc(lookup.error)}</span> <button class="btn sm" data-a="to-manual">Add as manual asset</button>`;
  const lt = lookup.look_through && Object.keys(lookup.look_through).length;
  return `<div class="who">${logo({ kind: "market", ticker: lookup.ticker, label: lookup.ticker })}<div><div class="t1">${esc(lookup.ticker)} <span class="muted" style="font-weight:500">${esc(lookup.name)}</span></div>
    <div class="t2" style="max-width:none">${esc(lookup.sector || lookup.asset_class || "")}${lookup.industry ? " · " + esc(lookup.industry) : ""}</div></div>
    <span class="spacer" style="flex:1"></span><div style="text-align:right"><div class="t1 tnum">${money(lookup.price_usd, 2)}</div>
    <div class="t2">close ${esc(lookup.price_date || "–")}${lookup.currency !== "USD" ? ` · ${esc(lookup.currency)}→USD` : ""} · history from ${esc(lookup.history_start || "–")}${lt ? " · sector look-through" : ""}</div></div></div>
    ${lookup.warning ? `<div class="neg" style="margin-top:6px">${esc(lookup.warning)}</div>` : ""}`;
}

// ------------------------------------------------------------- holdings
function matches(h, r) {
  if (kindFilter !== "all" && h.kind !== kindFilter) return false;
  if (facet) {
    if (facet.kind === "asset_class" && (r.asset_class || "Other") !== facet.name) return false;
    if (facet.kind === "industry" && (r.industry || "Other") !== facet.name) return false;
    if (facet.kind === "sector" && r.sector !== facet.name && !(r.look_through && r.look_through[facet.name] > 0)) return false;
  }
  if (query) {
    const q = query.toLowerCase();
    if (![h.ticker, h.name, r.name, r.sector, r.industry, r.asset_class].some((x) => x && String(x).toLowerCase().includes(q))) return false;
  }
  return true;
}

function holdingsTab(byId) {
  const counts = { all: draft.length, market: 0, manual: 0, cash: 0 };
  draft.forEach((h) => counts[h.kind]++);
  return `<div class="toolbar">
      <label class="searchbox">${ICONS.search}<input type="search" id="h-q" placeholder="Search ticker, name, sector…" value="${esc(query)}"></label>
      <div class="filter-chips">${[["all", "All"], ["market", "Stocks & ETFs"], ["manual", "Manual"], ["cash", "Cash"]].filter(([k]) => k === "all" || counts[k])
        .map(([k, l]) => `<button data-a="kind" data-k="${k}" class="${kindFilter === k ? "on" : ""}">${l} <span class="muted">${counts[k]}</span></button>`).join("")}
        ${facet ? `<button class="on" data-a="clear-facet" title="Clear filter">${esc({ sector: "Sector", asset_class: "Asset class", industry: "Industry" }[facet.kind])}: ${esc(facet.name)} ${ICONS.x}</button>` : ""}</div>
      <span class="grow"></span>
      ${advanced ? `<button class="btn sm" data-a="targets-current" title="Set every target weight to the current weight">Targets = current</button>
        <button class="btn sm" data-a="targets-equal">Equal-weight targets</button>
        <button class="btn sm primary" data-a="preview-trades">${ICONS.sliders} Preview rebalance</button>` : ""}
    </div>
    <div class="tbl-wrap">${holdingsTable(byId)}</div>
    ${facet?.kind === "sector" ? `<p class="note" style="padding:0 20px 16px;margin:0">Funds are included when their look-through exposure contains ${esc(facet.name)}.</p>` : ""}`;
}

function holdingsTable(byId) {
  if (!draft.length) return `<div class="empty"><div class="ill">${ICONS.portfolio}</div><h3>No holdings yet</h3><p>Add stocks or ETFs by ticker, manual assets or cash.</p>
    <button class="btn primary" data-a="toggle-add">${ICONS.plus} Add holding</button></div>`;
  const tot = state.valuation?.total || 0;
  const maxW = Math.max(...Object.values(byId).map((x) => x.weight || 0), 0.0001);
  const shown = draft.map((h, i) => [h, i]).filter(([h]) => matches(h, byId[h.id] || {}));
  const rows = shown.map(([h, i]) => {
    const r = byId[h.id] || {};
    const label = h.kind === "market" ? h.ticker : (h.ticker || h.name);
    const status = (r.status || []).filter((s) => s !== "manual");
    const kindBadge = h.kind === "manual" ? ' <span class="badge user">manual</span>' : "";
    const modes = h.kind === "cash" ? ["value", "weight"] : ["shares", "value", "weight"];
    const sector = r.sector || (r.look_through && Object.keys(r.look_through).length ? "Diversified fund" : r.asset_class) || "–";
    return `<tr data-i="${i}" data-label="${esc(r.label || label)}">
      <td class="l"><div class="who">${logo({ ...r, kind: h.kind, ticker: h.ticker, label })}<div><div class="t1">${esc(label)}${kindBadge} ${status.map((s) => `<span class="badge err">${esc(s.replace("_", " "))}</span>`).join(" ")}</div>
        <div class="t2" title="${esc(r.name || h.name || "")}">${esc(r.name || h.name || "")}</div></div></div></td>
      <td class="l"><div class="t1" style="font-weight:500">${esc(sector)}</div><div class="t2" style="max-width:180px">${esc(r.industry || r.asset_class || "")}</div></td>
      <td class="n">${r.price && h.kind !== "cash" ? money(r.price, 2) : "–"}<div class="t2">${esc(r.price_date || (h.kind === "manual" ? "manual" : ""))}</div></td>
      ${advanced ? `<td><select class="cell" data-f="input_mode">${modes.map((m) => `<option value="${m}" ${h.input_mode === m ? "selected" : ""}>${{ shares: "Shares", value: "Value $", weight: "Weight %" }[m]}</option>`).join("")}</select></td>` : ""}
      <td class="n" style="white-space:nowrap"><input class="cell ghost" data-f="quantity" value="${esc(qtyDisplay(h))}" title="${{ shares: "Number of shares", value: "Position value in USD", weight: "Target share of the portfolio — weight-mode holdings fill the remainder" }[h.input_mode]}"> <span class="muted" style="font-size:12px">${unit(h.input_mode)}</span></td>
      <td class="n">${money(r.value)}${r.shares != null && h.kind !== "cash" && h.input_mode !== "shares" ? `<div class="t2">${num(r.shares, r.shares < 10 ? 3 : 1)} sh</div>` : ""}</td>
      <td class="n" style="min-width:130px">${pct(r.weight, 2)}<div class="wbar"><i style="width:${Math.min((r.weight || 0) * 100 / maxW, 100)}%"></i>${h.target_weight != null ? `<b style="left:${Math.min(h.target_weight * 100 / maxW, 100)}%" title="target ${pct(h.target_weight, 2)}"></b>` : ""}</div></td>
      ${advanced ? `<td><input class="cell sm" data-f="target_weight" placeholder="–" value="${esc(toPctInput(h.target_weight, 2))}"></td>` : ""}
      <td style="white-space:nowrap;text-align:right"><button class="icon-btn" data-a="edit" title="Edit details">${ICONS.edit}</button><button class="icon-btn" data-a="remove" data-hold="Hold to remove" title="Hold to remove">${ICONS.x}</button></td>
    </tr>`;
  }).join("");
  const tsum = draft.reduce((s, h) => s + (h.target_weight || 0), 0);
  const filtered = shown.length !== draft.length;
  const shownW = shown.reduce((s, [h]) => s + (byId[h.id]?.weight || 0), 0);
  return `<table class="t"><thead><tr><th>Holding</th><th>Sector</th><th class="n">Price (USD)</th>${advanced ? "<th>Input</th>" : ""}<th class="n">Quantity</th><th class="n">Value</th><th class="n">Weight</th>${advanced ? "<th>Target %</th>" : ""}<th></th></tr></thead>
    <tbody>${rows || `<tr><td colspan="9"><div class="empty" style="padding:28px"><h3>No holdings match</h3><p>Change the search or filters.</p></div></td></tr>`}
    <tr class="total"><td class="l">${filtered ? `${shown.length} of ${draft.length} shown` : "Total"}</td><td></td><td></td>${advanced ? "<td></td>" : ""}<td></td>
      <td class="n">${money(filtered ? shownW * tot : tot)}</td><td class="n">${pct(filtered ? shownW : 1, 2)}</td>
      ${advanced ? `<td class="n ${tsum && Math.abs(tsum - 1) > 1e-4 ? "neg" : "muted"}">${tsum ? pct(tsum, 2) : ""}</td>` : ""}<td></td></tr></tbody></table>`;
}

function tradesPanel() {
  const t = trades;
  return `<div class="panel mb"><div class="ph"><h2>Rebalance preview</h2><span class="hint">trades at latest close to reach target weights${t.normalised ? " (targets normalised to 100%)" : ""} · one-way turnover ${pct(t.turnover)}</span><span class="spacer"></span>
    <label class="switch-row"><input type="checkbox" id="round-shares" checked> Round to whole shares</label>
    <button class="btn sm ghost" data-a="close-trades">Close</button><button class="btn primary sm" data-a="apply-trades">Apply to holdings</button></div>
    <div class="tbl-wrap"><table class="t"><thead><tr><th>Holding</th><th class="n">Current</th><th class="n">Target</th><th class="n">Current value</th><th class="n">Target value</th><th class="n">Trade</th><th class="n">Shares to trade</th></tr></thead><tbody>
    ${t.trades.map((x) => `<tr><td class="l tk">${esc(x.label)}</td><td class="n">${pct(x.current_weight, 2)}</td><td class="n">${pct(x.target_weight, 2)}</td><td class="n">${money(x.current_value)}</td><td class="n">${money(x.target_value)}</td>
      <td class="n"><span class="chip ${x.trade_value > 0 ? "pos" : x.trade_value < 0 ? "neg" : ""}">${x.trade_value > 0 ? "Buy" : x.trade_value < 0 ? "Sell" : "Hold"}</span> ${money(Math.abs(x.trade_value))}</td>
      <td class="n">${x.trade_shares !== null ? num(x.trade_shares, 2) : "–"}</td></tr>`).join("")}
    </tbody></table></div></div>`;
}

function provenanceTable(v) {
  if (!v || !v.provenance.length) return `<div class="empty">No market data used yet.</div>`;
  return `<table class="t compact"><thead><tr><th>Ticker</th><th>Source</th><th>Ccy</th><th class="n">History from</th><th class="n">Last close</th><th class="n">Retrieved (UTC)</th></tr></thead><tbody>
    ${v.provenance.map((p) => `<tr><td class="l tk">${esc(p.ticker)}${p.ticker === "SPY" ? ' <span class="muted">(benchmark)</span>' : ""}</td><td class="l muted" style="white-space:nowrap">${esc(p.source.replace(" (via yfinance)", ""))}</td><td class="l">${esc(p.currency)}</td>
      <td class="n">${esc(p.history_start || "–")}</td><td class="n">${esc(p.last_close_date || "–")}</td><td class="n muted">${esc((p.retrieved_at || "–").replace("T", " ").slice(0, 16))}</td></tr>`).join("")}
    </tbody></table>`;
}

// --------------------------------------------------- allocation tabs
function groupItems(kind) {
  const v = state.valuation;
  const raw = (v.allocations[kind] || []).filter((d) => d.weight > 0.00005);
  let k = 0;
  return raw.map((d) => ({ name: d.name, value: d.weight, color: d.name !== "Other" && k < 8 ? catColor(k++) : C.other, extra: money(d.weight * v.total, 0, true) }));
}
function groupTab(kind) {
  const v = state.valuation;
  const items = groupItems(kind);
  const max = items[0]?.value || 1;
  return `<div class="pb">
    ${tab === "sector" ? `<div class="seg" data-seg="pf-group" style="margin-bottom:14px"><button data-k="sector" class="${groupBy === "sector" ? "on" : ""}">Sector</button><button data-k="industry" class="${groupBy === "industry" ? "on" : ""}">Industry</button></div>` : ""}
    <div class="grid g-main-side" style="align-items:center">
      <div class="sector-list">${items.map((d) => `<div class="sector-row" data-a="facet" data-k="${kind}" data-n="${esc(d.name)}" title="Show holdings in ${esc(d.name)}">
        <i class="sw" style="background:${d.color}"></i><span>${esc(d.name)}</span><div class="bar"><i style="width:${(d.value / max) * 100}%;background:${d.color}"></i></div>
        <b class="tnum" style="text-align:right">${pct(d.value, 1)}</b><span class="muted tnum" style="text-align:right">${d.extra}</span></div>`).join("") || `<p class="note">No data.</p>`}</div>
      <div><div id="grp-donut" class="chart" style="height:280px"></div></div>
    </div>
    <p class="note">${kind === "sector" ? esc(v.allocations.sector_note || "") : kind === "industry" ? "Funds are grouped by their category as reported by the provider." : "Asset class as reported by the provider; manual assets use the class you chose."} Click a row or segment to list its holdings.${items.length > 8 ? " Categories beyond the eighth share a neutral colour." : ""}</p></div>`;
}
function drawGroup(kind) {
  const items = groupItems(kind);
  const el = document.getElementById("grp-donut");
  if (!el) return;
  const named = items.filter((d) => d.name !== "Other");
  const top = named.slice(0, 8);
  const rest = [...named.slice(8), ...items.filter((d) => d.name === "Other")];
  if (rest.length) top.push({ name: "Other", value: rest.reduce((s, d) => s + d.value, 0), color: C.other });
  donut(el, top, { center: String(items.length), sub: { sector: "sectors", industry: "industries", asset_class: "classes" }[kind],
    onClick: (n) => { if (n !== "Other") { setFilter(kind, n); render(document.getElementById("main")); } } });
}

function concentrationTab(valued) {
  const w = valued.map((r) => r.weight).sort((a, b) => b - a);
  const sum = (k) => w.slice(0, k).reduce((s, x) => s + x, 0);
  const hhi = w.reduce((s, x) => s + x * x, 0);
  return `<div class="pb"><div class="grid g-main-side">
    <div><div id="conc-curve" class="chart" style="height:300px"></div>
      <p class="note">Cumulative weight as holdings are added largest-first. The further the curve sits above the dashed equal-weight line, the more concentrated the portfolio.</p></div>
    <div><dl class="kv">
      <dt>Largest position</dt><dd>${pct(w[0], 1)}</dd>
      <dt>Top 3</dt><dd>${pct(sum(3), 1)}</dd>
      <dt>Top 5</dt><dd>${pct(sum(5), 1)}</dd>
      <dt>Top 10</dt><dd>${pct(sum(10), 1)}</dd>
      <dt>Herfindahl index (Σw²)</dt><dd>${num(hhi, 3)}</dd>
      <dt>Effective holdings (1/Σw²)</dt><dd>${num(1 / hhi, 1)} of ${w.length}</dd>
      <dt>Positions above 10%</dt><dd>${w.filter((x) => x > 0.1).length}</dd>
    </dl><p class="note" style="margin-top:14px">Risk concentration (which holdings drive volatility) is on the Risk Analytics page.</p>
    <button class="btn sm" data-global="go" data-view="risk">Risk contributions ${ICONS.arrowRight}</button></div>
  </div>
  <div class="section-title" style="margin-top:24px"><h2>Weight by holding</h2></div><div id="conc-bars" class="chart"></div></div>`;
}
function drawConcentration(valued) {
  const s = [...valued].sort((a, b) => b.weight - a.weight);
  concentrationCurve(document.getElementById("conc-curve"), s.map((r) => r.label), s.map((r) => r.weight));
  hbars(document.getElementById("conc-bars"), s.map((r) => ({ name: r.label, value: r.weight })),
    { rowH: 26, tooltip: (p) => `<b>${esc(p.name)}</b><br>${pct(p.value, 2)} · ${money(p.value * state.valuation.total)}` });
}

// ---------------------------------------------------------------- actions
function readQty(mode, raw) {
  if (mode === "weight") return fromPctInput(raw);
  return parseNum(raw);
}

async function persist(message) {
  await savePortfolio({ holdings: draft }, { message });
  draft = clone(state.pf.holdings);
  draftFor = state.pf.updated_at + state.pid;
  render(document.getElementById("main"));
}

function wire(main, byId) {
  main.querySelectorAll("tbody tr[data-i] [data-f]").forEach((inp) => {
    inp.addEventListener("change", () => {
      const i = +inp.closest("tr").dataset.i;
      const f = inp.dataset.f;
      const h = draft[i];
      if (f === "input_mode") {
        const r = byId[h.id];
        const old = h.input_mode;
        h.input_mode = inp.value;
        // convert the quantity so the position value is preserved
        if (r && r.value) {
          if (inp.value === "shares" && r.price) h.quantity = +(r.value / r.price).toFixed(4);
          else if (inp.value === "value") h.quantity = +r.value.toFixed(2);
          else if (inp.value === "weight") h.quantity = +r.weight.toFixed(6);
        } else if (old !== inp.value) h.quantity = 0;
      } else if (f === "quantity") {
        const q = readQty(h.input_mode, inp.value);
        if (q === null || q < 0) { toast("Enter a non-negative number", true); inp.value = qtyDisplay(h); return; }
        h.quantity = q;
      } else if (f === "target_weight") {
        h.target_weight = fromPctInput(inp.value);
      }
      render(main);
    });
  });

  main.querySelector("#adv")?.addEventListener("change", (e) => {
    advanced = e.target.checked;
    localStorage.setItem("mcrisk.advEdit", advanced ? "1" : "0");
    render(main);
  });
  const hq = main.querySelector("#h-q");
  if (hq) hq.addEventListener("input", () => {
    query = hq.value;
    const pos = hq.selectionStart;
    render(main);
    const n = main.querySelector("#h-q");
    n.focus(); n.setSelectionRange(pos, pos);
  });
  main.querySelectorAll('[data-seg="pf-group"] button').forEach((b) => b.addEventListener("click", () => { groupBy = b.dataset.k; render(main); }));

  main.querySelectorAll("[data-a]").forEach((b) => b.addEventListener("click", async (e) => {
    const a = b.dataset.a;
    const tr = b.closest("tr[data-i]");
    try {
      if (a === "toggle-add") { addOpen = !addOpen; render(main); if (addOpen) main.querySelector("#add-ticker, #m-name, #c-qty")?.focus(); }
      else if (a === "addtab") { addTab = b.dataset.t; render(main); }
      else if (a === "tab") { tab = b.dataset.t; render(main); }
      else if (a === "kind") { kindFilter = b.dataset.k; render(main); }
      else if (a === "clear-facet") { facet = null; render(main); }
      else if (a === "facet") { setFilter(b.dataset.k, b.dataset.n); render(main); }
      else if (a === "lookup") await doLookup(main);
      else if (a === "to-manual") { addTab = "manual"; render(main); }
      else if (a === "add-market") {
        const mode = main.querySelector("#add-mode").value;
        const q = readQty(mode, main.querySelector("#add-qty").value);
        if (q === null || q <= 0) throw new Error("Enter a positive quantity");
        if (draft.some((h) => h.kind === "market" && h.ticker === lookup.ticker)) throw new Error(`${lookup.ticker} is already in the portfolio`);
        draft.push({ kind: "market", ticker: lookup.ticker, name: lookup.name, input_mode: mode, quantity: q });
        lookup = null;
        await persist("Holding added");
      } else if (a === "add-manual") {
        const g = (id) => main.querySelector(id).value;
        const mode = g("#m-mode");
        const h = { kind: "manual", name: g("#m-name").trim(), ticker: g("#m-ticker").trim() || null, sector: g("#m-sector"),
          sector_override: g("#m-sector"), input_mode: mode, quantity: readQty(mode, g("#m-qty")), manual_price: parseNum(g("#m-price")),
          manual_er: fromPctInput(g("#m-er")), manual_vol: fromPctInput(g("#m-vol")), manual_corr: parseNum(g("#m-corr")),
          asset_class: ["Fixed Income", "Commodities"].includes(g("#m-sector")) ? g("#m-sector") : "Other" };
        if (!h.name) throw new Error("Name is required");
        if (h.quantity === null || h.quantity <= 0) throw new Error("Enter a positive quantity");
        if (h.manual_er === null || h.manual_vol === null || h.manual_corr === null)
          throw new Error("Expected return, volatility and correlation are required for manual assets – no defaults are assumed");
        draft.push(h);
        await persist("Manual asset added");
      } else if (a === "add-cash") {
        const mode = main.querySelector("#c-mode").value;
        const q = readQty(mode, main.querySelector("#c-qty").value);
        if (q === null || q <= 0) throw new Error("Enter a positive amount");
        draft.push({ kind: "cash", name: main.querySelector("#c-name").value.trim() || "Cash", input_mode: mode, quantity: q });
        await persist("Cash position added");
      } else if (a === "remove") {
        const h = draft[+tr.dataset.i];
        draft.splice(+tr.dataset.i, 1);
        await persist(`Removed ${h.ticker || h.name}`);
      } else if (a === "edit") editHolding(+tr.dataset.i, main);
      else if (a === "save") await persist("Portfolio saved");
      else if (a === "discard") { draft = clone(state.pf.holdings); render(main); }
      else if (a === "targets-current") {
        draft.forEach((h) => (h.target_weight = +(byId[h.id]?.weight || 0).toFixed(6)));
        render(main);
      } else if (a === "targets-equal") {
        const n = draft.filter((h) => h.kind !== "cash").length;
        draft.forEach((h) => (h.target_weight = h.kind === "cash" ? (byId[h.id]?.weight || 0) : null));
        const cashW = draft.reduce((s, h) => s + (h.kind === "cash" ? h.target_weight : 0), 0);
        draft.forEach((h) => { if (h.kind !== "cash") h.target_weight = +((1 - cashW) / n).toFixed(6); });
        render(main);
      } else if (a === "preview-trades") {
        if (dirty()) await persist(null);
        const targets = Object.fromEntries(draft.map((h) => [h.id, h.target_weight || 0]));
        if (!Object.values(targets).some((x) => x > 0)) throw new Error("Set target weights first");
        trades = await api(`/api/portfolios/${state.pid}/rebalance`, { body: { targets } });
        render(main);
        main.querySelector("#round-shares")?.closest(".panel")?.scrollIntoView({ block: "start", behavior: "smooth" });
      } else if (a === "close-trades") { trades = null; render(main); }
      else if (a === "apply-trades") {
        const round = main.querySelector("#round-shares").checked;
        const tmap = Object.fromEntries(trades.trades.map((t) => [t.key, t]));
        draft.forEach((h) => {
          const t = tmap[h.id];
          if (!t) return;
          if (h.input_mode === "shares" && t.target_shares !== null) h.quantity = round ? Math.round(t.target_shares) : +t.target_shares.toFixed(4);
          else if (h.input_mode === "value") h.quantity = +t.target_value.toFixed(2);
          else if (h.input_mode === "weight") h.quantity = +t.target_weight.toFixed(6);
        });
        trades = null;
        await persist("Rebalance applied to holdings");
      }
    } catch (err) { toast(err.message, true); }
  }));

  // right-click a holding: menu opens out of the cursor position
  main.querySelectorAll("tr[data-i]").forEach((tr) => tr.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const h = draft[+tr.dataset.i];
    const r = byId[h.id] || {};
    openMenu({ x: e.clientX, y: e.clientY }, [
      { header: esc(h.ticker || h.name) + (r.name && r.name !== h.name ? ` · ${esc(r.name)}` : "") },
      { label: "Edit details…", onSelect: () => editHolding(+tr.dataset.i, main) },
      { label: "Set target = current weight", sub: r.weight !== undefined ? pct(r.weight, 2) : "", onSelect: () => { h.target_weight = +(r.weight || 0).toFixed(6); render(main); } },
      ...(h.target_weight != null ? [{ label: "Clear target weight", onSelect: () => { h.target_weight = null; render(main); } }] : []),
      { sep: true },
      { label: "Remove holding", sub: "hold to confirm", hold: "Hold to remove", danger: true, onSelect: () => confirmedClick(tr.querySelector('[data-a="remove"]')) },
    ], { minWidth: 230 });
  }));

  const tk = main.querySelector("#add-ticker");
  if (tk) tk.addEventListener("keydown", (e) => { if (e.key === "Enter") doLookup(main); });
}

export function startLookup(main, ticker) {
  addOpen = true;
  addTab = "market";
  lookup = null;
  render(main);
  main.querySelector("#add-ticker").value = ticker;
  main.querySelector("#add-ticker").scrollIntoView({ block: "center" });
  doLookup(main);
}

async function doLookup(main) {
  const t = main.querySelector("#add-ticker").value.trim().toUpperCase();
  if (!t) return;
  lookup = { ticker: t, loading: true };
  main.querySelector("#lookup-card").innerHTML = lookupCard();
  try {
    lookup = await api(`/api/lookup/${encodeURIComponent(t)}`);
  } catch (e) {
    lookup = { ticker: t, error: e.message };
  }
  const mode = main.querySelector("#add-mode")?.value;
  const qty = main.querySelector("#add-qty")?.value;
  render(main);
  if (mode) { main.querySelector("#add-mode").value = mode; main.querySelector("#add-qty").value = qty || ""; }
  main.querySelector("#add-qty")?.focus();
}

function editHolding(i, main) {
  const h = draft[i];
  const manual = h.kind === "manual";
  const cash = h.kind === "cash";
  modal(`<h3>Edit ${esc(h.ticker || h.name)}</h3>
    <div class="form-grid" style="grid-template-columns:1fr 1fr">
      ${!cash ? `<label class="f">Sector override<select id="e-sector"><option value="">${manual ? "–" : "Provider classification"}</option>${SECTORS.map((s) => `<option ${h.sector_override === s ? "selected" : ""}>${s}</option>`).join("")}</select>
        <span class="h">Used for allocation and sector stress shocks</span></label>
      <label class="f">Industry override<input type="text" id="e-ind" value="${esc(h.industry_override || "")}" placeholder="${manual ? "" : "Provider classification"}"></label>` : ""}
      ${manual || cash ? `<label class="f">Name<input type="text" id="e-name" value="${esc(h.name || "")}"></label>` : ""}
      ${manual ? `<label class="f">Unit price ($)<input type="text" id="e-price" value="${esc(h.manual_price ?? "")}"></label>
        <label class="f">Expected return (%)<input type="text" id="e-er" value="${esc(toPctInput(h.manual_er))}"></label>
        <label class="f">Volatility (%)<input type="text" id="e-vol" value="${esc(toPctInput(h.manual_vol))}"></label>
        <label class="f">Correlation with S&amp;P 500<input type="text" id="e-corr" value="${esc(h.manual_corr ?? "")}"></label>` : ""}
      ${h.kind === "market" ? `<label class="f">Correlation with S&amp;P 500 (fallback)<input type="text" id="e-corr" value="${esc(h.manual_corr ?? "")}" placeholder="only if no history"><span class="h">Used only when the provider has insufficient history</span></label>` : ""}
    </div>
    <p class="note">Return and volatility overrides for listed holdings are set on the Assumptions page.</p>
    <div class="actions"><button class="btn" data-close>Cancel</button><button class="btn primary" id="e-ok">Save</button></div>`,
  (card, close) => {
    card.querySelector("#e-ok").onclick = async () => {
      const g = (id) => card.querySelector(id);
      try {
        if (g("#e-sector")) h.sector_override = g("#e-sector").value || null;
        if (g("#e-ind")) h.industry_override = g("#e-ind").value.trim() || null;
        if (g("#e-name")) h.name = g("#e-name").value.trim() || h.name;
        if (manual) {
          h.manual_price = parseNum(g("#e-price").value);
          h.manual_er = fromPctInput(g("#e-er").value);
          h.manual_vol = fromPctInput(g("#e-vol").value);
          h.sector = h.sector_override || h.sector;
        }
        if (g("#e-corr")) h.manual_corr = parseNum(g("#e-corr").value);
        close();
        await persist("Holding updated");
      } catch (e) { toast(e.message, true); }
    };
  });
}
