// Stress testing: historical replays vs hypothetical scenarios with editable shocks.
import { state, jumpToHolding } from "../app.js";
import { api, esc, money, pct, toast, fromPctInput, toPctInput, ICONS, alertBox, logo } from "../util.js";
import { hbars, groupedBars, C } from "../charts.js";
import { skeleton } from "../motion.js";

let selected = "gfc";
let result = null;
let bucketEdits = {};     // scenario id -> {bucket: shock}
let holdingEdits = {};    // scenario id -> {key: shock}

async function ensureScenarios() {
  if (!state.scenarios) state.scenarios = await api("/api/stress/scenarios");
  if (!state.stressAll) state.stressAll = await api(`/api/portfolios/${state.pid}/stress/all`, { body: {} });
}

async function runSelected() {
  try {
    result = await api(`/api/portfolios/${state.pid}/stress`, {
      body: { scenario_id: selected, bucket_overrides: bucketEdits[selected] || {}, holding_overrides: holdingEdits[selected] || {} },
    });
    result._pid = state.pid;
  } catch (e) { toast(e.message, true); }
}

function icon(s) {
  const k = (s.id + " " + s.name).toLowerCase();
  if (/gfc|financial|euro|downgrade/.test(k)) return ICONS.bank;
  if (/covid/.test(k)) return ICONS.virus;
  if (/dotcom|tech/.test(k)) return ICONS.chip;
  if (/inflation/.test(k)) return ICONS.flame;
  if (/rate/.test(k)) return ICONS.percent;
  if (/commodity|oil/.test(k)) return ICONS.barrel;
  if (/geopolit/.test(k)) return ICONS.globe;
  if (/recession|sell-off|2018/.test(k)) return ICONS.trendDown;
  if (/custom/.test(k)) return ICONS.sliders;
  return ICONS.activity;
}

export async function render(main) {
  if (!state.valuation?.rows?.length) {
    main.innerHTML = `<div class="view-head"><div class="titles"><span class="eyebrow">Stress Testing</span><h1>Stress tests</h1></div></div><div class="panel"><div class="empty"><h3>Add holdings first</h3></div></div>`;
    return;
  }
  if (!state.scenarios || !state.stressAll) {
    main.innerHTML = skeleton("stress", "Stress tests", "Running all scenarios…");
    try { await ensureScenarios(); } catch (e) { main.innerHTML = alertBox("err", esc(e.message)); return; }
    result = null;
  }
  if (!result || result.id !== selected || result._pid !== state.pid) await runSelected();
  if (state.view !== "stress") return;   // user navigated away while loading
  draw(main);
}

function cards(items) {
  const ret = Object.fromEntries(state.stressAll.map((s) => [s.id, s]));
  const worst = Math.min(...state.stressAll.map((s) => s.return), -0.01);
  return items.map((s) => {
    const r = ret[s.id];
    const edited = Object.keys(bucketEdits[s.id] || {}).length || Object.keys(holdingEdits[s.id] || {}).length;
    const v = r ? r.return : null;
    return `<button class="scen ${selected === s.id ? "on" : ""}" data-s="${s.id}">
      <div class="top"><span class="scen-ico">${icon(s)}</span>${edited ? '<span class="badge user">edited</span>' : s.start ? `<span class="muted" style="font-size:12px">${esc(s.start.slice(0, 4))}${s.end && s.end.slice(0, 4) !== s.start.slice(0, 4) ? "–" + esc(s.end.slice(2, 4)) : ""}</span>` : ""}</div>
      <div class="name">${esc(s.name)}</div><div class="desc">${esc(s.description || "")}</div>
      <div class="ret"><b class="${v < 0 ? "neg" : v > 0 ? "pos" : ""}">${v != null ? pct(v, 1, true) : "–"}</b><span class="muted" style="font-size:12px">${r ? money(r.pnl, 0, true) : ""}</span></div>
      <div class="bar"><i style="width:${v != null && v < 0 ? Math.min((v / worst) * 100, 100) : 0}%;background:var(--neg)"></i></div></button>`;
  }).join("");
}

