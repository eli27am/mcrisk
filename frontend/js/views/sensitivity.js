// Sensitivity: what-if weights, alternative allocations, and the per-holding risk decomposition
// (removal / halving impact). All numbers come from POST /sensitivity on the server.
import { state, go, ensureSens, savePortfolio } from "../app.js";
import { api, esc, pct, num, toast, debounce, ICONS, alertBox } from "../util.js";
import { groupedBars } from "../charts.js";
import { skeleton } from "../motion.js";

let whatIf = null;        // {key: weight}
let whatRes = null;
let whatFor = null;       // sens object the what-if belongs to

export async function render(main) {
  if (!state.estimates?.ready) {
    main.innerHTML = `${head()}${alertBox("warn", `Sensitivity analysis needs complete assumptions for every holding. ${esc(state.estError || "")}`)}`;
    return;
  }
  if (!state.sens || state.sens._pid !== state.pid) {
    main.innerHTML = skeleton("sensitivity", "Sensitivity analysis", "Computing risk decomposition…");
    try { await ensureSens(); } catch (e) { main.innerHTML = alertBox("err", esc(e.message)); return; }
  }
  if (state.view !== "sensitivity") return;
  if (whatFor !== state.sens) {
    whatFor = state.sens;
    whatIf = Object.fromEntries(state.sens.keys.map((k, i) => [k, state.sens.weights[i]]));
    whatRes = null;
  }
  draw(main);
}

const head = () => `<div class="view-head"><div class="titles"><span class="eyebrow">Sensitivity Analysis</span><h1>What if the weights changed?</h1>
  <span class="sub">Ex-ante, covariance-based (σ<sub>p</sub> = √wᵀΣw) — recalculated on the server as you move the sliders.</span></div></div>`;

function statRow(label, cur, alt, fmt, betterLower) {
  const d = alt - cur;
  const good = betterLower ? d < 0 : d > 0;
  return `<tr><td class="l">${label}</td><td class="n">${fmt(cur)}</td><td class="n"><b>${fmt(alt)}</b></td>
    <td class="n delta"><span class="${Math.abs(d) < 1e-9 ? "muted" : good ? "pos" : "neg"}">${Math.abs(d) < 1e-9 ? "–" : (d > 0 ? "+" : "−") + fmt(Math.abs(d)).replace("\u2212", "")}</span></td></tr>`;
}

