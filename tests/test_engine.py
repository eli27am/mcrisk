"""Mathematical validation of the engines against closed-form results. No network access needed."""
import numpy as np
import pandas as pd
import pytest
from scipy.stats import norm

from backend.engine import estimation, linalg, sensitivity, simulation, stress

M = np.array([0.08, 0.10, 0.04, 0.06])
S = np.array([0.18, 0.25, 0.06, 0.15])
C = np.array([[1.0, 0.6, 0.1, 0.7],
              [0.6, 1.0, 0.0, 0.65],
              [0.1, 0.0, 1.0, 0.05],
              [0.7, 0.65, 0.05, 1.0]])   # last asset = benchmark
W = np.array([0.4, 0.35, 0.25])


def run(**kw):
    cfg = simulation.SimulationConfig.from_dict({"n_sims": 50_000, "horizon_years": 5, "seed": 7, **kw})
    return simulation.run_simulation(W, M, S, C, cfg, 1_000_000.0, 0.03, bench_index=3)


@pytest.mark.parametrize("rebalance", ["monthly", "quarterly", "annual", "none"])
@pytest.mark.parametrize("flow", [0.0, 50_000.0])
def test_expected_value_matches_closed_form(rebalance, flow):
    r = run(rebalance=rebalance, annual_flow=flow, antithetic=False)
    d = r["diagnostics"]
    assert abs(d["z_score"]) < 4.0, d
    assert abs(d["relative_error"]) < 0.01


def test_single_asset_loss_probability_closed_form():
    m, s, T = np.array([0.07, 0.0]), np.array([0.20, 0.0]), 3
    cfg = simulation.SimulationConfig.from_dict({"n_sims": 100_000, "horizon_years": T, "seed": 1,
                                                 "rebalance": "none"})
    r = simulation.run_simulation(np.array([1.0, 0.0]), m, s, np.eye(2), cfg, 100.0, 0.0)
    mu = np.log1p(0.07) - 0.5 * 0.2 ** 2
    p_exact = norm.cdf(-mu * T / (0.2 * np.sqrt(T)))
    got = r["outcome"]["prob_loss"]
    assert abs(got["p"] - p_exact) < 4 * got["se"] + 1e-3
    med_exact = 100 * np.exp(mu * T)
    assert abs(r["outcome"]["median"] / med_exact - 1) < 0.01
    # 5th percentile of a lognormal
    p5_exact = 100 * np.exp(mu * T + norm.ppf(0.05) * 0.2 * np.sqrt(T))
    p5 = next(p for p in r["outcome"]["percentiles"] if p["pct"] == 5)["value"]
    assert abs(p5 / p5_exact - 1) < 0.01
    # VaR95 over the horizon equals 1 - P5 / V0
    assert abs(r["risk"]["var95_pct"] - (1 - p5_exact / 100)) < 0.01


def test_correlation_is_reproduced():
    r = run(rebalance="monthly")
    assert r["diagnostics"]["max_corr_error_step1"] < 0.02


def test_portfolio_volatility_matches_covariance():
    r = run(rebalance="monthly", n_sims=100_000)
    cov = sensitivity.covariance(S[:3], C[:3, :3])
    analytic = np.sqrt(W @ cov @ W)
    assert abs(r["risk"]["annual_volatility"] / analytic - 1) < 0.03


def test_student_t_keeps_variance_and_fattens_tails():
    n = run(rebalance="monthly", n_sims=100_000)
    t = run(rebalance="monthly", n_sims=100_000, distribution="student_t", t_df=4)
    assert abs(t["risk"]["annual_volatility"] / n["risk"]["annual_volatility"] - 1) < 0.05


def test_reproducible_with_seed():
    a, b, c = run(seed=11), run(seed=11), run(seed=12)
    assert a["outcome"]["mean"] == b["outcome"]["mean"]
    assert a["outcome"]["mean"] != c["outcome"]["mean"]


def test_withdrawals_can_deplete():
    r = run(annual_flow=-300_000.0, rebalance="annual")
    assert r["outcome"]["prob_depletion"]["p"] > 0.5
    assert r["outcome"]["min"] == 0.0


def test_benchmark_outperformance_identical_portfolio():
    """A portfolio identical to the benchmark can never strictly outperform it."""
    cfg = simulation.SimulationConfig.from_dict({"n_sims": 10_000, "horizon_years": 1, "rebalance": "none"})
    m, s = np.array([0.08, 0.08]), np.array([0.2, 0.2])
    c = np.array([[1.0, 1.0], [1.0, 1.0]])
    r = simulation.run_simulation(np.array([1.0]), m, s, c, cfg, 100.0, 0.0, bench_index=1)
    assert r["outcome"]["prob_outperform_benchmark"]["p"] < 0.01


def test_nearest_correlation_repairs_invalid_matrix():
    bad = np.array([[1, 0.9, -0.9], [0.9, 1, 0.9], [-0.9, 0.9, 1.0]])
    fixed, diag = linalg.validate_and_repair(bad)
    assert diag["repaired"]
    assert np.linalg.eigvalsh(fixed).min() > 0
    assert np.allclose(np.diag(fixed), 1)
    np.linalg.cholesky(fixed)


