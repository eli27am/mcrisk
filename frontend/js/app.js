// Application shell: state, routing, data loading, top bar, navigation and global actions.
import { api, esc, money, pct, toast, promptBox, ICONS, alertBox } from "./util.js";
import { disposeAll, syncTheme } from "./charts.js";
import { enhance, watch, skeleton, progressButton, openMenu, closeMenu, heartButton, toggleHeart } from "./motion.js";
import * as overviewView from "./views/overview.js";
import * as portfolioView from "./views/portfolio.js";
import * as assumptionsView from "./views/assumptions.js";
import * as simulationView from "./views/simulation.js";
import * as riskView from "./views/risk.js";
import * as stressView from "./views/stress.js";
import * as sensitivityView from "./views/sensitivity.js";
import * as reportView from "./views/report.js";

const VIEWS = { overview: overviewView, portfolio: portfolioView, assumptions: assumptionsView, simulation: simulationView, risk: riskView,
  stress: stressView, sensitivity: sensitivityView, report: reportView };

export const NAV = [
  { group: "Portfolio" },
  { view: "overview", label: "Overview", sub: "Dashboard & key figures" },
  { view: "portfolio", label: "Portfolio", sub: "Holdings & allocation" },
  { view: "assumptions", label: "Assumptions", sub: "Returns, volatility, correlation" },
  { group: "Analytics" },
  { view: "simulation", label: "Monte Carlo", sub: "Projected outcomes" },
  { view: "risk", label: "Risk Analytics", sub: "VaR, drawdown, risk sources" },
  { view: "stress", label: "Stress Testing", sub: "Crisis & shock scenarios" },
  { view: "sensitivity", label: "Sensitivity Analysis", sub: "What-if & alternatives" },
  { group: "Output" },
  { view: "report", label: "Reports", sub: "Investment committee export" },
];
const ICON_FOR = { overview: "overview", portfolio: "portfolio", assumptions: "assumptions", simulation: "simulation", risk: "risk", stress: "stress", sensitivity: "sensitivity", report: "report" };
export const VIEW_META = Object.fromEntries(NAV.filter((n) => n.view).map((n) => [n.view, [n.label, n.sub]]));

export const state = {
  health: null, portfolios: [], pid: null, pf: null, valuation: null, estimates: null, estError: null,
  sim: null, simBusy: false, view: "overview", scenarios: null, stressAll: null, sens: null, loading: false, history: {},
};

const EXAMPLE = {
  name: "Example – Global multi-asset",
  holdings: [
    { kind: "market", ticker: "AAPL", input_mode: "shares", quantity: 400 },
    { kind: "market", ticker: "MSFT", input_mode: "shares", quantity: 250 },
    { kind: "market", ticker: "NVDA", input_mode: "shares", quantity: 700 },
    { kind: "market", ticker: "JPM", input_mode: "shares", quantity: 300 },
    { kind: "market", ticker: "XOM", input_mode: "shares", quantity: 500 },
    { kind: "market", ticker: "JNJ", input_mode: "shares", quantity: 350 },
    { kind: "market", ticker: "VTI", input_mode: "value", quantity: 150000 },
    { kind: "market", ticker: "TLT", input_mode: "value", quantity: 100000 },
    { kind: "market", ticker: "GLD", input_mode: "value", quantity: 50000 },
    { kind: "cash", name: "USD Cash", input_mode: "value", quantity: 40000 },
  ],
};

// ------------------------------------------------------------------ static chrome
function buildChrome() {
  document.getElementById("brand-mark").innerHTML = ICONS.logoMark;
  document.getElementById("pf-caret").innerHTML = ICONS.chevDown;
  document.getElementById("search-ico").innerHTML = ICONS.search;
  document.getElementById("refresh-btn").innerHTML = `${ICONS.refresh}<span class="lbl-long">Refresh</span>`;
  document.getElementById("run-btn").innerHTML = `<span class="mag-label">${ICONS.play}<span class="lbl-long">Run simulation</span></span>`;
  document.getElementById("nav").innerHTML = NAV.map((n) => n.group
    ? `<div class="nav-label">${n.group}</div>`
    : `<a data-view="${n.view}" href="#${n.view}" title="${esc(n.label)} — ${esc(n.sub)}">${ICONS[ICON_FOR[n.view]]}<span>${esc(n.label)}</span></a>`).join("")
    + `<div class="nav-foot" id="nav-foot"></div>`;
  paintThemeButton();
}

