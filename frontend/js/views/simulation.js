// Monte Carlo: simulation set-up and the outcome distribution of the latest run.
import { state, runSimulation, staleBar } from "../app.js";
import { esc, money, pct, num, toast, parseNum, fromPctInput, toPctInput, ICONS } from "../util.js";
import { fanChart, histogram, hbars, C } from "../charts.js";

let showPaths = false;
let histMode = "value";

const seg = (s, field, opts, fmt) => `<div class="seg" data-seg="${field}">${opts.map((o) => `<button data-v="${o}" class="${String(s[field]) === String(o) ? "on" : ""}">${fmt ? fmt(o) : o}</button>`).join("")}</div>`;

export function configPanel() {
  const s = state.pf.settings.simulation;
  return `<div class="panel mb" id="sim-config">
    <div class="controls">
      <label class="f">Horizon ${seg(s, "horizon_years", [1, 3, 5, 10], (v) => v + "Y")}</label>
      <label class="f">Simulated paths ${seg(s, "n_sims", [10000, 25000, 50000, 100000], (v) => v / 1000 + "k")}</label>
      <label class="f">Initial investment ($)<input type="text" id="c-init" value="${esc(s.initial_investment ?? "")}" placeholder="current ${money(state.valuation?.total, 0, true)}" style="width:140px"></label>
      <label class="f" title="Positive = contribution, negative = withdrawal; paid monthly">Annual cash flow ($)<input type="text" id="c-flow" value="${esc(s.annual_flow || "")}" placeholder="+ add / − withdraw" style="width:150px"></label>
      <label class="f">Target return (% p.a.)<input type="text" id="c-target" value="${esc(toPctInput(s.target_return))}" placeholder="e.g. 7" style="width:96px"></label>
      <span class="grow"></span>
      <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px">
        <span class="chip warn hidden" id="cfg-dirty">Settings changed — run to update</span>
        <button class="btn primary lg" data-a="run" data-magnetic ${state.simBusy ? "disabled" : ""}><span class="mag-label">${ICONS.play} Run simulation</span></button>
      </div>
    </div>
    <details class="x"><summary><span class="chev">${ICONS.chevRight}</span>More settings
      <span class="hint">${esc({ none: "buy & hold", monthly: "monthly rebalance", quarterly: "quarterly rebalance", annual: "annual rebalance" }[s.rebalance])} · ${s.distribution === "normal" ? "normal shocks" : `Student-t ν=${esc(s.t_df)}`} · seed ${esc(s.seed)}${s.antithetic ? " · antithetic" : ""}</span></summary>
      <div class="xb"><div class="form-row" style="gap:var(--s5)">
        <label class="f">Rebalancing<select id="c-rebal">${["none", "monthly", "quarterly", "annual"].map((r) => `<option value="${r}" ${s.rebalance === r ? "selected" : ""}>${{ none: "None (buy & hold)", monthly: "Monthly", quarterly: "Quarterly", annual: "Annual" }[r]}</option>`).join("")}</select></label>
        <label class="f">Return distribution<select id="c-dist"><option value="normal" ${s.distribution === "normal" ? "selected" : ""}>Multivariate normal (GBM)</option><option value="student_t" ${s.distribution === "student_t" ? "selected" : ""}>Multivariate Student-t (fat tails)</option></select></label>
        <label class="f ${s.distribution === "student_t" ? "" : "hidden"}" id="c-df-wrap">Degrees of freedom ν<input type="text" id="c-df" value="${esc(s.t_df)}" style="width:90px"><span class="h">Lower = fatter tails; variance matched</span></label>
        <label class="f">Random seed<div style="display:flex;gap:6px"><input type="text" id="c-seed" value="${esc(s.seed)}" style="width:130px"><button class="btn icon" data-a="dice" title="New random seed">${ICONS.refresh}</button></div><span class="h">Same seed + inputs ⇒ identical results</span></label>
        <label class="switch-row" style="align-self:center"><input type="checkbox" id="c-anti" ${s.antithetic ? "checked" : ""}> Antithetic variates (variance reduction)</label>
      </div></div></details>
  </div>`;
}