function draw(main) {
  const s = state.sens;
  const a = s.analysis;
  const rc = a.risk_contributions;
  const n = s.labels.length;
  const order = [...Array(n).keys()].sort((i, j) => rc.pct[j] - rc.pct[i]);
  const conc = a.concentration, div = a.diversification, st = a.stats;

  main.innerHTML = `${head()}
  <div class="kpis">
    <div class="kpi"><div class="k">Ex-ante volatility</div><div class="v">${pct(st.volatility)}</div><div class="s">annualised</div><div class="ico">${ICONS.activity}</div></div>
    <div class="kpi"><div class="k">Expected return</div><div class="v">${pct(st.expected_return)}</div><div class="s">Σ wᵢ·E[Rᵢ] · assumption</div><div class="ico">${ICONS.trendUp}</div></div>
    <div class="kpi"><div class="k">Sharpe (ex-ante)</div><div class="v">${num(st.sharpe)}</div><div class="s">rf ${pct(s.risk_free, 2)}</div><div class="ico">${ICONS.percent}</div></div>
    <div class="kpi"><div class="k">Diversification benefit</div><div class="v">${pct(div.benefit)}</div><div class="s">vol cut vs. perfect correlation</div><div class="ico">${ICONS.layers}</div></div>
    <div class="kpi"><div class="k">Effective N <span class="chip">weight / risk</span></div><div class="v">${num(conc.effective_n, 1)} <small>/ ${num(conc.risk_effective_n, 1)}</small></div><div class="s">of ${conc.n_holdings} holdings · top-5 ${pct(conc.top5_weight, 0)}</div></div>
  </div>

  <div class="grid g-main-side mb">
    <div class="panel"><div class="ph"><h2>What-if: adjust weights</h2><span class="hint">weights are normalised to 100%</span><span class="spacer"></span>
      <button class="btn sm ghost" data-a="reset">Reset</button><button class="btn sm" data-a="equal">Equal weight</button></div>
      <div class="pb" id="sliders">${sliders()}</div>
      <div class="pb" style="border-top:1px solid var(--border);display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <span class="note" style="margin:0;flex:1;min-width:200px">To simulate this allocation, save it as rebalance targets and apply the trades on the Portfolio page.</span>
        <button class="btn primary sm" data-a="to-targets">${ICONS.target} Use as rebalance targets</button></div></div>
    <div class="panel"><div class="ph"><h2>Current vs what-if</h2>${whatRes ? '<span class="chip acc">what-if active</span>' : ""}</div><div id="whatif-stats">${whatStats()}</div></div>
  </div>

  <div class="panel mb"><div class="ph"><h2>Weight vs share of risk</h2><span class="hint">Euler allocation — contributions sum to 100% of volatility</span></div>
    <div class="pb"><div id="rc-chart" class="chart"></div></div></div>

  <div class="section-title"><h2>Compare allocations</h2><span class="hint">risky sleeve re-optimised; cash weight held constant · long-only</span></div>
  <div class="panel mb"><div class="tbl-wrap"><table class="t"><thead><tr><th>Allocation</th><th class="n">E[R]</th><th class="n">Volatility</th><th class="n">Sharpe</th><th class="n">1y VaR95 (param.)</th><th class="n">Div. ratio</th><th class="n">Eff. N</th><th class="n">Max weight</th><th>Description</th><th></th></tr></thead><tbody>
    ${(s.alternatives || []).map((al, k) => `<tr><td class="l"><b>${esc(al.name)}</b>${k ? "" : ' <span class="chip acc">current</span>'}</td><td class="n">${pct(al.stats.expected_return)}</td><td class="n">${pct(al.stats.volatility)}</td><td class="n">${num(al.stats.sharpe)}</td>
      <td class="n">${pct(al.stats.param_var95_1y)}</td><td class="n">${num(al.diversification.ratio)}</td><td class="n">${num(al.concentration.effective_n, 1)}</td><td class="n">${pct(al.concentration.max_weight)}</td>
      <td class="l muted" style="max-width:340px;white-space:normal">${esc(al.description || "Your portfolio as held.")}</td><td>${k ? `<button class="btn sm" data-alt="${k}">Load in what-if</button>` : ""}</td></tr>`).join("")}
    </tbody></table></div></div>

  <details class="x panel" open><summary><span class="chev">${ICONS.chevRight}</span><b>Risk decomposition by holding</b><span class="hint">marginal contribution, removal and halving impact</span></summary>
    <div class="tbl-wrap"><table class="t"><thead><tr><th>Holding</th><th class="n">Weight</th><th class="n">Volatility</th><th class="n">E[R]</th><th class="n">Marginal contrib.</th><th class="n">Contribution (vol pts)</th><th class="n">% of risk</th><th class="n">Risk ÷ weight</th>
      <th class="n">Remove: Δ vol</th><th class="n">Δ E[R]</th><th class="n">Δ Sharpe</th><th class="n">Δ 1y VaR95</th><th class="n">Halve: Δ vol</th></tr></thead><tbody>
    ${order.map((i) => {
      const rm = s.removal.find((x) => x.index === i);
      const ratio = s.weights[i] ? rc.pct[i] / s.weights[i] : null;
      return `<tr><td class="l tk">${esc(s.labels[i])}</td><td class="n">${pct(s.weights[i])}</td><td class="n">${pct(s.vols[i])}</td><td class="n">${pct(s.expected_returns[i])}</td>
        <td class="n">${pct(rc.mcr[i], 2)}</td><td class="n">${pct(rc.cr[i], 2)}</td><td class="n"><b>${pct(rc.pct[i])}</b></td>
        <td class="n ${ratio > 1.25 ? "neg" : ratio !== null && ratio < 0.75 ? "pos" : ""}">${num(ratio)}</td>
        <td class="n ${rm?.remove.d_vol < 0 ? "pos" : "neg"}">${rm ? pct(rm.remove.d_vol, 2, true) : "–"}</td>
        <td class="n">${rm ? pct(rm.remove.d_return, 2, true) : "–"}</td>
        <td class="n ${rm?.remove.d_sharpe > 0 ? "pos" : rm?.remove.d_sharpe < 0 ? "neg" : ""}">${rm && rm.remove.d_sharpe !== null ? (rm.remove.d_sharpe > 0 ? "+" : "") + num(rm.remove.d_sharpe, 3) : "–"}</td>
        <td class="n">${rm ? pct(rm.remove.d_var95, 2, true) : "–"}</td>
        <td class="n">${rm ? pct(rm.halve.d_vol, 2, true) : "–"}</td></tr>`;
    }).join("")}</tbody></table></div>
    <div class="xb note" style="margin:0;padding-top:14px">Marginal contribution = ∂σ<sub>p</sub>/∂wᵢ = (Σw)ᵢ/σ<sub>p</sub>. Risk ÷ weight above 1 means a holding adds more risk than its capital share. Removal/halving impacts assume proceeds are
    reinvested pro rata in the remaining holdings. 1-year VaR here is parametric (lognormal), for quick comparison; the Monte Carlo VaR is on the Risk Analytics page.
    The correlation matrix and sector risk are on <a href="#risk" data-global="go" data-view="risk">Risk Analytics</a>.</div></details>`;

  drawRc();
  wire(main);
}

