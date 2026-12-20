// Risk analytics: simulated loss metrics (VaR, CVaR, drawdown, ratios) plus ex-ante sources of risk
// (Euler risk contributions by holding and sector, correlation, concentration, diversification).
import { state, ensureSens, staleBar, jumpToHolding, go } from "../app.js";
import { esc, money, pct, num, lossPct, lossSub, ICONS, alertBox } from "../util.js";
import { histogram, mount, groupedBars, corrHeatmap, concentrationCurve, vbars, C } from "../charts.js";

// Indicative bands used only to colour the indicator; thresholds are shown on each card.
const BANDS = {
  var95: { lo: 0.10, hi: 0.20, dir: 1, txt: "low < 10% · high > 20%" },
  var99: { lo: 0.15, hi: 0.30, dir: 1, txt: "low < 15% · high > 30%" },
  cvar95: { lo: 0.15, hi: 0.25, dir: 1, txt: "low < 15% · high > 25%" },
  cvar99: { lo: 0.20, hi: 0.35, dir: 1, txt: "low < 20% · high > 35%" },
  vol: { lo: 0.10, hi: 0.18, dir: 1, txt: "low < 10% · high > 18%" },
  dd: { lo: 0.07, hi: 0.12, dir: 1, txt: "low < 7% · high > 12%" },
  sharpe: { lo: 0.25, hi: 0.5, dir: -1, txt: "weak < 0.25 · good > 0.5" },
  sortino: { lo: 0.4, hi: 0.8, dir: -1, txt: "weak < 0.4 · good > 0.8" },
  ploss: { lo: 0.10, hi: 0.25, dir: 1, txt: "low < 10% · high > 25%" },
  mdd: { lo: 0.15, hi: 0.30, dir: 1, txt: "low < 15% · high > 30%" },
};
function band(key, x) {
  const b = BANDS[key];
  if (x == null || !b) return null;
  const v = b.dir === 1 ? x : -x, lo = b.dir === 1 ? b.lo : -b.hi, hi = b.dir === 1 ? b.hi : -b.lo;
  const lvl = v <= lo ? 0 : v <= hi ? 1 : 2;
  const pos = b.dir === 1 ? Math.min(Math.max(x / (b.hi * 1.6), 0.04), 1) : Math.min(Math.max(1 - x / (b.hi * 1.8), 0.04), 1);
  return { lvl, pos, txt: b.txt };
}
const LV = [["pos", "var(--pos)", "Low"], ["warn", "var(--warn)", "Moderate"], ["neg", "var(--neg)", "High"]];
const LVr = [["pos", "var(--pos)", "Good"], ["warn", "var(--warn)", "Fair"], ["neg", "var(--neg)", "Weak"]];

function metric(title, value, sub, explain, key, raw) {
  const b = band(key, raw);
  const L = b ? (BANDS[key].dir === -1 ? LVr : LV)[b.lvl] : null;
  return `<div class="metric"><div class="k">${title}${L ? `<span class="chip ${L[0]}" style="margin-left:auto" title="Indicative band: ${esc(b.txt)}">${L[2]}</span>` : ""}</div>
    <div class="v">${value}</div><div class="s">${sub}</div>
    ${b ? `<div class="level" title="Indicative band: ${esc(b.txt)}"><i style="width:${(b.pos * 100).toFixed(0)}%;background:${L[1]}"></i></div>` : ""}
    <details><summary>What this means</summary><p>${explain}${b ? ` <span class="muted">Colour band (indicative): ${esc(b.txt)}.</span>` : ""}</p></details></div>`;
}

export async function render(main) {
  const r = state.sim;
  let sens = state.sens && state.sens._pid === state.pid ? state.sens : null;
  main.innerHTML = page(r, sens);
  if (r) drawSim(r);
  if (sens) drawSens(sens);
  else if (state.estimates?.ready) {
    try {
      sens = await ensureSens();
      if (state.view !== "risk") return;
      document.getElementById("risk-sources").outerHTML = sources(sens);
      drawSens(sens);
    } catch (e) {
      const el = document.getElementById("risk-sources");
      if (el) el.innerHTML = alertBox("err", esc(e.message));
    }
  }
}

