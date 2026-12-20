"""Ex-ante (covariance-based) risk decomposition, concentration and alternative allocations."""
from typing import Dict, List, Optional

import numpy as np
from scipy.optimize import minimize
from scipy.stats import norm


def covariance(vols: np.ndarray, corr: np.ndarray) -> np.ndarray:
    return np.outer(vols, vols) * corr


def portfolio_stats(w: np.ndarray, m: np.ndarray, cov: np.ndarray, rf: float) -> Dict:
    w = np.asarray(w, float)
    var = float(w @ cov @ w)
    vol = float(np.sqrt(max(var, 0.0)))
    er = float(w @ m)
    # one-year parametric (lognormal) VaR: ln(1+R) ~ N(ln(1+er) - vol^2/2, vol^2)
    mu_log = np.log1p(er) - 0.5 * vol ** 2
    var95 = float(1 - np.exp(mu_log + norm.ppf(0.05) * vol))
    var99 = float(1 - np.exp(mu_log + norm.ppf(0.01) * vol))
    return {"expected_return": er, "volatility": vol, "sharpe": (er - rf) / vol if vol > 0 else None,
            "param_var95_1y": var95, "param_var99_1y": var99}


def risk_contributions(w: np.ndarray, cov: np.ndarray) -> Dict:
    w = np.asarray(w, float)
    vol = float(np.sqrt(max(w @ cov @ w, 0.0)))
    if vol <= 0:
        z = np.zeros_like(w)
        return {"mcr": z.tolist(), "cr": z.tolist(), "pct": z.tolist()}
    mcr = cov @ w / vol                  # marginal contribution: d(vol)/d(w_i)
    cr = w * mcr                         # Euler allocation: sum(cr) == vol
    return {"mcr": mcr.tolist(), "cr": cr.tolist(), "pct": (cr / vol).tolist()}


def concentration(w: np.ndarray, pct_risk: Optional[np.ndarray] = None) -> Dict:
    w = np.asarray(w, float)
    hhi = float((w ** 2).sum())
    s = np.sort(w)[::-1]
    out = {"hhi": hhi, "effective_n": 1 / hhi if hhi > 0 else None, "max_weight": float(s[0]) if s.size else 0,
           "top5_weight": float(s[:5].sum()), "top10_weight": float(s[:10].sum()), "n_holdings": int((w > 0).sum())}
    if pct_risk is not None:
        pr = np.clip(np.asarray(pct_risk, float), 0, None)
        if pr.sum() > 0:
            pr = pr / pr.sum()
            out["risk_effective_n"] = float(1 / (pr ** 2).sum())
    return out


def diversification(w: np.ndarray, vols: np.ndarray, port_vol: float) -> Dict:
    wsum = float(np.asarray(w) @ np.asarray(vols))
    if port_vol <= 0 or wsum <= 0:
        return {"weighted_avg_vol": wsum, "ratio": None, "benefit": None}
    return {"weighted_avg_vol": wsum, "ratio": wsum / port_vol, "benefit": 1 - port_vol / wsum}


def full_analysis(w: np.ndarray, m: np.ndarray, vols: np.ndarray, corr: np.ndarray, rf: float) -> Dict:
    cov = covariance(vols, corr)
    stats = portfolio_stats(w, m, cov, rf)
    rc = risk_contributions(w, cov)
    return {"stats": stats, "risk_contributions": rc,
            "concentration": concentration(w, np.array(rc["pct"])),
            "diversification": diversification(w, vols, stats["volatility"])}


def removal_impact(w: np.ndarray, m: np.ndarray, cov: np.ndarray, rf: float, labels: List[str]) -> List[Dict]:
    base = portfolio_stats(w, m, cov, rf)
    out = []
    for i, lab in enumerate(labels):
        if w[i] <= 0:
            continue
        w2 = w.copy()
        w2[i] = 0.0
        if w2.sum() <= 0:
            continue
        w2 /= w2.sum()                    # proceeds reinvested pro rata in the remaining holdings
        st = portfolio_stats(w2, m, cov, rf)
        half = w.copy()
        half[i] *= 0.5
        half /= half.sum()
        sh = portfolio_stats(half, m, cov, rf)
        out.append({
            "index": i, "label": lab, "weight": float(w[i]),
            "remove": {**st, "d_vol": st["volatility"] - base["volatility"],
                       "d_return": st["expected_return"] - base["expected_return"],
                       "d_sharpe": (st["sharpe"] - base["sharpe"]) if st["sharpe"] is not None and base["sharpe"] is not None else None,
                       "d_var95": st["param_var95_1y"] - base["param_var95_1y"]},
            "halve": {"d_vol": sh["volatility"] - base["volatility"],
                      "d_return": sh["expected_return"] - base["expected_return"]},
        })
    return out


# --------------------------------------------------------------- optimisers
def _solve(obj, n: int, x0: np.ndarray) -> Optional[np.ndarray]:
    cons = ({"type": "eq", "fun": lambda x: x.sum() - 1.0},)
    res = minimize(obj, x0, method="SLSQP", bounds=[(0.0, 1.0)] * n, constraints=cons,
                   options={"maxiter": 500, "ftol": 1e-12})
    if not res.success:
        return None
    x = np.clip(res.x, 0, None)
    return x / x.sum()


def alternative_allocations(w: np.ndarray, m: np.ndarray, vols: np.ndarray, corr: np.ndarray, rf: float,
                            fixed_idx: List[int]) -> List[Dict]:
    """Alternatives reallocate the risky sleeve; zero-volatility holdings (cash) keep their weight."""
    n = len(w)
    cov = covariance(vols, corr)
    risky = [i for i in range(n) if i not in fixed_idx]
    fixed_w = float(sum(w[i] for i in fixed_idx))
    sleeve = 1.0 - fixed_w
    out = [{"name": "Current portfolio", "weights": w.tolist(), **full_analysis(w, m, vols, corr, rf)}]
    if len(risky) < 2 or sleeve <= 0:
        return out
    cr = cov[np.ix_(risky, risky)]
    mr = m[risky]
    vr = vols[risky]
    k = len(risky)
    x0 = np.full(k, 1.0 / k)

    def embed(x):
        full = np.array(w, float)
        full[risky] = x * sleeve
        return full

    cands = [("Equal weight", x0, "Equal weight across risky holdings.")]
    iv = 1 / np.where(vr > 0, vr, np.nan)
    if np.all(np.isfinite(iv)):
        cands.append(("Inverse volatility", iv / iv.sum(), "Weights proportional to 1/volatility."))
    mv = _solve(lambda x: x @ cr @ x, k, x0)
    if mv is not None:
        cands.append(("Minimum variance", mv, "Long-only allocation with the lowest ex-ante volatility."))

    def erc_obj(x):
        pv = np.sqrt(x @ cr @ x)
        rc = x * (cr @ x) / pv
        return float(((rc - pv / k) ** 2).sum()) * 1e4
    erc = _solve(erc_obj, k, x0)
    if erc is not None:
        cands.append(("Equal risk contribution", erc, "Each holding contributes the same share of volatility."))
    ms = _solve(lambda x: -((x @ mr - rf) / np.sqrt(max(x @ cr @ x, 1e-16))), k, x0)
    if ms is not None:
        cands.append(("Maximum Sharpe", ms, "Long-only tangency portfolio. Highly sensitive to expected-return "
                                            "assumptions; treat as illustrative."))
    for name, x, desc in cands:
        full = embed(x)
        out.append({"name": name, "description": desc, "weights": full.tolist(),
                    **full_analysis(full, m, vols, corr, rf)})
    return out
