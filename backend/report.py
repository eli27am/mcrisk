"""Printable investment-committee risk report (self-contained HTML with inline SVG charts)."""
import html
from datetime import datetime, timezone
from typing import Dict, List, Optional

from .config import BENCHMARK_LABEL, DATA_SOURCE_NAME
from .portfolio import allocations

ESC = html.escape


def money(x: Optional[float], dec: int = 0) -> str:
    if x is None:
        return "–"
    neg = x < 0
    ax = abs(x)
    if ax >= 1e9:
        s = f"${ax / 1e9:,.2f}bn"
    elif ax >= 1e6:
        s = f"${ax / 1e6:,.2f}m"
    else:
        s = f"${ax:,.{dec}f}"
    return f"−{s}" if neg else s


def pct(x: Optional[float], dec: int = 1, sign: bool = False) -> str:
    if x is None:
        return "–"
    s = f"{x * 100:+.{dec}f}%" if sign else f"{x * 100:.{dec}f}%"
    return s.replace("-", "−")


def loss(x: Optional[float], dec: int = 1) -> str:
    """Loss figure (positive = loss); a non-positive VaR means the tail quantile is still a gain."""
    if x is None:
        return "–"
    return "no loss" if x <= 0 else pct(x, dec)


def loss_usd(x: Optional[float]) -> str:
    if x is None:
        return "–"
    return "no loss" if x <= 0 else money(x)


def num(x: Optional[float], dec: int = 2) -> str:
    return "–" if x is None else f"{x:.{dec}f}".replace("-", "−")


# ------------------------------------------------------------------ svg
INK, MUTED, GRID = "#1b2533", "#6b7686", "#e3e7ed"
BLUE, BLUE_L, RED = "#2f5f98", "#9db7d8", "#b4413c"


def _scale(v, lo, hi, a, b):
    return a + (v - lo) / (hi - lo) * (b - a) if hi > lo else (a + b) / 2


def svg_fan(t: List[float], fan: Dict[str, List[float]], invested: List[float], w=680, h=260) -> str:
    pl, pr, pt, pb = 64, 12, 12, 28
    lo = min(fan["5"])
    hi = max(fan["95"])
    lo = min(lo, min(invested))
    hi = max(hi, max(invested))
    pad = (hi - lo) * 0.05
    lo, hi = max(lo - pad, 0), hi + pad
    X = lambda v: _scale(v, t[0], t[-1], pl, w - pr)
    Y = lambda v: _scale(v, lo, hi, h - pb, pt)
    out = [f'<svg viewBox="0 0 {w} {h}" width="100%" xmlns="http://www.w3.org/2000/svg" font-size="10" font-family="inherit">']
    for i in range(5):
        v = lo + (hi - lo) * i / 4
        out.append(f'<line x1="{pl}" x2="{w - pr}" y1="{Y(v):.1f}" y2="{Y(v):.1f}" stroke="{GRID}"/>'
                   f'<text x="{pl - 6}" y="{Y(v) + 3:.1f}" text-anchor="end" fill="{MUTED}">{money(v)}</text>')
    for yr in range(int(t[-1]) + 1):
        out.append(f'<text x="{X(yr):.1f}" y="{h - 10}" text-anchor="middle" fill="{MUTED}">Y{yr}</text>')

    def band(a, b, color, op):
        pts = [f"{X(x):.1f},{Y(y):.1f}" for x, y in zip(t, fan[a])]
        pts += [f"{X(x):.1f},{Y(y):.1f}" for x, y in reversed(list(zip(t, fan[b])))]
        return f'<polygon points="{" ".join(pts)}" fill="{color}" fill-opacity="{op}" stroke="none"/>'
    out.append(band("5", "95", BLUE, 0.13))
    out.append(band("10", "90", BLUE, 0.15))
    out.append(band("25", "75", BLUE, 0.22))
    line = lambda ys, c, wd, dash="": (f'<polyline fill="none" stroke="{c}" stroke-width="{wd}" {dash} points="'
                                       + " ".join(f"{X(x):.1f},{Y(y):.1f}" for x, y in zip(t, ys)) + '"/>')
    out.append(line(fan["50"], BLUE, 2))
    out.append(line(invested, MUTED, 1.2, 'stroke-dasharray="4 3"'))
    out.append("</svg>")
    return "".join(out)