function drawRc() {
  const s = state.sens;
  const order = [...Array(s.labels.length).keys()].sort((i, j) => s.analysis.risk_contributions.pct[j] - s.analysis.risk_contributions.pct[i]);
  const el = document.getElementById("rc-chart");
  if (!el) return;
  if (whatRes) groupedBars(el, order.map((i) => s.labels[i]), order.map((i) => s.analysis.risk_contributions.pct[i]), order.map((i) => whatRes.analysis.risk_contributions.pct[i]),
    { aName: "Share of risk (current)", bName: "Share of risk (what-if)", height: s.labels.length * 28 + 50 });
  else groupedBars(el, order.map((i) => s.labels[i]), order.map((i) => s.weights[i]), order.map((i) => s.analysis.risk_contributions.pct[i]),
    { aName: "Weight", bName: "Share of risk", height: s.labels.length * 28 + 50 });
}

function sliders() {
  const s = state.sens;
  const tot = Object.values(whatIf).reduce((a, b) => a + b, 0) || 1;
  return s.keys.map((k, i) => `<div class="slider-row"><span class="tk" title="${esc(s.labels[i])}">${esc(s.labels[i])}</span>
    <input type="range" min="0" max="60" step="0.25" value="${(whatIf[k] * 100).toFixed(2)}" data-k="${esc(k)}" aria-label="${esc(s.labels[i])} weight">
    <input class="cell sm" data-kn="${esc(k)}" value="${(whatIf[k] * 100).toFixed(2)}">
    <span class="tnum muted" style="font-size:12px;text-align:right">${pct(whatIf[k] / tot, 1)}</span></div>`).join("") +
    `<p class="note" style="margin-top:8px">Raw inputs sum to ${pct(tot, 1)}; the right column shows the normalised weights used in the calculation.</p>`;
}

function whatStats() {
  const a = state.sens.analysis;
  const b = whatRes ? whatRes.analysis : a;
  return `<table class="t"><thead><tr><th>Metric</th><th class="n">Current</th><th class="n">What-if</th><th class="n">Change</th></tr></thead><tbody>
    ${statRow("Expected return", a.stats.expected_return, b.stats.expected_return, (v) => pct(v, 2), false)}
    ${statRow("Volatility", a.stats.volatility, b.stats.volatility, (v) => pct(v, 2), true)}
    ${statRow("Sharpe", a.stats.sharpe, b.stats.sharpe, (v) => num(v, 3), false)}
    ${statRow("1y VaR 95% (param.)", a.stats.param_var95_1y, b.stats.param_var95_1y, (v) => pct(v, 2), true)}
    ${statRow("1y VaR 99% (param.)", a.stats.param_var99_1y, b.stats.param_var99_1y, (v) => pct(v, 2), true)}
    ${statRow("Diversification ratio", a.diversification.ratio, b.diversification.ratio, (v) => num(v, 2), false)}
    ${statRow("Effective N (weight)", a.concentration.effective_n, b.concentration.effective_n, (v) => num(v, 1), false)}
    ${statRow("Effective N (risk)", a.concentration.risk_effective_n, b.concentration.risk_effective_n, (v) => num(v, 1), false)}
    ${statRow("Max weight", a.concentration.max_weight, b.concentration.max_weight, (v) => pct(v, 1), true)}
  </tbody></table>`;
}

