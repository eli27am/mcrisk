// 02 · Assumptions: estimation settings, per-asset return/vol (historical vs user), correlation matrix.
import { state, saveAssumptions, savePortfolio } from "../app.js";
import { esc, money, pct, num, toast, modal, fromPctInput, toPctInput, parseNum, SRC_BADGE, FLAG_TEXT, ICONS, alertBox, logo } from "../util.js";
import { corrHeatmap } from "../charts.js";

export function render(main) {
  const a = state.pf.settings.assumptions;
  const e = state.estimates;
  main.innerHTML = `
  <div class="view-head"><div class="titles"><span class="eyebrow">Assumptions</span><h1>Simulation assumptions</h1><span class="sub">What the engine assumes about each holding — and where each number comes from</span></div></div>
  <div class="alert info">${ICONS.info}<div class="grow">Every expected return below is an <b>assumption</b>, not a prediction. <span class="badge hist">hist</span> = measured from actual provider prices
    (statistically noisy: the ± figure is one standard error of the annualised mean, often as large as the estimate).
    <span class="badge model">fwd</span> = forward-looking equilibrium estimate built from <i>your</i> equity-risk-premium assumption and each holding's historical beta.
    <span class="badge model">blend</span> = fixed-weight mix of the two. <span class="badge model">rel</span> = reliability-weighted mix, trusting history less where its standard error is large. <span class="badge user">user</span> = your own override, which always takes precedence.</div></div>
  ${state.estError ? alertBox("err", esc(state.estError)) : ""}
  ${e && e.warnings.length ? alertBox("warn", `<b>Estimation warnings</b><ul>${e.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>`) : ""}
  ${e && !e.ready ? alertBox("err", "Some holdings lack the inputs the simulation needs (see flags below). Enter an expected return and volatility for them.") : ""}

  ${methodPanel(a, e)}

  <div class="panel mb"><div class="ph"><h2>Estimation settings</h2><span class="spacer"></span><button class="btn primary sm" data-a="apply">Apply settings</button></div>
    <div class="pb"><div class="form-grid">
      <label class="f">Look-back window<select id="s-lookback">${[1, 3, 5, 10, 15, 20].map((y) => `<option value="${y}" ${+a.lookback_years === y ? "selected" : ""}>${y} years</option>`).join("")}</select></label>
      <label class="f">Return frequency<select id="s-freq">${["daily", "weekly", "monthly"].map((f) => `<option ${a.frequency === f ? "selected" : ""}>${f}</option>`).join("")}</select>
        <span class="h">Weekly reduces non-synchronous-close bias</span></label>
      <label class="f">Risk-free rate (%)<input type="text" id="s-rf" value="${esc(toPctInput(a.risk_free))}" placeholder="${e?.risk_free?.market?.value != null ? "^IRX " + pct(e.risk_free.market.value, 2) : "blank = ^IRX"}">
        <span class="h">${e?.risk_free?.market?.as_of ? "^IRX as of " + esc(e.risk_free.market.as_of) : ""}</span></label>
      <label class="f">Cash return (%)<input type="text" id="s-cash" value="${esc(toPctInput(a.cash_return))}" placeholder="blank = risk-free"></label>
      <label class="f">Correlation shrinkage (%)<input type="text" id="s-shrink" value="${toPctInput(a.correlation_shrinkage, 0)}">
        <span class="h">Toward the average correlation</span></label>
    </div></div></div>

  <div class="panel mb"><div class="ph"><h2>Per-holding assumptions</h2>
    <span class="hint">${e ? `Window ${esc(e.window.start)} → ${esc(e.window.end)} · ${esc(e.window.frequency)} log returns · dividend-adjusted` : ""}</span><span class="spacer"></span>
    <button class="btn sm" data-a="clear-overrides" data-hold="Hold to clear every override" title="Hold to clear">Clear all overrides</button><button class="btn primary sm" data-a="save-overrides">Save overrides</button></div>
    <div class="tbl-wrap">${e ? assetTable(e) : `<div class="empty">Add holdings to see estimates.</div>`}</div>
    <div class="pb note" style="margin:0">Expected return = arithmetic expected annual return E[V₁/V₀] − 1. Historical: exp(g + σ²/2) − 1 where g is the annualised mean log return.
    The simulator uses log drift ln(1+m) − σ²/2 so that each holding's simulated expected growth equals its stated expected return. Leave an override blank to use the method shown.</div>
  </div>

  <div class="grid g-main-side">
    <div class="panel"><div class="ph"><h2>Correlation matrix</h2><span class="hint">click a cell to override a pairwise correlation</span></div>
      <div class="pb"><div id="corr-chart" class="chart"></div></div></div>
    <div class="panel"><div class="ph"><h2>Matrix diagnostics</h2></div><div class="pb">${e ? diagnostics(e) : ""}</div></div>
  </div>`;

  if (e) {
    const n = e.keys.length;
    const labels = e.assets.map((x) => x.label).concat(e.benchmark ? ["S&P 500"] : []);
    const m = e.benchmark ? e.correlation : e.correlation.slice(0, n).map((r) => r.slice(0, n));
    const src = e.benchmark ? e.correlation_source : e.correlation_source.slice(0, n).map((r) => r.slice(0, n));
    corrHeatmap(document.getElementById("corr-chart"), labels, m, { sources: src, onClick: (i, j) => editCorr(i, j, labels, e) });
  }
  wire(main);
}

function methodPanel(a, e) {
  const m = e?.market;
  const rf = e?.risk_free?.value;
  const w = a.blend_weight;
  const opt = (id, label, sub) => `<button data-method="${id}" class="${a.return_method === id ? "on" : ""}" style="height:auto;padding:9px 16px;text-align:left">
    <div style="font-size:13.5px;font-weight:600">${label}</div><div style="font-size:12px;opacity:.72;font-weight:450">${sub}</div></button>`;
  const eq = m ? `
    <table class="t compact" style="margin-top:18px"><thead><tr><th>S&amp;P 500 expected return</th><th class="n">Value</th><th>Built from</th><th>Nature</th></tr></thead><tbody>
      <tr class="${m.method === "historical" ? "" : ""}"><td class="l">Historical</td><td class="n">${pct(m.historical)}</td>
        <td class="l muted">mean of actual SPY returns, ${esc(e.window.start)} → ${esc(e.window.end)}${e.benchmark ? ` (± ${pct(e.benchmark.historical.mean_std_error)} s.e.)` : ""}</td><td><span class="badge hist">data</span></td></tr>
      <tr><td class="l">Forward-looking</td><td class="n">${pct(m.forward)}</td>
        <td class="l muted">${m.forward_source === "user market return" ? "your explicit market return" : `risk-free ${pct(rf, 2)} + equity risk premium ${pct(m.equity_risk_premium, 2)}`}</td><td><span class="badge user">assumption</span></td></tr>
      <tr><td class="l">Blended</td><td class="n">${m.historical != null ? pct(w * m.historical + (1 - w) * m.forward) : "–"}</td>
        <td class="l muted">${pct(w, 0)} × historical + ${pct(1 - w, 0)} × forward-looking</td><td><span class="badge model">mix</span></td></tr>
      ${e.benchmark ? `<tr><td class="l">Reliability-weighted</td><td class="n">${pct(e.benchmark.er_components.reliability)}</td>
        <td class="l muted">${pct(e.benchmark.er_components.reliability_weight, 0)} × historical (s.e. ${pct(e.benchmark.er_components.historical_se)}) + ${pct(1 - e.benchmark.er_components.reliability_weight, 0)} × forward-looking (τ = ${pct(m.prior_uncertainty, 1)})</td><td><span class="badge model">mix</span></td></tr>` : ""}
    </tbody></table>
    <details class="x" style="margin:14px -20px -20px"><summary><span class="chev">${ICONS.chevRight}</span>How the estimates are built</summary><div class="xb">
    <p class="note" style="margin:0">Each holding's forward-looking estimate = risk-free + β × equity risk premium (CAPM equilibrium), using its historical β to the S&amp;P 500.
    This anchors expectations to a market-wide premium instead of extrapolating one holding's past performance — but it inherits the uncertainty of the premium assumption
    and of the β estimate, and ignores valuation, growth and company-specific views. The benchmark is always built with the same method, so comparisons are like-for-like.</p>
    <p class="note" style="margin:6px 0 0"><b>Reliability-weighted:</b> treats the forward-looking estimate as a prior with uncertainty τ and the historical mean as evidence with
    standard error s.e.; the weight on history is τ² ÷ (τ² + s.e.²). A short or volatile history (large s.e.) is pulled strongly toward the forward-looking estimate;
    a long, stable one keeps more of its own record. τ is your judgement of how far true expected returns can stray from the equilibrium estimate — larger τ trusts history more.</p></div></details>` : "";
  return `<div class="panel mb"><div class="ph"><h2>Expected-return methodology</h2><span class="hint">Applies to every listed holding without a user override</span><span class="spacer"></span>
      <button class="btn primary sm" data-a="apply">Apply</button></div>
    <div class="pb">
      <div class="form-row" style="align-items:flex-end;gap:var(--s5)">
        <div class="seg lg" id="method-seg">${opt("historical", "Historical only", "extrapolates past returns")}${opt("forward", "Forward-looking only", "rf + β × ERP assumption")}${opt("blend", "Blended", "default · fixed weight")}${opt("reliability", "Reliability-weighted", "weight set by history's s.e.")}</div>
        <label class="f" style="min-width:220px">Weight on historical: <b id="blend-lbl" style="color:var(--text)">${pct(w, 0)} hist / ${pct(1 - w, 0)} forward</b>
          <input type="range" id="s-blend" min="0" max="100" step="5" value="${Math.round(w * 100)}" ${a.return_method === "blend" ? "" : "disabled"}></label>
        <label class="f">Forward-estimate uncertainty τ (%)<input type="text" id="s-tau" value="${esc(toPctInput(a.prior_uncertainty ?? 0.05, 2))}" style="width:110px" ${a.return_method === "reliability" ? "" : "disabled"}>
          <span class="h">Assumption · reliability method</span></label>
        <label class="f">Equity risk premium (%)<input type="text" id="s-erp" value="${esc(toPctInput(a.equity_risk_premium ?? 0.05, 2))}" style="width:110px">
          <span class="h">Assumption · over risk-free</span></label>
        <label class="f">Explicit market return (%)<input type="text" id="s-mkt" value="${esc(toPctInput(a.market_return))}" placeholder="blank = rf + ERP" style="width:130px">
          <span class="h">Optional · replaces rf + ERP</span></label>
      </div>
      ${eq}
    </div></div>`;
}

function assetTable(e) {
  const method = e.market.method;
  const sel = (m) => (m === method ? "sel" : "");
  const rows = e.assets.map((x) => {
    const h = state.pf.holdings.find((hh) => hh.id === x.key) || {};
    const hist = x.historical && x.historical.expected_return !== undefined ? x.historical : null;
    const listed = x.kind === "market";
    const flags = x.flags.map((f) => `<span class="badge ${["needs_input", "insufficient_history", "no_price_history", "invalid_return", "invalid_volatility"].includes(f) ? "err" : "flag"}" title="${esc(FLAG_TEXT[f] || f)}">${esc(f.replace(/_/g, " "))}</span>`).join(" ");
    return `<tr data-k="${esc(x.key)}">
      <td class="l"><div class="who">${logo(state.valuation?.rows.find((r) => r.key === x.key) || { label: x.label, kind: x.kind }, "sm")}<div><div class="t1">${esc(x.label)}</div><div class="t2" style="max-width:170px">${esc(x.name || "")}</div></div></div></td>
      <td class="n">${pct(x.weight, 1)}</td>
      <td class="n">${hist ? hist.n_obs : x.historical?.n_obs ?? "–"}<div class="t2">${hist ? num(hist.years, 1) + "y" : ""}</div></td>
      <td class="n ${sel("historical")}" title="${hist ? "historical CAGR " + pct(hist.cagr) : ""}">${hist ? pct(hist.expected_return) : "–"}<div class="t2">${hist ? "± " + pct(hist.mean_std_error) : ""}</div></td>
      <td class="n">${hist ? pct(hist.volatility) : "–"}</td>
      <td class="n">${num(x.beta)}</td>
      <td class="n ${sel("forward")}">${pct(x.er_components?.forward)}</td>
      <td class="n ${sel("blend")}">${pct(x.er_components?.blend)}</td>
      <td class="n ${sel("reliability")}">${pct(x.er_components?.reliability)}<div class="t2">${x.er_components?.reliability_weight != null ? "w " + pct(x.er_components.reliability_weight, 0) : ""}</div></td>
      <td class="n"><b>${pct(x.expected_return)}</b> ${SRC_BADGE[x.er_source] || ""}</td>
      <td>${listed ? `<input class="cell sm ${h.er_override != null ? "user" : ""}" data-f="er_override" value="${esc(toPctInput(h.er_override))}" placeholder="%">` : `<span class="muted">${x.kind === "cash" ? "cash rate" : "manual"}</span>`}</td>
      <td class="n"><b>${pct(x.volatility)}</b> ${SRC_BADGE[x.vol_source] || ""}</td>
      <td>${listed ? `<input class="cell sm ${h.vol_override != null ? "user" : ""}" data-f="vol_override" value="${esc(toPctInput(h.vol_override))}" placeholder="%">` : ""}</td>
      <td class="l">${flags}</td></tr>`;
  }).join("");
  const b = e.benchmark;
  const brow = b ? `<tr class="total"><td class="l"><div class="t1">S&amp;P 500</div><div class="t2">Benchmark (SPY)</div></td><td></td>
    <td class="n">${b.historical.n_obs}</td><td class="n ${sel("historical")}">${pct(b.historical.expected_return)}<div class="t2">± ${pct(b.historical.mean_std_error)}</div></td>
    <td class="n">${pct(b.historical.volatility)}</td><td class="n">1.00</td><td class="n ${sel("forward")}">${pct(b.er_components.forward)}</td><td class="n ${sel("blend")}">${pct(b.er_components.blend)}</td><td class="n ${sel("reliability")}">${pct(b.er_components.reliability)}<div class="t2">w ${pct(b.er_components.reliability_weight, 0)}</div></td>
    <td class="n"><b>${pct(b.expected_return)}</b> ${SRC_BADGE[b.er_source] || ""}</td><td></td><td class="n"><b>${pct(b.volatility)}</b> ${SRC_BADGE.historical}</td><td></td><td></td></tr>` : "";
  return `<table class="t"><thead><tr><th>Holding</th><th class="n">Weight</th><th class="n">Obs.</th><th class="n">Historical E[R]</th><th class="n">Hist. vol</th><th class="n">β (hist.)</th><th class="n">Forward E[R]</th><th class="n">Blended ${pct(e.market.blend_weight, 0)}/${pct(1 - e.market.blend_weight, 0)}</th><th class="n" title="weight on history shown below each value">Reliability-wtd</th>
    <th class="n">Used E[R]</th><th>Override</th><th class="n">Used vol</th><th>Override</th><th>Flags</th></tr></thead><tbody>${rows}${brow}</tbody></table>`;
}

function diagnostics(e) {
  const d = e.correlation_diagnostics;
  const ov = Object.entries(e.correlation_overrides_applied || {});
  const lab = (k) => (k === "__bench__" ? "S&P 500" : e.assets.find((a) => a.key === k)?.label || k);
  const counts = {};
  const n = e.correlation_source.length;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) counts[e.correlation_source[i][j]] = (counts[e.correlation_source[i][j]] || 0) + 1;
  return `<dl class="kv">
    <dt>Matrix size (stochastic)</dt><dd>${d.size}</dd>
    <dt>Min eigenvalue</dt><dd>${num(d.min_eigenvalue_before, 4)}</dd>
    <dt>Positive definite</dt><dd>${d.repaired ? '<span class="neg">no → repaired</span>' : '<span class="pos">yes</span>'}</dd>
    ${d.repaired ? `<dt>Max adjustment</dt><dd>${num(d.max_abs_adjustment, 4)}</dd>` : ""}
    <dt>Shrinkage</dt><dd>${pct(e.settings.correlation_shrinkage, 0)}</dd>
  </dl>
  <h3 style="font-size:13px;color:var(--text-2);margin:20px 0 8px;font-weight:600">Pair sources</h3>
  <dl class="kv">${Object.entries(counts).map(([k, v]) => `<dt>${esc({ historical: "Historical estimate", factor: "Single-index implied", user: "User override", cash: "Cash (zero)", missing: "Unknown → 0" }[k] || k)}</dt><dd>${v}</dd>`).join("")}</dl>
  <h3 style="font-size:13px;color:var(--text-2);margin:20px 0 8px;font-weight:600">Overrides</h3>
  ${ov.length ? `<table class="t compact">${ov.map(([k, v]) => `<tr><td class="l">${esc(k.split("|").map(lab).join(" × "))}</td><td class="n">${num(v, 2)}</td><td><button class="icon-btn" data-a="rm-corr" data-k="${esc(k)}" title="Remove override">${ICONS.x}</button></td></tr>`).join("")}</table>` : `<p class="note">None. Invalid combinations of overrides are automatically repaired to the nearest valid correlation matrix (Higham 2002), and the adjustment is reported here.</p>`}`;
}

