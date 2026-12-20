// Interaction layer: micro-interactions shared by every view.
// Everything here is presentation only — no analytics state lives in this module.
//
//   toggle squash      checkboxes are switches whose knob squashes on press and springs on release
//   hold to confirm    [data-hold] elements only act after a press-and-hold (pointer or keyboard)
//   tab pill glide     .seg / .tabs / side nav get an indicator that glides between options
//   magnetic button    [data-magnetic] buttons lean toward the pointer
//   skeleton handoff   .skel-root placeholders cross-fade into the content that replaces them
//   button to progress progressButton() morphs a button into a progress track and back
//   origin-aware menu  openMenu() scales a menu out of its trigger (or the cursor)
//   search expand      the top-bar search grows from an icon into a command field (see app.js)
//   velocity tilt      .metric / [data-tilt] cards tilt with pointer velocity and settle back
//   liquid heart       heartButton() fills/drains a heart with liquid

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// ------------------------------------------------------------ toggle squash
// Styling lives in CSS (:active squashes the knob). On change, a brief class
// stretches the knob mid-travel so keyboard toggles get the same feel.
document.addEventListener("change", (e) => {
  const el = e.target;
  if (!(el instanceof HTMLInputElement) || el.type !== "checkbox") return;
  el.classList.remove("sq");
  void el.offsetWidth;
  el.classList.add("sq");
  setTimeout(() => el.classList.remove("sq"), 170);
}, true);

// ---------------------------------------------------------- hold to confirm
const HOLD_MS = 900;
let holding = null;

export function confirmedClick(el) {
  el._holdOk = true;
  try { el.click(); } finally { el._holdOk = false; }
}

function holdTip(el, text) {
  document.querySelectorAll(".hold-tip").forEach((t) => t.remove());
  const r = el.getBoundingClientRect();
  const tip = document.createElement("div");
  tip.className = "hold-tip";
  tip.textContent = text;
  document.body.appendChild(tip);
  const tw = tip.offsetWidth;
  const below = r.top < 50;
  tip.style.left = `${clamp(r.left + r.width / 2 - tw / 2, 6, innerWidth - tw - 6)}px`;
  tip.style.top = `${below ? r.bottom + 8 : r.top - tip.offsetHeight - 8}px`;
  tip.classList.add(below ? "below" : "above");
  requestAnimationFrame(() => tip.classList.add("show"));
  setTimeout(() => { tip.classList.remove("show"); setTimeout(() => tip.remove(), 200); }, 1300);
}

function startHold(el) {
  if (el.disabled || holding) return;
  const ms = +(el.dataset.holdMs || HOLD_MS);
  el.style.setProperty("--hold-ms", `${ms}ms`);
  el.classList.remove("hold-done");
  el.classList.add("holding");
  holding = { el, t: setTimeout(() => {
    holding = null;
    el.classList.remove("holding");
    el.classList.add("hold-done");
    setTimeout(() => el.classList.remove("hold-done"), 450);
    confirmedClick(el);
  }, ms), start: performance.now(), ms };
}

function endHold(nudge = true) {
  if (!holding) return;
  const { el, t, start, ms } = holding;
  clearTimeout(t);
  holding = null;
  el.classList.remove("holding");
  if (nudge && performance.now() - start < ms * 0.6) {
    el.classList.remove("hold-nudge");
    void el.offsetWidth;
    el.classList.add("hold-nudge");
    holdTip(el, el.dataset.hold || "Hold to confirm");
  }
}

