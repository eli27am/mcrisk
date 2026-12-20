// ECharts wrappers on the MC Risk design system. Colours are read from the theme tokens at draw time,
// so every chart follows light / dark mode. Categorical colours use a validated 8-slot order
// (blue, orange, aqua, yellow, magenta, green, violet, red); a 9th category folds into "Other".
import { money, pct, num, esc } from "./util.js";

const CAT = {
  dark: ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"],
  light: ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"],
};
const v = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

// Live colour tokens. `C` is refreshed before every draw so views can keep importing it.
export const C = {};
export function syncTheme() {
  const dark = (document.documentElement.dataset.theme || "dark") === "dark";
  Object.assign(C, {
    dark, text: v("--text"), text2: v("--text-2"), text3: v("--text-3"), surface: v("--surface"), surface2: v("--surface-2"),
    grid: dark ? "rgba(148,163,184,.08)" : "rgba(15,23,42,.06)", axis: dark ? "rgba(148,163,184,.18)" : "rgba(15,23,42,.14)",
    blue: v("--accent"), accent: v("--accent"), aqua: v("--accent-2"), orange: dark ? "#e76624" : "#f47230",
    red: v("--neg"), green: v("--pos"), warn: v("--warn"), neutral: dark ? "#3a4252" : "#d5dbe4",
    cat: CAT[dark ? "dark" : "light"], other: dark ? "#5b6577" : "#a3adbb",
  });
  return C;
}
syncTheme();
const FONT = getComputedStyle(document.documentElement).getPropertyValue("--sans").trim() || "Inter, system-ui, sans-serif";
export const catColor = (i) => C.cat[i % C.cat.length];

const registry = new Map();
const _ctx = document.createElement("canvas").getContext("2d");
function labelMargin(names, cap = 180) {
  _ctx.font = `12.5px ${FONT}`;
  const w = Math.max(0, ...names.map((n) => _ctx.measureText(String(n)).width));
  return Math.min(Math.ceil(w) + 16, cap);
}
const ro = new ResizeObserver((entries) => entries.forEach((e) => registry.get(e.target)?.resize()));

export function mount(el, option) {
  if (!el) return null;
  registry.forEach((c, e) => { if (!e.isConnected) { ro.unobserve(e); c.dispose(); registry.delete(e); } });
  let ch = registry.get(el);
  if (!ch) {
    ch = echarts.init(el, null, { renderer: "canvas" });
    registry.set(el, ch);
    ro.observe(el);
  }
  ch.setOption({ animation: true, animationDuration: 500, animationEasing: "cubicOut", animationDurationUpdate: 350,
    textStyle: { fontFamily: FONT, color: C.text2, fontSize: 12 }, ...option }, true);
  return ch;
}
export function disposeAll() {
  registry.forEach((ch, el) => { ro.unobserve(el); ch.dispose(); });
  registry.clear();
}

const tip = () => ({
  backgroundColor: C.surface, borderColor: C.axis, borderWidth: 1, padding: [10, 12],
  textStyle: { color: C.text, fontFamily: FONT, fontSize: 12.5 },
  extraCssText: `box-shadow:0 12px 32px -12px rgba(0,0,0,${C.dark ? 0.7 : 0.25});border-radius:10px;`,
});
const axis = () => ({
  axisLine: { lineStyle: { color: C.axis } }, axisTick: { show: false },
  axisLabel: { color: C.text3, fontSize: 11.5 }, splitLine: { lineStyle: { color: C.grid } },
});
const row = (k, val, color) => `<div style="display:flex;justify-content:space-between;gap:22px;line-height:1.7">
  <span style="color:${C.text2}">${color ? `<i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${color};margin-right:7px"></i>` : ""}${k}</span><b style="font-weight:600">${val}</b></div>`;