def test_risk_contributions_sum_to_volatility():
    cov = sensitivity.covariance(S[:3], C[:3, :3])
    rc = sensitivity.risk_contributions(W, cov)
    assert np.isclose(sum(rc["cr"]), np.sqrt(W @ cov @ W))
    assert np.isclose(sum(rc["pct"]), 1.0)


def test_estimation_recovers_known_parameters():
    rng = np.random.default_rng(0)
    days = pd.bdate_range("2010-01-01", periods=252 * 15)
    sigma, m = 0.22, 0.09
    mu_d = (np.log1p(m) - 0.5 * sigma ** 2) / 252
    a = pd.Series(100 * np.exp(np.cumsum(mu_d + sigma / np.sqrt(252) * rng.standard_normal(len(days)))), days)
    b = pd.Series(100 * np.exp(np.cumsum(mu_d + sigma / np.sqrt(252) * rng.standard_normal(len(days)))), days)
    s = estimation.EstimationSettings.from_dict({"lookback_years": 15, "frequency": "daily"})
    est = estimation.estimate([estimation.AssetInput("a", "A", "market", a)], b, s, 0.02)
    h = est["assets"][0]["historical"]
    assert abs(h["volatility"] - sigma) < 0.01
    # mean is noisy: within 3 standard errors
    assert abs(h["expected_return"] - m) < 3 * h["mean_std_error"] * (1 + m)
    assert est["ready"]


def test_short_history_requires_input():
    days = pd.bdate_range("2026-01-01", periods=40)
    px = pd.Series(np.linspace(100, 110, len(days)), days)
    s = estimation.EstimationSettings.from_dict({"lookback_years": 5, "frequency": "weekly"})
    est = estimation.estimate([estimation.AssetInput("x", "X", "market", px)], None, s, 0.02)
    assert "insufficient_history" in est["assets"][0]["flags"]
    assert not est["ready"]


def test_stress_contributions_sum_to_one():
    hs = [{"key": "a", "label": "A", "kind": "market", "sector": "Technology", "asset_class": "Equity",
           "look_through": {}, "value": 600.0},
          {"key": "b", "label": "B", "kind": "market", "sector": None, "asset_class": "Equity Fund",
           "look_through": {"Technology": 0.5, "Healthcare": 0.5}, "value": 300.0},
          {"key": "c", "label": "Cash", "kind": "cash", "sector": "Cash", "asset_class": "Cash",
           "look_through": {}, "value": 100.0}]
    sc = next(s for s in stress.HYPOTHETICAL_SCENARIOS if s["id"] == "h_tech")
    r = stress.run_hypothetical(hs, sc)
    expected = 600 * -0.35 + 300 * (0.5 * -0.35 + 0.5 * -0.06)
    assert np.isclose(r["pnl"], expected)
    assert np.isclose(sum(h["contribution_pct"] for h in r["holdings"]), 1.0)


def _two_series(seed=3, years=8):
    rng = np.random.default_rng(seed)
    days = pd.bdate_range("2015-01-01", periods=252 * years)
    z = rng.standard_normal((len(days), 2))
    m = 0.05 / 252 + 0.18 / np.sqrt(252) * z[:, 0]
    a = 0.0004 + 1.3 * m + 0.15 / np.sqrt(252) * z[:, 1]
    return pd.Series(100 * np.exp(np.cumsum(a)), days), pd.Series(100 * np.exp(np.cumsum(m)), days)


@pytest.mark.parametrize("method", ["historical", "forward", "blend", "reliability"])
def test_return_methods(method):
    a, b = _two_series()
    s = estimation.EstimationSettings.from_dict({"lookback_years": 8, "frequency": "weekly", "return_method": method,
                                                 "blend_weight": 0.3, "equity_risk_premium": 0.05})
    est = estimation.estimate([estimation.AssetInput("a", "A", "market", a)], b, s, 0.04)
    row = est["assets"][0]
    comp = row["er_components"]
    assert np.isclose(comp["forward"], 0.04 + row["beta"] * 0.05)
    assert np.isclose(comp["blend"], 0.3 * comp["historical"] + 0.7 * comp["forward"])
    assert np.isclose(row["expected_return"], comp[method])
    assert row["er_source"] == method
    # the benchmark is treated with the same methodology (beta = 1)
    bc = est["benchmark"]["er_components"]
    assert np.isclose(bc["forward"], 0.09)
    assert np.isclose(est["benchmark"]["expected_return"], bc[method])


