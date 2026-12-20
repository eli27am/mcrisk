// Overview: landing dashboard. Every figure here comes from the valuation, the ex-ante covariance analysis,
// the latest saved simulation or the historical back-test endpoint — nothing is estimated in the browser.
import { state, ensureSens, ensureHistory, simIsStale, staleBar, jumpToHolding, go } from "../app.js";
import { esc, money, pct, num, ICONS, logo, alertBox } from "../util.js";
import { perfChart, donut, sparkline, catColor, C } from "../charts.js";
import * as portfolioView from "./portfolio.js";

let range = 3;            // back-test window in years (null = max)
let showDD = true;
let allocBy = "sector";

const methodName = (m, w) => ({ historical: "historical", forward: "forward-looking", blend: `${pct(w, 0)} hist. / ${pct(1 - w, 0)} fwd blend`, reliability: "reliability-weighted" }[m] || m);

export async function render(main) {
  const v = state.valuation;
  const rows = v?.rows || [];
  const valued = rows.filter((r) => r.value > 0).sort((a, b) => b.value - a.value);
  if (!valued.length) {
    main.innerHTML = `${head()}<div class="panel"><div class="empty"><div class="ill">${ICONS.portfolio}</div><h3>This portfolio has no holdings yet</h3>
      <p>Add stocks, ETFs, manual assets or cash to see value, risk and projected outcomes.</p>
      <p><button class="btn primary" data-global="go" data-view="portfolio">${ICONS.plus} Add holdings</button></p></div></div>`;
    return;
  }
  const sim = state.sim, stale = simIsStale();
  const a = state.pf.settings.assumptions;
  const sens = state.sens && state.sens._pid === state.pid ? state.sens : null;
  const st = sens?.analysis.stats;
  const o = sim?.outcome;
  const T = sim?.config.horizon_years;

  main.innerHTML = `${head(valued.length, v)}
  ${staleBar()}
  ${state.estError ? alertBox("warn", `Assumptions could not be estimated: ${esc(state.estError)}. Risk figures need valid assumptions — see the Assumptions page.`) : ""}
  <div class="kpis">
    <div class="kpi hero"><div class="k">Portfolio value</div><div class="v">${money(v.total, 0)}</div>
      <div class="s" id="ov-ret-chip">${rows.length - valued.length ? `${rows.length - valued.length} holding(s) not valued` : `${valued.length} holdings · USD`}</div><div class="spark" id="ov-spark"></div></div>
    <div class="kpi" title="Ex-ante arithmetic expected return from the current assumptions — an assumption, not a forecast">
      <div class="k">Expected return <span class="chip">p.a.</span></div><div class="v ${st ? (st.expected_return >= 0 ? "" : "neg") : ""}">${st ? pct(st.expected_return, 1) : "–"}</div>
      <div class="s">${esc(methodName(a.return_method, a.blend_weight))} assumption</div><div class="ico">${ICONS.trendUp}</div></div>
    <div class="kpi" title="Ex-ante annualised volatility, √(wᵀΣw), from the current covariance matrix">
      <div class="k">Volatility <span class="chip">p.a.</span></div><div class="v">${st ? pct(st.volatility, 1) : "–"}</div>
      <div class="s">${sens ? `diversification cuts it by ${pct(sens.analysis.diversification.benefit, 0)}` : "ex-ante, from covariance"}</div><div class="ico">${ICONS.activity}</div></div>
    <div class="kpi ${sim && stale ? "stale" : ""}" title="Share of simulated paths ending below capital invested">
      <div class="k">${sim && stale ? "Chance of loss" : "Probability of capital loss"}</div>
      ${o ? `<div class="v ${o.prob_loss.p > 0.2 ? "neg" : ""}">${pct(o.prob_loss.p, 1)}</div><div class="s">after ${T} year${T > 1 ? "s" : ""} · ${sim.config.n_sims.toLocaleString()} paths</div>
        <div class="meter"><i style="width:${Math.min(o.prob_loss.p * 100, 100)}%;background:${o.prob_loss.p > 0.2 ? "var(--neg)" : o.prob_loss.p > 0.1 ? "var(--warn)" : "var(--pos)"}"></i></div>`
        : `<div class="v muted">–</div><div class="s"><a href="#" data-global="run-sim">Run a simulation</a> to estimate</div>`}
      <div class="ico">${ICONS.target}</div></div>
    <div class="kpi" title="(Expected return − risk-free) ÷ volatility, ex-ante">
      <div class="k">Sharpe ratio</div><div class="v">${st ? num(st.sharpe, 2) : "–"}</div>
      <div class="s">${state.estimates?.risk_free ? `vs ${pct(state.estimates.risk_free.value, 2)} risk-free` : "ex-ante"}</div><div class="ico">${ICONS.percent}</div></div>
  </div>

  <div class="grid g-main-side mb">
    <div class="panel"><div class="ph"><h2>Historical performance</h2><span class="hint">current holdings vs S&amp;P 500</span><span class="spacer"></span>
      <label class="switch-row"><input type="checkbox" id="ov-dd" ${showDD ? "checked" : ""}> Drawdown</label>
      <div class="seg" data-seg="ov-range">${[[1, "1Y"], [3, "3Y"], [5, "5Y"], [10, "10Y"], [null, "Max"]].map(([y, l]) => `<button data-y="${y ?? ""}" class="${range === y ? "on" : ""}">${l}</button>`).join("")}</div></div>
      <div class="pb"><div id="ov-perf" class="chart tall">${'<div class="sk" style="height:100%"></div>'}</div></div>
      <div class="stat-pair" id="ov-perf-stats"></div>
      <div class="pb" style="padding-top:0"><p class="note" id="ov-perf-note" style="margin:0"></p></div></div>
    <div class="panel"><div class="ph"><h2>Allocation</h2><span class="spacer"></span>
      <div class="seg" data-seg="ov-alloc"><button data-k="sector" class="${allocBy === "sector" ? "on" : ""}">Sector</button><button data-k="asset_class" class="${allocBy === "asset_class" ? "on" : ""}">Asset class</button></div></div>
      <div class="pb"><div id="ov-donut" class="chart" style="height:220px"></div><div class="alloc-legend" id="ov-legend"></div>
      <p class="note" style="margin:10px 0 0">Click a segment to see those holdings.${allocBy === "sector" && v.allocations.sector_note ? " " + esc(v.allocations.sector_note) : ""}</p></div></div>
  </div>

  <div class="grid g-main-side mb">
    <div class="panel"><div class="ph"><h2>Largest positions</h2><span class="hint">${pct(valued.slice(0, 5).reduce((s, r) => s + r.weight, 0), 0)} in the top five</span><span class="spacer"></span>
      <button class="btn sm ghost" data-global="go" data-view="portfolio">All ${valued.length} holdings ${ICONS.arrowRight}</button></div>
      <div class="pb tight">${positions(valued.slice(0, 8), sens)}</div></div>
    <div class="panel"><div class="ph"><h2>Latest simulation</h2>${sim ? `<span class="chip ${stale ? "warn" : "pos"}">${stale ? "Outdated" : "Current"}</span>` : ""}<span class="spacer"></span>
      ${sim ? `<button class="btn sm ghost" data-global="go" data-view="simulation">Details ${ICONS.arrowRight}</button>` : ""}</div>
      <div class="pb">${simSummary(sim)}</div></div>
  </div>

  <div class="panel"><div class="ph"><h2>Key risk observations</h2><span class="hint">computed from current holdings, assumptions and the latest run</span></div>
    <div class="pb"><div class="obs" id="ov-obs">${observations(valued, sens, sim, stale)}</div></div></div>`;

  wire(main);
  drawAlloc();
  drawPerf();
  if (!sens && state.estimates?.ready) {
    try {
      await ensureSens();
      if (state.view === "overview" && document.getElementById("ov-obs")) render(main);
    } catch (e) { /* risk cards stay "–"; the Risk page shows the error */ }
  }
}