def svg_hist(hist: Dict, marks: Dict[str, float], fmt=money, w=680, h=200) -> str:
    pl, pr, pt, pb = 12, 12, 16, 26
    edges, counts = hist["edges"], hist["counts"]
    lo, hi = edges[0], edges[-1]
    cmax = max(counts) or 1
    X = lambda v: _scale(v, lo, hi, pl, w - pr)
    out = [f'<svg viewBox="0 0 {w} {h}" width="100%" xmlns="http://www.w3.org/2000/svg" font-size="10">']
    bw = (w - pl - pr) / len(counts)
    for i, c in enumerate(counts):
        bh = c / cmax * (h - pt - pb)
        out.append(f'<rect x="{pl + i * bw:.1f}" y="{h - pb - bh:.1f}" width="{max(bw - 1, 0.5):.1f}" height="{bh:.1f}" fill="{BLUE_L}"/>')
    for i in range(5):
        v = lo + (hi - lo) * i / 4
        anchor = "start" if i == 0 else "end" if i == 4 else "middle"
        out.append(f'<text x="{X(v):.1f}" y="{h - 8}" text-anchor="{anchor}" fill="{MUTED}">{fmt(v)}</text>')
    for label, v in marks.items():
        if lo <= v <= hi:
            col = RED if label.startswith("P5") or "VaR" in label else INK
            out.append(f'<line x1="{X(v):.1f}" x2="{X(v):.1f}" y1="{pt}" y2="{h - pb}" stroke="{col}" stroke-dasharray="3 2"/>'
                       f'<text x="{X(v) + 3:.1f}" y="{pt + 2}" fill="{col}">{ESC(label)}</text>')
    out.append("</svg>")
    return "".join(out)


def svg_hbars(items: List[tuple], w=680, fmt=pct, color=BLUE) -> str:
    """items: (label, value[, secondary]) -> horizontal bars; negative values drawn leftwards."""
    rh, pl, pr = 18, 130, 60
    h = rh * len(items) + 10
    vals = [v for _, v, *rest in items]
    lo, hi = min(0, min(vals)), max(0, max(vals))
    X = lambda v: _scale(v, lo, hi, pl, w - pr)
    out = [f'<svg viewBox="0 0 {w} {h}" width="100%" xmlns="http://www.w3.org/2000/svg" font-size="10">']
    out.append(f'<line x1="{X(0):.1f}" x2="{X(0):.1f}" y1="0" y2="{h}" stroke="{GRID}"/>')
    for i, (lab, v, *rest) in enumerate(items):
        y = 4 + i * rh
        x0, x1 = sorted([X(0), X(v)])
        c = RED if v < 0 else color
        out.append(f'<text x="{pl - 6}" y="{y + 11}" text-anchor="end" fill="{INK}">{ESC(str(lab))[:22]}</text>'
                   f'<rect x="{x0:.1f}" y="{y + 2}" width="{max(x1 - x0, 0.5):.1f}" height="{rh - 6}" fill="{c}"/>'
                   f'<text x="{(x1 if v >= 0 else x0) + (4 if v >= 0 else -4):.1f}" y="{y + 11}" '
                   f'text-anchor="{"start" if v >= 0 else "end"}" fill="{MUTED}">{fmt(v)}</text>')
    out.append("</svg>")
    return "".join(out)


def corr_table(labels: List[str], c: List[List[float]]) -> str:
    def color(v):
        a = min(abs(v), 1)
        return f"rgba(47,95,152,{a * 0.75:.2f})" if v >= 0 else f"rgba(180,65,60,{a * 0.75:.2f})"
    head = "".join(f"<th>{ESC(l[:6])}</th>" for l in labels)
    rows = []
    for i, l in enumerate(labels):
        cells = "".join(f'<td style="background:{color(c[i][j])};color:{"#fff" if abs(c[i][j]) > 0.55 else INK}">'
                        f"{c[i][j]:.2f}</td>" for j in range(len(labels)))
        rows.append(f"<tr><th>{ESC(l[:8])}</th>{cells}</tr>")
    return f'<table class="corr"><tr><th></th>{head}</tr>{"".join(rows)}</table>'


