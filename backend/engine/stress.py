"""Stress testing: historical replays (actual returns) and hypothetical scenarios (assumed shocks)."""
from typing import Dict, List, Optional

import numpy as np
import pandas as pd

from ..config import CANONICAL_SECTORS

BUCKETS = CANONICAL_SECTORS + ["Fixed Income", "Commodities", "Cash", "Other"]

# Peak-to-trough windows of the S&P 500 for well-known drawdowns. The dates are facts; the returns of each
# holding over the window are computed from actual provider prices at run time.
HISTORICAL_EVENTS = [
    {"id": "dotcom", "name": "Dot-com bust", "start": "2000-03-24", "end": "2002-10-09",
     "description": "S&P 500 peak (24 Mar 2000) to trough (9 Oct 2002)."},
    {"id": "gfc", "name": "Global Financial Crisis", "start": "2007-10-09", "end": "2009-03-09",
     "description": "S&P 500 peak (9 Oct 2007) to trough (9 Mar 2009)."},
    {"id": "euro2011", "name": "2011 US downgrade / euro crisis", "start": "2011-04-29", "end": "2011-10-03",
     "description": "S&P 500 peak (29 Apr 2011) to trough (3 Oct 2011)."},
    {"id": "q4_2018", "name": "Q4 2018 sell-off", "start": "2018-09-20", "end": "2018-12-24",
     "description": "S&P 500 peak (20 Sep 2018) to trough (24 Dec 2018)."},
    {"id": "covid", "name": "COVID-19 crash", "start": "2020-02-19", "end": "2020-03-23",
     "description": "S&P 500 peak (19 Feb 2020) to trough (23 Mar 2020)."},
    {"id": "rates2022", "name": "2022 inflation & rate shock", "start": "2022-01-03", "end": "2022-10-12",
     "description": "S&P 500 peak (3 Jan 2022) to trough (12 Oct 2022)."},
]


def _s(tech, comm, cyc, dfn, fin, hc, ind, en, mat, re, ut, fi, cmd, cash, other):
    vals = [tech, comm, cyc, dfn, fin, hc, ind, en, mat, re, ut, fi, cmd, cash, other]
    return {b: v / 100.0 for b, v in zip(BUCKETS, vals)}


# Hypothetical scenarios: illustrative assumptions, fully editable by the user. They are NOT historical data.
HYPOTHETICAL_SCENARIOS = [
    {"id": "h_gfc", "name": "Global financial crisis-type downturn",
     "description": "Severe credit-driven bear market: financials and real estate hit hardest, flight to quality.",
     "shocks": _s(-45, -40, -50, -25, -65, -30, -50, -45, -50, -60, -30, 5, -40, 0, -40)},
    {"id": "h_covid", "name": "COVID-style market shock",
     "description": "Sudden, broad liquidity shock; energy and cyclicals fall most, rapid correlation spike.",
     "shocks": _s(-28, -27, -35, -20, -40, -25, -40, -55, -33, -40, -35, 2, -20, 0, -30)},
    {"id": "h_rates", "name": "Rising interest rates",
     "description": "Sharp rise in yields: long-duration equities, real estate, utilities and bonds de-rate.",
     "shocks": _s(-20, -15, -18, -8, 2, -8, -12, 5, -10, -25, -18, -12, 3, 0, -10)},
    {"id": "h_inflation", "name": "Inflationary environment",
     "description": "Persistent inflation: real assets and energy outperform, bonds and growth equities lose.",
     "shocks": _s(-22, -18, -20, -5, -8, -8, -10, 20, 8, -15, -10, -15, 25, 0, -10)},
    {"id": "h_recession", "name": "Recession",
     "description": "Earnings recession with falling yields: cyclicals and financials lag, defensives hold up.",
     "shocks": _s(-25, -22, -32, -10, -30, -12, -28, -30, -28, -25, -8, 6, -20, 0, -20)},
    {"id": "h_tech", "name": "Technology sector correction",
     "description": "Valuation reset concentrated in technology and growth-oriented communication services.",
     "shocks": _s(-35, -25, -15, -3, -8, -6, -8, -5, -6, -8, -2, 2, 0, 0, -10)},
    {"id": "h_commodity", "name": "Commodity price shock",
     "description": "Oil and materials spike: producers gain, consumers and transport-heavy sectors lose.",
     "shocks": _s(-10, -8, -15, -6, -8, -4, -12, 25, 10, -8, -6, -4, 35, 0, -8)},
    {"id": "h_geopolitical", "name": "Geopolitical crisis",
     "description": "Risk-off episode: equities fall, energy and gold rally, government bonds bid.",
     "shocks": _s(-15, -12, -16, -5, -15, -6, -12, 12, -5, -12, -4, 4, 15, 0, -12)},
    {"id": "h_custom", "name": "Custom scenario", "description": "Start from zero and define every shock yourself.",
     "shocks": _s(*([0] * 15))},
]