function head(n, v) {
  return `<div class="view-head"><div class="titles"><span class="eyebrow">Overview</span><h1>${esc(state.pf.name)}</h1>
    ${n ? `<span class="sub">${n} holdings · prices as of ${esc(v.as_of || "–")}</span>` : ""}</div><span class="spacer"></span>
    <div class="actions"><button class="btn" data-global="go" data-view="portfolio">${ICONS.edit} Edit holdings</button>
    <button class="btn" data-global="go" data-view="report">${ICONS.report} Report</button></div></div>`;
}

function positions(list, sens) {
  const max = list[0]?.weight || 1;
  const rc = sens ? Object.fromEntries(sens.keys.map((k, i) => [k, sens.analysis.risk_contributions.pct[i]])) : {};
  return `<table class="t"><thead><tr><th>Holding</th><th>Sector</th><th class="n">Value</th><th class="n" style="width:22%">Weight</th>${sens ? `<th class="n" title="Share of portfolio variance (Euler contribution)">Risk share</th>` : ""}</tr></thead><tbody>
    ${list.map((r) => `<tr data-label="${esc(r.label)}" style="cursor:pointer" title="Open in Portfolio">
      <td class="l"><div class="who">${logo(r, "sm")}<div><div class="t1">${esc(r.label)}</div><div class="t2">${esc(r.name || "")}</div></div></div></td>
      <td class="l muted">${esc(r.sector || r.asset_class || "–")}</td>
      <td class="n">${money(r.value, 0, true)}</td>
      <td class="n">${pct(r.weight, 1)}<div class="wbar"><i style="width:${(r.weight / max) * 100}%"></i></div></td>
      ${sens ? `<td class="n ${rc[r.key] > r.weight * 1.4 ? "neg" : ""}">${rc[r.key] !== undefined ? pct(rc[r.key], 1) : "–"}</td>` : ""}</tr>`).join("")}
  </tbody></table>`;
}