export const rgba = (hex, a) => {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

// ------------------------------------------------------------- fan chart
export function fanChart(el, res, { showPaths = false, nPaths = 200 } = {}) {
  syncTheme();
  const t = res.time_years;
  const f = res.fan;
  const T = t[t.length - 1];
  const months = t.map((_, i) => i);
  const diff = (a, b) => a.map((x, i) => x - b[i]);
  const base = C.blue;
  const stack = (name, lower, upper, a) => [
    { name: name + "-base", type: "line", data: lower, stack: name, symbol: "none", lineStyle: { opacity: 0 }, silent: true, tooltip: { show: false } },
    { name, type: "line", data: diff(upper, lower), stack: name, symbol: "none", lineStyle: { opacity: 0 },
      itemStyle: { color: rgba(base, a + 0.25) }, areaStyle: { color: rgba(base, a) }, silent: true, tooltip: { show: false } },
  ];
  const series = [];
  if (showPaths) {
    res.sample_paths.slice(0, nPaths).forEach((p, i) => series.push({
      name: "path" + i, type: "line", data: p, symbol: "none", silent: true, tooltip: { show: false }, animation: false,
      lineStyle: { color: C.dark ? "#a8b4c8" : "#64748b", width: 0.6, opacity: C.dark ? 0.16 : 0.18 }, z: 1,
    }));
  }
  const endLbl = (color, weight = 500) => ({ show: true, formatter: (p) => money(p.value, 0, true), color, fontSize: 11.5, fontWeight: weight, distance: 6 });
  series.push(
    ...stack("5th–95th", f["5"], f["95"], C.dark ? 0.13 : 0.09),
    ...stack("10th–90th", f["10"], f["90"], C.dark ? 0.17 : 0.12),
    ...stack("25th–75th", f["25"], f["75"], C.dark ? 0.28 : 0.2),
    { name: "p95line", type: "line", data: f["95"], symbol: "none", lineStyle: { color: rgba(base, 0.55), width: 1, type: [4, 3] }, z: 5, tooltip: { show: false }, endLabel: endLbl(C.text2) },
    { name: "p5line", type: "line", data: f["5"], symbol: "none", lineStyle: { color: rgba(base, 0.55), width: 1, type: [4, 3] }, z: 5, tooltip: { show: false }, endLabel: endLbl(C.text2) },
    { name: "Mean", type: "line", data: res.fan_mean, symbol: "none", itemStyle: { color: C.aqua }, lineStyle: { color: C.aqua, width: 1.5, type: [6, 4] }, z: 5 },
    { name: "Capital invested", type: "line", data: res.net_invested_path, symbol: "none", itemStyle: { color: C.text3 }, lineStyle: { color: C.text3, width: 1.2, type: [2, 3] }, z: 4 },
    { name: "Median", type: "line", data: f["50"], symbol: "none", itemStyle: { color: base }, lineStyle: { color: base, width: 2.6 }, z: 6, endLabel: endLbl(C.text, 650) },
  );
  const step = T <= 1 ? 3 : T <= 3 ? 6 : 12;
  return mount(el, {
    grid: { left: 64, right: 80, top: 40, bottom: 34 },
    legend: { top: 0, left: 0, icon: "roundRect", itemWidth: 14, itemHeight: 8, itemGap: 18, textStyle: { color: C.text2, fontSize: 12 },
      data: ["Median", "25th–75th", "10th–90th", "5th–95th", "Mean", "Capital invested"] },
    tooltip: {
      ...tip(), trigger: "axis", axisPointer: { type: "line", lineStyle: { color: C.text3, type: [3, 3] } },
      formatter: (ps) => {
        const i = ps[0].dataIndex;
        const yr = Math.floor(i / 12), mo = i % 12;
        const head = i === 0 ? "Today" : `Year ${yr}${mo ? ` · month ${mo}` : ""}`;
        return `<div style="font-weight:600;margin-bottom:6px">${head}</div>` +
          row("95th percentile", money(f["95"][i], 0, true)) + row("90th", money(f["90"][i], 0, true)) + row("75th", money(f["75"][i], 0, true)) +
          row("Median", money(f["50"][i], 0, true), base) + row("25th", money(f["25"][i], 0, true)) + row("10th", money(f["10"][i], 0, true)) +
          row("5th percentile", money(f["5"][i], 0, true)) +
          `<div style="border-top:1px solid ${C.axis};margin:6px 0"></div>` + row("Mean", money(res.fan_mean[i], 0, true), C.aqua) + row("Capital invested", money(res.net_invested_path[i], 0, true), C.text3);
      },
    },
    xAxis: { type: "category", data: months, boundaryGap: false, ...axis(), splitLine: { show: false },
      axisLabel: { ...axis().axisLabel, interval: (i) => i % step === 0, formatter: (x) => (+x === 0 ? "Today" : T <= 1 ? `${x}m` : `Year ${x / 12}`) } },
    yAxis: { type: "value", scale: true, ...axis(), axisLine: { show: false }, axisLabel: { ...axis().axisLabel, formatter: (x) => money(x, 0, true) } },
    series,
  });
}

// ------------------------------------------------------------- histogram
export function histogram(el, hist, { marks = [], fmt = (x) => money(x, 0, true), color = null, xLabel = "", splitAt = null } = {}) {
  syncTheme();
  const e = hist.edges;
  const data = hist.counts.map((c, i) => [(e[i] + e[i + 1]) / 2, c / hist.n, e[i], e[i + 1]]);
  const col = color || C.blue;
  return mount(el, {
    grid: { left: 50, right: 20, top: 44, bottom: 40 },
    tooltip: { ...tip(), trigger: "item",
      formatter: (p) => `<div style="font-weight:600;margin-bottom:4px">${fmt(p.data[2])} – ${fmt(p.data[3])}</div>${row("Share of paths", pct(p.data[1], 2))}` },
    xAxis: { type: "value", min: e[0], max: e[e.length - 1], ...axis(), splitLine: { show: false },
      name: xLabel, nameLocation: "middle", nameGap: 26, nameTextStyle: { color: C.text3, fontSize: 12 },
      axisLabel: { ...axis().axisLabel, formatter: fmt, hideOverlap: true } },
    yAxis: { type: "value", ...axis(), axisLine: { show: false }, axisLabel: { ...axis().axisLabel, formatter: (x) => pct(x, 1) } },
    series: [{
      type: "custom", data,
      renderItem: (params, api) => {
        const x0 = api.coord([api.value(2), 0]);
        const x1 = api.coord([api.value(3), api.value(1)]);
        const below = splitAt !== null && api.value(0) < splitAt;
        return { type: "rect", shape: { x: x0[0] + 1, y: x1[1], width: Math.max(x1[0] - x0[0] - 2, 0.8), height: x0[1] - x1[1], r: [2, 2, 0, 0] },
          style: { fill: below ? C.red : col, opacity: 0.9 } };
      },
      encode: { x: 0, y: 1 },
      markLine: {
        symbol: "none", silent: true, animation: false,
        label: { color: C.text, fontSize: 11.5, fontFamily: FONT, fontWeight: 600, formatter: (p) => p.name },
        data: marks.map((m, i) => ({ name: m.label, xAxis: m.value, lineStyle: { color: m.color || C.text2, type: [4, 3], width: 1.2 },
          label: { distance: [0, (i % 2) * 15 + 2], color: m.color || C.text } })),
      },
    }],
  });
}

// ------------------------------------------------------- horizontal bars
export function hbars(el, items, { fmt = (x) => pct(x), color = null, max = null, height = null, tooltip = null, onClick = null, rowH = 30 } = {}) {
  syncTheme();
  const names = items.map((d) => d.name).reverse();
  const vals = items.map((d) => ({ value: d.value, itemStyle: { color: d.color || (d.value < 0 ? C.red : color || C.blue), borderRadius: d.value < 0 ? [4, 0, 0, 4] : [0, 4, 4, 0] } })).reverse();
  el.style.height = (height || items.length * rowH + 16) + "px";
  const ch = mount(el, {
    grid: { left: labelMargin(names), right: 72, top: 6, bottom: 6 },
    tooltip: { ...tip(), trigger: "item", formatter: tooltip || ((p) => `<b>${esc(p.name)}</b><br>${fmt(p.value)}`) },
    xAxis: { type: "value", max, ...axis(), axisLabel: { show: false }, splitLine: { show: false } },
    yAxis: { type: "category", data: names, ...axis(), axisLine: { show: false }, axisLabel: { color: C.text, fontSize: 12.5, width: labelMargin(names) - 12, overflow: "truncate" } },
    series: [{ type: "bar", data: vals, barMaxWidth: 14, barCategoryGap: "38%", showBackground: true,
      backgroundStyle: { color: C.dark ? "rgba(148,163,184,.05)" : "rgba(15,23,42,.035)", borderRadius: 4 },
      label: { show: true, position: "right", color: C.text2, fontSize: 12, fontFamily: FONT, fontWeight: 500, formatter: (p) => fmt(p.value) } }],
  });
  if (onClick) { ch.off("click"); ch.on("click", (p) => onClick(items[items.length - 1 - p.dataIndex], p)); el.style.cursor = "pointer"; }
  return ch;
}

// ------------------------------------------------------- grouped bars (2)
export function groupedBars(el, names, a, b, { aName, bName, fmt = (x) => pct(x), height = null } = {}) {
  syncTheme();
  el.style.height = (height || names.length * 34 + 44) + "px";
  const rn = [...names].reverse();
  return mount(el, {
    grid: { left: labelMargin(names), right: 24, top: 30, bottom: 26 },
    legend: { top: 0, right: 0, icon: "roundRect", itemWidth: 12, itemHeight: 8, textStyle: { color: C.text2, fontSize: 12 } },
    tooltip: { ...tip(), trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: C.dark ? "rgba(255,255,255,.03)" : "rgba(15,23,42,.03)" } },
      formatter: (ps) => `<div style="font-weight:600;margin-bottom:4px">${esc(ps[0].name)}</div>` + ps.map((p) => row(p.seriesName, fmt(p.value), p.color)).join("") },
    xAxis: { type: "value", ...axis(), axisLabel: { ...axis().axisLabel, formatter: (x) => fmt(x) } },
    yAxis: { type: "category", data: rn, ...axis(), axisLine: { show: false }, axisLabel: { color: C.text, fontSize: 12.5, width: labelMargin(names) - 12, overflow: "truncate" } },
    series: [
      { name: aName, type: "bar", data: [...a].reverse(), barMaxWidth: 10, barGap: "30%", itemStyle: { color: C.dark ? "#4a5568" : "#c3cbd6", borderRadius: [0, 3, 3, 0] } },
      { name: bName, type: "bar", data: [...b].reverse(), barMaxWidth: 10, itemStyle: { color: C.blue, borderRadius: [0, 3, 3, 0] } },
    ],
  });
}

