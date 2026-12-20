"""Correlated multi-asset Monte Carlo engine.

Model
-----
Each asset follows geometric Brownian motion with correlated shocks, stepped monthly:

    ln(S_i(t+dt) / S_i(t)) = (mu_i - sigma_i^2 / 2) dt + sigma_i sqrt(dt) X_i,   mu_i = ln(1 + m_i)
    X = L Z,  L L' = C (correlation),  Z ~ iid N(0, 1)          [normal]
    Z <- Z * sqrt((nu - 2) / W),  W ~ chi2(nu) shared per path/step   [multivariate Student-t, unit variance]

so E[S_i(1) / S_i(0)] = 1 + m_i under the normal model and returns keep the target correlation.
The benchmark is simulated jointly (same shocks), so outperformance probabilities respect correlation.

The portfolio is tracked at the holding level: holdings drift between rebalancing dates, monthly cash
flows are invested at target weights (contributions) or taken pro rata (withdrawals), and a path whose
value reaches zero is marked depleted. Return statistics use a time-weighted index that excludes flows.
Only summary statistics are retained, so memory is O(n_sims x n_assets) regardless of horizon.
"""
from dataclasses import dataclass
from typing import Dict, List, Optional

import numpy as np

from ..config import ALLOWED_HORIZONS, ALLOWED_SIMULATIONS, STEPS_PER_YEAR
from .linalg import factorize

PCTS = [1, 5, 10, 25, 50, 75, 90, 95, 99]
REBALANCE_STEPS = {"none": 0, "monthly": 1, "quarterly": 3, "annual": 12}


@dataclass
class SimulationConfig:
    horizon_years: int = 5
    n_sims: int = 10_000
    seed: int = 42
    distribution: str = "normal"       # normal | student_t
    t_df: float = 6.0
    antithetic: bool = True
    rebalance: str = "annual"          # none | monthly | quarterly | annual
    initial_investment: Optional[float] = None
    annual_flow: float = 0.0           # + contribution / - withdrawal per year, paid monthly
    target_return: Optional[float] = None   # annualised target for probability-of-achieving
    n_sample_paths: int = 200          # display only: the first N simulated paths, no extra RNG draws

    @classmethod
    def from_dict(cls, d: Optional[Dict]) -> "SimulationConfig":
        d = dict(d or {})
        cfg = cls(**{k: d[k] for k in cls.__dataclass_fields__ if k in d and d[k] is not None})
        cfg.horizon_years = int(cfg.horizon_years)
        cfg.n_sims = int(cfg.n_sims)
        cfg.seed = int(cfg.seed)
        if cfg.horizon_years not in ALLOWED_HORIZONS:
            raise ValueError(f"horizon_years must be one of {ALLOWED_HORIZONS}")
        if cfg.n_sims not in ALLOWED_SIMULATIONS:
            raise ValueError(f"n_sims must be one of {ALLOWED_SIMULATIONS}")
        if cfg.distribution not in ("normal", "student_t"):
            raise ValueError("distribution must be normal or student_t")
        if cfg.distribution == "student_t" and not (2.5 <= cfg.t_df <= 100):
            raise ValueError("Student-t degrees of freedom must be between 2.5 and 100")
        if cfg.rebalance not in REBALANCE_STEPS:
            raise ValueError("rebalance must be none, monthly, quarterly or annual")
        if cfg.initial_investment is not None and cfg.initial_investment <= 0:
            raise ValueError("initial_investment must be positive")
        if not (0 <= cfg.seed < 2 ** 32):
            raise ValueError("seed must be between 0 and 4294967295")
        return cfg


def _var_cvar(returns: np.ndarray, alpha: float) -> Dict[str, float]:
    """VaR/CVaR (positive = loss) of a return sample at confidence `alpha`."""
    q = np.quantile(returns, 1 - alpha)
    tail = returns[returns <= q]
    return {"var": float(-q), "cvar": float(-tail.mean()) if tail.size else float(-q)}


def _histogram(x: np.ndarray, bins: int = 80, lo_q: float = 0.002, hi_q: float = 0.998) -> Dict:
    lo, hi = np.quantile(x, [lo_q, hi_q])
    if hi <= lo:
        hi = lo + 1e-9
    counts, edges = np.histogram(np.clip(x, lo, hi), bins=bins, range=(lo, hi))
    return {"edges": edges.tolist(), "counts": counts.tolist(), "n": int(x.size),
            "clipped_low": int((x < lo).sum()), "clipped_high": int((x > hi).sum())}


def _prob(mask: np.ndarray) -> Dict[str, float]:
    p = float(mask.mean())
    return {"p": p, "se": float(np.sqrt(max(p * (1 - p), 0) / mask.size))}


