"""Portfolio valuation and the analysis pipeline that ties data retrieval to the engines."""
import uuid
from typing import Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

from . import storage
from .config import BENCHMARK_LABEL, BENCHMARK_TICKER, DATA_SOURCE_NAME
from .data import market_data as md
from .engine import estimation, sensitivity, simulation, stress

DEFAULT_NOTIONAL = 1_000_000.0
INPUT_MODES = ("shares", "value", "weight")
KINDS = ("market", "manual", "cash")


class PortfolioError(ValueError):
    pass


def _f(x) -> Optional[float]:
    if x is None or x == "":
        return None
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if np.isfinite(v) else None


def validate_portfolio_body(body: Dict) -> Dict:
    """Normalises and validates a portfolio document before it is stored."""
    name = (body.get("name") or "").strip() or "Untitled portfolio"
    holdings_in = body.get("holdings") or []
    if not isinstance(holdings_in, list):
        raise PortfolioError("holdings must be a list")
    holdings = []
    seen = set()
    for raw in holdings_in:
        h = dict(raw)
        h["id"] = h.get("id") or uuid.uuid4().hex[:8]
        kind = h.get("kind") or "market"
        if kind not in KINDS:
            raise PortfolioError(f"Unknown holding kind {kind!r}")
        h["kind"] = kind
        mode = h.get("input_mode") or ("value" if kind == "cash" else "shares")
        if mode not in INPUT_MODES:
            raise PortfolioError(f"Unknown input mode {mode!r}")
        if kind == "cash" and mode == "shares":
            mode = "value"
        h["input_mode"] = mode
        q = _f(h.get("quantity"))
        if q is None or q < 0:
            raise PortfolioError(f"Holding {h.get('ticker') or h.get('name')}: quantity must be a non-negative number")
        if mode == "weight" and q > 1:
            raise PortfolioError("Weights are fractions between 0 and 1")
        h["quantity"] = q
        if kind == "market":
            h["ticker"] = md.normalize_ticker(h.get("ticker", ""))
            ident = h["ticker"]
        elif kind == "cash":
            h["ticker"] = None
            h["name"] = h.get("name") or "Cash"
            ident = "cash:" + h["name"]
        else:
            h["ticker"] = (h.get("ticker") or "").strip().upper() or None
            if not (h.get("name") or "").strip():
                raise PortfolioError("Manual assets need a name")
            ident = "manual:" + (h.get("ticker") or h["name"])
            if mode == "shares" and (_f(h.get("manual_price")) or 0) <= 0:
                raise PortfolioError(f"Manual asset {h['name']}: a positive price is required for share-based input")
        if ident in seen:
            raise PortfolioError(f"Duplicate holding: {ident}")
        seen.add(ident)
        for k in ("er_override", "vol_override", "manual_er", "manual_vol", "manual_corr", "manual_price",
                  "target_weight"):
            h[k] = _f(h.get(k))
        for k in ("vol_override", "manual_vol"):
            if h[k] is not None and not (0 <= h[k] <= 3):
                raise PortfolioError("Volatility must be between 0 and 300% (enter as a decimal)")
        for k in ("er_override", "manual_er"):
            if h[k] is not None and not (-0.95 <= h[k] <= 2):
                raise PortfolioError("Expected return must be between -95% and 200% (enter as a decimal)")
        if h["manual_corr"] is not None and not (-1 <= h["manual_corr"] <= 1):
            raise PortfolioError("Correlation must be between -1 and 1")
        holdings.append(h)
    notional = _f(body.get("notional")) or DEFAULT_NOTIONAL
    if notional <= 0:
        raise PortfolioError("notional must be positive")
    overrides = {}
    for k, v in (body.get("correlation_overrides") or {}).items():
        fv = _f(v)
        if fv is None or not (-1 <= fv <= 1):
            raise PortfolioError(f"Correlation override {k} must be between -1 and 1")
        overrides[k] = fv
    settings = body.get("settings") or {}
    if not isinstance(settings, dict):
        raise PortfolioError("settings must be an object")
    if settings.get("assumptions"):
        estimation.EstimationSettings.from_dict(settings["assumptions"])
    if settings.get("simulation"):
        simulation.SimulationConfig.from_dict(settings["simulation"])
    return {"name": name, "holdings": holdings, "notional": notional, "correlation_overrides": overrides,
            "settings": settings}