// ------------------------------------------------------ correlation heat
export function corrHeatmap(el, labels, corr, { onClick = null, sources = null } = {}) {
  syncTheme();
  const n = labels.length;
  const data = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) data.push([j, n - 1 - i, corr[i][j], i, j]);
  const size = Math.max(280, Math.min(36 * n + 100, 680));
  el.style.height = size + "px";
  el.style.maxWidth = size + 170 + "px";
  const ch = mount(el, {
    grid: { left: 8, right: 76, top: 8, bottom: 8, containLabel: true },
    tooltip: { ...tip(), formatter: (p) => {
      const [, , val, i, j] = p.data;
      const src = sources ? sources[i][j] : "";
      return `<b>${esc(labels[i])} × ${esc(labels[j])}</b><br>${row("Correlation", num(val, 3))}${src && i !== j ? `<span style="color:${C.text3}">${esc(src)}</span>` : ""}`;
    } },
    xAxis: { type: "category", data: labels, ...axis(), axisLine: { show: false }, axisLabel: { color: C.text2, fontSize: 11.5, rotate: 45, interval: 0 }, splitLine: { show: false } },
    yAxis: { type: "category", data: [...labels].reverse(), ...axis(), axisLine: { show: false }, axisLabel: { color: C.text2, fontSize: 11.5, interval: 0 }, splitLine: { show: false } },
    visualMap: { min: -1, max: 1, dimension: 2, calculable: false, orient: "vertical", right: 0, top: "middle", itemHeight: 160, itemWidth: 10,
      text: ["+1", "−1"], textStyle: { color: C.text3, fontSize: 11 },
      inRange: { color: C.dark ? ["#d0504f", "#7a3a3d", "#2b3240", "#2a5a9a", "#5b9cf2"] : ["#d33b3b", "#f1b2ae", "#eef1f5", "#9cc1f4", "#2f6fe4"] } },
    series: [{ type: "heatmap", data, itemStyle: { borderColor: C.surface, borderWidth: 2, borderRadius: 3 },
      label: { show: n <= 14, color: C.text, fontSize: 10.5, fontFamily: FONT, formatter: (p) => p.data[2].toFixed(2) },
      emphasis: { itemStyle: { borderColor: C.text, borderWidth: 1 } } }],
  });
  if (onClick) { ch.off("click"); ch.on("click", (p) => onClick(p.data[3], p.data[4])); }
  return ch;
}