# ----------------------------------------------------------------- body
CSS = """
@page { size: A4; margin: 14mm 12mm; }
* { box-sizing: border-box; }
body { font-family: -apple-system, "Helvetica Neue", "Segoe UI", Arial, sans-serif; color: #1b2533; font-size: 10.5px;
       line-height: 1.45; margin: 0; background: #f3f5f8; }
.page { max-width: 820px; margin: 0 auto; background: #fff; padding: 28px 34px; }
.toolbar { max-width: 820px; margin: 12px auto; text-align: right; }
.toolbar button { font: inherit; padding: 6px 14px; border: 1px solid #c5ccd6; background: #fff; border-radius: 3px; cursor: pointer; }
h1 { font-size: 19px; margin: 0 0 2px; letter-spacing: -0.01em; }
h2 { font-size: 12.5px; text-transform: uppercase; letter-spacing: .06em; color: #2f5f98; border-bottom: 1.5px solid #2f5f98;
     padding-bottom: 3px; margin: 22px 0 8px; break-after: avoid; }
h3 { font-size: 11px; margin: 12px 0 4px; }
.sub { color: #6b7686; font-size: 10px; }
table { width: 100%; border-collapse: collapse; margin: 4px 0 8px; font-variant-numeric: tabular-nums; }
th, td { padding: 3px 6px; border-bottom: 1px solid #e3e7ed; text-align: right; }
th { font-weight: 600; color: #6b7686; font-size: 9.5px; text-transform: uppercase; letter-spacing: .03em; }
th:first-child, td:first-child { text-align: left; }
table.corr td, table.corr th { text-align: center; padding: 2px; font-size: 8.5px; border: 1px solid #fff; }
.kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 10px 0; }
.kpi { border: 1px solid #e3e7ed; padding: 7px 9px; }
.kpi b { display: block; font-size: 15px; font-variant-numeric: tabular-nums; }
.kpi span { color: #6b7686; font-size: 9px; text-transform: uppercase; letter-spacing: .04em; }
.concl { background: #f5f8fc; border-left: 3px solid #2f5f98; padding: 8px 12px; margin: 8px 0; }
.concl ol { margin: 0; padding-left: 16px; } .concl li { margin: 3px 0; }
.note { color: #6b7686; font-size: 9.5px; }
.warn { color: #8a5a00; }
.tag { display: inline-block; font-size: 8.5px; padding: 0 5px; border-radius: 2px; border: 1px solid; }
.tag.h { color: #2f5f98; border-color: #9db7d8; } .tag.y { color: #8a5a00; border-color: #e2c58f; }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.avoid { break-inside: avoid; }
@media print { body { background: #fff; } .toolbar { display: none; } .page { padding: 0; max-width: none; } }
"""