# ---------------------------------------------------------------- valuation
def build_context(pf: Dict, force: bool = False) -> Dict:
    """Fetches metadata + prices and values every holding."""
    holdings = pf.get("holdings", [])
    warnings: List[str] = []
    metas: Dict[str, Dict] = {}
    for h in holdings:
        if h["kind"] != "market":
            continue
        try:
            metas[h["ticker"]] = md.fetch_meta(h["ticker"], force=force)
        except md.TickerNotFound:
            warnings.append(f"{h['ticker']}: not found at the data provider. Convert it to a manual asset.")
        except md.DataProviderError as e:
            warnings.append(str(e))
    tickers = [h["ticker"] for h in holdings if h["kind"] == "market"]
    currencies = {t: metas[t]["currency"] for t in metas}
    frames, pwarn = md.get_price_history(tickers + [BENCHMARK_TICKER], currencies, force=force)
    for t, msg in pwarn.items():
        warnings.append(f"{t}: {msg}")

    rows = []
    fixed_total = 0.0
    weight_sum = 0.0
    for h in holdings:
        meta = metas.get(h.get("ticker") or "", {})
        r = {"key": h["id"], "id": h["id"], "kind": h["kind"], "ticker": h.get("ticker"),
             "label": h.get("ticker") or h.get("name"),
             "name": meta.get("name") or h.get("name") or h.get("ticker"),
             "input_mode": h["input_mode"], "quantity": h["quantity"],
             "sector": h.get("sector_override") or meta.get("sector") or h.get("sector"),
             "industry": h.get("industry_override") or meta.get("industry") or h.get("industry"),
             "asset_class": meta.get("asset_class") or ("Cash" if h["kind"] == "cash" else h.get("asset_class") or "Other"),
             "look_through": {} if h.get("sector_override") else (meta.get("look_through") or {}),
             "currency": meta.get("currency") or "USD", "price": None, "price_date": None,
             "price_source": None, "value": None, "status": [], "holding": h}
        if h["kind"] == "cash":
            r.update(sector="Cash", industry="Cash", asset_class="Cash", price=1.0)
        elif h["kind"] == "manual":
            r["price"] = h.get("manual_price")
            r["price_source"] = "manual"
            r["status"].append("manual")
        else:
            if not meta:
                r["status"].append("not_found")
            df = frames.get(h["ticker"])
            px, d = md.last_close(df)
            if px is None:
                r["status"].append("no_price")
            else:
                r.update(price=px, price_date=d, price_source=DATA_SOURCE_NAME)
        mode, q = h["input_mode"], h["quantity"]
        if mode == "shares":
            if r["price"] is not None:
                r["value"] = q * r["price"]
                r["shares"] = q
        elif mode == "value":
            r["value"] = q
            r["shares"] = q / r["price"] if r["price"] else None
        if mode == "weight":
            weight_sum += q
        elif r["value"] is not None:
            fixed_total += r["value"]
        rows.append(r)

    if weight_sum > 0:
        if fixed_total > 0:
            if weight_sum >= 1:
                raise PortfolioError("Weight-based holdings sum to 100% or more while other holdings have fixed "
                                     "values. Reduce the weights or switch them to values.")
            total_for_weights, scale = fixed_total / (1 - weight_sum), 1.0
        else:
            total_for_weights, scale = pf.get("notional") or DEFAULT_NOTIONAL, 1.0 / weight_sum
            if abs(weight_sum - 1) > 1e-6:
                warnings.append(f"Weights sum to {weight_sum:.2%}; they are normalised to 100%.")
        for r in rows:
            if r["input_mode"] == "weight":
                r["value"] = total_for_weights * r["quantity"] * scale
                r["shares"] = r["value"] / r["price"] if r["price"] else None

    valued = [r for r in rows if r["value"] is not None and r["value"] > 0]
    for r in rows:
        if r["value"] is None:
            warnings.append(f"{r['label']}: cannot be valued (no price) and is excluded from analysis.")
    total = float(sum(r["value"] for r in valued))
    for r in rows:
        r["weight"] = (r["value"] / total) if (r["value"] and total) else 0.0

    prices = {}
    for r in valued:
        if r["kind"] == "market" and r["ticker"] in frames:
            prices[r["key"]] = frames[r["ticker"]]["adj_close"]
    bench = frames.get(BENCHMARK_TICKER)
    fetch = md.fetch_status(tickers + [BENCHMARK_TICKER])
    provenance = []
    for t in sorted(set(tickers + [BENCHMARK_TICKER])):
        df = frames.get(t)
        provenance.append({
            "ticker": t, "source": DATA_SOURCE_NAME,
            "history_start": df.index[0].strftime("%Y-%m-%d") if df is not None and len(df) else None,
            "last_close_date": df.index[-1].strftime("%Y-%m-%d") if df is not None and len(df) else None,
            "retrieved_at": (fetch.get(t) or {}).get("fetched_at"),
            "status": (fetch.get(t) or {}).get("status"),
            "currency": currencies.get(t, "USD"),
            "meta_retrieved_at": (metas.get(t) or {}).get("retrieved_at"),
        })
    dates = [p["last_close_date"] for p in provenance if p["last_close_date"]]
    return {
        "portfolio": pf, "rows": rows, "valued": valued, "total": total, "prices": prices,
        "benchmark": bench["adj_close"] if bench is not None else None, "warnings": warnings,
        "provenance": provenance, "as_of": max(dates) if dates else None,
    }