function simSummary(sim) {
  if (!sim) return `<div class="empty" style="padding:24px 8px"><div class="ill">${ICONS.simulation}</div><h3>No simulation yet</h3>
    <p>Project thousands of correlated paths for this portfolio.</p><button class="btn primary" data-global="run-sim">${ICONS.play} Run simulation</button></div>`;
  const o = sim.outcome, T = sim.config.horizon_years;
  const p = Object.fromEntries(o.percentiles.map((x) => [x.pct, x]));
  return `<dl class="kv">
    <dt>Horizon · paths</dt><dd>${T} years · ${sim.config.n_sims.toLocaleString()}</dd>
    <dt>Capital invested</dt><dd>${money(o.net_invested, 0, true)}</dd>
    <dt>Median outcome</dt><dd><b>${money(o.median, 0, true)}</b> <span class="muted">${pct(o.median_cagr, 1, true)} p.a.</span></dd>
    <dt>Likely range (P5 – P95)</dt><dd>${money(p[5].value, 0, true)} – ${money(p[95].value, 0, true)}</dd>
    <dt>Probability of loss</dt><dd class="${o.prob_loss.p > 0.2 ? "neg" : ""}">${pct(o.prob_loss.p, 1)}</dd>
    ${o.prob_target ? `<dt>P(≥ ${pct(o.target_return, 1)} p.a. target)</dt><dd>${pct(o.prob_target.p, 1)}</dd>` : ""}
    ${o.prob_outperform_benchmark ? `<dt>P(beat S&amp;P 500)</dt><dd>${pct(o.prob_outperform_benchmark.p, 1)}</dd>` : ""}
    <dt>1-year VaR 95%</dt><dd>${sim.risk.one_year ? pct(sim.risk.one_year.var95.var, 1) : "–"}</dd>
    <dt>Run</dt><dd class="muted">${esc(sim.run_id || "")}${sim.created_at ? " · " + esc(String(sim.created_at).slice(0, 16).replace("T", " ")) : ""}</dd>
  </dl>`;
}