function page(r, sens) {
  return `<div class="view-head"><div class="titles"><span class="eyebrow">Risk Analytics</span><h1>How much could the portfolio lose?</h1>
    <span class="sub">${r ? `Simulated metrics from run ${esc(r.run_id || "")} · ${r.config.n_sims.toLocaleString()} paths · ${r.config.horizon_years}-year horizon` : "Run a simulation for VaR, CVaR and drawdown; risk sources below use the current assumptions."}</span></div></div>
  ${staleBar()}
  ${r ? simCards(r) : `<div class="panel mb"><div class="empty"><div class="ill">${ICONS.risk}</div><h3>No simulation yet</h3>
      <p>VaR, CVaR, drawdown and the risk ratios are computed from the simulated paths.</p><button class="btn primary" data-global="run-sim">${ICONS.play} Run simulation</button></div></div>`}
  ${sens ? sources(sens) : `<div id="risk-sources">${state.estimates?.ready ? `<div class="section-title"><h2>Where the risk comes from</h2></div><div class="grid g2 mb"><div class="panel sk" style="height:320px"></div><div class="panel sk" style="height:320px"></div></div>` : alertBox("warn", `Risk decomposition needs complete assumptions. ${esc(state.estError || "")}`)}</div>`}
  ${r ? simDetail(r) : ""}
  <details class="x panel"><summary><span class="chev">${ICONS.chevRight}</span><b>Definitions &amp; conventions</b></summary><div class="xb note" style="margin:0">
    VaR and CVaR are computed empirically from the simulated distribution (not a normal approximation). Percentage figures use time-weighted returns
    (cash flows excluded); dollar figures compare the terminal value with net capital invested. Volatility is the annualised standard deviation of monthly
    log returns across all paths. Sharpe and Sortino use monthly simple returns annualised (mean × 12, s.d. × √12) with the risk-free rate${r ? ` of ${pct(r.risk.risk_free, 2)}` : ""}.
    Risk contributions are the Euler decomposition of ex-ante volatility, wᵢ(Σw)ᵢ/σ<sub>p</sub>, and sum to 100%. Coloured bands are indicative rules of thumb for a diversified
    multi-asset portfolio, not regulatory limits. Under ${r?.config.distribution === "student_t" ? "the Student-t" : "the normal"} model the relationship between assets is captured by a single correlation matrix; in real crises correlations tend to rise —
    use Stress Testing and the Student-t option to probe that.</div></details>`;
}

function simCards(r) {
  const k = r.risk, o = r.outcome, T = r.config.horizon_years;
  const y1 = k.one_year;
  const usd = (x) => (x <= 0 ? "no loss" : money(x, 0, true));
  return `<div class="section-title" style="margin-top:0"><h2>Loss &amp; volatility</h2><span class="hint">from ${r.config.n_sims.toLocaleString()} simulated paths</span></div>
  <div class="metric-grid mb">
    ${metric("1-year VaR 95%", lossPct(y1?.var95.var), y1 ? `${usd(y1.var95.var * o.initial_value)} on ${money(o.initial_value, 0, true)}${lossSub(y1.var95.var) ? " · " + lossSub(y1.var95.var) : ""}` : "",
      "In 19 out of 20 years, the portfolio should not lose more than this. One year in twenty is expected to be worse.", "var95", y1?.var95.var)}
    ${metric("1-year CVaR 95%", lossPct(y1?.var95.cvar), y1 ? `expected shortfall · ${usd(y1.var95.cvar * o.initial_value)}` : "",
      "The average loss in the worst 5% of years — how bad a bad year is, not just where it begins.", "cvar95", y1?.var95.cvar)}
    ${metric("1-year VaR 99%", lossPct(y1?.var99.var), y1 ? usd(y1.var99.var * o.initial_value) : "",
      "The loss exceeded in only 1 year out of 100 under the model. Model tails may understate real crises.", "var99", y1?.var99.var)}
    ${metric("1-year CVaR 99%", lossPct(y1?.var99.cvar), y1 ? usd(y1.var99.cvar * o.initial_value) : "",
      "The average loss in the worst 1% of years: a severe but plausible stress figure.", "cvar99", y1?.var99.cvar)}
    ${metric("Annualised volatility", pct(k.annual_volatility), `ex-ante (covariance) ${pct(r.ex_ante.volatility)}`,
      "How much returns typically swing in a year (one standard deviation). Higher volatility means a wider range of outcomes.", "vol", k.annual_volatility)}
    ${metric("Maximum drawdown", `${pct(k.max_drawdown.median)} <small>median</small>`, `P95 ${pct(k.max_drawdown.percentiles["95"])} · P99 ${pct(k.max_drawdown.percentiles["99"])}`,
      `The largest peak-to-trough fall along a path over ${T} years. Half of paths see a deeper decline than the median.`, "mdd", k.max_drawdown.median)}
    ${metric("Sharpe ratio", num(k.sharpe), `ex-ante ${num(r.ex_ante.sharpe)} (annual arithmetic)`,
      "Return above cash per unit of total volatility. Above ~0.5 is reasonable for a diversified portfolio; above 1 is rare to sustain.", "sharpe", k.sharpe)}
    ${metric("Sortino ratio", num(k.sortino), "excess return ÷ downside deviation",
      "Like Sharpe, but only penalises downside volatility. Useful when returns are asymmetric.", "sortino", k.sortino)}
    ${metric("Downside deviation", pct(k.downside_deviation), `MAR = risk-free ${pct(k.risk_free, 2)}`,
      "Volatility counting only returns below the risk-free rate — the ‘bad’ volatility investors actually mind.", "dd", k.downside_deviation)}
    ${metric("Probability of capital loss", pct(k.prob_capital_loss), `after ${T} years · ±${pct(o.prob_loss.se * 1.96, 2)} (95% MC)`,
      `Share of simulated paths ending below the capital invested. ${pct(y1?.prob_loss)} over one year.`, "ploss", k.prob_capital_loss)}
    ${metric(`${T}-year VaR 95% / 99%`, `${lossPct(k.var95_pct)} <small>/ ${lossPct(k.var99_pct)}</small>`, `P5 / P1 cumulative return ${pct(-k.var95_pct, 1, true)} / ${pct(-k.var99_pct, 1, true)}`,
      `Cumulative loss not exceeded with 95% / 99% confidence over the full ${T}-year horizon. “No loss” means even that bad outcome is still a gain.`)}
    ${metric(`${T}-year CVaR 95% / 99%`, `${lossPct(k.cvar95_pct)} <small>/ ${lossPct(k.cvar99_pct)}</small>`, `tail-average return ${pct(-k.cvar95_pct, 1, true)} / ${pct(-k.cvar99_pct, 1, true)}`,
      "Average cumulative outcome in the worst 5% / 1% of paths over the horizon.")}
  </div>`;
}