function draw(main) {
  const sc = state.scenarios;
  const r = result;
  const isHist = r?.type === "historical";
  main.innerHTML = `
  <div class="view-head"><div class="titles"><span class="eyebrow">Stress Testing</span><h1>How would the portfolio hold up in a crisis?</h1>
    <span class="sub">Select a scenario to see the loss, value after the shock and where it comes from.</span></div></div>
  <div class="section-title" style="margin-top:0"><h2>Historical crises</h2><span class="badge hist">historical</span><span class="hint">actual dividend-adjusted returns over each S&amp;P 500 peak-to-trough window</span></div>
  <div class="scen-grid">${cards(sc.historical)}</div>
  <div class="section-title"><h2>Hypothetical scenarios</h2><span class="badge hypo">hypothetical</span><span class="hint">assumed sector and asset-class shocks — not data; adjust them below</span></div>
  <div class="scen-grid">${cards(sc.hypothetical)}</div>
  <div id="scen-detail" style="margin-top:var(--s8)">${r ? `<div data-handoff="detail">${detail(r, isHist)}</div>` : skeleton("detail")}</div>
  <details class="x panel" style="margin-top:var(--s5)"><summary><span class="chev">${ICONS.chevRight}</span><b>Compare all scenarios</b><span class="hint">portfolio return under every scenario</span></summary>
    <div class="xb"><div id="all-chart" class="chart"></div></div></details>`;

  const all = state.stressAll;
  hbars(document.getElementById("all-chart"), all.map((s) => ({ name: s.name + (s.type === "historical" ? " (hist.)" : ""), value: s.return })),
    { fmt: (v) => pct(v, 1, true), rowH: 26, tooltip: (p) => `${esc(p.name)}<br><b>${pct(p.value, 1, true)}</b>` });
  if (r) {
    const rows = [...r.holdings].sort((a, b) => a.contribution_return - b.contribution_return);
    const ch = hbars(document.getElementById("contrib-chart"), rows.map((h) => ({ name: h.label, value: h.contribution_return })),
      { fmt: (v) => pct(v, 2, true), rowH: 24, tooltip: (p) => `<b>${esc(p.name)}</b><br>${pct(p.value, 2, true)} of portfolio return` });
    if (ch) { ch.off("click"); ch.on("click", (p) => jumpToHolding(p.name)); }
    const imp = sectorImpact(r);
    hbars(document.getElementById("sector-chart"), imp.map((x) => ({ name: x.bucket, value: x.pnl })),
      { fmt: (v) => money(v, 0, true), rowH: 26, tooltip: (p) => `<b>${esc(p.name)}</b><br>${money(p.value, 0)} change in value` });
    const note = document.getElementById("sector-note");
    if (note) note.textContent = imp.mode === "exact" ? "Look-through exposure × the scenario's shock for that sector; sums to the total loss."
      : "Each holding's P&L split across sectors by its look-through exposure (funds) — the shock itself is per holding.";
    groupedBars(document.getElementById("alloc-chart"), r.allocation.map((a) => a.bucket), r.allocation.map((a) => a.before), r.allocation.map((a) => a.after),
      { aName: "Before", bName: "After shock", fmt: (v) => pct(v, 1) });
  }
  wire(main);
}

/** $ change per sector / asset class.
 *  Hypothetical scenarios: exposure × the bucket's shock (exact, used when it reconciles with the total P&L).
 *  Otherwise (historical replays, holding overrides): each holding's P&L attributed by its look-through exposure,
 *  i.e. weight_after × value_after − weight_before × value_before. */
function sectorImpact(r) {
  let mode = "attributed";
  let rows = r.allocation.map((a) => ({ bucket: a.bucket, pnl: a.after * r.value_after - a.before * r.value_before }));
  if (r.type === "hypothetical" && r.bucket_shocks) {
    const exact = r.allocation.map((a) => ({ bucket: a.bucket, pnl: a.before * r.value_before * (r.bucket_shocks[a.bucket] ?? 0) }));
    if (Math.abs(exact.reduce((t, x) => t + x.pnl, 0) - r.pnl) < Math.max(1, Math.abs(r.pnl) * 1e-6)) { rows = exact; mode = "exact"; }
  }
  rows = rows.filter((x) => Math.abs(x.pnl) > 0.5).sort((a, b) => a.pnl - b.pnl);
  rows.mode = mode;
  return rows;
}