// ------------------------------------------------------------------ theme
function paintThemeButton() {
  const dark = (document.documentElement.dataset.theme || "dark") === "dark";
  const b = document.getElementById("theme-btn");
  b.innerHTML = dark ? ICONS.sun : ICONS.moon;
  b.title = dark ? "Switch to light mode" : "Switch to dark mode";
  b.setAttribute("aria-pressed", String(!dark));
}
function toggleTheme() {
  const next = (document.documentElement.dataset.theme || "dark") === "dark" ? "light" : "dark";
  document.body.classList.add("theme-swap");
  document.documentElement.dataset.theme = next;
  localStorage.setItem("mcrisk.theme", next);
  paintThemeButton();
  syncTheme();
  render({ keepScroll: true });
  setTimeout(() => document.body.classList.remove("theme-swap"), 350);
}
document.getElementById("theme-btn").addEventListener("click", toggleTheme);

// ------------------------------------------------------------ sign-out
async function signOut() {
  const b = document.getElementById("signout-btn");
  b.disabled = true;
  try {
    await api("/api/auth/logout", { body: {} });
    location.replace("/login");
  } catch (e) { b.disabled = false; toast(e.message, true); }
}
document.getElementById("signout-btn").addEventListener("click", signOut);
function syncAuth() {
  const a = state.health?.auth, b = document.getElementById("signout-btn");
  const on = a?.mode === "on" && !!a.user;
  b.hidden = !on;
  b.innerHTML = ICONS.logout;
  if (on) { b.title = `Sign out (${a.user})`; b.setAttribute("aria-label", `Sign out ${a.user}`); }
}

// ------------------------------------------------------------------ loading
async function loadPortfolios() {
  state.portfolios = await api("/api/portfolios");
  updateTrigger();
}

const favs = () => new Set(JSON.parse(localStorage.getItem("mcrisk.favs") || "[]"));
function setFav(id, on) {
  const f = favs();
  on ? f.add(id) : f.delete(id);
  localStorage.setItem("mcrisk.favs", JSON.stringify([...f]));
}
function updateTrigger() {
  const cur = state.portfolios.find((p) => p.id === state.pid);
  document.getElementById("pf-name").textContent = cur ? cur.name : state.portfolios.length ? "Select portfolio" : "No portfolios";
  document.getElementById("pf-av").textContent = cur ? cur.name.replace(/[^A-Za-z0-9 ]/g, "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "P" : "–";
  document.getElementById("pf-fav").innerHTML = cur && favs().has(cur.id) ? heartButton(true, { title: "Favourite" }) : "";
}
function ago(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!isFinite(s)) return "";
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
function portfolioMenu(trigger) {
  const f = favs();
  const list = [...state.portfolios].sort((a, b) => (f.has(b.id) - f.has(a.id)) || a.name.localeCompare(b.name));
  const items = [{ header: "Portfolios" },
    ...list.map((p) => ({
      label: esc(p.name), sub: "updated " + esc(ago(p.updated_at)), active: p.id === state.pid,
      lead: heartButton(f.has(p.id), { title: "Favourite — favourites are listed first", attrs: `data-keep-open data-fav="${esc(p.id)}"` }),
      onSelect: () => { if (p.id !== state.pid) selectPortfolio(p.id); },
    })),
    { sep: true },
    { label: "New portfolio…", global: "new-pf" },
    { label: "Load example portfolio", global: "example-pf" }];
  if (state.pf) items.push({ label: "Rename…", global: "rename-pf" },
    { label: "Delete portfolio", sub: "hold to confirm · removes saved runs", global: "delete-pf", hold: "Hold to delete", danger: true });
  openMenu(trigger, items, { className: "pf-open", minWidth: Math.max(trigger.offsetWidth, 280), onMount: (m) => {
    const flip = (h) => { const on = toggleHeart(h); setFav(h.dataset.fav, on); updateTrigger(); };
    m.querySelectorAll("[data-fav]").forEach((h) => {
      h.addEventListener("click", (e) => { e.stopPropagation(); flip(h); });
      h.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); flip(h); } });
    });
  } });
}
document.getElementById("pf-trigger").addEventListener("click", (e) => {
  if (document.querySelector(".menu.pf-open")) { closeMenu(); return; }
  portfolioMenu(e.currentTarget);
});