def render(pf: Dict, ctx: Dict, est: Dict, run: Dict, stress_results: List[Dict], sens: Dict) -> str:
    res = run["result"]
    cfg = res["config"]
    o, r = res["outcome"], res["risk"]
    T = cfg["horizon_years"]
    ex = res.get("ex_ante") or {}
    now = datetime.now(timezone.utc).strftime("%d %b %Y %H:%M UTC")
    assets = est["assets"]
    labels = sens["labels"]
    rc = sens["analysis"]["risk_contributions"]["pct"]
    order = sorted(range(len(labels)), key=lambda i: -rc[i])
    top = order[0] if order else None
    worst = min(stress_results, key=lambda s: s["return"]) if stress_results else None
    p = {x["pct"]: x for x in o["percentiles"]}

    # ---------------------------------------------------------- conclusions
    concl = [
        f"<b>Range of outcomes ({T}y):</b> median value {money(o['median'])} ({pct(o['median_cagr'], 1)} p.a.); "
        f"90% of simulated outcomes fall between {money(p[5]['value'])} and {money(p[95]['value'])} "
        f"from an initial {money(o['initial_value'])}"
        + (f" (net capital invested after contributions/withdrawals: {money(o['net_invested'])})"
           if abs(o['net_invested'] - o['initial_value']) > 1 else "") + ".",
        f"<b>Potential loss:</b> {pct(o['prob_loss']['p'])} probability of ending below capital invested. "
        f"1-year 95% VaR is {loss(r['one_year']['var95']['var']) if r.get('one_year') else '–'} and the average loss in the worst 5% "
        f"of years (CVaR) is {loss(r['one_year']['var95']['cvar']) if r.get('one_year') else '–'}. "
        f"Median maximum drawdown over the horizon: {pct(r['max_drawdown']['median'])}; 1-in-20 paths draw down "
        f"more than {pct(r['max_drawdown']['percentiles']['95'])}.",
    ]
    if o.get("prob_target"):
        concl.append(f"<b>Target return:</b> {pct(o['prob_target']['p'])} probability of compounding at or above "
                     f"{pct(o['target_return'])} per year over {T} years.")
    if o.get("prob_outperform_benchmark"):
        concl.append(f"<b>Benchmark:</b> {pct(o['prob_outperform_benchmark']['p'])} probability of outperforming the "
                     f"S&amp;P 500 over {T} years under the stated assumptions.")
    if top is not None:
        concl.append(f"<b>Risk concentration:</b> {ESC(labels[top])} contributes {pct(rc[top])} of ex-ante volatility "
                     f"with a {pct(sens['weights'][top])} weight. Top three holdings contribute "
                     f"{pct(sum(rc[i] for i in order[:3]))} of risk.")
    if worst:
        concl.append(f"<b>Adverse scenarios:</b> worst tested scenario is “{ESC(worst['name'])}” "
                     f"({'historical replay' if worst['type'] == 'historical' else 'hypothetical'}): "
                     f"{pct(worst['return'], 1, True)} ({money(worst['pnl'])}).")

    # ---------------------------------------------------------- sections
    comp_rows = "".join(
        f"<tr><td>{ESC(rw['label'])}</td><td style='text-align:left'>{ESC((rw['name'] or '')[:34])}</td>"
        f"<td style='text-align:left'>{ESC(rw['sector'] or rw['asset_class'] or '')}</td>"
        f"<td>{money(rw['price'], 2) if rw['price'] and rw['kind'] != 'cash' else '–'}</td>"
        f"<td>{money(rw['value'])}</td><td>{pct(rw['weight'])}</td></tr>"
        for rw in sorted(ctx["valued"], key=lambda x: -x["value"]))
    sector_items = [(s["name"], s["weight"]) for s in allocations(ctx)["sector"]]

    def comp(a, k):
        return pct((a.get("er_components") or {}).get(k))

    asm_rows = "".join(
        f"<tr><td>{ESC(a['label'])}</td><td>{pct(a.get('weight'))}</td>"
        f"<td>{comp(a, 'historical')}</td><td>{comp(a, 'forward')}</td><td>{comp(a, 'blend')}</td><td>{comp(a, 'reliability')}</td>"
        f"<td><b>{pct(a['expected_return'])}</b></td>"
        f"<td style='text-align:left'>{ESC(a['er_source'] or '')}</td><td>{pct(a['volatility'])}</td>"
        f"<td style='text-align:left'>{ESC(a['vol_source'] or '')}</td><td>{num(a['beta'])}</td>"
        f"<td>{(a['historical'] or {}).get('n_obs', '–')}</td>"
        f"<td style='text-align:left' class='warn'>{ESC(', '.join(a['flags']))}</td></tr>" for a in assets)

    pct_rows = "".join(
        f"<tr><td>P{x['pct']}{' (median)' if x['pct'] == 50 else ''}</td><td>{money(x['value'])}</td>"
        f"<td>{pct(x['total_return'], 1, True)}</td><td>{pct(x['cagr'], 1, True)}</td><td>{money(x['pnl'])}</td></tr>"
        for x in o["percentiles"] if x["pct"] in (5, 10, 25, 50, 75, 90, 95))
    thr_rows = "".join(f"<tr><td>≥ {pct(x['threshold'], 0)} p.a.</td><td>{pct(x['p'])}</td></tr>"
                       for x in o["prob_thresholds"])
    hz_rows = "".join(
        f"<tr><td>{h['years']}y</td><td>{loss(h['var95']['var'])}</td><td>{loss(h['var95']['cvar'])}</td>"
        f"<td>{loss(h['var99']['var'])}</td><td>{loss(h['var99']['cvar'])}</td><td>{pct(h['prob_loss'])}</td>"
        f"<td>{pct(h['p5_cagr'], 1, True)}</td><td>{pct(h['median_cagr'], 1, True)}</td></tr>" for h in r["horizons"])

    metrics = [
        ("Value at Risk 95% / 99% (horizon)", f"{loss(r['var95_pct'])} / {loss(r['var99_pct'])}",
         f"{loss_usd(r['var95_usd'])} / {loss_usd(r['var99_usd'])}",
         "Loss not exceeded in 95% / 99% of simulated outcomes over the full horizon."),
        ("CVaR 95% / 99% (horizon)", f"{loss(r['cvar95_pct'])} / {loss(r['cvar99_pct'])}",
         f"{loss_usd(r['cvar95_usd'])} / {loss_usd(r['cvar99_usd'])}",
         "Average loss in the worst 5% / 1% of outcomes (expected shortfall)."),
        ("Annualised volatility", pct(r["annual_volatility"]), f"ex-ante {pct(ex.get('volatility'))}",
         "Typical one-year dispersion of returns (st. dev. of log returns)."),
        ("Downside deviation", pct(r["downside_deviation"]), "",
         "Volatility of returns below the risk-free rate only."),
        ("Sharpe ratio", num(r["sharpe"]), f"ex-ante {num(ex.get('sharpe'))}",
         "Excess return over the risk-free rate per unit of volatility."),
        ("Sortino ratio", num(r["sortino"]), "", "Excess return per unit of downside deviation."),
        ("Probability of capital loss", pct(r["prob_capital_loss"]), "",
         f"Share of paths ending below net capital invested after {T} years."),
        ("Max drawdown (median / P95)", f"{pct(r['max_drawdown']['median'])} / {pct(r['max_drawdown']['percentiles']['95'])}",
         "", "Largest peak-to-trough decline along each path (month-end sampling)."),
    ]
    met_rows = "".join(f"<tr><td>{a}</td><td>{b}</td><td>{c}</td><td style='text-align:left' class='note'>{d}</td></tr>"
                       for a, b, c, d in metrics)

    def stress_rows(kind):
        rows = []
        for s in stress_results:
            if s["type"] != kind:
                continue
            worst_h = min(s["holdings"], key=lambda h: h["pnl"])
            extra = (f"{ESC(s['start'])} → {ESC(s['end'])}" if kind == "historical" else "")
            bench = pct(s.get("benchmark_return"), 1, True) if kind == "historical" else ""
            notes = ""
            if kind == "historical" and (s["n_proxy"] or s["n_missing"]):
                notes = f"<span class='warn'>{s['n_proxy']} β-proxy, {s['n_missing']} no data</span>"
            rows.append(f"<tr><td>{ESC(s['name'])}</td><td style='text-align:left'>{extra}</td>"
                        f"<td>{pct(s['return'], 1, True)}</td><td>{money(s['pnl'])}</td>"
                        + (f"<td>{bench}</td>" if kind == "historical" else "")
                        + f"<td style='text-align:left'>{ESC(worst_h['label'])} ({money(worst_h['pnl'])})</td>"
                        f"<td style='text-align:left'>{notes}</td></tr>")
        return "".join(rows)

    rc_rows = "".join(
        f"<tr><td>{ESC(labels[i])}</td><td>{pct(sens['weights'][i])}</td><td>{pct(sens['vols'][i])}</td>"
        f"<td>{pct(sens['analysis']['risk_contributions']['mcr'][i])}</td><td>{pct(rc[i])}</td>"
        f"<td>{num(rc[i] / sens['weights'][i] if sens['weights'][i] else None)}</td></tr>" for i in order)
    alt_rows = "".join(
        f"<tr><td>{ESC(a['name'])}</td><td>{pct(a['stats']['expected_return'])}</td><td>{pct(a['stats']['volatility'])}</td>"
        f"<td>{num(a['stats']['sharpe'])}</td><td>{pct(a['stats']['param_var95_1y'])}</td>"
        f"<td>{num(a['concentration']['effective_n'], 1)}</td><td>{pct(a['concentration']['max_weight'])}</td></tr>"
        for a in (sens.get("alternatives") or []))
    conc = sens["analysis"]["concentration"]
    div = sens["analysis"]["diversification"]
    prov_rows = "".join(f"<tr><td>{ESC(x['ticker'])}</td><td>{ESC(x['currency'])}</td><td>{x['history_start'] or '–'}</td>"
                        f"<td>{x['last_close_date'] or '–'}</td><td>{ESC((x['retrieved_at'] or '–')[:16])}</td></tr>"
                        for x in ctx["provenance"])
    warn_list = "".join(f"<li>{ESC(w)}</li>" for w in (est["warnings"] + ctx["warnings"]))
    cd = est["correlation_diagnostics"]
    window = est["window"]
    a_set = est["settings"]
    mk = est["market"]
    fwd_txt = (f"risk-free {pct(est['risk_free']['value'], 2)} + β × equity risk premium {pct(mk.get('equity_risk_premium'), 2)} "
               f"(S&amp;P 500 forward assumption {pct(mk.get('forward'))})")
    method = {"capm": "forward"}.get(a_set["return_method"], a_set["return_method"])
    method_txt = {
        "historical": "historical estimates only (extrapolation of past returns)",
        "forward": f"forward-looking equilibrium estimates only: {fwd_txt}",
        "blend": f"blend of {pct(a_set['blend_weight'], 0)} historical and {pct(1 - a_set['blend_weight'], 0)} forward-looking estimates, "
                 f"where forward-looking = {fwd_txt}",
        "reliability": f"reliability-weighted blend of historical and forward-looking estimates: weight on history = τ² ÷ (τ² + s.e.²) "
                       f"with τ = {pct(mk.get('prior_uncertainty'), 1)} (uncertainty assumed for the forward estimate) and s.e. the standard "
                       f"error of each historical mean; forward-looking = {fwd_txt}",
    }[method]
    dist_txt = ("multivariate normal" if cfg["distribution"] == "normal"
                else f"multivariate Student-t (ν = {cfg['t_df']}, variance-matched)")

    fan_svg = svg_fan(res["time_years"], res["fan"], res["net_invested_path"])
    hist_svg = svg_hist(o["histogram_value"], {"P5": p[5]["value"], "Median": o["median"], "P95": p[95]["value"]})
    rc_svg = svg_hbars([(labels[i], rc[i]) for i in order[:15]])
    sec_svg = svg_hbars(sector_items[:12])
    stress_svg = svg_hbars([(s["name"][:22], s["return"]) for s in stress_results])

    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<title>Risk report – {ESC(pf['name'])}</title><style>{CSS}</style></head><body>