function observations(valued, sens, sim, stale) {
  const out = [];
  const add = (kind, title, text, view) => out.push({ kind, title, text, view });
  const ic = { warn: ICONS.alert, bad: ICONS.alert, good: ICONS.check, info: ICONS.info };
  const top = valued[0];
  if (top.weight > 0.15) add("warn", `${esc(top.label)} is ${pct(top.weight, 1)} of the portfolio`, "A single position above 15% means company-specific news can move the whole portfolio.", "portfolio");
  const sectors = (state.valuation.allocations.sector || []).filter((s) => s.weight > 0);
  if (sectors[0] && sectors[0].weight > 0.3) add("warn", `${esc(sectors[0].name)} is ${pct(sectors[0].weight, 0)} of exposure`, "Sector concentration above 30% (ETF look-through included). Sector stress scenarios hit this portfolio harder.", "stress");
  if (sens) {
    const a = sens.analysis, rc = a.risk_contributions.pct;
    const i = rc.indexOf(Math.max(...rc));
    if (i >= 0) {
      const w = sens.weights[i];
      add(rc[i] > w * 1.4 ? "warn" : "info", `${esc(sens.labels[i])} drives ${pct(rc[i], 0)} of portfolio risk`,
        `It is ${pct(w, 1)} of capital, so it contributes ${rc[i] > w ? `${num(rc[i] / Math.max(w, 1e-9), 1)}× more risk than its weight` : "risk roughly in line with its weight"} (Euler decomposition of volatility).`, "risk");
    }
    const c = a.concentration;
    add(c.effective_n < 6 ? "warn" : "good", `Effective number of holdings: ${num(c.effective_n, 1)} by weight, ${num(c.risk_effective_n, 1)} by risk`,
      `Out of ${c.n_holdings} positions. ${c.risk_effective_n < c.effective_n * 0.6 ? "Risk is far more concentrated than capital." : "Risk is spread similarly to capital."}`, "risk");
    if (a.diversification.benefit != null) add(a.diversification.benefit > 0.15 ? "good" : "info", `Diversification lowers volatility by ${pct(a.diversification.benefit, 0)}`,
      `Portfolio volatility ${pct(a.stats.volatility, 1)} vs ${pct(a.diversification.weighted_avg_vol, 1)} weighted-average holding volatility.`, "risk");
  }
  if (sim) {
    const o = sim.outcome;
    if (stale) add("warn", "The latest simulation is out of date", "Holdings, assumptions or simulation settings changed after it ran. Run it again to refresh the projected figures.", "simulation");
    const mdd = sim.risk.max_drawdown;
    add(mdd.median > 0.25 ? "bad" : "info", `Typical worst fall from peak: ${pct(mdd.median, 0)} over ${sim.config.horizon_years} years`,
      `Median simulated maximum drawdown. In the worst 5% of paths the fall from peak exceeds ${pct(mdd.percentiles["95"], 0)}.`, "risk");
    if (o.prob_target && o.prob_target.p < 0.5) add("info", `Only ${pct(o.prob_target.p, 0)} chance of reaching the ${pct(o.target_return, 1)} target`, "Under current assumptions the target return is more likely to be missed than met.", "simulation");
  }
  const manual = valued.filter((r) => r.kind === "manual");
  if (manual.length) add("info", `${manual.length} manual asset${manual.length > 1 ? "s" : ""} (${pct(manual.reduce((s, r) => s + r.weight, 0), 1)})`, "Their return, volatility and correlation are your inputs, not market data.", "assumptions");
  if ((state.valuation.warnings || []).length) add("warn", `${state.valuation.warnings.length} data warning${state.valuation.warnings.length > 1 ? "s" : ""}`, esc(state.valuation.warnings[0]), "portfolio");
  if (!out.length) return `<p class="note">No notable risk flags for the current portfolio.</p>`;
  return out.slice(0, 7).map((x) => `<div class="obs-item"><div class="ic ${x.kind}">${ic[x.kind]}</div><div><b>${x.title}</b><p>${x.text}</p></div>
    ${x.view ? `<button class="btn sm ghost go" data-global="go" data-view="${x.view}">View ${ICONS.chevRight}</button>` : ""}</div>`).join("");
}

function allocItems() {
  const all = (state.valuation.allocations[allocBy] || []).filter((d) => d.weight > 0.0005);
  const raw = all.filter((d) => d.name !== "Other");
  const main = raw.slice(0, 7);
  const rest = [...raw.slice(7), ...all.filter((d) => d.name === "Other")];
  const items = main.map((d, i) => ({ name: d.name, value: d.weight, color: catColor(i), extra: money(d.weight * state.valuation.total, 0, true) }));
  if (rest.length) {
    const w = rest.reduce((s, d) => s + d.weight, 0);
    items.push({ name: "Other", value: w, color: C.other, extra: money(w * state.valuation.total, 0, true), members: rest.map((d) => d.name === "Other" ? "Unclassified" : d.name) });
  }
  return items;
}