// --------------------------------------------------------- search expand
const searchBox = document.getElementById("search");
const searchIn = document.getElementById("search-in");
let searchSel = 0;

function hl(text, q) {
  const t = esc(text);
  if (!q) return t;
  const i = text.toLowerCase().indexOf(q);
  return i < 0 ? t : esc(text.slice(0, i)) + "<mark>" + esc(text.slice(i, i + q.length)) + "</mark>" + esc(text.slice(i + q.length));
}
function searchItems(qRaw) {
  const q = qRaw.trim().toLowerCase();
  const out = [];
  const add = (group, label, sub, run, key = "") => out.push({ group, label, sub, run, key });
  (state.valuation?.rows || []).forEach((r) => add("Holdings", r.label, `${r.name || ""} · ${pct(r.weight, 1)}`, () => jumpToHolding(r.label), "↵"));
  Object.entries(VIEW_META).forEach(([v, [l, s]]) => add("Pages", l, s, () => go(v)));
  add("Actions", "Run simulation", "with current set-up", () => runSimulation());
  add("Actions", "Refresh market data", "re-download prices and metadata", () => document.querySelector('[data-global="refresh-data"]').click());
  add("Actions", (document.documentElement.dataset.theme === "light" ? "Dark" : "Light") + " mode", "switch colour theme", toggleTheme);
  add("Actions", "Open report", "investment committee report", () => window.open(`/api/portfolios/${state.pid}/report`, "_blank"));
  if (state.health?.auth?.mode === "on" && state.health.auth.user) add("Actions", "Sign out", `signed in as ${state.health.auth.user}`, signOut);
  state.portfolios.filter((p) => p.id !== state.pid).forEach((p) => add("Portfolios", p.name, "switch portfolio", () => selectPortfolio(p.id)));
  const score = (it) => {
    const l = it.label.toLowerCase(), s = (it.sub || "").toLowerCase();
    if (!q) return it.group === "Pages" ? 1 : it.group === "Actions" ? 2 : 9;
    if (l === q) return 0; if (l.startsWith(q)) return 1; if (l.includes(q)) return 2; if (s.includes(q)) return 3; return 99;
  };
  const res = out.map((it) => [score(it), it]).filter(([s]) => s < 99).sort((a, b) => a[0] - b[0]).map(([, it]) => it).slice(0, 8);
  const tk = qRaw.trim().toUpperCase();
  if (/^[A-Z0-9.\-^=]{1,12}$/.test(tk) && !(state.valuation?.rows || []).some((r) => String(r.label).toUpperCase() === tk))
    res.push({ group: "Add", label: `Look up ${tk}`, sub: "fetch from Yahoo Finance and add to this portfolio", run: () => lookupTicker(tk) });
  return res;
}
function renderSearch(instant) {
  const q = searchIn.value.trim().toLowerCase();
  const res = searchItems(searchIn.value);
  searchSel = Math.min(searchSel, Math.max(res.length - 1, 0));
  if (!res.length) { openMenu(searchBox, [{ header: "No matches" }], { className: "search-menu", minWidth: 320, instant, keys: false }); return; }
  const items = [];
  let last = null;
  res.forEach((it, i) => {
    if (it.group !== last) { items.push({ header: it.group }); last = it.group; }
    items.push({ label: hl(it.label, q), sub: it.sub ? hl(it.sub, q) : "", trail: it.key ? `<span class="mi-key">${it.key}</span>` : "",
      onSelect: () => { collapseSearch(); it.run(); }, _i: i });
  });
  openMenu(searchBox, items, { className: "search-menu", minWidth: 320, instant, keys: false, onMount: (m) => {
    m.addEventListener("mousedown", (e) => e.preventDefault());
  } });
  markSearch();
}
function markSearch() {
  const m = document.querySelector(".search-menu");
  if (!m) return;
  const btns = [...m.querySelectorAll(".menu-item")];
  btns.forEach((b, i) => b.classList.toggle("kbd", i === searchSel));
  btns[searchSel]?.scrollIntoView({ block: "nearest" });
}
function expandSearch() {
  if (searchBox.classList.contains("open")) { searchIn.focus(); return; }
  searchBox.classList.add("open");
  searchIn.tabIndex = 0;
  searchIn.value = "";
  searchSel = 0;
  searchIn.focus();
  setTimeout(() => searchBox.classList.contains("open") && renderSearch(false), 140);
}
function collapseSearch() {
  searchBox.classList.remove("open");
  searchIn.tabIndex = -1;
  searchIn.value = "";
  if (document.querySelector(".search-menu")) closeMenu();
  searchIn.blur();
}
document.getElementById("search-ico").addEventListener("click", () => (searchBox.classList.contains("open") ? collapseSearch() : expandSearch()));
searchIn.addEventListener("input", () => { searchSel = 0; renderSearch(!!document.querySelector(".search-menu")); });
searchIn.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== searchIn) collapseSearch(); }, 120));
searchIn.addEventListener("keydown", (e) => {
  const m = document.querySelector(".search-menu");
  const n = m ? m.querySelectorAll(".menu-item").length : 0;
  if (e.key === "Escape") { e.preventDefault(); collapseSearch(); }
  else if (e.key === "ArrowDown" && n) { e.preventDefault(); searchSel = (searchSel + 1) % n; markSearch(); }
  else if (e.key === "ArrowUp" && n) { e.preventDefault(); searchSel = (searchSel - 1 + n) % n; markSearch(); }
  else if (e.key === "Enter" && n) { e.preventDefault(); m.querySelectorAll(".menu-item")[searchSel]?.click(); }
});
document.addEventListener("keydown", (e) => {
  const typing = e.target.closest?.("input, textarea, select, [contenteditable]");
  if ((e.key === "/" && !typing) || (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey))) { e.preventDefault(); expandSearch(); }
});