export function readConfig(main) {
  const s = { ...state.pf.settings.simulation };
  main.querySelectorAll("[data-seg] button.on").forEach((b) => {
    const f = b.parentElement.dataset.seg;
    if (f in s) s[f] = +b.dataset.v;
  });
  const init = parseNum(main.querySelector("#c-init").value);
  if (init !== null && init <= 0) throw new Error("Initial investment must be positive");
  s.initial_investment = init;
  s.annual_flow = parseNum(main.querySelector("#c-flow").value) || 0;
  s.target_return = fromPctInput(main.querySelector("#c-target").value);
  s.rebalance = main.querySelector("#c-rebal").value;
  s.distribution = main.querySelector("#c-dist").value;
  s.t_df = parseNum(main.querySelector("#c-df").value) || 6;
  if (s.distribution === "student_t" && (s.t_df < 2.5 || s.t_df > 100)) throw new Error("Degrees of freedom must be between 2.5 and 100");
  const seed = parseNum(main.querySelector("#c-seed").value);
  if (seed === null || seed < 0 || seed >= 2 ** 32 || !Number.isInteger(seed)) throw new Error("Seed must be an integer between 0 and 4294967295");
  s.seed = seed;
  s.antithetic = main.querySelector("#c-anti").checked;
  return s;
}

export function wireConfig(main) {
  const cfg = main.querySelector("#sim-config");
  const markDirty = () => {
    let changed = false;
    try { changed = JSON.stringify(readConfig(main)) !== JSON.stringify(state.sim ? { ...state.pf.settings.simulation, ...pickCfg(state.sim.config) } : state.pf.settings.simulation); }
    catch { changed = true; }
    main.querySelector("#cfg-dirty")?.classList.toggle("hidden", !changed || !state.sim);
  };
  cfg.querySelectorAll("[data-seg] button").forEach((b) => b.addEventListener("click", () => {
    b.parentElement.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    markDirty();
  }));
  cfg.querySelectorAll("input, select").forEach((el) => el.addEventListener("change", markDirty));
  main.querySelector("#c-dist").addEventListener("change", (e) => main.querySelector("#c-df-wrap").classList.toggle("hidden", e.target.value !== "student_t"));
  main.querySelector('[data-a="dice"]').addEventListener("click", (e) => {
    e.preventDefault();
    main.querySelector("#c-seed").value = Math.floor(Math.random() * 2 ** 31);
    markDirty();
  });
  main.querySelector('[data-a="run"]').addEventListener("click", async () => {
    try {
      state.pf.settings.simulation = readConfig(main);
      await runSimulation();
    } catch (e) { toast(e.message, true); }
  });
  markDirty();
}
function pickCfg(c) {
  const out = {};
  Object.keys(state.pf.settings.simulation).forEach((k) => { if (k in c) out[k] = c[k]; });
  return out;
}

/** Kept for other views: the sticky "outdated" banner. */
export const staleBanner = () => staleBar();

export function render(main) {
  const r = state.sim;
  main.innerHTML = `
  <div class="view-head"><div class="titles"><span class="eyebrow">Monte Carlo</span><h1>Projected outcomes</h1>
    <span class="sub">What could the portfolio realistically be worth${r ? ` in ${r.config.horizon_years} year${r.config.horizon_years > 1 ? "s" : ""}` : ""}?</span></div></div>
  ${staleBar()}
  ${configPanel()}
  <div id="sim-results">${r ? results(r) : `<div class="panel"><div class="empty"><div class="ill">${ICONS.simulation}</div><h3>No simulation yet</h3>
    <p>Choose a horizon and number of paths, then run the simulation. Return, volatility and correlation inputs come from the Assumptions page.</p></div></div>`}</div>`;
  wireConfig(main);
  if (r) draw(r, main);
}

const ring = (p, color) => {
  const c = 2 * Math.PI * 31;
  return `<div class="ring"><svg viewBox="0 0 74 74"><circle cx="37" cy="37" r="31" fill="none" stroke="var(--surface-3)" stroke-width="7"/>
    <circle cx="37" cy="37" r="31" fill="none" stroke="${color}" stroke-width="7" stroke-linecap="round" stroke-dasharray="${(c * Math.min(Math.max(p, 0), 1)).toFixed(1)} ${c.toFixed(1)}"/></svg>
    <span class="lbl">${pct(p, 0)}</span></div>`;
};