function editCorr(i, j, labels, e) {
  if (i === j) return;
  const keys = e.keys.concat(["__bench__"]);
  const ka = keys[i], kb = keys[j];
  const kind = (k) => e.assets.find((a) => a.key === k)?.kind;
  if (kind(ka) === "cash" || kind(kb) === "cash") { toast("Cash has zero volatility; its correlation is irrelevant", true); return; }
  const cur = e.correlation[i][j];
  const pair = [ka, kb].join("|");
  const rev = [kb, ka].join("|");
  modal(`<h3>Correlation: ${esc(labels[i])} × ${esc(labels[j])}</h3>
    <p class="explain">Current value ${num(cur, 3)} (${esc(e.correlation_source[i][j])}). Enter a forward-looking correlation between −1 and 1.</p>
    <label class="f">Correlation<input type="text" id="c-val" value="${num(cur, 2).replace("\u2212", "-")}"></label>
    <div class="actions"><button class="btn" data-close>Cancel</button><button class="btn" id="c-clear">Use estimate</button><button class="btn primary" id="c-ok">Apply override</button></div>`,
  (card, close) => {
    const ov = { ...(state.pf.correlation_overrides || {}) };
    card.querySelector("#c-ok").onclick = async () => {
      const v = parseNum(card.querySelector("#c-val").value.replace("\u2212", "-"));
      if (v === null || v < -1 || v > 1) { toast("Correlation must be between −1 and 1", true); return; }
      delete ov[rev]; ov[pair] = v;
      close();
      await savePortfolio({ correlation_overrides: ov }, { message: "Correlation override applied" });
    };
    card.querySelector("#c-clear").onclick = async () => {
      delete ov[pair]; delete ov[rev];
      close();
      await savePortfolio({ correlation_overrides: ov }, { message: "Override removed" });
    };
  });
}