document.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  const el = e.target.closest("[data-hold]");
  if (el) startHold(el);
}, true);
document.addEventListener("pointerup", () => endHold(true), true);
document.addEventListener("pointercancel", () => endHold(false), true);
document.addEventListener("pointerleave", () => endHold(false), true);
document.addEventListener("pointerout", (e) => { if (holding && e.target === holding.el && !holding.el.contains(e.relatedTarget)) endHold(false); }, true);
document.addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && e.target.matches?.("[data-hold]")) {
    e.preventDefault();
    if (!e.repeat) startHold(e.target);
  }
}, true);
document.addEventListener("keyup", (e) => {
  if ((e.key === "Enter" || e.key === " ") && holding && e.target === holding.el) endHold(true);
}, true);
// a plain click on a hold element never acts
document.addEventListener("click", (e) => {
  const el = e.target.closest?.("[data-hold]");
  if (el && !el._holdOk) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);

// ----------------------------------------------------------- tab pill glide
const gliderMemory = new Map();   // key -> last rect, so the pill glides across re-renders

function gliderKey(c) {
  if (c.id) return "#" + c.id;
  if (c.dataset.seg) return "seg:" + c.dataset.seg;
  const all = [...document.querySelectorAll("#main .seg, #main .tabs")];
  return `${location.hash}:${c.classList.contains("tabs") ? "tabs" : "seg"}:${all.indexOf(c)}`;
}

function placeGlider(c, animate) {
  const g = c._glider;
  const on = c.querySelector(c.id === "nav" ? "a.active" : ":scope > button.on, :scope > a.on");
  if (!on) { g.style.opacity = "0"; return; }
  const rect = { x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight };
  const key = gliderKey(c);
  const prev = c._gliderRect || (!c._gliderInit && gliderMemory.get(key));
  c._gliderInit = true;
  const apply = (r) => {
    g.style.transform = `translate(${r.x}px, ${r.y}px)`;
    g.style.width = `${r.w}px`;
    g.style.height = `${r.h}px`;
  };
  if (prev && animate && !reduced() && (prev.x !== rect.x || prev.y !== rect.y || prev.w !== rect.w)) {
    g.style.transition = "none";
    apply(prev);
    void g.offsetWidth;
    g.style.transition = "";
    g.classList.remove("stretch");
    void g.offsetWidth;
    g.classList.add("stretch");
  } else if (!animate) {
    g.style.transition = "none";
    apply(rect);
    void g.offsetWidth;
    g.style.transition = "";
  }
  apply(rect);
  g.style.opacity = "1";
  c._gliderRect = rect;
  gliderMemory.set(key, rect);
}

function initGlide(c) {
  if (c._glider) return;
  const g = document.createElement("span");
  g.className = "glider";
  g.setAttribute("aria-hidden", "true");
  c.prepend(g);
  c._glider = g;
  c.classList.add("has-glider");
  placeGlider(c, true);
  new MutationObserver(() => placeGlider(c, true)).observe(c, { subtree: true, attributes: true, attributeFilter: ["class"] });
}
addEventListener("resize", () => document.querySelectorAll(".has-glider").forEach((c) => c._glider && placeGlider(c, false)));

// --------------------------------------------------------- magnetic button
let magnets = [];
let magFrame = 0;
document.addEventListener("pointermove", (e) => {
  if (reduced() || e.pointerType === "touch") return;
  cancelAnimationFrame(magFrame);
  magFrame = requestAnimationFrame(() => {
    magnets = [...document.querySelectorAll("[data-magnetic]")];
    for (const el of magnets) {
      const r = el.getBoundingClientRect();
      const pad = 26;
      const inside = !el.disabled && e.clientX > r.left - pad && e.clientX < r.right + pad && e.clientY > r.top - pad && e.clientY < r.bottom + pad;
      if (inside) {
        const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
        el.classList.add("magnet-on");
        el.style.setProperty("--mx", `${clamp(dx * 0.22, -7, 7)}px`);
        el.style.setProperty("--my", `${clamp(dy * 0.35, -5, 5)}px`);
      } else if (el.classList.contains("magnet-on")) {
        el.classList.remove("magnet-on");
        el.style.setProperty("--mx", "0px");
        el.style.setProperty("--my", "0px");
      }
    }
  });
}, { passive: true });

// --------------------------------------------------------- skeleton handoff
const bar = (w, h = 10, extra = "") => `<i class="sk" style="width:${w};height:${h}px;${extra}"></i>`;
const skPanel = (h, lines = 4) => `<div class="panel sk-panel"><div class="ph">${bar("120px", 9)}</div>
  <div class="pb" style="height:${h}px;display:flex;flex-direction:column;gap:10px">${Array.from({ length: lines }, (_, i) => bar(`${92 - ((i * 17) % 40)}%`)).join("")}</div></div>`;
const skKpis = (n) => `<div class="kpis">${Array.from({ length: n }, () => `<div class="kpi">${bar("70%", 8)}${bar("55%", 18, "margin-top:7px")}${bar("40%", 8, "margin-top:6px")}</div>`).join("")}</div>`;

export function skeleton(kind, title = "", note = "") {
  const head = `<div class="view-head"><div class="titles"><h1>${title}</h1>${note ? `<span class="sub">${note}</span>` : ""}</div></div>`;
  if (kind === "lookup") return `<span class="skel-root" data-skel="lookup" data-t="${performance.now()}" style="display:flex;gap:12px;align-items:center;flex:1">${bar("48px")}${bar("150px")}${bar("110px")}${bar("60px")}<span class="dim" style="font-size:11px">${note}</span></span>`;
  if (kind === "detail") return `<div class="skel-root" data-skel="detail" data-t="${performance.now()}">${skKpis(4)}${skPanel(140, 5)}</div>`;
  let body;
  if (kind === "stress") {
    body = `<div class="grid g-side-main" style="align-items:start"><div class="panel sk-panel">${Array.from({ length: 12 }, (_, i) =>
      `<div style="display:flex;justify-content:space-between;padding:9px 10px;border-bottom:1px solid var(--border)">${bar(`${55 + ((i * 13) % 30)}%`)}${bar("38px")}</div>`).join("")}</div>
      <div>${skKpis(4)}${skPanel(260, 6)}</div></div>`;
  } else if (kind === "sensitivity") {
    body = `${skKpis(6)}<div class="grid g2">${skPanel(280, 6)}${skPanel(280, 6)}</div>`;
  } else {
    body = `${skKpis(5)}<div class="grid g-main-side">${skPanel(300, 7)}${skPanel(300, 7)}</div>`;
  }
  return `<div class="skel-root" data-skel="view" data-t="${performance.now()}">${head}${body}</div>`;
}

function handoff(main, oldSkel) {
  const id = oldSkel.dataset.skel;
  const target = id === "view" ? main : main.querySelector(`[data-handoff="${id}"]`);
  if (!target || target.querySelector(".skel-root")) return;
  // a skeleton seen for under ~150 ms is noise: skip the cross-fade
  if (reduced() || performance.now() - +(oldSkel.dataset.t || 0) < 150) return;
  const mr = main.getBoundingClientRect();
  oldSkel.classList.add("skel-out");
  if (id === "view") {
    const cs = getComputedStyle(main);
    Object.assign(oldSkel.style, { top: `${parseFloat(cs.paddingTop) + main.scrollTop}px`, left: cs.paddingLeft, right: cs.paddingRight });
    [...main.children].forEach((ch, i) => { ch.style.animationDelay = `${Math.min(i, 6) * 45}ms`; ch.classList.add("handoff-in"); });
  } else {
    const r = target.getBoundingClientRect();
    Object.assign(oldSkel.style, { top: `${r.top - mr.top + main.scrollTop}px`, left: `${r.left - mr.left}px`, width: `${r.width}px`, height: `${r.height}px` });
    target.classList.add("handoff-in");
  }
  main.appendChild(oldSkel);
  setTimeout(() => oldSkel.remove(), 420);
  setTimeout(() => main.querySelectorAll(".handoff-in").forEach((el) => { el.classList.remove("handoff-in"); el.style.animationDelay = ""; }), 900);
}

// ----------------------------------------------------- button to progress
// The server returns a simulation in one response, so progress is an
// estimate from previous run times; the bar only completes when the result arrives.
export function progressButton(buttons, { label = "Working…", short = label, estimateMs = 1500 } = {}) {
  const els = buttons.filter(Boolean);
  const t0 = performance.now();
  els.forEach((b) => {
    b._orig = b._orig || b.innerHTML;
    const w = b.offsetWidth;
    b.style.width = `${w}px`;
    b.classList.add("to-progress");
    b.innerHTML = `<span class="pg-fill"></span><span class="pg-label">${w < 170 ? short : label}</span>`;
  });
  let raf = 0, stopped = false;
  const tick = () => {
    if (stopped) return;
    const t = performance.now() - t0;
    const p = 0.92 * (1 - Math.exp(-2.2 * t / Math.max(estimateMs, 200)));
    els.forEach((b) => b.style.setProperty("--p", p.toFixed(4)));
    raf = requestAnimationFrame(tick);
  };
  tick();
  const finish = (ok, text) => {
    stopped = true;
    cancelAnimationFrame(raf);
    els.forEach((b) => {
      if (!b.isConnected) return;
      b.style.setProperty("--p", ok ? "1" : b.style.getPropertyValue("--p"));
      b.classList.add(ok ? "pg-done" : "pg-fail");
      const lab = b.querySelector(".pg-label");
      if (lab) lab.textContent = text;
    });
    return new Promise((res) => setTimeout(() => {
      els.forEach((b) => {
        if (!b.isConnected) return;
        b.classList.remove("to-progress", "pg-done", "pg-fail");
        b.style.width = "";
        b.innerHTML = b._orig;
        b._orig = null;
        b.classList.add("pg-back");
        setTimeout(() => b.classList.remove("pg-back"), 300);
      });
      res();
    }, ok ? 1100 : 1400));
  };
  return { done: (text = "Done") => finish(true, text), fail: (text = "Failed") => finish(false, text), elapsed: () => performance.now() - t0 };
}

// ------------------------------------------------------- origin-aware menu
let openMenuEl = null;

export function closeMenu(instant = false) {
  if (!openMenuEl) return;
  const m = openMenuEl;
  openMenuEl = null;
  m._trigger?.setAttribute("aria-expanded", "false");
  if (instant) m.remove();
  else {
    m.classList.remove("open");
    m.classList.add("closing");
    setTimeout(() => m.remove(), reduced() ? 0 : 150);
  }
  document.removeEventListener("pointerdown", m._outside, true);
  document.removeEventListener("keydown", m._keys, true);
}

/**
 * items: [{label, sub?, icon?, onSelect?, hold?, danger?, global?, html?, header?, sep?}]
 * anchor: an element (menu drops from it) or {x, y} (context menu at the cursor).
 */
export function openMenu(anchor, items, { className = "", minWidth = 220, onMount, instant = false, keys = true } = {}) {
  closeMenu(instant);
  const m = document.createElement("div");
  m.className = `menu ${className}`;
  m.setAttribute("role", "menu");
  m.innerHTML = items.map((it, i) => {
    if (it.sep) return `<div class="menu-sep" role="separator"></div>`;
    if (it.header) return `<div class="menu-head">${it.header}</div>`;
    const attrs = [`data-i="${i}"`, `role="menuitem"`, `tabindex="-1"`];
    if (it.hold) attrs.push(`data-hold="${it.hold}"`);
    if (it.global) attrs.push(`data-global="${it.global}"`);
    return `<button class="menu-item ${it.danger ? "danger" : ""} ${it.active ? "active" : ""}" ${attrs.join(" ")}>
      ${it.lead || ""}<span class="mi-main"><span class="mi-label">${it.label}</span>${it.sub ? `<span class="mi-sub">${it.sub}</span>` : ""}</span>${it.trail || ""}</button>`;
  }).join("");
  m.style.minWidth = `${minWidth}px`;
  document.body.appendChild(m);

  // position, flipping where there is no room, then point transform-origin at the source
  const mw = m.offsetWidth, mh = m.offsetHeight;
  let x, y, ox, oy;
  if (anchor instanceof Element) {
    const r = anchor.getBoundingClientRect();
    m._trigger = anchor;
    anchor.setAttribute("aria-expanded", "true");
    x = clamp(r.left, 8, innerWidth - mw - 8);
    const down = r.bottom + 6 + mh < innerHeight - 8 || r.top < mh + 14;
    y = down ? r.bottom + 6 : r.top - 6 - mh;
    ox = clamp(r.left + r.width / 2 - x, 12, mw - 12);
    oy = down ? -6 : mh + 6;
  } else {
    const right = anchor.x + mw < innerWidth - 8;
    const down = anchor.y + mh < innerHeight - 8;
    x = right ? anchor.x : anchor.x - mw;
    y = down ? anchor.y : anchor.y - mh;
    x = clamp(x, 8, innerWidth - mw - 8);
    y = clamp(y, 8, innerHeight - mh - 8);
    ox = anchor.x - x; oy = anchor.y - y;
  }
  Object.assign(m.style, { left: `${x}px`, top: `${y}px`, transformOrigin: `${ox}px ${oy}px` });
  if (instant) { m.style.transition = "none"; m.classList.add("open"); void m.offsetWidth; m.style.transition = ""; }
  else requestAnimationFrame(() => m.classList.add("open"));

  m.addEventListener("click", (e) => {
    const b = e.target.closest(".menu-item");
    if (!b || e.target.closest("[data-keep-open]")) return;
    const it = items[+b.dataset.i];
    if (!it.global) closeMenu();
    else setTimeout(closeMenu, 0);
    it.onSelect && it.onSelect(e);
  });
  m._outside = (e) => { if (!m.contains(e.target) && !(m._trigger && m._trigger.contains(e.target))) closeMenu(); };
  m._keys = (e) => {
    const list = [...m.querySelectorAll(".menu-item")];
    const i = list.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); const t = m._trigger; closeMenu(); t?.focus(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); list[(i + 1) % list.length]?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); list[(i - 1 + list.length) % list.length]?.focus(); }
  };
  document.addEventListener("pointerdown", m._outside, true);
  if (keys) document.addEventListener("keydown", m._keys, true);
  openMenuEl = m;
  if (keys && anchor instanceof Element && !(anchor.matches("input"))) requestAnimationFrame(() => m.querySelector(".menu-item.active, .menu-item")?.focus({ preventScroll: true }));
  onMount && onMount(m);
  return m;
}
addEventListener("resize", closeMenu);
document.addEventListener("scroll", (e) => { if (openMenuEl && !openMenuEl.contains(e.target)) closeMenu(); }, true);

