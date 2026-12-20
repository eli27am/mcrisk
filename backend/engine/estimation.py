"""Estimation of return, volatility and correlation assumptions.

Conventions (used consistently by the simulator):
  * `expected_return` m  = arithmetic expected simple annual return, E[V_1 / V_0] - 1.
  * `volatility` sigma   = annualised standard deviation of log returns.
  * Prices follow geometric Brownian motion: log drift = ln(1 + m) - sigma^2 / 2.
  * Historical: g = mean log return x periods/yr, sigma = sd x sqrt(periods/yr), m = exp(g + sigma^2/2) - 1.

Expected-return methodologies (per holding; a user override always wins):
  * historical : the historical m above (statistically noisy: s.e. ~ sigma / sqrt(years)).
  * forward    : CAPM equilibrium estimate  rf + beta x ERP, where ERP is a user-set forward-looking equity risk
                 premium assumption (or market_return - rf when an explicit market return is given) and beta is the
                 historical beta to the S&P 500. It is an assumption-driven estimate, not a forecast.
  * blend      : w x historical + (1 - w) x forward, default w = 0.5.
  * reliability: precision-weighted (Bayesian normal-normal) blend. The forward estimate is a prior with standard
                 deviation tau (user assumption); the historical mean is evidence with standard error se. Weight on
                 history w_i = tau^2 / (tau^2 + se_i^2), so noisy histories count for less. se_i = (1 + m_i) x sigma_i /
                 sqrt(years) (delta method from the s.e. of the mean log return).
The benchmark's expected return is built with the same method (beta = 1) so comparisons are like-for-like.
"""
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

from ..config import MIN_OBS_FOR_ESTIMATES, MIN_PAIRWISE_OVERLAP, MIN_YEARS_RELIABLE, PERIODS_PER_YEAR
from .linalg import validate_and_repair


@dataclass
class AssetInput:
    key: str
    label: str
    kind: str                                  # market | manual | cash
    prices: Optional[pd.Series] = None         # adjusted close in base currency, daily
    manual_er: Optional[float] = None
    manual_vol: Optional[float] = None
    manual_corr_mkt: Optional[float] = None
    override_er: Optional[float] = None
    override_vol: Optional[float] = None


@dataclass
class EstimationSettings:
    lookback_years: float = 5.0
    frequency: str = "weekly"                  # daily | weekly | monthly
    return_method: str = "blend"               # historical | forward | blend | reliability
    blend_weight: float = 0.5                  # weight on historical in blend
    equity_risk_premium: float = 0.05          # forward-looking ERP assumption over the risk-free rate
    prior_uncertainty: float = 0.05            # tau: s.d. of the forward estimate (reliability method)
    market_return: Optional[float] = None      # optional explicit forward E[R_m]; overrides rf + ERP
    risk_free: Optional[float] = None          # None -> latest ^IRX
    cash_return: Optional[float] = None        # None -> risk-free
    correlation_shrinkage: float = 0.0         # 0..1 toward constant (average) correlation
    correlation_overrides: Dict[str, float] = field(default_factory=dict)  # "keyA|keyB" -> rho

    @classmethod
    def from_dict(cls, d: Optional[Dict]) -> "EstimationSettings":
        d = dict(d or {})
        if d.get("return_method") == "capm":       # legacy name
            d["return_method"] = "forward"
        for k in ("equity_risk_premium", "prior_uncertainty"):
            if d.get(k) is None:
                d.pop(k, None)
        known = {k: d[k] for k in cls.__dataclass_fields__ if k in d}
        s = cls(**known)
        if s.frequency not in PERIODS_PER_YEAR:
            raise ValueError("frequency must be daily, weekly or monthly")
        if s.return_method not in ("historical", "forward", "blend", "reliability"):
            raise ValueError("return_method must be historical, forward, blend or reliability")
        if not (0.005 <= float(s.prior_uncertainty) <= 0.5):
            raise ValueError("prior_uncertainty must be between 0.5% and 50%")
        if not (-0.05 <= float(s.equity_risk_premium) <= 0.15):
            raise ValueError("equity_risk_premium must be between -5% and 15%")
        if s.market_return is not None and not (-0.5 < float(s.market_return) < 0.5):
            raise ValueError("market_return must be between -50% and 50%")
        if not (0.5 <= float(s.lookback_years) <= 30):
            raise ValueError("lookback_years must be between 0.5 and 30")
        if not (0.0 <= s.correlation_shrinkage <= 1.0):
            raise ValueError("correlation_shrinkage must be between 0 and 1")
        if not (0.0 <= s.blend_weight <= 1.0):
            raise ValueError("blend_weight must be between 0 and 1")
        return s


