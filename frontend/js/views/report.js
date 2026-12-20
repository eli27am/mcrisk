// Reports: the server-rendered investment committee report for the latest run.
import { state, staleBar } from "../app.js";
import { esc, ICONS } from "../util.js";

const head = (sub, actions = "") => `<div class="view-head"><div class="titles"><span class="eyebrow">Reports</span><h1>Investment committee report</h1>${sub ? `<span class="sub">${sub}</span>` : ""}</div>
  <span class="spacer"></span><div class="actions">${actions}</div></div>`;

export function render(main) {
  const r = state.sim;
  if (!r) {
    main.innerHTML = `${head()}<div class="panel"><div class="empty"><div class="ill">${ICONS.report}</div><h3>Run a simulation first</h3>
      <p>The report combines the latest simulation run with current stress tests and risk decomposition.</p><button class="btn primary" data-global="run-sim">${ICONS.play} Run simulation</button></div></div>`;
    return;
  }
  const url = `/api/portfolios/${state.pid}/report?run_id=${encodeURIComponent(r.run_id)}`;
  main.innerHTML = `
  ${head(`Run ${esc(r.run_id)} · ${r.config.n_sims.toLocaleString()} paths · ${r.config.horizon_years}-year horizon · seed ${r.config.seed}`,
    `<a class="btn" href="${url}" target="_blank" rel="noopener">${ICONS.external} Open in new tab</a>
     <button class="btn primary" id="print-btn">${ICONS.printer} Print / save as PDF</button>`)}
  ${staleBar()}
  <details class="x panel mb"><summary><span class="chev">${ICONS.chevRight}</span><b>What the report contains</b></summary><div class="xb note" style="margin:0">
    Key conclusions answering the five core questions · portfolio composition · methodology &amp; assumptions with data sources · Monte Carlo distribution and
    percentile projections · risk metrics and expected shortfall by horizon · historical and hypothetical stress tests · risk contribution, correlation and alternative allocations · data provenance.
    The report always uses the run shown above; stress tests and risk decomposition are recomputed with that run's assumptions.</div></details>
  <div class="panel" style="overflow:hidden"><iframe class="report" id="report-frame" src="${url}" title="Report preview"></iframe></div>`;
  main.querySelector("#print-btn").addEventListener("click", () => {
    const f = main.querySelector("#report-frame");
    f.contentWindow.focus();
    f.contentWindow.print();
  });
}