def holding_bucket_exposure(h: Dict) -> Dict[str, float]:
    """Exposure of a holding to stress buckets (sectors / asset classes)."""
    if h["kind"] == "cash":
        return {"Cash": 1.0}
    lt = h.get("look_through") or {}
    sec = h.get("sector")
    if sec in BUCKETS:
        return {sec: 1.0}
    if lt:
        return {(k if k in BUCKETS else "Other"): v for k, v in lt.items()}
    ac = h.get("asset_class")
    if ac == "Fixed Income":
        return {"Fixed Income": 1.0}
    if ac == "Commodities":
        return {"Commodities": 1.0}
    return {"Other": 1.0}


def _result(holdings: List[Dict], shocks: List[float], sources: List[str], meta: Dict) -> Dict:
    vals = np.array([h["value"] for h in holdings], float)
    total = vals.sum()
    sh = np.array(shocks, float)
    pnl = vals * sh
    after = vals + pnl
    loss = pnl.sum()
    rows = []
    for i, h in enumerate(holdings):
        rows.append({
            "key": h["key"], "label": h["label"], "value_before": float(vals[i]), "shock": float(sh[i]),
            "shock_source": sources[i], "pnl": float(pnl[i]), "value_after": float(after[i]),
            "weight_before": float(vals[i] / total) if total else 0.0,
            "weight_after": float(after[i] / after.sum()) if after.sum() > 0 else 0.0,
            "contribution_pct": float(pnl[i] / loss) if loss != 0 else 0.0,
            "contribution_return": float(pnl[i] / total) if total else 0.0,
        })
    # allocation by bucket before / after
    alloc_b, alloc_a = {}, {}
    for i, h in enumerate(holdings):
        for b, e in holding_bucket_exposure(h).items():
            alloc_b[b] = alloc_b.get(b, 0.0) + vals[i] * e
            alloc_a[b] = alloc_a.get(b, 0.0) + after[i] * e
    ta = after.sum()
    allocation = [{"bucket": b, "before": alloc_b[b] / total if total else 0, "after": alloc_a.get(b, 0) / ta if ta else 0}
                  for b in sorted(alloc_b, key=lambda k: -alloc_b[k])]
    return {**meta, "value_before": float(total), "value_after": float(ta), "pnl": float(loss),
            "return": float(loss / total) if total else 0.0, "holdings": rows, "allocation": allocation}


def run_hypothetical(holdings: List[Dict], scenario: Dict, bucket_overrides: Optional[Dict[str, float]] = None,
                     holding_overrides: Optional[Dict[str, float]] = None) -> Dict:
    buckets = dict(scenario["shocks"])
    buckets.update({k: float(v) for k, v in (bucket_overrides or {}).items() if k in BUCKETS})
    hov = holding_overrides or {}
    shocks, sources = [], []
    for h in holdings:
        if h["key"] in hov and hov[h["key"]] is not None:
            shocks.append(float(hov[h["key"]]))
            sources.append("holding override")
            continue
        exp = holding_bucket_exposure(h)
        shocks.append(sum(buckets.get(b, buckets["Other"]) * e for b, e in exp.items()))
        sources.append("look-through" if len(exp) > 1 else f"bucket: {next(iter(exp))}")
    meta = {"type": "hypothetical", "id": scenario["id"], "name": scenario["name"],
            "description": scenario["description"], "bucket_shocks": buckets}
    return _result(holdings, shocks, sources, meta)


def _window_return(px: Optional[pd.Series], start: str, end: str) -> Optional[float]:
    if px is None or px.empty:
        return None
    s, e = pd.Timestamp(start), pd.Timestamp(end)
    after_start = px[px.index >= s]
    before_end = px[px.index <= e]
    if after_start.empty or before_end.empty:
        return None
    d0, d1 = after_start.index[0], before_end.index[-1]
    if (d0 - s).days > 7 or (e - d1).days > 7 or d1 <= d0:   # no data close to the window
        return None
    return float(before_end.iloc[-1] / after_start.iloc[0] - 1)


def run_historical(holdings: List[Dict], event: Dict, prices: Dict[str, pd.Series],
                   bench_prices: Optional[pd.Series], holding_overrides: Optional[Dict[str, float]] = None) -> Dict:
    bench_ret = _window_return(bench_prices, event["start"], event["end"])
    hov = holding_overrides or {}
    shocks, sources = [], []
    n_proxy = n_missing = 0
    for h in holdings:
        if h["key"] in hov and hov[h["key"]] is not None:
            shocks.append(float(hov[h["key"]]))
            sources.append("holding override")
            continue
        if h["kind"] == "cash":
            shocks.append(0.0)
            sources.append("cash (0%)")
            continue
        r = _window_return(prices.get(h["key"]), event["start"], event["end"])
        if r is not None:
            shocks.append(r)
            sources.append("actual")
        elif h.get("beta") is not None and bench_ret is not None:
            shocks.append(float(h["beta"]) * bench_ret)
            sources.append("beta proxy (beta x S&P 500)")
            n_proxy += 1
        else:
            shocks.append(0.0)
            sources.append("no data (0%)")
            n_missing += 1
    meta = {"type": "historical", "id": event["id"], "name": event["name"], "description": event["description"],
            "start": event["start"], "end": event["end"], "benchmark_return": bench_ret,
            "n_proxy": n_proxy, "n_missing": n_missing}
    return _result(holdings, shocks, sources, meta)