def _resample(prices: pd.Series, freq: str) -> pd.Series:
    if freq == "daily":
        return prices
    rule = "W-FRI" if freq == "weekly" else "ME"
    try:
        return prices.resample(rule).last().dropna()
    except ValueError:  # older pandas
        return prices.resample("M" if freq == "monthly" else rule).last().dropna()


def _log_returns(prices: pd.Series, freq: str, start: pd.Timestamp, end: pd.Timestamp) -> pd.Series:
    p = prices[(prices.index >= start) & (prices.index <= end)]
    p = _resample(p, freq)
    r = np.log(p).diff().dropna()
    return r[np.isfinite(r)]


def _stats(r: pd.Series, ppy: int) -> Dict:
    n = int(r.shape[0])
    g = float(r.mean() * ppy)
    sigma = float(r.std(ddof=1) * np.sqrt(ppy))
    years = n / ppy
    return {
        "n_obs": n,
        "start": r.index[0].strftime("%Y-%m-%d"),
        "end": r.index[-1].strftime("%Y-%m-%d"),
        "years": years,
        "log_drift": g,
        "volatility": sigma,
        "expected_return": float(np.exp(g + sigma ** 2 / 2) - 1),
        "cagr": float(np.exp(g) - 1),
        # standard error of the annualised mean log return: sigma / sqrt(years)
        "mean_std_error": float(sigma / np.sqrt(years)) if years > 0 else None,
    }