// -------------------------------------------------------------- donut
/** items: [{name, value, color?, extra?}] — the caller folds categories beyond 8 into "Other". */
export function donut(el, items, { center = "", sub = "", onClick = null, fmt = (x) => pct(x, 1), selected = null } = {}) {
  syncTheme();
  const total = items.reduce((s, d) => s + d.value, 0) || 1;
  const ch = mount(el, {
    tooltip: { ...tip(), trigger: "item", formatter: (p) => `<b>${esc(p.name)}</b><br>${row("Weight", fmt(p.value / total))}${p.data.extra ? row("Value", p.data.extra) : ""}` },
    title: { text: center, subtext: sub, left: "center", top: "center", itemGap: 4,
      textStyle: { color: C.text, fontSize: 21, fontWeight: 650, fontFamily: FONT }, subtextStyle: { color: C.text3, fontSize: 12, fontFamily: FONT } },
    series: [{ type: "pie", radius: ["64%", "88%"], padAngle: 1.5, itemStyle: { borderRadius: 5, borderColor: C.surface, borderWidth: 2 },
      label: { show: false }, labelLine: { show: false }, selectedMode: onClick ? "single" : false, selectedOffset: 6,
      emphasis: { scale: true, scaleSize: 5 },
      data: items.map((d, i) => ({ name: d.name, value: d.value, extra: d.extra, selected: selected === d.name, itemStyle: { color: d.color || catColor(i) } })) }],
  });
  if (onClick) { ch.off("click"); ch.on("click", (p) => onClick(p.name)); el.style.cursor = "pointer"; }
  return ch;
}