<div class="toolbar"><button onclick="window.print()">Print / Save as PDF</button></div>
<div class="page">
<div class="sub">PORTFOLIO RISK REPORT · MONTE CARLO SIMULATION</div>
<h1>{ESC(pf['name'])}</h1>
<div class="sub">Prepared {now} · Market data: {ESC(DATA_SOURCE_NAME)}, prices as of {ESC(ctx['as_of'] or '–')} ·
Run {ESC(run['id'])} ({ESC(run['created_at'][:16])}) · Seed {cfg['seed']}</div>

<div class="kpis">
<div class="kpi"><span>Portfolio value</span><b>{money(o['initial_value'])}</b></div>
<div class="kpi"><span>Median value, {T}y</span><b>{money(o['median'])}</b></div>
<div class="kpi"><span>1y VaR 95%</span><b>{loss(r['one_year']['var95']['var']) if r.get('one_year') else '–'}</b></div>
<div class="kpi"><span>P(capital loss), {T}y</span><b>{pct(o['prob_loss']['p'])}</b></div>
</div>

<h2>Key conclusions</h2>
<div class="concl"><ol>{''.join(f'<li>{c}</li>' for c in concl)}</ol></div>
<p class="note">All figures are model outputs under the assumptions in Section 3; they are not forecasts or guarantees.
Expected returns based on historical data are subject to large estimation error.</p>