function sources(s) {
  const a = s.analysis, div = a.diversification, conc = a.concentration;
  return `<div id="risk-sources"><div class="section-title"><h2>Where the risk comes from</h2><span class="hint">ex-ante, from the current covariance matrix (σ<sub>p</sub> = √wᵀΣw) — updates with holdings and assumptions</span></div>
  <div class="grid g2 mb">
    <div class="panel"><div class="ph"><h2>Risk contribution by holding</h2><span class="hint">click a bar to open the holding</span></div>
      <div class="pb"><div id="rc-chart" class="chart"></div><p class="note">Bars further right than their weight add more risk than their capital share.</p></div></div>
    <div class="panel"><div class="ph"><h2>Risk contribution by sector</h2><span class="hint">funds split by look-through weights</span></div>
      <div class="pb"><div id="sec-chart" class="chart"></div></div></div>
  </div>
  <div class="grid g2 mb">
    <div class="panel"><div class="ph"><h2>Diversification benefit</h2></div><div class="pb">
      <div id="div-chart" class="chart short"></div>
      <dl class="kv" style="margin-top:12px"><dt>Weighted-average holding volatility</dt><dd>${pct(div.weighted_avg_vol, 2)}</dd>
        <dt>Portfolio volatility</dt><dd>${pct(a.stats.volatility, 2)}</dd>
        <dt>Volatility removed by diversification</dt><dd class="pos">${div.benefit != null ? pct(div.benefit, 1) : "–"}</dd>
        <dt>Diversification ratio</dt><dd>${div.ratio != null ? num(div.ratio, 2) : "–"}</dd></dl></div></div>
    <div class="panel"><div class="ph"><h2>Concentration</h2><span class="hint">effective N ${num(conc.effective_n, 1)} by weight · ${num(conc.risk_effective_n, 1)} by risk</span></div>
      <div class="pb"><div id="conc-chart" class="chart short"></div>
      <dl class="kv" style="margin-top:12px"><dt>Largest position</dt><dd>${pct(conc.max_weight, 1)}</dd><dt>Top-5 weight</dt><dd>${pct(conc.top5_weight, 1)}</dd>
        <dt>Holdings / effective (risk)</dt><dd>${conc.n_holdings} / ${num(conc.risk_effective_n, 1)}</dd></dl></div></div>
  </div>
  <div class="panel mb"><div class="ph"><h2>Correlation matrix</h2><span class="hint">as used by the engine (after shrinkage, overrides and any repair) · click a cell to edit it under Assumptions</span></div>
    <div class="pb"><div id="corr" class="chart" style="height:${Math.max(320, s.labels.length * 30 + 90)}px"></div></div></div></div>`;
}