// ------------------------------------------------------------ velocity tilt
const tilts = new Map();   // el -> {rx, ry, vrx, vry, tx, ty}
const lastPt = new WeakMap(); // el -> last pointer sample, kept even while the card is at rest
let tiltRaf = 0;
document.addEventListener("pointermove", (e) => {
  if (reduced() || e.pointerType === "touch") return;
  const el = e.target.closest?.(".metric, [data-tilt]");
  if (!el) return;
  const now = performance.now();
  const last = lastPt.get(el);
  lastPt.set(el, { x: e.clientX, y: e.clientY, t: now });
  if (!last || now - last.t > 120) return;           // need two recent samples for a velocity
  const s = tilts.get(el) || { rx: 0, ry: 0, vrx: 0, vry: 0, tx: 0, ty: 0 };
  const dt = Math.max(now - last.t, 8);
  const vx = (e.clientX - last.x) / dt, vy = (e.clientY - last.y) / dt;   // px per ms
  s.ty = clamp(vx * 3.5, -4.5, 4.5);      // horizontal speed -> rotateY
  s.tx = clamp(-vy * 3.5, -4.5, 4.5);     // vertical speed -> rotateX
  tilts.set(el, s);
  if (!tiltRaf) tiltRaf = requestAnimationFrame(stepTilt);
}, { passive: true });