<h2>1 · Portfolio composition</h2>
<table><tr><th>Ticker</th><th style="text-align:left">Name</th><th style="text-align:left">Sector / class</th><th>Price</th><th>Value</th><th>Weight</th></tr>
{comp_rows}<tr><td><b>Total</b></td><td></td><td></td><td></td><td><b>{money(ctx['total'])}</b></td><td><b>100.0%</b></td></tr></table>
<div class="avoid"><h3>Sector allocation (fund look-through)</h3>{sec_svg}</div>

<h2>2 · Monte Carlo outcome distribution</h2>
<div class="avoid"><h3>Projected portfolio value — percentile bands (P5–P95, P10–P90, P25–P75, median; dashed: net capital invested)</h3>{fan_svg}</div>
<div class="avoid"><h3>Distribution of portfolio value after {T} years ({cfg['n_sims']:,} simulations)</h3>{hist_svg}</div>
<div class="grid2">
<div><h3>Percentile projections</h3><table><tr><th>Percentile</th><th>Value</th><th>Total return</th><th>Annualised</th><th>P&amp;L vs invested</th></tr>{pct_rows}</table>
<p class="note">Expected (mean) value {money(o['mean'])} ± {money(o['mean_se'])} (Monte Carlo s.e.). Annualised return of the mean outcome {pct(o['cagr_of_mean'])}; median annualised return {pct(o['median_cagr'])}.</p></div>
<div><h3>Probability of achieving annualised return</h3><table><tr><th>Threshold</th><th>Probability</th></tr>{thr_rows}</table>
<p class="note">P(gain) {pct(o['prob_gain']['p'])} · P(loss) {pct(o['prob_loss']['p'])}{' · P(outperform S&amp;P 500) ' + pct(o['prob_outperform_benchmark']['p']) if o.get('prob_outperform_benchmark') else ''}{' · P(depletion) ' + pct(o['prob_depletion']['p']) if o['prob_depletion']['p'] > 0 else ''}</p></div>
</div>