const recompute = debounce(async (main) => {
  try {
    whatRes = await api(`/api/portfolios/${state.pid}/sensitivity`, { body: { weights: whatIf } });
    if (!main.querySelector("#whatif-stats")) return;
    main.querySelector("#whatif-stats").innerHTML = whatStats();
    const h = main.querySelector("#whatif-stats").previousElementSibling;
    if (!h.querySelector(".chip")) h.insertAdjacentHTML("beforeend", '<span class="chip acc">what-if active</span>');
    drawRc();
  } catch (e) { toast(e.message, true); }
}, 160);

function refreshSliders(main) {
  main.querySelector("#sliders").innerHTML = sliders();
  wireSliders(main);
  recompute(main);
}

function wireSliders(main) {
  main.querySelectorAll("#sliders input[type=range]").forEach((r) => r.addEventListener("input", () => {
    whatIf[r.dataset.k] = +r.value / 100;
    main.querySelector(`[data-kn="${CSS.escape(r.dataset.k)}"]`).value = (+r.value).toFixed(2);
    const tot = Object.values(whatIf).reduce((a, b) => a + b, 0) || 1;
    main.querySelectorAll("#sliders .slider-row").forEach((row, i) => (row.lastElementChild.textContent = pct(whatIf[state.sens.keys[i]] / tot, 1)));
    recompute(main);
  }));
  main.querySelectorAll("#sliders input[data-kn]").forEach((inp) => inp.addEventListener("change", () => {
    const v = parseFloat(inp.value);
    if (!isFinite(v) || v < 0) { toast("Enter a non-negative weight", true); return; }
    whatIf[inp.dataset.kn] = v / 100;
    refreshSliders(main);
  }));
}

function wire(main) {
  wireSliders(main);
  main.querySelectorAll("[data-a]").forEach((b) => b.addEventListener("click", async () => {
    const s = state.sens;
    if (b.dataset.a === "reset") {
      whatIf = Object.fromEntries(s.keys.map((k, i) => [k, s.weights[i]])); whatRes = null;
      main.querySelector("#sliders").innerHTML = sliders(); wireSliders(main);
      main.querySelector("#whatif-stats").innerHTML = whatStats();
      main.querySelector("#whatif-stats").previousElementSibling.querySelector(".chip")?.remove();
      drawRc();
    } else if (b.dataset.a === "equal") { whatIf = Object.fromEntries(s.keys.map((k) => [k, 1 / s.keys.length])); refreshSliders(main); }
    else if (b.dataset.a === "to-targets") {
      try {
        const tot = Object.values(whatIf).reduce((a, c) => a + c, 0);
        const holdings = state.pf.holdings.map((h) => ({ ...h, target_weight: whatIf[h.id] !== undefined ? +(whatIf[h.id] / tot).toFixed(6) : h.target_weight }));
        await savePortfolio({ holdings }, { message: "Targets set — review the trades with ‘Preview rebalance’ (Advanced editing)" });
        localStorage.setItem("mcrisk.advEdit", "1");
        go("portfolio");
      } catch (e) { toast(e.message, true); }
    }
  }));
  main.querySelectorAll("[data-alt]").forEach((b) => b.addEventListener("click", () => {
    const al = state.sens.alternatives[+b.dataset.alt];
    whatIf = Object.fromEntries(state.sens.keys.map((k, i) => [k, al.weights[i]]));
    refreshSliders(main);
    main.querySelector("#sliders").scrollIntoView({ behavior: "smooth", block: "center" });
  }));
}
