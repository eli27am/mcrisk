// Shared helpers: API client, formatting, escaping, toasts and modals.

export async function api(path, opts = {}) {
  const init = { method: opts.method || "GET", headers: {} };
  if (opts.body !== undefined) {
    init.method = opts.method || "POST";
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(opts.body);
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch (e) {
    throw new Error("Cannot reach the analysis server. Is it running?");
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (res.status === 401 && !path.startsWith("/api/auth/")) {
    // signed out (or the session expired): go to the sign-in page and come back here afterwards
    location.replace("/login?next=" + encodeURIComponent(location.pathname + location.search + location.hash));
    throw new Error("Signed out — redirecting to sign-in…");
  }
  if (!res.ok) {
    let msg = (data && data.detail) || res.statusText;
    if (Array.isArray(msg)) msg = msg.map((d) => d.msg).join("; ");
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const MINUS = "\u2212";
export function money(x, dec = 0, compact = false) {
  if (x === null || x === undefined || !isFinite(x)) return "–";
  const a = Math.abs(x);
  let s;
  if (compact && a >= 1e9) s = "$" + (a / 1e9).toFixed(2) + "bn";
  else if (compact && a >= 1e6) s = "$" + (a / 1e6).toFixed(2) + "m";
  else if (compact && a >= 1e4) s = "$" + (a / 1e3).toFixed(0) + "k";
  else s = "$" + a.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  return (x < 0 ? MINUS : "") + s;
}
export function pct(x, dec = 1, sign = false) {
  if (x === null || x === undefined || !isFinite(x)) return "–";
  const v = x * 100;
  const s = Math.abs(v).toFixed(dec) + "%";
  if (v < 0 && Math.abs(v) >= 0.5 * Math.pow(10, -dec)) return MINUS + s;
  return (sign && v > 0 ? "+" : "") + s;
}
export function num(x, dec = 2) {
  if (x === null || x === undefined || !isFinite(x)) return "–";
  return (x < 0 ? MINUS : "") + Math.abs(x).toFixed(dec);
}
export const signCls = (x) => (x > 0 ? "pos" : x < 0 ? "neg" : "");
// a loss figure (positive = loss). Non-positive VaR means the quantile is a gain.
export function lossPct(x, dec = 1) {
  if (x === null || x === undefined || !isFinite(x)) return "–";
  return x <= 0 ? `no loss` : pct(x, dec);
}
export function lossSub(x) {
  if (x === null || x === undefined || !isFinite(x)) return "";
  return x <= 0 ? `quantile is a gain of ${pct(-x)}` : "";
}

export function toast(msg, isErr = false) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.className = "toast show" + (isErr ? " err" : "");
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.className = "toast"), isErr ? 6000 : 2600);
}

export function modal(html, onMount) {
  const m = document.getElementById("modal");
  const card = document.getElementById("modal-card");
  card.innerHTML = html;
  m.classList.remove("hidden");
  const close = () => m.classList.add("hidden");
  m.onclick = (e) => { if (e.target === m) close(); };
  card.querySelectorAll("[data-close]").forEach((b) => (b.onclick = close));
  onMount && onMount(card, close);
  const first = card.querySelector("input, select");
  first && first.focus();
  return close;
}

export function confirmBox(title, text, okLabel = "Confirm") {
  return new Promise((resolve) => {
    modal(`<h3>${esc(title)}</h3><p class="explain">${esc(text)}</p>
      <div class="actions"><button class="btn" data-close>Cancel</button><button class="btn primary" id="m-ok">${esc(okLabel)}</button></div>`,
      (card, close) => {
        card.querySelector("#m-ok").onclick = () => { close(); resolve(true); };
        card.querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => { close(); resolve(false); }));
      });
  });
}

export function promptBox(title, label, value = "") {
  return new Promise((resolve) => {
    modal(`<h3>${esc(title)}</h3><label class="f">${esc(label)}<input type="text" id="m-in" value="${esc(value)}"></label>
      <div class="actions"><button class="btn" data-close>Cancel</button><button class="btn primary" id="m-ok">OK</button></div>`,
      (card, close) => {
        const inp = card.querySelector("#m-in");
        const ok = () => { close(); resolve(inp.value.trim()); };
        card.querySelector("#m-ok").onclick = ok;
        inp.onkeydown = (e) => { if (e.key === "Enter") ok(); };
        card.querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => { close(); resolve(null); }));
      });
  });
}