export function jumpToHolding(label) {
  portfolioView.focusHolding(label);
  if (state.view !== "portfolio") go("portfolio"); else render();
  requestAnimationFrame(() => {
    const tr = [...document.querySelectorAll("#main tr[data-i]")].find((t) => t.dataset.label === label);
    if (!tr) return;
    tr.scrollIntoView({ block: "center", behavior: "smooth" });
    tr.classList.remove("flash"); void tr.offsetWidth; tr.classList.add("flash");
  });
}
function lookupTicker(tk) {
  if (!state.pid) { toast("Create a portfolio first", true); return; }
  if (state.view !== "portfolio") go("portfolio");
  portfolioView.startLookup(document.getElementById("main"), tk);
}

// ------------------------------------------------------------------ data
export async function selectPortfolio(pid) {
  state.pid = pid;
  localStorage.setItem("mcrisk.pid", pid || "");
  state.pf = state.valuation = state.estimates = state.sim = state.stressAll = state.sens = null;
  state.history = {};
  state.estError = null;
  if (!pid) { render(); return; }
  updateTrigger();
  state.loading = true;
  render();
  try {
    state.pf = await api(`/api/portfolios/${pid}`);
    await refreshAnalytics({ keepSim: false });
    try {
      const run = await api(`/api/portfolios/${pid}/runs/latest`);
      state.sim = run.result;
    } catch { state.sim = null; }
  } catch (e) {
    toast(e.message, true);
  } finally {
    state.loading = false;
    render();
  }
}

export async function refreshAnalytics({ keepSim = true, force = false } = {}) {
  const pid = state.pid;
  state.valuation = await api(`/api/portfolios/${pid}/valuation${force ? "?refresh=true" : ""}`);
  state.stressAll = null;
  state.sens = null;
  state.history = {};
  if (state.valuation.rows.length) {
    try {
      state.estimates = await api(`/api/portfolios/${pid}/estimates`, { body: state.pf.settings.assumptions });
      state.estError = null;
    } catch (e) {
      state.estimates = null;
      state.estError = e.message;
    }
  } else {
    state.estimates = null;
  }
  if (!keepSim) state.sim = null;
  updateChrome();
}