function detail(r, isHist) {
  const sc = (isHist ? state.scenarios.historical : state.scenarios.hypothetical).find((s) => s.id === r.id);
  const sorted = [...r.holdings].sort((a, b) => a.pnl - b.pnl);
  const nEdits = Object.keys(bucketEdits[r.id] || {}).length;
  const byKey = Object.fromEntries((state.valuation?.rows || []).map((x) => [x.key, x]));
  return `
  <div class="panel mb"><div class="ph" style="flex-wrap:wrap"><span class="scen-ico">${icon(sc || r)}</span><h2>${esc(r.name)}</h2><span class="badge ${isHist ? "hist" : "hypo"}">${isHist ? "historical" : "hypothetical"}</span>
    <span class="hint" style="flex-basis:100%;margin-left:42px;margin-top:-6px">${esc(r.description)}${isHist ? ` · ${esc(r.start)} → ${esc(r.end)}` : ""}</span></div>
    <div class="pb"><div class="kpis" style="margin:0">
      <div class="kpi hero"><div class="k">Portfolio return</div><div class="v ${r.return < 0 ? "neg" : "pos"}">${pct(r.return, 1, true)}</div><div class="s">${isHist ? "buy & hold over the window" : "instantaneous shock"}</div></div>
      <div class="kpi"><div class="k">Total ${r.pnl < 0 ? "loss" : "gain"}</div><div class="v ${r.pnl < 0 ? "neg" : "pos"}">${money(r.pnl, 0, true)}</div><div class="s">on ${money(r.value_before, 0, true)}</div></div>
      <div class="kpi"><div class="k">Value after shock</div><div class="v">${money(r.value_after, 0, true)}</div><div class="s">from ${money(r.value_before, 0, true)}</div></div>
      ${isHist ? `<div class="kpi"><div class="k">S&amp;P 500, same window</div><div class="v ${r.benchmark_return < 0 ? "neg" : ""}">${pct(r.benchmark_return, 1, true)}</div><div class="s">${r.return > r.benchmark_return ? "portfolio fell less" : "portfolio fell more"} by ${pct(Math.abs(r.return - r.benchmark_return), 1)}</div></div>
      <div class="kpi"><div class="k">Data coverage</div><div class="v">${r.holdings.length - r.n_proxy - r.n_missing}/${r.holdings.length}</div><div class="s">${r.n_proxy} β-proxied · ${r.n_missing} no data</div></div>` : ""}
    </div></div></div>
  ${isHist && (r.n_proxy || r.n_missing) ? alertBox("warn", `${r.n_proxy} holding(s) did not trade over this window; their return is proxied as β × S&amp;P 500 return (β from the current estimation window). ${r.n_missing ? r.n_missing + " holding(s) have neither prices nor a beta and are shown at 0% — override them in the table below." : ""}`) : ""}

  ${!isHist ? `<details class="x panel mb" ${nEdits || r.id === "h_custom" ? "open" : ""}><summary><span class="chev">${ICONS.chevRight}</span><b>Adjust scenario assumptions</b>
      <span class="hint">% shock per sector / asset class; funds use look-through weights${nEdits ? ` · ${nEdits} edited` : ""}</span></summary>
    <div class="xb"><div class="bucket-grid">${state.scenarios.buckets.map((b) => {
      const val = r.bucket_shocks[b] ?? 0;
      return `<label><span>${esc(b)}</span><input class="cell sm ${bucketEdits[r.id]?.[b] !== undefined ? "user" : ""}" data-b="${esc(b)}" value="${toPctInput(val, 1)}">
        <input type="range" min="-80" max="40" step="1" value="${(val * 100).toFixed(0)}" data-br="${esc(b)}" aria-label="${esc(b)} shock"></label>`;
    }).join("")}</div>
    <div style="display:flex;gap:8px;margin-top:16px"><button class="btn primary" data-a="apply">Apply shocks</button><button class="btn ghost" data-a="reset">Reset to template</button></div></div></details>` : ""}

  <div class="grid g2 mb">
    <div class="panel"><div class="ph"><h2>Contribution by holding</h2><span class="hint">share of portfolio return · click to open</span></div><div class="pb"><div id="contrib-chart" class="chart"></div></div></div>
    <div class="panel"><div class="ph"><h2>Impact by sector</h2><span class="hint">change in value by exposure</span></div><div class="pb"><div id="sector-chart" class="chart"></div><p class="note" id="sector-note" style="margin:6px 0 0"></p></div></div>
  </div>

  <div class="panel mb"><div class="ph"><h2>Holding detail</h2><span class="hint">override any holding's shock in the last column</span><span class="spacer"></span>
    <button class="btn sm ghost" data-a="clear-h" data-hold="Hold to clear holding overrides" title="Hold to clear">Clear overrides</button><button class="btn primary sm" data-a="apply">Apply</button></div>
    <div class="tbl-wrap"><table class="t"><thead><tr><th>Holding</th><th class="n">Value before</th><th class="n">Shock</th><th>Source</th><th class="n">P&amp;L</th><th class="n">Value after</th><th class="n">Weight before → after</th><th class="n">Share of loss</th><th>Override %</th></tr></thead><tbody>
    ${sorted.map((h) => `<tr><td class="l"><div class="who">${logo(byKey[h.key] || { label: h.label }, "sm")}<span class="t1">${esc(h.label)}</span></div></td><td class="n">${money(h.value_before)}</td>
      <td class="n ${h.shock < 0 ? "neg" : h.shock > 0 ? "pos" : ""}">${pct(h.shock, 1, true)}</td>
      <td class="l">${h.shock_source === "actual" ? '<span class="badge hist">actual</span>' : h.shock_source.startsWith("beta") ? '<span class="badge flag">β proxy</span>' : h.shock_source === "holding override" ? '<span class="badge user">override</span>' : `<span class="muted">${esc(h.shock_source)}</span>`}</td>
      <td class="n ${h.pnl < 0 ? "neg" : h.pnl > 0 ? "pos" : ""}">${money(h.pnl)}</td><td class="n">${money(h.value_after)}</td>
      <td class="n">${pct(h.weight_before, 1)} → ${pct(h.weight_after, 1)}</td><td class="n">${r.pnl < 0 ? pct(h.contribution_pct, 1) : "–"}</td>
      <td><input class="cell sm ${holdingEdits[r.id]?.[h.key] !== undefined ? "user" : ""}" data-h="${esc(h.key)}" value="${holdingEdits[r.id]?.[h.key] !== undefined ? toPctInput(holdingEdits[r.id][h.key], 1) : ""}" placeholder="–"></td></tr>`).join("")}
    <tr class="total"><td class="l">Portfolio</td><td class="n">${money(r.value_before)}</td><td class="n ${r.return < 0 ? "neg" : "pos"}">${pct(r.return, 1, true)}</td><td></td><td class="n">${money(r.pnl)}</td><td class="n">${money(r.value_after)}</td><td></td><td class="n">100%</td><td></td></tr>
    </tbody></table></div></div>

  <div class="panel"><div class="ph"><h2>Allocation before vs after</h2><span class="hint">sector / asset-class weights, look-through</span></div><div class="pb"><div id="alloc-chart" class="chart"></div></div></div>`;
}