// percentage <-> decimal helpers for inputs
export const toPctInput = (x, dec = 2) => (x === null || x === undefined || x === "" ? "" : +(x * 100).toFixed(dec));
export function fromPctInput(v) {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const f = parseFloat(String(v).replace(/[%,]/g, ""));
  return isFinite(f) ? f / 100 : null;
}
export function parseNum(v) {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const f = parseFloat(String(v).replace(/[$,\s]/g, ""));
  return isFinite(f) ? f : null;
}

export function debounce(fn, ms) {
  let h;
  return (...a) => { clearTimeout(h); h = setTimeout(() => fn(...a), ms); };
}

export const SRC_BADGE = {
  historical: '<span class="badge hist">hist</span>',
  user: '<span class="badge user">user</span>',
  forward: '<span class="badge model">fwd</span>',
  capm: '<span class="badge model">fwd</span>',
  blend: '<span class="badge model">blend</span>',
  reliability: '<span class="badge model">rel</span>',
  "cash rate": '<span class="badge cash">cash</span>',
  cash: '<span class="badge cash">cash</span>',
};
export const FLAG_TEXT = {
  no_price_history: "No price history from provider",
  insufficient_history: "History too short for estimates – enter assumptions",
  short_history: "Under 3 years of history – estimates unreliable",
  needs_input: "Expected return and volatility required",
  method_fallback: "Selected return method unavailable for this holding (missing history or beta); the available estimate is used",
  invalid_return: "Invalid expected return",
  invalid_volatility: "Invalid volatility",
};