function results(r) {
  const o = r.outcome;
  const T = r.config.horizon_years;
  const p = Object.fromEntries(o.percentiles.map((x) => [x.pct, x]));
  const invested = o.net_invested;
  const flows = Math.abs(invested - o.initial_value) > 1;
  const lossCol = o.prob_loss.p > 0.2 ? "var(--neg)" : o.prob_loss.p > 0.1 ? "var(--warn)" : "var(--pos)";
  const odds = { 5: "1 in 20 chance of ending below", 25: "1 in 4 chance of ending below", 50: "Even odds above or below", 75: "1 in 4 chance of ending above", 95: "1 in 20 chance of ending above" };
  const pcol = { 5: "var(--neg)", 25: "var(--warn)", 50: "var(--accent)", 75: "var(--accent-2)", 95: "var(--pos)" };
  return `
  ${r.assumptions.warnings.length ? `<div class="alert warn">${ICONS.alert}<div class="grow">${r.assumptions.warnings.map(esc).join("<br>")}</div></div>` : ""}
  <div class="prob-hero mb">
    <div class="kpi" style="display:flex;gap:18px;align-items:center">${ring(o.prob_loss.p, lossCol)}
      <div style="min-width:0"><div class="k">Probability of capital loss</div><div class="v" style="font-size:24px">${pct(o.prob_loss.p, 1)}</div>
      <div class="s">ends below ${flows ? "net capital invested" : "initial value"} ${money(invested, 0, true)} after ${T}y · ±${pct(o.prob_loss.se * 1.96, 1)}</div></div></div>
    <div class="kpi" style="display:flex;gap:18px;align-items:center">${o.prob_target ? ring(o.prob_target.p, "var(--accent)") : ring(0, "var(--accent)")}
      <div style="min-width:0"><div class="k">Probability of reaching target</div><div class="v" style="font-size:24px">${o.prob_target ? pct(o.prob_target.p, 1) : "–"}</div>
      <div class="s">${o.prob_target ? `≥ ${pct(o.target_return, 1)} p.a. time-weighted · ±${pct(o.prob_target.se * 1.96, 1)}` : "set a target return above to estimate"}</div></div></div>
  </div>
  <div class="kpis">
    <div class="kpi"><div class="k">Median value</div><div class="v">${money(o.median, 0, true)}</div><div class="s"><span class="chip ${o.median_cagr >= 0 ? "pos" : "neg"}">${pct(o.median_cagr, 1, true)} p.a.</span>typical outcome</div></div>
    <div class="kpi"><div class="k">Expected value (mean)</div><div class="v">${money(o.mean, 0, true)}</div><div class="s">± ${money(o.mean_se, 0, true)} MC s.e. · ${pct(o.cagr_of_mean, 1)} p.a.</div></div>
    <div class="kpi"><div class="k">P(beat S&amp;P 500)</div><div class="v">${o.prob_outperform_benchmark ? pct(o.prob_outperform_benchmark.p, 1) : "n/a"}</div><div class="s">${o.benchmark ? "S&P median " + pct(o.benchmark.median_cagr, 1) + " p.a." : "benchmark unavailable"}</div></div>
    <div class="kpi"><div class="k">Likely range (P5 – P95)</div><div class="v" style="font-size:22px">${money(p[5].value, 0, true)} – ${money(p[95].value, 0, true)}</div><div class="s">90% of simulated outcomes</div></div>
  </div>

  <div class="panel mb"><div class="ph"><h2>Projected portfolio value</h2><span class="hint">${r.config.n_sims.toLocaleString()} paths · month-end · nominal USD · hover for any month</span><span class="spacer"></span>
    <label class="switch-row"><input type="checkbox" id="show-paths" ${showPaths ? "checked" : ""}> Show ${Math.min(200, r.sample_paths?.length || 200)} sample paths</label></div>
    <div class="pb"><div id="fan" class="chart tall"></div></div></div>

  <div class="section-title"><h2>Outcomes after ${T} year${T > 1 ? "s" : ""}</h2><span class="hint">percentiles of terminal value</span></div>
  <div class="pct-cards">${[5, 25, 50, 75, 95].map((k) => `<div class="pct-card ${k === 50 ? "med" : ""}" style="--c:${pcol[k]}">
    <div class="p"><span>${k === 50 ? "Median" : "P" + k}</span><span class="muted">${k}th</span></div>
    <div class="v">${money(p[k].value, 0, true)}</div>
    <div class="s"><span class="${p[k].total_return < 0 ? "neg" : "pos"}">${pct(p[k].total_return, 1, true)}</span><span class="muted">${pct(p[k].cagr, 1, true)} p.a.</span></div>
    <div class="odds">${odds[k]}</div></div>`).join("")}</div>

  <div class="grid g2 mb">
    <div class="panel"><div class="ph"><h2>Distribution of outcomes</h2><span class="spacer"></span>
      <div class="seg" id="hist-mode"><button data-v="value" class="${histMode === "value" ? "on" : ""}">Value</button><button data-v="cagr" class="${histMode === "cagr" ? "on" : ""}">Ann. return</button></div></div>
      <div class="pb"><div id="hist" class="chart"></div>
      <p class="note">Red bars are losing outcomes (below ${histMode === "value" ? (flows ? "net capital invested" : "the initial value") : "0%"}). Tails beyond P0.2/P99.8 are folded into the end bins.</p></div></div>
    <div class="panel"><div class="ph"><h2>Probability of achieving a return</h2><span class="hint">annualised, time-weighted, after ${T}y</span></div>
      <div class="pb"><div id="probs" class="chart"></div></div></div>
  </div>

  <div class="grid g2 mb">
    <div class="panel"><div class="ph"><h2>Outcome summary</h2></div><div class="pb">
      <dl class="kv">
        <dt>Initial investment</dt><dd>${money(o.initial_value)}</dd>
        ${flows ? `<dt>Net capital invested (incl. flows)</dt><dd>${money(invested)}</dd>` : ""}
        <dt>Expected (mean) value</dt><dd>${money(o.mean)}</dd>
        <dt>Median value</dt><dd>${money(o.median)}</dd>
        <dt>Worst / best path</dt><dd>${money(o.min, 0, true)} / ${money(o.max, 0, true)}</dd>
        <dt>Standard deviation of value</dt><dd>${money(o.std, 0, true)}</dd>
        <dt>P(gain) / P(loss)</dt><dd>${pct(o.prob_gain.p)} / ${pct(o.prob_loss.p)}</dd>
        <dt>P(time-weighted return &lt; 0)</dt><dd>${pct(o.prob_twr_loss.p)}</dd>
        ${o.prob_depletion.p > 0 ? `<dt class="neg">P(portfolio depleted)</dt><dd class="neg">${pct(o.prob_depletion.p, 2)}</dd>` : ""}
        <dt>Annualised return of mean outcome</dt><dd>${pct(o.cagr_of_mean, 2)}</dd>
        <dt>Median annualised return</dt><dd>${pct(o.median_cagr, 2)}</dd>
        <dt>Mean of annualised returns</dt><dd>${pct(o.mean_cagr, 2)}</dd>
        ${o.benchmark ? `<dt>Excess vs S&amp;P 500 (P25 / P50 / P75)</dt><dd>${pct(o.benchmark.excess_cagr_percentiles["25"], 1, true)} / ${pct(o.benchmark.excess_cagr_percentiles["50"], 1, true)} / ${pct(o.benchmark.excess_cagr_percentiles["75"], 1, true)}</dd>` : ""}
      </dl>
      <p class="note" style="margin-top:14px">The mean exceeds the median because compounding makes outcomes right-skewed; the median is the more typical result.
      Probabilities carry Monte Carlo error of about ±${pct(Math.sqrt(0.25 / r.config.n_sims) * 2, 2)} (95%, worst case).</p></div></div>
    <div class="panel"><div class="ph"><h2>Engine validation</h2><span class="hint">simulation vs closed form</span></div><div class="pb">
      <dl class="kv">
        <dt>Closed-form E[V<sub>T</sub>]</dt><dd>${r.diagnostics.analytic_expected_value !== undefined ? money(r.diagnostics.analytic_expected_value) : "n/a (withdrawals)"}</dd>
        <dt>Simulated mean</dt><dd>${money(o.mean)}</dd>
        <dt>Difference (z-score)</dt><dd>${r.diagnostics.z_score !== undefined ? `${pct(r.diagnostics.relative_error, 3, true)} (z = ${num(r.diagnostics.z_score)})` : "–"}</dd>
        <dt>Max correlation error (step 1)</dt><dd>${num(r.diagnostics.max_corr_error_step1, 4)}</dd>
        <dt>Ex-ante vol / simulated vol</dt><dd>${pct(r.ex_ante.volatility, 2)} / ${pct(r.risk.annual_volatility, 2)}</dd>
        <dt>Run</dt><dd>${esc(r.run_id || "")} · ${num(r.elapsed_seconds, 2)}s</dd>
      </dl>${r.diagnostics.note ? `<p class="note">${esc(r.diagnostics.note)}</p>` : ""}</div>
      <details class="x"><summary><span class="chev">${ICONS.chevRight}</span>Methodology</summary><div class="xb note" style="margin:0">
      Each holding follows geometric Brownian motion with ${r.config.distribution === "normal" ? "multivariate normal" : `multivariate Student-t (ν=${r.config.t_df})`} shocks stepped monthly.
      Correlated shocks are generated with the Cholesky factor of the correlation matrix, so co-movement between holdings — and with the
      jointly simulated S&amp;P 500 — is preserved. Holdings drift between ${r.config.rebalance === "none" ? "(no) rebalancing dates" : r.config.rebalance + " rebalancing dates"};
      contributions are invested at current weights and withdrawals taken pro rata. Return statistics use a time-weighted index that excludes cash flows;
      dollar figures include them. No fees, taxes or transaction costs. Expected returns: ${esc({ historical: "historical only", forward: "forward-looking (rf + β × ERP " + pct(r.assumptions.market.equity_risk_premium, 2) + ")", blend: pct(r.assumptions.market.blend_weight, 0) + " historical / " + pct(1 - r.assumptions.market.blend_weight, 0) + " forward-looking blend", reliability: "reliability-weighted blend (τ " + pct(r.assumptions.market.prior_uncertainty, 1) + ", ERP " + pct(r.assumptions.market.equity_risk_premium, 2) + ")", capm: "forward-looking" }[r.assumptions.market.method || r.assumptions.settings.return_method] || "")} — assumptions, not forecasts.
      Estimation window ${esc(r.assumptions.window.start)} → ${esc(r.assumptions.window.end)},
      risk-free ${pct(r.assumptions.risk_free.value, 2)}. Market data: ${esc(r.data.source)}, as of ${esc(r.data.as_of)}.</div></details></div>
  </div>`;
}