// ----------------------------------------------- historical performance
export function perfChart(el, h, { showDrawdown = true } = {}) {
  syncTheme();
  const dates = h.dates;
  const pf = h.portfolio, bm = h.benchmark;
  const bl = h.benchmark_label || "S&P 500";
  const grids = showDrawdown ? [{ left: 54, right: 18, top: 36, height: "60%" }, { left: 54, right: 18, top: "76%", bottom: 28 }] : [{ left: 54, right: 18, top: 36, bottom: 28 }];
  const ticks = dateTicks(dates);
  const xa = (gi, show) => ({ type: "category", data: dates, gridIndex: gi, boundaryGap: false, ...axis(), splitLine: { show: false },
    axisLabel: { ...axis().axisLabel, show, interval: (i) => ticks.has(i), formatter: (d) => fmtDate(d, dates) }, axisLine: { show: gi === grids.length - 1, lineStyle: { color: C.axis } } });
  return mount(el, {
    grid: grids,
    axisPointer: { link: [{ xAxisIndex: "all" }] },
    legend: { top: 0, left: 0, icon: "roundRect", itemWidth: 14, itemHeight: 8, itemGap: 18, textStyle: { color: C.text2, fontSize: 12 }, data: ["Portfolio", bl, ...(showDrawdown ? ["Drawdown"] : [])] },
    tooltip: { ...tip(), trigger: "axis", axisPointer: { type: "line", lineStyle: { color: C.text3, type: [3, 3] } },
      formatter: (ps) => {
        const i = ps[0].dataIndex;
        return `<div style="font-weight:600;margin-bottom:6px">${new Date(dates[i]).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</div>` +
          row("Portfolio", pct(pf[i] / 100 - 1, 1, true), C.blue) + row(bl, pct(bm[i] / 100 - 1, 1, true), C.orange) +
          row("Difference", pct(pf[i] / bm[i] - 1, 1, true)) + (showDrawdown ? row("Portfolio drawdown", pct(h.drawdown[i], 1), C.red) : "");
      } },
    xAxis: showDrawdown ? [xa(0, false), xa(1, true)] : [xa(0, true)],
    yAxis: [{ type: "value", gridIndex: 0, scale: true, ...axis(), axisLine: { show: false }, axisLabel: { ...axis().axisLabel, formatter: (x) => pct(x / 100 - 1, 0, true) } },
      ...(showDrawdown ? [{ type: "value", gridIndex: 1, max: 0, splitNumber: 2, ...axis(), axisLine: { show: false }, axisLabel: { ...axis().axisLabel, formatter: (x) => pct(x, 0) } }] : [])],
    series: [
      { name: "Portfolio", type: "line", data: pf, symbol: "none", lineStyle: { width: 2.2, color: C.blue }, itemStyle: { color: C.blue }, z: 3,
        areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: rgba(C.blue, C.dark ? 0.28 : 0.18) }, { offset: 1, color: rgba(C.blue, 0) }]) } },
      { name: bl, type: "line", data: bm, symbol: "none", lineStyle: { width: 1.6, color: C.orange }, itemStyle: { color: C.orange }, z: 2 },
      ...(showDrawdown ? [{ name: "Drawdown", type: "line", xAxisIndex: 1, yAxisIndex: 1, data: h.drawdown, symbol: "none", lineStyle: { width: 1, color: C.red },
        areaStyle: { color: rgba(C.red, C.dark ? 0.22 : 0.14) }, itemStyle: { color: C.red } }] : []),
    ],
  });
}
// Label only the first date of each year (long spans) or of each quarter / month (short spans).
function dateTicks(dates) {
  const span = (new Date(dates[dates.length - 1]) - new Date(dates[0])) / 864e5;
  const key = (d) => { const t = new Date(d); return span > 800 ? t.getFullYear() : span > 300 ? t.getFullYear() * 10 + Math.floor(t.getMonth() / 3) : t.getFullYear() * 100 + t.getMonth(); };
  const out = new Set();
  let step = span > 800 ? Math.max(1, Math.ceil(span / 365 / 9)) : 1, n = 0;
  dates.forEach((d, i) => { if (i > 0 && key(d) !== key(dates[i - 1])) { if (n++ % step === 0) out.add(i); } });
  return out;
}
function fmtDate(d, all) {
  const span = (new Date(all[all.length - 1]) - new Date(all[0])) / 864e5;
  const dt = new Date(d);
  return span > 800 ? String(dt.getFullYear()) : dt.toLocaleDateString("en-GB", { month: "short", year: "2-digit" });
}