def estimate(assets: List[AssetInput], benchmark: Optional[pd.Series], settings: EstimationSettings,
             risk_free_default: Optional[float], as_of: Optional[pd.Timestamp] = None) -> Dict:
    """Builds the full set of simulation assumptions for `assets` plus the benchmark (last index)."""
    freq = settings.frequency
    ppy = PERIODS_PER_YEAR[freq]
    min_obs = MIN_OBS_FOR_ESTIMATES[freq]
    min_overlap = MIN_PAIRWISE_OVERLAP[freq]
    warnings: List[str] = []

    ends = [a.prices.index[-1] for a in assets if a.prices is not None and len(a.prices)]
    if benchmark is not None and len(benchmark):
        ends.append(benchmark.index[-1])
    end = as_of or (max(ends) if ends else pd.Timestamp.today().normalize())
    start = end - pd.DateOffset(days=int(round(365.25 * settings.lookback_years)))

    rf = settings.risk_free if settings.risk_free is not None else risk_free_default
    rf_source = "user" if settings.risk_free is not None else ("market" if risk_free_default is not None else None)
    if rf is None:
        rf = 0.0
        rf_source = "unavailable"
        warnings.append("Risk-free rate unavailable from the data provider and not set; 0% is used. "
                        "Set it under Assumptions.")
    cash_ret = settings.cash_return if settings.cash_return is not None else rf

    # ---------------------------------------------------------- benchmark
    bench_r = None
    bench_stats = None
    if benchmark is not None and len(benchmark):
        bench_r = _log_returns(benchmark, freq, start, end)
        if len(bench_r) >= min_obs:
            bench_stats = _stats(bench_r, ppy)
        else:
            bench_r = None
    if bench_stats is None:
        warnings.append("Benchmark history unavailable: forward-looking (CAPM) returns, betas and probability of "
                        "outperforming the S&P 500 cannot be computed.")
    # forward-looking market assumption: explicit market return, else risk-free + equity risk premium
    if settings.market_return is not None:
        fwd_mkt, fwd_src = float(settings.market_return), "user market return"
    else:
        fwd_mkt, fwd_src = rf + float(settings.equity_risk_premium), "risk-free + ERP assumption"
    erp = fwd_mkt - rf
    hist_mkt = bench_stats["expected_return"] if bench_stats else None
    w_hist = float(settings.blend_weight)
    tau = float(settings.prior_uncertainty)

    def hist_se(st: Optional[Dict]) -> Optional[float]:
        """Standard error of the historical arithmetic expected return (delta method)."""
        if not st or st.get("mean_std_error") is None:
            return None
        return (1 + st["expected_return"]) * st["mean_std_error"]

    def rel_weight(st: Optional[Dict]) -> Optional[float]:
        se = hist_se(st)
        return None if se is None else tau ** 2 / (tau ** 2 + se ** 2)

    def combine(hist_v: Optional[float], fwd_v: Optional[float], w_rel: Optional[float] = None
                ) -> Tuple[Optional[float], Optional[str], bool]:
        """Applies the selected method. Returns (value, source, fell_back)."""
        method = settings.return_method
        if method == "reliability" and hist_v is not None and fwd_v is not None and w_rel is not None:
            return w_rel * hist_v + (1 - w_rel) * fwd_v, "reliability", False
        if method == "historical":
            return (hist_v, "historical", False) if hist_v is not None else (fwd_v, "forward", fwd_v is not None)
        if method == "forward":
            return (fwd_v, "forward", False) if fwd_v is not None else (hist_v, "historical", hist_v is not None)
        if hist_v is not None and fwd_v is not None:
            return w_hist * hist_v + (1 - w_hist) * fwd_v, "blend", False
        if fwd_v is not None:
            return fwd_v, "forward", True
        return (hist_v, "historical", True) if hist_v is not None else (None, None, False)

    bench_fwd = fwd_mkt if bench_stats is not None else None
    bench_w = rel_weight(bench_stats)
    mkt_er, mkt_src, _ = combine(hist_mkt, bench_fwd, bench_w) if bench_stats is not None else (None, None, False)

    # ------------------------------------------------------------ assets
    returns: Dict[str, pd.Series] = {}
    rows = []
    for a in assets:
        row = {"key": a.key, "label": a.label, "kind": a.kind, "historical": None, "beta": None,
               "corr_benchmark": None, "flags": [], "expected_return": None, "volatility": None,
               "er_source": None, "vol_source": None, "er_components": {}}
        if a.kind == "market":
            if a.prices is None or len(a.prices) == 0:
                row["flags"].append("no_price_history")
            else:
                r = _log_returns(a.prices, freq, start, end)
                if len(r) < min_obs:
                    row["flags"].append("insufficient_history")
                    row["historical"] = {"n_obs": int(len(r))}
                else:
                    st = _stats(r, ppy)
                    row["historical"] = st
                    returns[a.key] = r
                    if st["years"] < MIN_YEARS_RELIABLE:
                        row["flags"].append("short_history")
                    if bench_r is not None:
                        j = pd.concat([r, bench_r], axis=1, join="inner").dropna()
                        if len(j) >= min_overlap:
                            cov = np.cov(j.iloc[:, 0], j.iloc[:, 1], ddof=1)
                            row["beta"] = float(cov[0, 1] / cov[1, 1])
                            row["corr_benchmark"] = float(cov[0, 1] / np.sqrt(cov[0, 0] * cov[1, 1]))
        if a.kind == "market" and row["corr_benchmark"] is None and a.manual_corr_mkt is not None:
            # no usable history: user-supplied correlation with the benchmark drives the factor model
            row["corr_benchmark"] = a.manual_corr_mkt
            vol_for_beta = a.override_vol if a.override_vol is not None else (
                row["historical"].get("volatility") if row["historical"] else None)
            if vol_for_beta is not None and bench_stats:
                row["beta"] = a.manual_corr_mkt * vol_for_beta / bench_stats["volatility"]
        if a.kind == "manual":
            row["corr_benchmark"] = a.manual_corr_mkt
            if a.manual_vol is not None and a.manual_corr_mkt is not None and bench_stats:
                row["beta"] = a.manual_corr_mkt * a.manual_vol / bench_stats["volatility"]
        elif a.kind == "cash":
            row["beta"] = 0.0
            row["corr_benchmark"] = 0.0

        # ------ expected return
        hist = row["historical"] if row["historical"] and "expected_return" in row["historical"] else None
        hist_er = hist["expected_return"] if hist else None
        fwd_er = rf + row["beta"] * erp if (row["beta"] is not None and bench_stats is not None) else None
        blend_er = (w_hist * hist_er + (1 - w_hist) * fwd_er) if (hist_er is not None and fwd_er is not None) else None
        w_rel = rel_weight(hist)
        rel_er = (w_rel * hist_er + (1 - w_rel) * fwd_er) if (blend_er is not None and w_rel is not None) else None
        row["er_components"] = {"historical": hist_er, "historical_se": hist_se(hist), "forward": fwd_er,
                                "blend": blend_er, "reliability": rel_er, "reliability_weight": w_rel}
        if a.override_er is not None:
            row["expected_return"], row["er_source"] = a.override_er, "user"
        elif a.kind == "cash":
            row["expected_return"], row["er_source"] = cash_ret, "cash rate"
        elif a.kind == "manual":
            row["expected_return"], row["er_source"] = a.manual_er, "user"
        else:
            val, src, fell_back = combine(hist_er, fwd_er, w_rel)
            if val is not None:
                row["expected_return"], row["er_source"] = val, src
                if fell_back:
                    row["flags"].append("method_fallback")

        # ------ volatility
        if a.override_vol is not None:
            row["volatility"], row["vol_source"] = a.override_vol, "user"
        elif a.kind == "cash":
            row["volatility"], row["vol_source"] = 0.0, "cash"
        elif a.kind == "manual":
            row["volatility"], row["vol_source"] = a.manual_vol, "user"
        elif hist:
            row["volatility"], row["vol_source"] = hist["volatility"], "historical"

        if row["expected_return"] is None or row["volatility"] is None:
            row["flags"].append("needs_input")
        if row["expected_return"] is not None and row["expected_return"] <= -1:
            row["flags"].append("invalid_return")
        if row["volatility"] is not None and row["volatility"] < 0:
            row["flags"].append("invalid_volatility")
        rows.append(row)

    # ------------------------------------------------------- correlation
    keys = [a.key for a in assets]
    n = len(keys)
    bidx = n  # benchmark is the last row/column
    c = np.eye(n + 1)
    source = np.full((n + 1, n + 1), "", dtype=object)
    frame = pd.DataFrame(returns)
    if bench_r is not None:
        frame["__bench__"] = bench_r
    pair_corr = frame.corr(min_periods=min_overlap) if not frame.empty else pd.DataFrame()
    rho_m = [r["corr_benchmark"] for r in rows] + [1.0]
    fallback_pairs = []
    estimated_vals = []
    names = keys + ["__bench__"]
    for i in range(n + 1):
        for j in range(i + 1, n + 1):
            ki, kj = names[i], names[j]
            kind_i = rows[i]["kind"] if i < n else "market"
            kind_j = rows[j]["kind"] if j < n else "market"
            val, src = None, ""
            if "cash" in (kind_i, kind_j):
                val, src = 0.0, "cash"
            elif ki in pair_corr.columns and kj in pair_corr.columns and np.isfinite(pair_corr.loc[ki, kj]):
                val, src = float(pair_corr.loc[ki, kj]), "historical"
                estimated_vals.append(val)
            elif rho_m[i] is not None and rho_m[j] is not None:
                val, src = float(rho_m[i] * rho_m[j]), "factor"
                if j == bidx:
                    val = float(rho_m[i])
                if kind_i == "market" and kind_j == "market":
                    fallback_pairs.append((ki, kj))
            else:
                val, src = 0.0, "missing"
                fallback_pairs.append((ki, kj))
            c[i, j] = c[j, i] = val
            source[i, j] = source[j, i] = src

    if settings.correlation_shrinkage > 0 and estimated_vals:
        target = float(np.mean(estimated_vals))
        d = settings.correlation_shrinkage
        mask = source == "historical"
        c[mask] = (1 - d) * c[mask] + d * target

    key_index = {k: i for i, k in enumerate(names)}
    applied_overrides = {}
    for pair, rho in (settings.correlation_overrides or {}).items():
        try:
            a_k, b_k = pair.split("|")
            i, j = key_index[a_k], key_index[b_k]
        except (ValueError, KeyError):
            continue
        if i == j or not np.isfinite(rho):
            continue
        rho = float(np.clip(rho, -1.0, 1.0))
        c[i, j] = c[j, i] = rho
        source[i, j] = source[j, i] = "user"
        applied_overrides[pair] = rho

    # validate only the stochastic block (zero-volatility assets do not enter the factorisation)
    vols = [r["volatility"] for r in rows] + [bench_stats["volatility"] if bench_stats else None]
    stoch = [i for i, v in enumerate(vols) if v is not None and v > 0]
    if bench_stats is None and bidx in stoch:
        stoch.remove(bidx)
    sub, diag = validate_and_repair(c[np.ix_(stoch, stoch)])
    c[np.ix_(stoch, stoch)] = sub
    if fallback_pairs:
        warnings.append(f"{len(fallback_pairs)} asset pair(s) lacked sufficient overlapping history; their "
                        "correlation is implied through each asset's correlation with the benchmark "
                        "(single-index model) or set to 0 where that is unknown.")
    if diag["repaired"]:
        warnings.append(diag["issues"][-1])

    bench_row = None
    if bench_stats is not None:
        bench_row = {"key": "__bench__", "label": "S&P 500 benchmark", "historical": bench_stats,
                     "expected_return": mkt_er, "volatility": bench_stats["volatility"], "beta": 1.0,
                     "er_components": {"historical": hist_mkt, "historical_se": hist_se(bench_stats), "forward": fwd_mkt,
                                       "blend": w_hist * hist_mkt + (1 - w_hist) * fwd_mkt,
                                       "reliability": bench_w * hist_mkt + (1 - bench_w) * fwd_mkt,
                                       "reliability_weight": bench_w},
                     "er_source": mkt_src, "vol_source": "historical"}

    return {
        "window": {"start": start.strftime("%Y-%m-%d"), "end": end.strftime("%Y-%m-%d"),
                   "frequency": freq, "periods_per_year": ppy, "lookback_years": settings.lookback_years},
        "risk_free": {"value": rf, "source": rf_source},
        "cash_return": cash_ret,
        "market": {"expected_return": mkt_er, "source": mkt_src, "historical": hist_mkt,
                   "forward": fwd_mkt, "forward_source": fwd_src, "equity_risk_premium": erp,
                   "method": settings.return_method, "blend_weight": w_hist, "prior_uncertainty": tau},
        "assets": rows,
        "benchmark": bench_row,
        "keys": keys,
        "correlation": c.tolist(),
        "correlation_source": source.tolist(),
        "correlation_diagnostics": diag,
        "correlation_overrides_applied": applied_overrides,
        "settings": settings.__dict__,
        "warnings": warnings,
        "ready": all("needs_input" not in r["flags"] and "invalid_return" not in r["flags"]
                     and "invalid_volatility" not in r["flags"] for r in rows),
    }