function draw(r, main) {
  fanChart(document.getElementById("fan"), r, { showPaths });
  drawHist(r);
  const o = r.outcome;
  const th = o.prob_thresholds;
  const hi = th.findIndex((t) => o.target_return !== null && Math.abs(t.threshold - o.target_return) < 1e-9);
  hbars(document.getElementById("probs"), th.map((t, i) => ({ name: i === hi ? `≥ ${pct(t.threshold, 1)} (target)` : `≥ ${pct(t.threshold, 0)} p.a.`, value: t.p, color: i === hi ? C.orange : C.blue })),
    { max: 1, fmt: (v) => pct(v, 1), rowH: 28, tooltip: (p) => `P(annualised return ${esc(p.name)})<br><b>${pct(p.value, 2)}</b>` });
  main.querySelector("#show-paths").addEventListener("change", (e) => { showPaths = e.target.checked; fanChart(document.getElementById("fan"), r, { showPaths }); });
  main.querySelectorAll("#hist-mode button").forEach((b) => b.addEventListener("click", () => {
    histMode = b.dataset.v;
    main.querySelectorAll("#hist-mode button").forEach((x) => x.classList.toggle("on", x === b));
    drawHist(r);
    const n = b.closest(".panel").querySelector(".note");
    n.textContent = `Red bars are losing outcomes (below ${histMode === "value" ? (Math.abs(o.net_invested - o.initial_value) > 1 ? "net capital invested" : "the initial value") : "0%"}). Tails beyond P0.2/P99.8 are folded into the end bins.`;
  }));
}

function drawHist(r) {
  const o = r.outcome;
  const p = Object.fromEntries(o.percentiles.map((x) => [x.pct, x]));
  if (histMode === "value") {
    histogram(document.getElementById("hist"), o.histogram_value, {
      marks: [{ label: "P5", value: p[5].value, color: C.red }, { label: "Median", value: o.median, color: C.text }, { label: "P95", value: p[95].value, color: C.text2 }],
      splitAt: o.net_invested, xLabel: `Portfolio value after ${r.config.horizon_years}y`,
    });
  } else {
    histogram(document.getElementById("hist"), o.histogram_cagr, {
      fmt: (v) => pct(v, 0),
      marks: [{ label: "P5", value: p[5].cagr, color: C.red }, { label: "Median", value: o.median_cagr, color: C.text }, { label: "P95", value: p[95].cagr, color: C.text2 }],
      splitAt: 0, xLabel: "Annualised time-weighted return",
    });
  }
}