// ------------------------------------------------------------ sparkline
export function sparkline(el, data, { color = null, area = true } = {}) {
  syncTheme();
  const col = color || C.blue;
  return mount(el, {
    animation: false, grid: { left: 0, right: 0, top: 2, bottom: 2 },
    xAxis: { type: "category", show: false, data: data.map((_, i) => i), boundaryGap: false },
    yAxis: { type: "value", show: false, scale: true },
    series: [{ type: "line", data, symbol: "none", lineStyle: { width: 1.6, color: col }, silent: true,
      areaStyle: area ? { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: rgba(col, 0.25) }, { offset: 1, color: rgba(col, 0) }]) } : undefined }],
  });
}

// ------------------------------------------------ concentration curve
export function concentrationCurve(el, labels, weights) {
  syncTheme();
  const order = weights.map((w, i) => [w, labels[i]]).sort((a, b) => b[0] - a[0]);
  let cum = 0;
  const cumw = order.map(([w]) => (cum += w));
  const n = order.length;
  const x = order.map((_, i) => i + 1);
  return mount(el, {
    grid: { left: 48, right: 20, top: 30, bottom: 40 },
    legend: { top: 0, left: 0, icon: "roundRect", itemWidth: 14, itemHeight: 8, textStyle: { color: C.text2, fontSize: 12 } },
    tooltip: { ...tip(), trigger: "axis", formatter: (ps) => {
      const i = ps[0].dataIndex;
      return `<div style="font-weight:600;margin-bottom:4px">Top ${i + 1} holding${i ? "s" : ""}</div>${row("Adds", esc(order[i][1]))}${row("Cumulative weight", pct(cumw[i], 1), C.blue)}${row("Equal-weight reference", pct((i + 1) / n, 1))}`;
    } },
    xAxis: { type: "category", data: x, name: "Number of holdings (largest first)", nameLocation: "middle", nameGap: 26, nameTextStyle: { color: C.text3, fontSize: 12 }, ...axis(), splitLine: { show: false } },
    yAxis: { type: "value", max: 1, ...axis(), axisLine: { show: false }, axisLabel: { ...axis().axisLabel, formatter: (v2) => pct(v2, 0) } },
    series: [
      { name: "Portfolio", type: "line", data: cumw, symbol: "circle", symbolSize: 6, lineStyle: { width: 2.2, color: C.blue }, itemStyle: { color: C.blue },
        areaStyle: { color: rgba(C.blue, C.dark ? 0.14 : 0.1) } },
      { name: "Equal weight", type: "line", data: x.map((i) => i / n), symbol: "none", lineStyle: { width: 1.2, color: C.text3, type: [4, 3] }, itemStyle: { color: C.text3 } },
    ],
  });
}