def allocations(ctx: Dict) -> Dict:
    total = ctx["total"] or 1.0
    by_sector, by_industry, by_class = {}, {}, {}
    for r in ctx["valued"]:
        v = r["value"]
        exp = stress.holding_bucket_exposure(r)
        for b, e in exp.items():
            by_sector[b] = by_sector.get(b, 0.0) + v * e
        ind = r["industry"] or ("Cash" if r["kind"] == "cash" else "Unclassified")
        by_industry[ind] = by_industry.get(ind, 0.0) + v
        by_class[r["asset_class"] or "Other"] = by_class.get(r["asset_class"] or "Other", 0.0) + v

    def fmt(d):
        return [{"name": k, "value": v, "weight": v / total} for k, v in sorted(d.items(), key=lambda kv: -kv[1])]
    return {"sector": fmt(by_sector), "industry": fmt(by_industry), "asset_class": fmt(by_class),
            "holding": [{"name": r["label"], "value": r["value"], "weight": r["weight"]}
                        for r in sorted(ctx["valued"], key=lambda r: -r["value"])],
            "sector_note": "Funds are allocated to sectors using provider look-through weights where available."}


def valuation_payload(ctx: Dict) -> Dict:
    rows = []
    for r in ctx["rows"]:
        rows.append({k: v for k, v in r.items() if k != "holding"} | {"holding": r["holding"]})
    return {"total": ctx["total"], "rows": rows, "allocations": allocations(ctx), "warnings": ctx["warnings"],
            "provenance": ctx["provenance"], "as_of": ctx["as_of"], "benchmark": BENCHMARK_LABEL}


# --------------------------------------------------------------- estimation
def build_estimates(ctx: Dict, settings: Dict) -> Dict:
    pf = ctx["portfolio"]
    s = dict(settings or {})
    s["correlation_overrides"] = pf.get("correlation_overrides") or {}
    es = estimation.EstimationSettings.from_dict(s)
    rf_info = md.get_risk_free_rate()
    assets = []
    for r in ctx["valued"]:
        h = r["holding"]
        assets.append(estimation.AssetInput(
            key=r["key"], label=r["label"], kind=r["kind"], prices=ctx["prices"].get(r["key"]),
            manual_er=h.get("manual_er"), manual_vol=h.get("manual_vol"), manual_corr_mkt=h.get("manual_corr"),
            override_er=h.get("er_override"), override_vol=h.get("vol_override")))
    as_of = pd.Timestamp(ctx["as_of"]) if ctx["as_of"] else None
    est = estimation.estimate(assets, ctx["benchmark"], es, rf_info["value"], as_of)
    est["risk_free"]["market"] = rf_info
    for row, r in zip(est["assets"], ctx["valued"]):
        row["weight"] = r["weight"]
        row["name"] = r["name"]
        row["sector"] = r["sector"]
    return est