export async function savePortfolio(patch, { message = "Saved" } = {}) {
  const body = { ...state.pf, ...patch };
  delete body.id; delete body.created_at; delete body.updated_at;
  const saved = await api(`/api/portfolios/${state.pid}`, { method: "PUT", body });
  state.pf = { ...saved, settings: body.settings || state.pf.settings };
  await refreshAnalytics();
  await loadPortfolios();
  render({ keepScroll: true });
  if (message) toast(message);
  return saved;
}

export async function saveAssumptions(assumptions) {
  state.pf.settings.assumptions = { ...state.pf.settings.assumptions, ...assumptions };
  try {
    state.estimates = await api(`/api/portfolios/${state.pid}/estimates`, { body: state.pf.settings.assumptions });
    state.estError = null;
  } catch (e) { state.estError = e.message; toast(e.message, true); }
  state.sens = null; state.stressAll = null;
  render({ keepScroll: true });
}

/** Ex-ante sensitivity analysis (shared by Overview, Risk and Sensitivity). */
export async function ensureSens() {
  if (!state.estimates?.ready) return null;
  if (!state.sens || state.sens._pid !== state.pid) {
    state.sens = await api(`/api/portfolios/${state.pid}/sensitivity`, { body: {} });
    state.sens._pid = state.pid;
  }
  return state.sens;
}

/** Back-test of current holdings vs the S&P 500 (years: 1|3|5|10|null = max). */
export async function ensureHistory(years) {
  const k = String(years ?? "max");
  if (!state.history[k]) state.history[k] = await api(`/api/portfolios/${state.pid}/history${years ? `?years=${years}` : ""}`);
  return state.history[k];
}

export function simIsStale() {
  const s = state.sim;
  if (!s || !state.valuation || !state.pf) return false;
  const a = s.assumptions?.settings || {};
  const cur = state.pf.settings.assumptions;
  for (const k of Object.keys(cur)) if (JSON.stringify(cur[k] ?? null) !== JSON.stringify(a[k] ?? null)) return true;
  const sc = state.pf.settings.simulation;
  for (const k of Object.keys(sc)) if (JSON.stringify(sc[k] ?? null) !== JSON.stringify(s.config?.[k] ?? null)) return true;
  const w = {};
  (s.assumptions?.assets || []).forEach((x) => (w[x.key] = x));
  const valued = state.valuation.rows.filter((r) => r.value > 0);
  if (valued.length !== Object.keys(w).length) return true;
  const est = {};
  (state.estimates?.assets || []).forEach((x) => (est[x.key] = x));
  return valued.some((r) => !w[r.key] || Math.abs(w[r.key].weight - r.weight) > 1e-6 ||
    (est[r.key] && (Math.abs((est[r.key].expected_return ?? 0) - (w[r.key].expected_return ?? 0)) > 1e-9 ||
                    Math.abs((est[r.key].volatility ?? 0) - (w[r.key].volatility ?? 0)) > 1e-9)));
}

/** Sticky banner shown on any page that displays simulation output once inputs have changed. */
export function staleBar() {
  if (!state.sim || !simIsStale()) return "";
  return `<div class="stale-bar">${ICONS.alert}<div class="grow"><b>Simulation out of date.</b> Holdings, assumptions or set-up changed after run ${esc(state.sim.run_id || "")} — figures from the simulation reflect the previous inputs.</div>
    <button class="btn sm primary" data-global="run-sim">${ICONS.play} Run again</button></div>`;
}