function simDetail(r) {
  const k = r.risk, T = r.config.horizon_years;
  return `<div class="section-title"><h2>Tail risk across horizons</h2></div>
  <div class="grid g2 mb">
    <div class="panel"><div class="ph"><h2>Expected shortfall by horizon</h2><span class="hint">cumulative, time-weighted</span></div>
      <div class="pb"><div id="hz" class="chart short"></div></div>
      <div class="tbl-wrap"><table class="t compact"><thead><tr><th>Horizon</th><th class="n">VaR 95%</th><th class="n">CVaR 95%</th><th class="n">VaR 99%</th><th class="n">CVaR 99%</th><th class="n">P(loss)</th><th class="n">P5 p.a.</th><th class="n">Median p.a.</th><th class="n">P95 p.a.</th></tr></thead><tbody>
      ${k.horizons.map((h) => `<tr><td class="l">${h.years} year${h.years > 1 ? "s" : ""}</td><td class="n">${lossPct(h.var95.var)}</td><td class="n">${lossPct(h.var95.cvar)}</td><td class="n">${lossPct(h.var99.var)}</td><td class="n">${lossPct(h.var99.cvar)}</td>
        <td class="n">${pct(h.prob_loss)}</td><td class="n ${h.p5_cagr < 0 ? "neg" : ""}">${pct(h.p5_cagr, 1, true)}</td><td class="n">${pct(h.median_cagr, 1, true)}</td><td class="n">${pct(h.p95_cagr, 1, true)}</td></tr>`).join("")}
      </tbody></table></div>
      <div class="pb"><p class="note" style="margin:0">Chart: average cumulative return in the worst 5% and 1% of paths (below zero = loss). “No loss” = the tail quantile is still a gain.</p></div></div>
    <div class="panel"><div class="ph"><h2>Maximum drawdown distribution</h2><span class="hint">${T}-year horizon · month-end sampling</span></div>
      <div class="pb"><div id="mdd" class="chart short"></div></div>
      <div class="tbl-wrap"><table class="t compact"><thead><tr><th>Drawdown of at least</th>${Object.keys(k.max_drawdown.prob_exceed).map((t) => `<th class="n">${pct(+t, 0)}</th>`).join("")}</tr></thead>
      <tbody><tr><td class="l">Probability</td>${Object.values(k.max_drawdown.prob_exceed).map((p) => `<td class="n">${pct(p)}</td>`).join("")}</tr></tbody></table></div>
      <div class="pb"><p class="note" style="margin:0">Month-end sampling understates intra-month troughs; real drawdowns are typically somewhat deeper.</p></div></div>
  </div>`;
}

function drawSim(r) {
  const k = r.risk, hz = k.horizons;
  vbars(document.getElementById("hz"), hz.map((h) => h.years + "y"), [hz.map((h) => -h.var95.cvar), hz.map((h) => -h.var99.cvar)],
    { names: ["Worst 5% average", "Worst 1% average"], colors: [C.blue, C.orange], fmt: (v) => pct(v, 0) });
  histogram(document.getElementById("mdd"), k.max_drawdown.histogram, {
    fmt: (v) => pct(v, 0), xLabel: "Maximum drawdown",
    marks: [{ label: "Median", value: k.max_drawdown.median, color: C.text }, { label: "P95", value: k.max_drawdown.percentiles["95"], color: C.red }],
  });
}

function drawSens(s) {
  const a = s.analysis, rc = a.risk_contributions;
  const n = s.labels.length;
  const order = [...Array(n).keys()].sort((i, j) => rc.pct[j] - rc.pct[i]);
  const ch = groupedBars(document.getElementById("rc-chart"), order.map((i) => s.labels[i]), order.map((i) => s.weights[i]), order.map((i) => rc.pct[i]),
    { aName: "Weight", bName: "Share of risk", height: n * 28 + 50 });
  if (ch) { ch.off("click"); ch.on("click", (p) => jumpToHolding(p.name)); document.getElementById("rc-chart").style.cursor = "pointer"; }
  const sr = s.sector_risk.filter((x) => x.weight > 0.0005);
  groupedBars(document.getElementById("sec-chart"), sr.map((x) => x.sector), sr.map((x) => x.weight), sr.map((x) => x.risk_pct),
    { aName: "Weight", bName: "Share of risk", height: Math.max(sr.length * 28 + 50, 220) });
  const div = a.diversification;
  vbars(document.getElementById("div-chart"), ["Weighted-avg holding vol", "Portfolio vol"], [div.weighted_avg_vol, a.stats.volatility],
    { pointColors: [C.neutral, C.blue], fmt: (v) => pct(v, 1) });
  const order2 = [...Array(n).keys()].sort((i, j) => s.weights[j] - s.weights[i]);
  concentrationCurve(document.getElementById("conc-chart"), order2.map((i) => s.labels[i]), order2.map((i) => s.weights[i]));
  corrHeatmap(document.getElementById("corr"), s.labels, s.correlation, { onClick: () => go("assumptions") });
}