def _arrays(ctx: Dict, est: Dict) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, Optional[int]]:
    w = np.array([r["weight"] for r in ctx["valued"]], float)
    m = [a["expected_return"] for a in est["assets"]]
    v = [a["volatility"] for a in est["assets"]]
    c = np.array(est["correlation"], float)
    bidx = None
    if est["benchmark"] is not None:
        m.append(est["benchmark"]["expected_return"])
        v.append(est["benchmark"]["volatility"])
        bidx = len(m) - 1
    else:
        c = c[:-1, :-1]
    return w, np.array(m, float), np.array(v, float), c, bidx


def _require_ready(ctx: Dict, est: Dict) -> None:
    if not ctx["valued"]:
        raise PortfolioError("The portfolio has no holdings that can be valued.")
    if not est["ready"]:
        missing = [a["label"] for a in est["assets"] if a["flags"] and
                   {"needs_input", "invalid_return", "invalid_volatility"} & set(a["flags"])]
        raise PortfolioError("Expected return and volatility are required for: " + ", ".join(missing) +
                             ". Provide them under Assumptions (historical data is unavailable or insufficient).")


def run_simulation(ctx: Dict, est: Dict, cfg_dict: Dict) -> Dict:
    _require_ready(ctx, est)
    cfg = simulation.SimulationConfig.from_dict(cfg_dict)
    w, m, v, c, bidx = _arrays(ctx, est)
    initial = cfg.initial_investment or ctx["total"]
    if cfg.annual_flow < 0 and -cfg.annual_flow > initial * 10:
        raise PortfolioError("Annual withdrawal is implausibly large relative to the initial investment.")
    res = simulation.run_simulation(w, m, v, c, cfg, initial, est["risk_free"]["value"], bidx)
    analytic = sensitivity.full_analysis(w, m[:len(w)], v[:len(w)], c[:len(w), :len(w)], est["risk_free"]["value"])
    res["ex_ante"] = analytic["stats"]
    res["config"] = cfg.__dict__
    res["has_benchmark"] = bidx is not None
    return res


def run_sensitivity(ctx: Dict, est: Dict, weights: Optional[Dict[str, float]] = None) -> Dict:
    _require_ready(ctx, est)
    w, m, v, c, _ = _arrays(ctx, est)
    n = len(w)
    m, v, c = m[:n], v[:n], c[:n, :n]
    rf = est["risk_free"]["value"]
    labels = [r["label"] for r in ctx["valued"]]
    keys = [r["key"] for r in ctx["valued"]]
    if weights:
        w = np.array([max(_f(weights.get(k)) or 0.0, 0.0) for k in keys])
        if w.sum() <= 0:
            raise PortfolioError("What-if weights must sum to a positive number")
        w = w / w.sum()
    cov = sensitivity.covariance(v, c)
    base = sensitivity.full_analysis(w, m, v, c, rf)
    sector_rc: Dict[str, float] = {}
    for i, r in enumerate(ctx["valued"]):
        for b, e in stress.holding_bucket_exposure(r).items():
            sector_rc[b] = sector_rc.get(b, 0.0) + base["risk_contributions"]["pct"][i] * e
    sector_w: Dict[str, float] = {}
    for i, r in enumerate(ctx["valued"]):
        for b, e in stress.holding_bucket_exposure(r).items():
            sector_w[b] = sector_w.get(b, 0.0) + w[i] * e
    fixed = [i for i in range(n) if v[i] == 0]
    return {
        "keys": keys, "labels": labels, "weights": w.tolist(), "vols": v.tolist(), "expected_returns": m.tolist(),
        "correlation": c.tolist(), "analysis": base,
        "sector_risk": sorted([{"sector": k, "risk_pct": sector_rc[k], "weight": sector_w.get(k, 0.0)}
                               for k in sector_rc], key=lambda d: -d["risk_pct"]),
        "removal": sensitivity.removal_impact(w, m, cov, rf, labels),
        "alternatives": sensitivity.alternative_allocations(w, m, v, c, rf, fixed) if not weights else None,
        "risk_free": rf,
    }