export async function runSimulation() {
  if (!state.pid || state.simBusy) return;
  state.simBusy = true;
  const cfg = state.pf.settings.simulation;
  const nAssets = (state.valuation?.rows?.length || 10) + 1;
  const units = cfg.n_sims * cfg.horizon_years * 12 * nAssets / 1e6;
  const rate = +localStorage.getItem("mcrisk.simMsPerMUnit") || 14;
  const prog = progressButton([document.getElementById("run-btn"), document.querySelector('#main [data-a="run"]')],
    { label: `Simulating ${cfg.n_sims / 1000}k paths`, short: `${cfg.n_sims / 1000}k paths…`, estimateMs: 350 + units * rate });
  updateChrome();
  try {
    const res = await api(`/api/portfolios/${state.pid}/simulate`,
      { body: { assumptions: state.pf.settings.assumptions, simulation: state.pf.settings.simulation } });
    state.sim = res;
    const ms = prog.elapsed();
    localStorage.setItem("mcrisk.simMsPerMUnit", String(Math.max(1, (0.6 * rate + 0.4 * Math.max(ms - 350, 50) / units)).toFixed(2)));
    prog.done(`✓ ${(ms / 1000).toFixed(2)}s`);
    toast(`${res.config.n_sims.toLocaleString()} paths × ${res.config.horizon_years} years simulated in ${res.elapsed_seconds.toFixed(2)}s`);
    if (!["simulation", "risk", "report", "overview"].includes(state.view)) state.view = "simulation";
  } catch (e) {
    prog.fail("Failed");
    toast(e.message, true);
  } finally {
    state.simBusy = false;
    render({ keepScroll: state.view !== "simulation" });
  }
}

// ------------------------------------------------------------------ chrome
function updateChrome() {
  const ds = document.getElementById("data-status");
  const v = state.valuation;
  if (!state.pid) ds.innerHTML = "";
  else if (v) {
    const fetched = (v.provenance || []).map((p) => p.retrieved_at).filter(Boolean).sort().pop();
    const asOf = v.as_of ? new Date(v.as_of + "T12:00:00") : null;
    const days = asOf ? (Date.now() - asOf) / 864e5 : 99;
    ds.innerHTML = `<span class="dot ${days > 4.5 ? "stale" : ""}" title="${days > 4.5 ? "Prices are more than a few trading days old" : "Prices are current"}"></span>
      <span>Prices as of <b>${asOf ? asOf.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "–"}</b></span>
      <span class="sep long">·</span><span class="long">Yahoo Finance${fetched ? `, refreshed ${esc(ago(fetched.endsWith("Z") || fetched.includes("+") ? fetched : fetched + "Z"))}` : ""}</span>`;
  } else ds.innerHTML = `<span class="spinner"></span><span>Loading market data…</span>`;
  const stale = simIsStale();
  const rb = document.getElementById("run-btn");
  rb.disabled = !state.pid || state.simBusy || !state.valuation?.rows?.length;
  rb.title = stale ? "Inputs changed since the last run — run the simulation again" : "Run the Monte Carlo simulation";
  rb.querySelector(".stale-dot")?.remove();
  if (stale && !state.simBusy) rb.insertAdjacentHTML("beforeend", `<span class="stale-dot" aria-label="outdated"></span>`);
  const simLink = document.querySelector('#nav a[data-view="simulation"]');
  simLink?.querySelector(".badge-dot")?.remove();
  if (stale && simLink) simLink.insertAdjacentHTML("beforeend", `<i class="badge-dot" title="Simulation out of date"></i>`);
  const e = state.estimates;
  document.getElementById("nav-foot").innerHTML = state.health
    ? `Data: Yahoo Finance<br>Benchmark: S&amp;P 500 (SPY)${e?.risk_free ? `<br>Risk-free: ${pct(e.risk_free.value, 2)} ${e.risk_free.source === "user" ? "(your input)" : "(13-week T-bill)"}` : ""}${storageNote(state.health.storage)}` : "";
}

function storageNote(st) {
  if (!st) return "";
  if (!st.persistent) return `<br><span class="neg" title="This deployment has no database: portfolios and runs are kept on a temporary disk and can disappear. Connect a Postgres database (DATABASE_URL) to keep them.">Storage: temporary — add a database</span>`;
  return `<br>Storage: ${st.backend === "postgres" ? "Postgres" : "local SQLite"}`;
}