// ------------------------------------------------------------------ icons
// Inline stroke icons (24px grid, 1.7 stroke) so no icon dependency is needed.
const P = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const ICONS = {
  overview: P('<rect x="3" y="3" width="7.5" height="9" rx="2"/><rect x="13.5" y="3" width="7.5" height="5" rx="2"/><rect x="13.5" y="11" width="7.5" height="10" rx="2"/><rect x="3" y="15" width="7.5" height="6" rx="2"/>'),
  portfolio: P('<path d="M12 3a9 9 0 1 0 9 9h-9z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15z"/>'),
  assumptions: P('<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>'),
  simulation: P('<path d="M3 20h18"/><path d="M4 16c3-1 5-6 8-6s5 3 8-5"/><path d="M4 16c3 0 5-2 8-1s5 1 8-2" opacity=".55"/><path d="M4 16c3 1 5 3 8 3s5-1 8 0" opacity=".35"/>'),
  risk: P('<path d="M12 3l8 3v5c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10V6z"/><path d="M12 8v4M12 15.5v.01"/>'),
  stress: P('<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>'),
  sensitivity: P('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1"/>'),
  report: P('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>'),
  sun: P('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  moon: P('<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/>'),
  refresh: P('<path d="M20 11a8 8 0 0 0-14.3-4.6L4 8"/><path d="M4 3v5h5"/><path d="M4 13a8 8 0 0 0 14.3 4.6L20 16"/><path d="M20 21v-5h-5"/>'),
  play: P('<path d="M7 5v14l11-7z" fill="currentColor" stroke="none"/>'),
  search: P('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>'),
  chevDown: P('<path d="M6 9l6 6 6-6"/>'),
  chevRight: P('<path d="M9 6l6 6-6 6"/>'),
  arrowRight: P('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  plus: P('<path d="M12 5v14M5 12h14"/>'),
  more: P('<circle cx="5" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="19" cy="12" r="1.3" fill="currentColor"/>'),
  alert: P('<path d="M12 3l10 18H2z"/><path d="M12 10v4M12 17.5v.01"/>'),
  info: P('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5v.01"/>'),
  check: P('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  x: P('<path d="M6 6l12 12M18 6L6 18"/>'),
  edit: P('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
  external: P('<path d="M14 4h6v6M20 4l-9 9"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>'),
  printer: P('<path d="M7 9V3h10v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/>'),
  cash: P('<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M6 9.5v.01M18 14.5v.01"/>'),
  building: P('<path d="M4 21V7l8-4 8 4v14"/><path d="M9 21v-5h6v5M8 10h.01M12 10h.01M16 10h.01M8 13h.01M12 13h.01M16 13h.01"/>'),
  trendUp: P('<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>'),
  trendDown: P('<path d="M3 7l6 6 4-4 8 8"/><path d="M15 17h6v-6"/>'),
  layers: P('<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>'),
  target: P('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12l6-6M15 6h3v3"/>'),
  activity: P('<path d="M3 12h4l3-8 4 16 3-8h4"/>'),
  globe: P('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/>'),
  flame: P('<path d="M12 21c4 0 7-2.8 7-7 0-3-1.6-5.3-3.5-7-.3 2-1.3 3.4-2.8 4C13 8 11.6 5.2 9.5 3 9.3 6.5 5 9 5 14c0 4.2 3 7 7 7z"/>'),
  chip: P('<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>'),
  percent: P('<path d="M19 5L5 19"/><circle cx="7" cy="7" r="2.5"/><circle cx="17" cy="17" r="2.5"/>'),
  barrel: P('<ellipse cx="12" cy="5" rx="7" ry="2.5"/><path d="M5 5v14c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V5M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5"/>'),
  virus: P('<circle cx="12" cy="12" r="5"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5M4.9 4.9l3.6 3.6M15.5 15.5l3.6 3.6M4.9 19.1l3.6-3.6M15.5 8.5l3.6-3.6"/>'),
  bank: P('<path d="M3 10l9-6 9 6M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 21h18"/>'),
  sliders: P('<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>'),
  compare: P('<path d="M7 4v16M17 4v16M3 8h8M13 16h8"/>'),
  logout: P('<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 16l-4-4 4-4M6 12h10"/>'),
  lock: P('<rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>'),
  eye: P('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>'),
  eyeOff: P('<path d="M3 3l18 18"/><path d="M10.6 5.6A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-3 3.7M6.6 6.6A15.8 15.8 0 0 0 2.5 12S6 18.5 12 18.5c1.7 0 3.2-.5 4.5-1.2"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>'),
  logoMark: P('<path d="M4 18c3-1 4-8 8-8s5 4 8-4" stroke-width="2.2"/><circle cx="20" cy="6" r="1.6" fill="currentColor" stroke="none"/>'),
};

// ---------------------------------------------------------- logos/avatars
// Company logos are loaded from a public logo CDN by ticker; any miss falls back to a monogram.
const AV = ["#5b6fd6", "#2f9c8f", "#c56a3a", "#8a5cc7", "#3e86c9", "#b8506e", "#5e8d3b", "#a07c25", "#4a7a9c", "#7d6bb3"];
export function avatarColor(s) {
  let h = 0;
  for (const c of String(s || "")) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AV[h % AV.length];
}
export function logo(row, size = "") {
  const kind = row.kind;
  if (kind === "cash") return `<span class="logo ${size}" style="background:color-mix(in srgb,var(--accent-2) 22%,var(--surface-3));color:var(--accent-2)">${ICONS.cash}</span>`;
  const label = row.label || row.ticker || row.name || "?";
  const mono = esc(String(label).replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "?");
  if (kind === "manual" || !row.ticker) return `<span class="logo ${size}" style="background:${avatarColor(label)}">${mono}</span>`;
  const t = String(row.ticker).split(".")[0].replace(/[^A-Za-z0-9-]/g, "");
  return `<span class="logo ${size}" style="background:${avatarColor(label)}">${mono}<img alt="" loading="lazy" referrerpolicy="no-referrer"
    src="https://financialmodelingprep.com/image-stock/${encodeURIComponent(t)}.png" onerror="this.remove()"></span>`;
}

export function alertBox(kind, html) {
  return `<div class="alert ${kind}">${kind === "info" ? ICONS.info : ICONS.alert}<div class="grow">${html}</div></div>`;
}

export function theme() { return document.documentElement.dataset.theme || "dark"; }
export function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