def run_simulation(weights: np.ndarray, exp_returns: np.ndarray, vols: np.ndarray, corr: np.ndarray,
                   cfg: SimulationConfig, initial_value: float, risk_free: float,
                   bench_index: Optional[int] = None) -> Dict:
    """weights/exp_returns/vols have one entry per *portfolio* asset; corr may contain one extra
    trailing row/column for the benchmark whose index (in exp_returns/vols) is `bench_index`.

    exp_returns and vols are passed *including* the benchmark entry (if any) as the last element.
    """
    n_assets_total = len(exp_returns)
    n_port = len(weights)
    has_bench = bench_index is not None
    w = np.asarray(weights, dtype=float)
    if np.any(w < -1e-12):
        raise ValueError("Short positions (negative weights) are not supported")
    if not np.isclose(w.sum(), 1.0, atol=1e-6):
        raise ValueError("Weights must sum to 1")
    m = np.asarray(exp_returns, dtype=float)
    s = np.asarray(vols, dtype=float)
    if np.any(m <= -1) or np.any(~np.isfinite(m)):
        raise ValueError("Expected returns must be finite and greater than -100%")
    if np.any(s < 0) or np.any(~np.isfinite(s)):
        raise ValueError("Volatilities must be finite and non-negative")

    dt = 1.0 / STEPS_PER_YEAR
    K = cfg.horizon_years * STEPS_PER_YEAR
    n = cfg.n_sims
    mu = np.log1p(m)                                    # continuous drift
    drift = (mu - 0.5 * s ** 2) * dt                    # per-step log drift
    stoch = np.where(s > 0)[0]
    L = factorize(np.asarray(corr)[np.ix_(stoch, stoch)]) if stoch.size else np.zeros((0, 0))
    scale = s[stoch] * np.sqrt(dt)
    rng = np.random.default_rng(cfg.seed)
    reb = REBALANCE_STEPS[cfg.rebalance]
    flow = cfg.annual_flow / STEPS_PER_YEAR

    V = np.tile(w * initial_value, (n, 1))              # holding values per path
    P_prev = np.full(n, initial_value)
    twr = np.ones(n)
    peak = np.ones(n)
    mdd = np.zeros(n)
    bench = np.ones(n) if has_bench else None
    alive = np.ones(n, dtype=bool)
    depleted_step = np.full(n, -1)
    net_invested = [initial_value]

    fan_pcts = [5, 10, 25, 50, 75, 90, 95]
    fan = {str(p): [initial_value] for p in fan_pcts}
    fan_mean = [initial_value]
    n_samp = min(cfg.n_sample_paths, n)
    samples = [[initial_value] * n_samp]
    yearly_twr, yearly_val, yearly_bench = {}, {}, {}

    # running moments of monthly simple returns (alive paths only)
    rf_m = (1 + risk_free) ** dt - 1
    sum_r = sum_r2 = sum_lr = sum_lr2 = sum_dn2 = 0.0
    cnt = 0
    corr_check = None

    half = n // 2 if cfg.antithetic else n
    for k in range(1, K + 1):
        # ------------------------------------------------- correlated shocks
        if stoch.size:
            z = rng.standard_normal((half, stoch.size))
            if cfg.distribution == "student_t":
                chi = rng.chisquare(cfg.t_df, size=half)
                z *= np.sqrt((cfg.t_df - 2.0) / chi)[:, None]
            if cfg.antithetic:
                z = np.vstack([z, -z])
            x = z @ L.T
            if k == 1:
                corr_check = x
            log_r = np.tile(drift, (n, 1))
            log_r[:, stoch] += x * scale
        else:
            log_r = np.tile(drift, (n, 1))
        growth = np.exp(log_r)

        V *= growth[:, :n_port]
        P = V.sum(axis=1)
        g = np.where(alive, P / np.where(P_prev > 0, P_prev, 1.0), 1.0)
        twr = np.where(alive, twr * g, twr)
        if has_bench:
            bench *= growth[:, bench_index]

        # monthly return moments
        r_simple = g[alive] - 1.0
        if r_simple.size:
            lr = np.log(g[alive])
            sum_r += r_simple.sum()
            sum_r2 += (r_simple ** 2).sum()
            sum_lr += lr.sum()
            sum_lr2 += (lr ** 2).sum()
            sum_dn2 += (np.minimum(r_simple - rf_m, 0.0) ** 2).sum()
            cnt += r_simple.size

        np.maximum(peak, twr, out=peak)
        np.maximum(mdd, 1.0 - twr / peak, out=mdd)

        # ------------------------------------------------------ cash flows
        if flow > 0:
            V[alive] += flow * w
        elif flow < 0:
            after = P + flow
            ratio = np.where(P > 0, np.clip(after, 0, None) / np.where(P > 0, P, 1.0), 0.0)
            V *= ratio[:, None]
            newly = alive & (after <= 0)
            depleted_step[newly] = k
            alive &= ~newly
            V[~alive] = 0.0
        net_invested.append(net_invested[-1] + flow)

        # ------------------------------------------------------- rebalance
        P = V.sum(axis=1)
        if reb and k % reb == 0:
            V = P[:, None] * w[None, :]
        P_prev = P

        # ---------------------------------------------------------- record
        pv = np.percentile(P, fan_pcts)
        for p, v in zip(fan_pcts, pv):
            fan[str(p)].append(float(v))
        fan_mean.append(float(P.mean()))
        samples.append(P[:n_samp].tolist())
        if k % STEPS_PER_YEAR == 0:
            y = k // STEPS_PER_YEAR
            yearly_twr[y] = twr.copy()
            yearly_val[y] = P.copy()
            if has_bench:
                yearly_bench[y] = bench.copy()

    T = cfg.horizon_years
    P_T = P_prev
    NI_T = net_invested[-1]
    tw_ret = twr - 1.0
    cagr = np.where(twr > 0, twr, 1e-12) ** (1.0 / T) - 1.0

    # --------------------------------------------------------- outcomes
    pv = np.percentile(P_T, PCTS)
    pr = np.percentile(cagr, PCTS)
    pt = np.percentile(tw_ret, PCTS)
    percentiles = [{"pct": p, "value": float(v), "cagr": float(c), "total_return": float(t),
                    "pnl": float(v - NI_T)} for p, v, c, t in zip(PCTS, pv, pr, pt)]
    mean_val = float(P_T.mean())
    sd_val = float(P_T.std(ddof=1))
    thresholds = [-0.05, 0.0, 0.02, 0.04, 0.06, 0.08, 0.10, 0.12, 0.15, 0.20]
    if cfg.target_return is not None and cfg.target_return not in thresholds:
        thresholds.append(float(cfg.target_return))
        thresholds.sort()
    prob_thresholds = [{"threshold": t, **_prob(cagr >= t)} for t in thresholds]

    outcome = {
        "initial_value": initial_value,
        "net_invested": NI_T,
        "mean": mean_val,
        "mean_se": sd_val / np.sqrt(n),
        "median": float(np.median(P_T)),
        "std": sd_val,
        "min": float(P_T.min()),
        "max": float(P_T.max()),
        "percentiles": percentiles,
        "prob_loss": _prob(P_T < NI_T),
        "prob_gain": _prob(P_T > NI_T),
        "prob_twr_loss": _prob(tw_ret < 0),
        "prob_depletion": _prob(~alive),
        "prob_outperform_benchmark": _prob(twr > bench * (1 + 1e-9)) if has_bench else None,
        "prob_thresholds": prob_thresholds,
        "target_return": cfg.target_return,
        "prob_target": _prob(cagr >= cfg.target_return) if cfg.target_return is not None else None,
        "cagr_of_mean": float((twr.mean()) ** (1 / T) - 1),
        "median_cagr": float(np.median(cagr)),
        "mean_cagr": float(cagr.mean()),
        "range_p5_p95": [float(pv[PCTS.index(5)]), float(pv[PCTS.index(95)])],
        "histogram_value": _histogram(P_T),
        "histogram_cagr": _histogram(cagr),
    }
    if has_bench:
        b_cagr = bench ** (1.0 / T) - 1.0
        outcome["benchmark"] = {
            "median_cagr": float(np.median(b_cagr)),
            "cagr_of_mean": float(bench.mean() ** (1 / T) - 1),
            "excess_cagr_percentiles": {str(p): float(v) for p, v in
                                        zip(PCTS, np.percentile(cagr - b_cagr, PCTS))},
        }

    # ------------------------------------------------------------ risk
    mean_m = sum_r / cnt
    var_m = sum_r2 / cnt - mean_m ** 2
    sd_m = np.sqrt(max(var_m, 0.0))
    mean_lm = sum_lr / cnt
    sd_lm = np.sqrt(max(sum_lr2 / cnt - mean_lm ** 2, 0.0))
    dd_m = np.sqrt(sum_dn2 / cnt)
    ann_mean = mean_m * STEPS_PER_YEAR
    ann_vol = sd_lm * np.sqrt(STEPS_PER_YEAR)
    ann_vol_simple = sd_m * np.sqrt(STEPS_PER_YEAR)
    ann_dd = dd_m * np.sqrt(STEPS_PER_YEAR)
    horizons = []
    for y in sorted(set([1, 3, 5, 10, T])):
        if y > T or y not in yearly_twr:
            continue
        r_y = yearly_twr[y] - 1.0
        c_y = np.where(yearly_twr[y] > 0, yearly_twr[y], 1e-12) ** (1.0 / y) - 1
        horizons.append({
            "years": y,
            "var95": _var_cvar(r_y, 0.95), "var99": _var_cvar(r_y, 0.99),
            "prob_loss": float((r_y < 0).mean()),
            "median_cagr": float(np.median(c_y)),
            "p5_cagr": float(np.percentile(c_y, 5)),
            "p95_cagr": float(np.percentile(c_y, 95)),
        })
    v95 = _var_cvar(tw_ret, 0.95)
    v99 = _var_cvar(tw_ret, 0.99)
    pnl_d = P_T - NI_T
    q95, q99 = np.quantile(pnl_d, [0.05, 0.01])
    risk = {
        "horizon_years": T,
        "var95_pct": v95["var"], "cvar95_pct": v95["cvar"],
        "var99_pct": v99["var"], "cvar99_pct": v99["cvar"],
        "var95_usd": float(-q95), "var99_usd": float(-q99),
        "cvar95_usd": float(-pnl_d[pnl_d <= q95].mean()), "cvar99_usd": float(-pnl_d[pnl_d <= q99].mean()),
        "one_year": next((h for h in horizons if h["years"] == 1), None),
        "horizons": horizons,
        "annual_volatility": float(ann_vol),
        "annual_volatility_simple": float(ann_vol_simple),
        "annual_mean_return": float(ann_mean),
        "downside_deviation": float(ann_dd),
        "sharpe": float((ann_mean - risk_free) / ann_vol_simple) if ann_vol_simple > 0 else None,
        "sortino": float((ann_mean - risk_free) / ann_dd) if ann_dd > 0 else None,
        "max_drawdown": {
            "mean": float(mdd.mean()),
            "median": float(np.median(mdd)),
            "percentiles": {str(p): float(v) for p, v in zip(PCTS, np.percentile(mdd, PCTS))},
            "prob_exceed": {str(t): float((mdd >= t).mean()) for t in (0.1, 0.2, 0.3, 0.4, 0.5)},
            "histogram": _histogram(mdd, bins=60, lo_q=0.0, hi_q=0.999),
        },
        "prob_capital_loss": float((P_T < NI_T).mean()),
        "risk_free": risk_free,
        "mar_note": "Downside deviation and Sortino use the risk-free rate as the minimum acceptable return.",
    }

    # ----------------------------------------------------- diagnostics
    diagnostics = {"monte_carlo_se_mean": float(sd_val / np.sqrt(n))}
    if corr_check is not None and stoch.size > 1:
        emp = np.corrcoef(corr_check.T)
        target = np.asarray(corr)[np.ix_(stoch, stoch)]
        diagnostics["max_corr_error_step1"] = float(np.abs(emp - target).max())
    analytic = analytic_expected_value(w, m[:n_port], cfg, initial_value)
    if analytic is not None:
        diagnostics["analytic_expected_value"] = analytic
        diagnostics["simulated_expected_value"] = mean_val
        diagnostics["relative_error"] = float(mean_val / analytic - 1)
        diagnostics["z_score"] = float((mean_val - analytic) / (sd_val / np.sqrt(n))) if sd_val > 0 else 0.0
        if cfg.distribution == "student_t":
            diagnostics["note"] = ("Analytic expectation assumes normal shocks; under Student-t shocks the "
                                   "convexity term differs slightly.")

    months = list(range(K + 1))
    return {
        "time_years": [mm / STEPS_PER_YEAR for mm in months],
        "fan": fan,
        "fan_mean": fan_mean,
        "net_invested_path": net_invested,
        "sample_paths": np.array(samples).T.tolist(),
        "outcome": outcome,
        "risk": risk,
        "diagnostics": diagnostics,
    }


def analytic_expected_value(w: np.ndarray, m: np.ndarray, cfg: SimulationConfig, v0: float) -> Optional[float]:
    """Exact E[V_T] under the normal model when there are no withdrawals (linear dynamics)."""
    if cfg.annual_flow < 0:
        return None
    dt = 1.0 / STEPS_PER_YEAR
    K = cfg.horizon_years * STEPS_PER_YEAR
    g = np.exp(np.log1p(m) * dt)                 # expected one-step growth per asset
    reb = REBALANCE_STEPS[cfg.rebalance]
    flow = cfg.annual_flow / STEPS_PER_YEAR
    ev = w * v0                                  # expected holding values
    for k in range(1, K + 1):
        ev = ev * g
        if flow > 0:
            ev = ev + flow * w
        if reb and k % reb == 0:
            ev = ev.sum() * w                    # E[P w] = E[P] w
    return float(ev.sum())