function stepTilt() {
  tiltRaf = 0;
  for (const [el, s] of tilts) {
    // spring toward the target; the target decays so the card settles when the pointer slows
    for (const ax of ["x", "y"]) {
      const r = "r" + ax, v = "vr" + ax, t = "t" + ax;
      s[v] = (s[v] + (s[t] - s[r]) * 0.16) * 0.74;
      s[r] += s[v];
      s[t] *= 0.86;
    }
    if (!el.isConnected || (Math.abs(s.rx) + Math.abs(s.ry) + Math.abs(s.tx) + Math.abs(s.ty) < 0.02)) {
      el.style.transform = "";
      tilts.delete(el);
      continue;
    }
    el.style.transform = `perspective(700px) rotateX(${s.rx.toFixed(2)}deg) rotateY(${s.ry.toFixed(2)}deg)`;
  }
  if (tilts.size) tiltRaf = requestAnimationFrame(stepTilt);
}

// ------------------------------------------------------------- liquid heart
let heartN = 0;
const HEART = "M12 21s-7.5-4.6-9.6-9.2C.9 8.4 2.9 4.5 6.6 4.5c2.1 0 3.6 1.2 4.4 2.6h2c.8-1.4 2.3-2.6 4.4-2.6 3.7 0 5.7 3.9 4.2 7.3C19.5 16.4 12 21 12 21z";
export function heartButton(on, { title = "Favourite", attrs = "" } = {}) {
  const id = `lh${++heartN}`;
  return `<span class="lheart ${on ? "on" : ""}" role="button" tabindex="0" aria-pressed="${on}" title="${title}" ${attrs}>
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <defs><clipPath id="${id}"><path d="${HEART}"/></clipPath></defs>
      <g clip-path="url(#${id})"><g class="liquid"><path class="wave" d="M-24 6 q6 -3 12 0 t12 0 t12 0 t12 0 t12 0 V30 H-24 z"/></g></g>
      <path class="outline" d="${HEART}"/>
    </svg></span>`;
}
/** Toggle a heart rendered by heartButton(); returns the new state. */
export function toggleHeart(el, force) {
  const on = force ?? !el.classList.contains("on");
  el.classList.toggle("on", on);
  el.setAttribute("aria-pressed", String(on));
  el.classList.remove("pour");
  void el.offsetWidth;
  el.classList.add("pour");
  clearTimeout(el._pour);
  el._pour = setTimeout(() => el.classList.remove("pour"), 1100);
  return on;
}

// ----------------------------------------------------------------- enhance
export function enhance(root = document) {
  root.querySelectorAll(".seg, .tabs").forEach(initGlide);
  const nav = document.getElementById("nav");
  if (nav) initGlide(nav);
}

/** Watch #main: enhance new content and hand skeletons off to what replaces them. */
export function watch(main) {
  new MutationObserver((muts) => {
    const removedSkels = [];
    for (const m of muts) {
      if (m.target !== main) continue;
      m.removedNodes.forEach((n) => {
        if (n.nodeType !== 1 || n.classList.contains("skel-out")) return;
        const s = n.matches(".skel-root") ? n : n.querySelector(".skel-root");
        if (s) removedSkels.push(s);
      });
    }
    enhance(main);
    removedSkels.forEach((s) => handoff(main, s));
  }).observe(main, { childList: true, subtree: true });
}