def run_stress(ctx: Dict, est: Dict, req: Dict) -> Dict:
    if not ctx["valued"]:
        raise PortfolioError("The portfolio has no holdings that can be valued.")
    beta = {a["key"]: a["beta"] for a in est["assets"]}
    hs = [{**{k: r[k] for k in ("key", "label", "kind", "sector", "asset_class", "look_through", "value")},
           "beta": beta.get(r["key"])} for r in ctx["valued"]]
    sid = req.get("scenario_id")
    hov = {k: _f(v) for k, v in (req.get("holding_overrides") or {}).items() if _f(v) is not None}
    for v in hov.values():
        if v < -1:
            raise PortfolioError("A holding cannot lose more than 100%")
    ev = next((e for e in stress.HISTORICAL_EVENTS if e["id"] == sid), None)
    if ev:
        return stress.run_historical(hs, ev, ctx["prices"], ctx["benchmark"], hov)
    sc = next((s for s in stress.HYPOTHETICAL_SCENARIOS if s["id"] == sid), None)
    if not sc:
        raise PortfolioError(f"Unknown scenario {sid!r}")
    bov = {k: _f(v) for k, v in (req.get("bucket_overrides") or {}).items() if _f(v) is not None}
    return stress.run_hypothetical(hs, sc, bov, hov)


def run_all_stress(ctx: Dict, est: Dict) -> List[Dict]:
    out = []
    for e in stress.HISTORICAL_EVENTS:
        out.append(run_stress(ctx, est, {"scenario_id": e["id"]}))
    for s in stress.HYPOTHETICAL_SCENARIOS:
        if s["id"] != "h_custom":
            out.append(run_stress(ctx, est, {"scenario_id": s["id"]}))
    return out


def rebalance_plan(ctx: Dict, targets: Dict[str, float]) -> Dict:
    tw = {k: _f(v) or 0.0 for k, v in targets.items()}
    s = sum(tw.values())
    if s <= 0:
        raise PortfolioError("Target weights must sum to a positive number")
    total = ctx["total"]
    trades = []
    for r in ctx["valued"]:
        t = tw.get(r["key"], 0.0) / s
        target_value = t * total
        delta = target_value - r["value"]
        trades.append({"key": r["key"], "label": r["label"], "current_weight": r["weight"], "target_weight": t,
                       "current_value": r["value"], "target_value": target_value, "trade_value": delta,
                       "price": r["price"], "trade_shares": (delta / r["price"]) if r["price"] and r["kind"] != "cash" else None,
                       "target_shares": (target_value / r["price"]) if r["price"] and r["kind"] != "cash" else None})
    return {"total": total, "normalised": abs(s - 1) > 1e-4, "trades": trades,
            "turnover": float(sum(abs(t["trade_value"]) for t in trades) / 2 / total) if total else 0.0}


# ------------------------------------------------------------- back-test
HISTORY_RANGES = (1, 3, 5, 10)


def _series_stats(v: pd.Series) -> Dict:
    """Total return, CAGR, annualised volatility (daily log returns) and max drawdown of a value series."""
    years = (v.index[-1] - v.index[0]).days / 365.25
    lr = np.log(v).diff().dropna()
    dd = v / v.cummax() - 1
    return {
        "total_return": float(v.iloc[-1] / v.iloc[0] - 1),
        "cagr": float((v.iloc[-1] / v.iloc[0]) ** (1 / years) - 1) if years > 0.05 else None,
        "volatility": float(lr.std(ddof=1) * np.sqrt(252)) if len(lr) > 2 else None,
        "max_drawdown": float(-dd.min()),
        "max_drawdown_date": dd.idxmin().strftime("%Y-%m-%d"),
    }