function wire(main) {
  main.querySelectorAll("[data-s]").forEach((b) => b.addEventListener("click", async () => {
    if (selected === b.dataset.s && result?.id === selected) { main.querySelector("#scen-detail").scrollIntoView({ behavior: "smooth", block: "start" }); return; }
    selected = b.dataset.s;
    main.querySelectorAll(".scen").forEach((x) => x.classList.toggle("on", x === b));
    const det = main.querySelector("#scen-detail");
    det.innerHTML = skeleton("detail");
    await runSelected();
    if (state.view !== "stress") return;
    draw(main);
    main.querySelector("#scen-detail").scrollIntoView({ behavior: "smooth", block: "start" });
  }));
  main.querySelectorAll("[data-br]").forEach((rg) => rg.addEventListener("input", () => {
    const inp = main.querySelector(`[data-b="${CSS.escape(rg.dataset.br)}"]`);
    inp.value = rg.value;
    inp.classList.add("user");
  }));
  main.querySelectorAll("[data-b]").forEach((inp) => inp.addEventListener("change", () => {
    const v = fromPctInput(inp.value);
    const rg = main.querySelector(`[data-br="${CSS.escape(inp.dataset.b)}"]`);
    if (v !== null && rg) rg.value = Math.round(v * 100);
  }));
  main.querySelectorAll("[data-a]").forEach((b) => b.addEventListener("click", async () => {
    const a = b.dataset.a;
    if (a === "apply") {
      const be = {}, he = {};
      const sc = state.scenarios.hypothetical.find((s) => s.id === selected);
      let bad = false;
      main.querySelectorAll("[data-b]").forEach((inp) => {
        const v = fromPctInput(inp.value);
        if (v !== null && v < -1) bad = true;
        if (v !== null && sc && Math.abs(v - (sc.shocks[inp.dataset.b] ?? 0)) > 1e-9) be[inp.dataset.b] = v;
      });
      main.querySelectorAll("[data-h]").forEach((inp) => {
        const v = fromPctInput(inp.value);
        if (v !== null) { if (v < -1) bad = true; he[inp.dataset.h] = v; }
      });
      if (bad) { toast("A shock cannot exceed −100%", true); return; }
      bucketEdits[selected] = be;
      holdingEdits[selected] = he;
    } else if (a === "reset") { bucketEdits[selected] = {}; }
    else if (a === "clear-h") { holdingEdits[selected] = {}; }
    const y = main.scrollTop;
    await runSelected();
    // keep the scenario card's figure in step with the edited scenario
    const i = state.stressAll.findIndex((s) => s.id === selected);
    if (i >= 0 && result) state.stressAll[i] = { ...state.stressAll[i], return: result.return, pnl: result.pnl };
    draw(main);
    main.scrollTop = y;
  }));
}