function openSlice(name) {
  if (name === "Other") { go("portfolio"); return; }
  portfolioView.setFilter(allocBy, name);
  go("portfolio");
}

function drawAlloc() {
  const items = allocItems();
  const el = document.getElementById("ov-donut");
  if (!el) return;
  donut(el, items, { center: String(items.length), sub: allocBy === "sector" ? "sectors" : "asset classes", onClick: openSlice });
  const lg = document.getElementById("ov-legend");
  lg.innerHTML = items.map((d) => `<button data-name="${esc(d.name)}" title="${d.members ? esc(d.members.join(", ")) : "Show holdings in " + esc(d.name)}"><i style="background:${d.color}"></i><span>${esc(d.name)}</span><b>${pct(d.value, 1)}</b></button>`).join("");
  lg.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => openSlice(b.dataset.name)));
}

async function drawPerf() {
  const el = document.getElementById("ov-perf");
  const stats = document.getElementById("ov-perf-stats");
  const note = document.getElementById("ov-perf-note");
  const pid = state.pid;
  let h;
  try { h = await ensureHistory(range); }
  catch (e) {
    if (!document.getElementById("ov-perf")) return;
    el.innerHTML = `<div class="empty" style="padding:40px 10px"><h3>History unavailable</h3><p>${esc(e.message)}</p></div>`;
    stats.innerHTML = ""; note.textContent = "";
    return;
  }
  if (state.pid !== pid || !document.getElementById("ov-perf")) return;
  el.innerHTML = "";
  perfChart(el, h, { showDrawdown: showDD });
  const s = h.stats, P = s.portfolio, B = s.benchmark;
  stats.innerHTML = `
    <div><div class="lbl">Total return</div><div class="val ${P.total_return >= 0 ? "pos" : "neg"}">${pct(P.total_return, 1, true)} <span>vs ${pct(B.total_return, 1, true)}</span></div></div>
    <div><div class="lbl">Annualised</div><div class="val">${pct(P.cagr, 1, true)} <span>vs ${pct(B.cagr, 1, true)}</span></div></div>
    <div><div class="lbl">Volatility</div><div class="val">${pct(P.volatility, 1)} <span>vs ${pct(B.volatility, 1)}</span></div></div>
    <div><div class="lbl">Max drawdown</div><div class="val neg">${pct(-P.max_drawdown, 1)} <span>vs ${pct(-B.max_drawdown, 1)}</span></div></div>`;
  const excl = (h.excluded || []).length ? ` Excluded (no price history): ${h.excluded.map((x) => esc(x.label || x)).join(", ")}.` : "";
  note.innerHTML = `${esc(h.start)} → ${esc(h.end)}${h.years && range && h.years < range - 0.05 ? ` · only ${num(h.years, 1)} years available (limited by ${esc(h.limiting_holding || "")})` : ""}.
    Today’s weights, rebalanced monthly; prices adjusted for dividends and converted to USD.${excl} Back-test, not a track record.`;
  const chip = document.getElementById("ov-ret-chip");
  const sp = document.getElementById("ov-spark");
  if (sp && h.portfolio.length > 2) {
    sparkline(sp, h.portfolio, { color: P.total_return >= 0 ? C.green : C.red });
    chip.innerHTML = `<span class="chip ${P.total_return >= 0 ? "pos" : "neg"}">${pct(P.total_return, 1, true)}</span> ${range ? range + "Y" : "since " + esc(h.start.slice(0, 4))} back-test`;
  }
}

function wire(main) {
  main.querySelectorAll('[data-seg="ov-range"] button').forEach((b) => b.addEventListener("click", () => {
    range = b.dataset.y ? +b.dataset.y : null;
    b.parentElement.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    drawPerf();
  }));
  main.querySelectorAll('[data-seg="ov-alloc"] button').forEach((b) => b.addEventListener("click", () => {
    allocBy = b.dataset.k;
    b.parentElement.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    drawAlloc();
  }));
  main.querySelector("#ov-dd")?.addEventListener("change", (e) => { showDD = e.target.checked; drawPerf(); });
  main.querySelectorAll("tr[data-label]").forEach((tr) => tr.addEventListener("click", () => jumpToHolding(tr.dataset.label)));
}