function wire(main) {
  main.querySelectorAll("[data-method]").forEach((b) => b.addEventListener("click", () => {
    main.querySelectorAll("[data-method]").forEach((x) => x.classList.toggle("on", x === b));
    main.querySelector("#s-blend").disabled = b.dataset.method !== "blend";
    main.querySelector("#s-tau").disabled = b.dataset.method !== "reliability";
    main.querySelector('[data-a="apply"]').click();
  }));
  const sl = main.querySelector("#s-blend");
  sl.addEventListener("input", () => { main.querySelector("#blend-lbl").textContent = `${sl.value}% hist / ${100 - sl.value}% forward`; });
  sl.addEventListener("change", () => main.querySelector('[data-a="apply"]').click());
  main.querySelectorAll("[data-a]").forEach((b) => b.addEventListener("click", async () => {
    const act = b.dataset.a;
    try {
      if (act === "apply") {
        const g = (id) => main.querySelector(id).value;
        const blend = +main.querySelector("#s-blend").value / 100;
        const erp = fromPctInput(g("#s-erp"));
        if (erp === null || erp < -0.05 || erp > 0.15) throw new Error("Equity risk premium must be between −5% and 15%");
        const tau = fromPctInput(g("#s-tau"));
        if (tau === null || tau < 0.005 || tau > 0.5) throw new Error("Forward-estimate uncertainty τ must be between 0.5% and 50%");
        const shrink = fromPctInput(g("#s-shrink"));
        if (blend === null || blend < 0 || blend > 1) throw new Error("Blend weight must be between 0% and 100%");
        if (shrink === null || shrink < 0 || shrink > 1) throw new Error("Shrinkage must be between 0% and 100%");
        await saveAssumptions({ lookback_years: +g("#s-lookback"), frequency: g("#s-freq"), return_method: main.querySelector("[data-method].on")?.dataset.method || state.pf.settings.assumptions.return_method, equity_risk_premium: erp, prior_uncertainty: tau,
          blend_weight: blend, market_return: fromPctInput(g("#s-mkt")), risk_free: fromPctInput(g("#s-rf")),
          cash_return: fromPctInput(g("#s-cash")), correlation_shrinkage: shrink });
        toast("Assumptions updated");
      } else if (act === "save-overrides" || act === "clear-overrides") {
        const holdings = JSON.parse(JSON.stringify(state.pf.holdings));
        holdings.forEach((h) => {
          const tr = main.querySelector(`tr[data-k="${CSS.escape(h.id)}"]`);
          if (act === "clear-overrides") { h.er_override = null; h.vol_override = null; return; }
          if (!tr) return;
          const er = tr.querySelector('[data-f="er_override"]');
          const vol = tr.querySelector('[data-f="vol_override"]');
          if (er) h.er_override = fromPctInput(er.value);
          if (vol) h.vol_override = fromPctInput(vol.value);
          if (h.vol_override !== null && h.vol_override !== undefined && h.vol_override < 0) throw new Error("Volatility cannot be negative");
        });
        await savePortfolio({ holdings }, { message: act === "clear-overrides" ? "Overrides cleared" : "Overrides saved" });
      } else if (act === "rm-corr") {
        const ov = { ...(state.pf.correlation_overrides || {}) };
        delete ov[b.dataset.k];
        await savePortfolio({ correlation_overrides: ov }, { message: "Override removed" });
      }
    } catch (e) { toast(e.message, true); }
  }));
}