def performance_history(ctx: Dict, years: Optional[int] = None) -> Dict:
    """Hypothetical back-test of the *current* holdings at their *current* weights.

    Uses actual dividend-adjusted USD closes, rebalanced to today's weights at each month-end.
    Cash accrues the 13-week T-bill yield (^IRX) when available, otherwise 0%. Manual assets have
    no price history: they are excluded and the remaining weights renormalised (reported).
    This is not a track record: it ignores trading costs and what the portfolio actually held in the past.
    """
    if years is not None and years not in HISTORY_RANGES:
        raise PortfolioError(f"years must be one of {HISTORY_RANGES} or omitted for the full common history")
    valued = ctx["valued"]
    market = [r for r in valued if r["kind"] == "market" and r["key"] in ctx["prices"]]
    cash = [r for r in valued if r["kind"] == "cash"]
    excluded = [r for r in valued if r not in market and r not in cash]
    bench = ctx["benchmark"]
    if not market or bench is None:
        raise PortfolioError("A back-test needs at least one listed holding with price history and the S&P 500 benchmark.")

    w_inc = sum(r["weight"] for r in market + cash)
    weights = np.array([r["weight"] / w_inc for r in market])
    w_cash = sum(r["weight"] for r in cash) / w_inc

    px = pd.DataFrame({r["key"]: ctx["prices"][r["key"]] for r in market}).sort_index()
    firsts = {r["label"]: px[r["key"]].first_valid_index() for r in market}
    limiting = max(firsts, key=lambda k: firsts[k])
    start = max(firsts.values())
    px = px.loc[start:].ffill().dropna()
    b = bench.sort_index().reindex(px.index).ffill()
    ok = b.notna()
    px, b = px[ok], b[ok]
    end = px.index[-1]
    available_years = (end - px.index[0]).days / 365.25
    if years is not None:
        px = px.loc[end - pd.DateOffset(years=years):]
        b = b.loc[px.index]
    if len(px) < 30:
        raise PortfolioError("Not enough overlapping price history for a back-test.")

    # cash index from the T-bill yield (percent), simple accrual by calendar days
    cash_source = "0% (T-bill history unavailable)"
    cash_idx = pd.Series(1.0, index=px.index)
    if w_cash > 0:
        frames, _ = md.get_price_history([md.RISK_FREE_TICKER])
        irx = frames.get(md.RISK_FREE_TICKER)
        if irx is not None and not irx.empty:
            y = (irx["close"] / 100.0).reindex(px.index).ffill().bfill()
            days = px.index.to_series().diff().dt.days.fillna(0).values
            cash_idx = pd.Series(np.cumprod(1 + y.shift(1).fillna(y.iloc[0]).values * days / 365.0), index=px.index)
            cash_source = "13-week T-bill yield (^IRX), accrued daily"

    P = px.values
    C = cash_idx.values
    month = px.index.to_period("M")
    is_month_end = np.r_[month[1:] != month[:-1], True]
    vals = np.empty(len(P))
    base_v, base_p, base_c = 100.0, P[0], C[0]
    vals[0] = 100.0
    for t in range(1, len(P)):
        vals[t] = base_v * (float(weights @ (P[t] / base_p)) + w_cash * C[t] / base_c)
        if is_month_end[t]:
            base_v, base_p, base_c = vals[t], P[t], C[t]
    port = pd.Series(vals, index=px.index)
    bser = b / b.iloc[0] * 100.0

    # weekly sampling for long windows keeps the payload small; stats use the daily series
    show = port.index
    if len(show) > 1600:
        show = port.resample("W-FRI").last().dropna().index
    rel = (port / bser)
    return {
        "dates": [d.strftime("%Y-%m-%d") for d in show],
        "portfolio": [round(float(x), 4) for x in port.reindex(show)],
        "benchmark": [round(float(x), 4) for x in bser.reindex(show)],
        "drawdown": [round(float(x), 5) for x in (port / port.cummax() - 1).reindex(show)],
        "stats": {"portfolio": _series_stats(port), "benchmark": _series_stats(bser),
                  "tracking_error": float((np.log(port).diff() - np.log(bser).diff()).dropna().std() * np.sqrt(252)),
                  "correlation": float(np.log(port).diff().corr(np.log(bser).diff())),
                  "excess_total_return": float(rel.iloc[-1] / rel.iloc[0] - 1)},
        "start": port.index[0].strftime("%Y-%m-%d"), "end": port.index[-1].strftime("%Y-%m-%d"),
        "years": years, "available_years": round(available_years, 2),
        "limiting_holding": limiting, "limiting_start": firsts[limiting].strftime("%Y-%m-%d"),
        "included_weight": float(w_inc), "excluded": [{"label": r["label"], "weight": r["weight"]} for r in excluded],
        "cash_weight": float(w_cash), "cash_source": cash_source,
        "method": "Hypothetical: today's holdings at today's weights, rebalanced monthly, dividend-adjusted USD closes. "
                  "Not a track record — ignores costs, taxes and what was actually held.",
        "benchmark_label": BENCHMARK_LABEL, "source": DATA_SOURCE_NAME, "as_of": ctx["as_of"],
    }