def test_default_is_blend_and_overrides_win():
    a, b = _two_series()
    s = estimation.EstimationSettings.from_dict({})
    assert s.return_method == "blend" and s.blend_weight == 0.5 and s.equity_risk_premium == 0.05
    est = estimation.estimate([estimation.AssetInput("a", "A", "market", a, override_er=0.061)], b, s, 0.04)
    assert est["assets"][0]["expected_return"] == 0.061 and est["assets"][0]["er_source"] == "user"
    # explicit market return replaces rf + ERP
    s2 = estimation.EstimationSettings.from_dict({"market_return": 0.08, "return_method": "forward"})
    est2 = estimation.estimate([estimation.AssetInput("a", "A", "market", a)], b, s2, 0.04)
    assert np.isclose(est2["market"]["equity_risk_premium"], 0.04)
    assert estimation.EstimationSettings.from_dict({"return_method": "capm"}).return_method == "forward"


def test_reliability_weight_formula():
    a, b = _two_series()
    s = estimation.EstimationSettings.from_dict({"lookback_years": 8, "frequency": "weekly",
                                                 "return_method": "reliability", "prior_uncertainty": 0.04})
    est = estimation.estimate([estimation.AssetInput("a", "A", "market", a)], b, s, 0.04)
    row = est["assets"][0]
    c, h = row["er_components"], row["historical"]
    se = (1 + h["expected_return"]) * h["mean_std_error"]
    w = 0.04 ** 2 / (0.04 ** 2 + se ** 2)
    assert np.isclose(c["reliability_weight"], w)
    assert np.isclose(row["expected_return"], w * c["historical"] + (1 - w) * c["forward"])
    # a longer (more precise) history earns more weight on the historical estimate
    a2, b2 = _two_series(years=20)
    s2 = estimation.EstimationSettings.from_dict({"lookback_years": 20, "frequency": "weekly",
                                                  "return_method": "reliability", "prior_uncertainty": 0.04})
    est2 = estimation.estimate([estimation.AssetInput("a", "A", "market", a2)], b2, s2, 0.04)
    assert est2["assets"][0]["er_components"]["reliability_weight"] > w


# ------------------------------------------------------------ back-test
def _bt_ctx(prices, weights, kinds=None, bench=None):
    import pandas as pd
    idx = prices.index
    kinds = kinds or ["market"] * len(weights)
    valued = []
    pr = {}
    for i, (k, w) in enumerate(zip(prices.columns.tolist() + ["cash"] * (len(weights) - prices.shape[1]), weights)):
        r = {"key": f"k{i}", "label": k, "kind": kinds[i], "weight": w}
        valued.append(r)
        if kinds[i] == "market":
            pr[f"k{i}"] = prices[k]
    return {"valued": valued, "prices": pr, "benchmark": bench if bench is not None else prices.iloc[:, 0], "as_of": str(idx[-1].date())}


def test_backtest_monthly_rebalance_matches_hand_calc():
    import pandas as pd
    from backend.portfolio import performance_history
    idx = pd.bdate_range("2020-01-01", "2021-12-31")
    rng = np.random.default_rng(3)
    a = pd.Series(100 * np.exp(np.cumsum(rng.normal(0.0004, 0.01, len(idx)))), index=idx)
    b = pd.Series(50 * np.exp(np.cumsum(rng.normal(0.0002, 0.02, len(idx)))), index=idx)
    res = performance_history(_bt_ctx(pd.DataFrame({"A": a, "B": b}), [0.6, 0.4]))
    # hand calculation: compound each month's 60/40 return from month-end to month-end
    me = pd.concat([a, b], axis=1).groupby(idx.to_period("M")).tail(1)
    first = pd.concat([a, b], axis=1).iloc[[0]]
    pts = pd.concat([first, me])
    rets = pts.pct_change().dropna()
    expect = float(np.prod(1 + rets.values @ np.array([0.6, 0.4])))
    got = res["stats"]["portfolio"]["total_return"] + 1
    assert abs(got - expect) < 1e-9
    assert res["stats"]["benchmark"]["total_return"] == pytest.approx(a.iloc[-1] / a.iloc[0] - 1)
    assert res["excluded"] == [] and res["included_weight"] == pytest.approx(1.0)


def test_backtest_excludes_manual_and_uses_common_start():
    import pandas as pd
    from backend.portfolio import performance_history
    idx = pd.bdate_range("2019-01-01", "2022-12-30")
    a = pd.Series(np.linspace(100, 150, len(idx)), index=idx)
    b = pd.Series(np.linspace(20, 30, len(idx)), index=idx)
    b[:300] = np.nan                      # B lists later -> limits the common start
    ctx = _bt_ctx(pd.DataFrame({"A": a, "B": b}), [0.5, 0.3, 0.2], kinds=["market", "market", "manual"])
    res = performance_history(ctx)
    assert res["limiting_holding"] == "B" and res["start"] == idx[300].strftime("%Y-%m-%d")
    assert res["excluded"][0]["weight"] == pytest.approx(0.2) and res["included_weight"] == pytest.approx(0.8)
    one = performance_history(ctx, 1)
    assert (pd.Timestamp(one["end"]) - pd.Timestamp(one["start"])).days <= 366
    with pytest.raises(ValueError):
        performance_history(ctx, 7)