<h2>3 · Methodology &amp; assumptions</h2>
<p><b>Model.</b> {cfg['n_sims']:,} correlated paths of monthly asset returns over {T} years. Each holding follows geometric Brownian
motion with {dist_txt} shocks; correlation is imposed by Cholesky factorisation of the estimated correlation matrix, so
holdings are not simulated independently. The S&amp;P 500 benchmark ({ESC(BENCHMARK_LABEL)}) is simulated jointly with the
portfolio. Rebalancing: {ESC(cfg['rebalance'])}. Annual net cash flow: {money(cfg['annual_flow'])} (paid monthly; contributions
invested at current target weights, withdrawals pro rata). Random seed {cfg['seed']}{', antithetic variates' if cfg['antithetic'] else ''}.
No transaction costs, taxes or fees are modelled.</p>
<p><b>Inputs.</b> Expected returns: {method_txt}. The S&amp;P 500 benchmark uses the same method (β = 1): {pct(mk.get('expected_return'))}
(historical {pct(mk.get('historical'))}). Per-asset user overrides take precedence. Expected returns are assumptions, not forecasts: the
equity risk premium is a judgement and historical means carry large standard errors. Volatilities and correlations estimated from {ESC(window['frequency'])} log returns
of dividend-adjusted prices between {window['start']} and {window['end']}. Correlation shrinkage toward the average correlation:
{pct(a_set['correlation_shrinkage'], 0)}. Risk-free rate {pct(est['risk_free']['value'], 2)} ({ESC(str(est['risk_free']['source']))}).
Expected return m is the arithmetic expected annual return; log drift = ln(1+m) − σ²/2.</p>
<table><tr><th>Holding</th><th>Weight</th><th>Hist. E[R]</th><th>Fwd E[R]</th><th>Blend</th><th>Rel.-wtd</th><th>Used E[R]</th><th style="text-align:left">Source</th><th>Volatility</th><th style="text-align:left">Source</th><th>β</th><th>Obs.</th><th style="text-align:left">Flags</th></tr>{asm_rows}</table>
<p class="note">Correlation matrix: minimum eigenvalue {num(cd.get('min_eigenvalue_before'), 4)}{'; repaired to the nearest valid correlation matrix (max adjustment ' + num(cd['max_abs_adjustment'], 3) + ')' if cd.get('repaired') else '; positive definite, no repair required'}.
Engine check: simulated mean {money(res['diagnostics'].get('simulated_expected_value'))} vs closed-form {money(res['diagnostics'].get('analytic_expected_value'))}.</p>
{('<h3>Data limitations &amp; warnings</h3><ul class="note warn">' + warn_list + '</ul>') if warn_list else ''}