export function render({ keepScroll = false } = {}) {
  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("active", a.dataset.view === state.view));
  updateChrome();
  disposeAll();
  syncTheme();
  const main = document.getElementById("main");
  const top = main.scrollTop;
  if (!state.pid) {
    main.innerHTML = `<div class="empty" style="margin-top:8vh"><div class="ill">${ICONS.portfolio}</div><h3>Create your first portfolio</h3>
      <p>Add stocks and ETFs by ticker, manual assets and cash — or start from an example.</p>
      <p style="display:flex;gap:8px;justify-content:center;margin-top:18px"><button class="btn primary" data-global="new-pf">${ICONS.plus} New portfolio</button>
      <button class="btn" data-global="example-pf">Load example portfolio</button></p></div>`;
    return;
  }
  if (state.loading || !state.pf) {
    const kind = ["stress", "sensitivity"].includes(state.view) ? state.view : "view";
    main.innerHTML = skeleton(kind, esc(VIEW_META[state.view][0]), "Loading portfolio and market data…");
    return;
  }
  try {
    const p = VIEWS[state.view].render(main);
    if (keepScroll) { main.scrollTop = top; Promise.resolve(p).then(() => (main.scrollTop = top)); }
  } catch (e) {
    console.error(e);
    main.innerHTML = alertBox("err", `Rendering error: ${esc(e.message)}`);
  }
}

export function go(view) {
  if (!VIEWS[view]) return;
  state.view = view;
  if (location.hash.slice(1) !== view) history.replaceState(null, "", "#" + view);
  render();
  document.getElementById("main").scrollTop = 0;
}

// ----------------------------------------------------------- global events
async function newPortfolio(body) {
  const pf = await api("/api/portfolios", { body });
  await loadPortfolios();
  await selectPortfolio(pf.id);
  go("overview");
}

document.addEventListener("click", async (e) => {
  const nav = e.target.closest("#nav a[data-view]");
  if (nav) { e.preventDefault(); go(nav.dataset.view); return; }
  const g = e.target.closest("[data-global]");
  if (!g) return;
  const act = g.dataset.global;
  try {
    if (act === "run-sim") await runSimulation();
    else if (act === "go") go(g.dataset.view);
    else if (act === "new-pf") {
      const name = await promptBox("New portfolio", "Portfolio name", "New portfolio");
      if (name) await newPortfolio({ name, holdings: [] });
    } else if (act === "example-pf") await newPortfolio(EXAMPLE);
    else if (act === "rename-pf" && state.pf) {
      const name = await promptBox("Rename portfolio", "Portfolio name", state.pf.name);
      if (name) await savePortfolio({ name }, { message: "Renamed" });
    } else if (act === "delete-pf" && state.pf) {
      const name = state.pf.name;
      await api(`/api/portfolios/${state.pid}`, { method: "DELETE" });
      setFav(state.pid, false);
      await loadPortfolios();
      await selectPortfolio(state.portfolios[0]?.id || null);
      toast(`Deleted “${name}”`);
    } else if (act === "refresh-data" && state.pid) {
      g.disabled = true;
      g.querySelector("svg")?.classList.add("spin-once");
      toast("Refreshing prices and metadata from Yahoo Finance…");
      await refreshAnalytics({ force: true });
      g.disabled = false;
      render({ keepScroll: true });
      toast("Market data refreshed");
    }
  } catch (err) { toast(err.message, true); g.disabled = false; }
});

window.addEventListener("hashchange", () => {
  const v = location.hash.slice(1);
  if (VIEWS[v] && v !== state.view) { state.view = v; render(); }
});

(async function init() {
  buildChrome();
  watch(document.getElementById("main"));
  enhance();
  try {
    state.health = await api("/api/health");
    syncAuth();
    await loadPortfolios();
    const v = location.hash.slice(1);
    if (VIEWS[v]) state.view = v;
    const saved = localStorage.getItem("mcrisk.pid");
    const pid = state.portfolios.find((p) => p.id === saved)?.id || state.portfolios[0]?.id || null;
    await selectPortfolio(pid);
  } catch (e) {
    document.getElementById("main").innerHTML = alertBox("err", esc(e.message));
  }
})();