// ---------------------------------------------------- vertical bars
export function vbars(el, cats, vals, { fmt = (x) => pct(x), colors = null, height = null, names = null, pointColors = null } = {}) {
  syncTheme();
  if (height) el.style.height = height + "px";
  return mount(el, {
    grid: { left: 46, right: 12, top: 26, bottom: 30 },
    legend: names ? { top: 0, right: 0, icon: "roundRect", itemWidth: 12, itemHeight: 8, textStyle: { color: C.text2, fontSize: 12 } } : undefined,
    tooltip: { ...tip(), trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: C.dark ? "rgba(255,255,255,.03)" : "rgba(15,23,42,.03)" } },
      formatter: (ps) => `<div style="font-weight:600;margin-bottom:4px">${esc(ps[0].name)}</div>` + ps.map((p) => row(p.seriesName || "", fmt(p.value), p.color)).join("") },
    xAxis: { type: "category", data: cats, ...axis(), axisLabel: { ...axis().axisLabel, interval: 0 } },
    yAxis: { type: "value", ...axis(), axisLine: { show: false }, axisLabel: { ...axis().axisLabel, formatter: (x) => fmt(x) } },
    series: (Array.isArray(vals[0]) ? vals : [vals]).map((vs, k) => ({
      type: "bar", name: names ? names[k] : "", barMaxWidth: 28, barGap: "25%",
      itemStyle: { color: colors ? colors[k] : C.blue, borderRadius: [4, 4, 0, 0] },
      data: vs.map((x, j) => ({ value: x, itemStyle: { borderRadius: x < 0 ? [0, 0, 4, 4] : [4, 4, 0, 0], ...(pointColors ? { color: pointColors[j] } : {}) } })),
    })),
  });
}