<h2>4 · Risk metrics</h2>
<table><tr><th>Metric</th><th>%</th><th>$ / comparison</th><th style="text-align:left">Interpretation</th></tr>{met_rows}</table>
<h3>Expected shortfall across horizons (time-weighted returns, cumulative)</h3>
<table><tr><th>Horizon</th><th>VaR 95%</th><th>CVaR 95%</th><th>VaR 99%</th><th>CVaR 99%</th><th>P(loss)</th><th>P5 ann.</th><th>Median ann.</th></tr>{hz_rows}</table>

<h2>5 · Stress tests</h2>
<h3><span class="tag h">HISTORICAL</span> Replays using actual holding returns over past S&amp;P 500 peak-to-trough windows</h3>
<table><tr><th>Event</th><th style="text-align:left">Window</th><th>Portfolio</th><th>P&amp;L</th><th>S&amp;P 500</th><th style="text-align:left">Largest loss</th><th style="text-align:left">Data</th></tr>{stress_rows('historical')}</table>
<p class="note">Holdings without prices over a window are proxied as β × S&amp;P 500 return (flagged). Cash is assumed flat.</p>
<h3><span class="tag y">HYPOTHETICAL</span> Illustrative scenario assumptions (sector / asset-class shocks, not historical data)</h3>
<table><tr><th>Scenario</th><th></th><th>Portfolio</th><th>P&amp;L</th><th style="text-align:left">Largest loss</th><th></th></tr>{stress_rows('hypothetical')}</table>
<div class="avoid">{stress_svg}</div>

<h2>6 · Risk contribution &amp; diversification</h2>
<div class="grid2"><div>
<table><tr><th>Holding</th><th>Weight</th><th>Vol.</th><th>Marginal</th><th>% of risk</th><th>Risk/weight</th></tr>{rc_rows}</table>
</div><div>{rc_svg}
<p class="note">Ex-ante portfolio volatility {pct(sens['analysis']['stats']['volatility'])}; weighted-average holding volatility
{pct(div['weighted_avg_vol'])}; diversification reduces volatility by {pct(div['benefit'])} (diversification ratio {num(div['ratio'])}).
Effective number of holdings {num(conc['effective_n'], 1)} (by weight) and {num(conc.get('risk_effective_n'), 1)} (by risk);
top-5 weight {pct(conc['top5_weight'])}.</p></div></div>
<div class="avoid"><h3>Correlation matrix</h3>{corr_table(labels, sens['correlation'])}</div>
<div class="avoid"><h3>Alternative allocations (cash weight held constant)</h3>
<table><tr><th>Allocation</th><th>Exp. return</th><th>Volatility</th><th>Sharpe</th><th>1y VaR 95% (param.)</th><th>Eff. N</th><th>Max weight</th></tr>{alt_rows}</table></div>

<h2>Appendix · Data provenance</h2>
<table><tr><th>Ticker</th><th>Currency</th><th>History from</th><th>Last close</th><th>Retrieved (UTC)</th></tr>{prov_rows}</table>
<p class="note">Source: {ESC(DATA_SOURCE_NAME)}. Prices are dividend- and split-adjusted for return estimation; non-USD prices converted
at daily Yahoo FX closes. Yahoo Finance is an unofficial, best-effort data source; verify critical figures independently.</p>
</div></body></html>"""
