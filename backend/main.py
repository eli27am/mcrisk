"""HTTP API (FastAPI). Run with:  uvicorn backend.main:app --port 8765"""
import asyncio
import json
import logging
import math
import time
from typing import Any, Dict, Optional

import numpy as np
from fastapi import Body, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles

from urllib.parse import quote, urlparse

from . import auth
from . import portfolio as pfm
from . import report, storage
from .config import (ALLOWED_HORIZONS, ALLOWED_SIMULATIONS, BENCHMARK_LABEL, DATA_SOURCE_NAME, FRONTEND_DIR,
                     ON_VERCEL)
from .data import market_data as md
from .engine import stress
from .engine.estimation import EstimationSettings
from .engine.simulation import SimulationConfig

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("mcrisk")


def clean(o: Any) -> Any:
    """Make results JSON-safe: numpy -> python, NaN/inf -> None."""
    if isinstance(o, dict):
        return {str(k): clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    if isinstance(o, (np.floating, float)):
        f = float(o)
        return f if math.isfinite(f) else None
    if isinstance(o, np.integer):
        return int(o)
    if isinstance(o, np.bool_):
        return bool(o)
    if isinstance(o, np.ndarray):
        return clean(o.tolist())
    return o


class SafeJSON(JSONResponse):
    def render(self, content: Any) -> bytes:
        return json.dumps(clean(content), separators=(",", ":")).encode()


app = FastAPI(title="Monte Carlo Portfolio Risk", default_response_class=SafeJSON)

DEFAULT_ASSUMPTIONS = {"lookback_years": 5, "frequency": "weekly", "return_method": "blend",
                       "blend_weight": 0.5, "equity_risk_premium": 0.05, "prior_uncertainty": 0.05, "market_return": None, "risk_free": None, "cash_return": None,
                       "correlation_shrinkage": 0.0}
DEFAULT_SIMULATION = {"horizon_years": 5, "n_sims": 10000, "seed": 42, "distribution": "normal", "t_df": 6,
                      "antithetic": True, "rebalance": "annual", "initial_investment": None, "annual_flow": 0,
                      "target_return": 0.07}

# ------------------------------------------------------------ small caches
_ctx_cache: Dict[str, Any] = {}
_est_cache: Dict[str, Any] = {}
CTX_TTL = 600


def _portfolio(pid: str) -> Dict:
    pf = storage.get_portfolio(pid)
    if not pf:
        raise HTTPException(404, "Portfolio not found")
    return pf


def _pf_hash(pf: Dict) -> str:
    """Cache key covering everything that affects valuation/estimation except settings."""
    core = {k: pf.get(k) for k in ("holdings", "notional", "correlation_overrides")}
    return f"{pf['id']}:{hash(json.dumps(core, sort_keys=True, default=str))}"


def _context(pf: Dict, force: bool = False) -> Dict:
    key = _pf_hash(pf)
    hit = _ctx_cache.get(key)
    if hit and not force and time.time() - hit[0] < CTX_TTL:
        return hit[1]
    ctx = pfm.build_context(pf, force=force)
    _ctx_cache.clear() if len(_ctx_cache) > 20 else None
    _ctx_cache[key] = (time.time(), ctx)
    return ctx


def _assumptions(pf: Dict, override: Optional[Dict] = None) -> Dict:
    a = dict(DEFAULT_ASSUMPTIONS)
    a.update((pf.get("settings") or {}).get("assumptions") or {})
    if override:
        a.update({k: v for k, v in override.items() if k in DEFAULT_ASSUMPTIONS})
    return a


def _sim_settings(pf: Dict, override: Optional[Dict] = None) -> Dict:
    s = dict(DEFAULT_SIMULATION)
    s.update((pf.get("settings") or {}).get("simulation") or {})
    if override:
        s.update({k: v for k, v in override.items() if k in DEFAULT_SIMULATION})
    return s


def _estimates(pf: Dict, ctx: Dict, assumptions: Dict) -> Dict:
    key = f"{_pf_hash(pf)}:{json.dumps(assumptions, sort_keys=True)}"
    hit = _est_cache.get(key)
    if hit and time.time() - hit[0] < CTX_TTL:
        return hit[1]
    est = pfm.build_estimates(ctx, assumptions)
    _est_cache.clear() if len(_est_cache) > 50 else None
    _est_cache[key] = (time.time(), est)
    return est


def _persist_settings(pf: Dict, section: str, values: Dict) -> Dict:
    # validate before anything is stored, so an invalid request never corrupts saved settings
    (EstimationSettings if section == "assumptions" else SimulationConfig).from_dict(values)
    settings = dict(pf.get("settings") or {})
    if settings.get(section) == values:
        return pf
    settings[section] = values
    body = dict(pf)
    body["settings"] = settings
    return storage.save_portfolio(body, pf["id"])


@app.exception_handler(pfm.PortfolioError)
async def _pf_error(_: Request, exc: pfm.PortfolioError):
    return SafeJSON({"detail": str(exc)}, status_code=422)


@app.exception_handler(ValueError)
async def _value_error(_: Request, exc: ValueError):
    return SafeJSON({"detail": str(exc)}, status_code=422)


@app.exception_handler(md.DataProviderError)
async def _provider_error(_: Request, exc: md.DataProviderError):
    return SafeJSON({"detail": f"Market data provider error: {exc}"}, status_code=502)


@app.on_event("startup")
def _startup():
    storage.init_db()


# ------------------------------------------------------------------ sign-in
_PUBLIC = {"/login", "/api/auth/login", "/api/auth/logout", "/api/auth/status"}


def _safe_next(target: Optional[str]) -> str:
    """Only same-site paths are allowed after sign-in (no open redirects)."""
    if not target or not target.startswith("/") or target.startswith("//") or "\\" in target:
        return "/"
    return target


def _same_origin(request: Request) -> bool:
    origin = request.headers.get("origin")
    if not origin:
        return True
    return urlparse(origin).netloc == request.headers.get("host", "")


@app.middleware("http")
async def _require_sign_in(request: Request, call_next):
    path = request.url.path
    m = auth.mode()
    if m == "off" or path in _PUBLIC or path.startswith(("/static/", "/vendor/")):
        return await call_next(request)
    if m == "on" and auth.verify_token(request.cookies.get(auth.COOKIE)):
        if request.method not in ("GET", "HEAD", "OPTIONS") and not _same_origin(request):
            return JSONResponse({"detail": "Cross-site request refused"}, status_code=403)
        return await call_next(request)
    wants_page = request.method == "GET" and (not path.startswith("/api/") or "text/html" in request.headers.get("accept", ""))
    if wants_page:
        nxt = path + (f"?{request.url.query}" if request.url.query else "")
        return RedirectResponse("/login" + ("" if nxt == "/" else f"?next={quote(nxt, safe='')}"), status_code=303)
    return JSONResponse({"detail": "Sign in to continue", "auth": m}, status_code=401)


def _is_https(request: Request) -> bool:
    return request.url.scheme == "https" or request.headers.get("x-forwarded-proto", "").startswith("https")


@app.get("/login")
def login_page(request: Request, next: Optional[str] = None):
    m = auth.mode()
    if m == "off" or (m == "on" and auth.verify_token(request.cookies.get(auth.COOKIE))):
        return RedirectResponse(_safe_next(next), status_code=303)
    return FileResponse(FRONTEND_DIR / "login.html", headers={"Cache-Control": "no-store"})


@app.get("/api/auth/status")
def auth_status(request: Request):
    return {"mode": auth.mode(), "user": auth.verify_token(request.cookies.get(auth.COOKIE))}


@app.post("/api/auth/login")
async def auth_login(request: Request, body: Dict = Body(default={})):
    m = auth.mode()
    if m == "off":
        return {"ok": True, "user": None}
    if m == "locked":
        return JSONResponse({"detail": "Sign-in isn't set up on this site yet: add MCRISK_USERNAME and MCRISK_PASSWORD "
                                       "in Vercel → Settings → Environment Variables, then redeploy."}, status_code=503)
    if not _same_origin(request):
        return JSONResponse({"detail": "Cross-site request refused"}, status_code=403)
    client = auth.client_address(request)
    if auth.failures(client) >= auth.MAX_FAILURES:
        return JSONResponse({"detail": f"Too many attempts. Try again in {auth.FAILURE_WINDOW_MIN} minutes."},
                            status_code=429, headers={"Retry-After": str(auth.FAILURE_WINDOW_MIN * 60)})
    username = str(body.get("username") or "").strip()
    password = str(body.get("password") or "")
    remember = bool(body.get("remember"))
    if not username or not password:
        return JSONResponse({"detail": "Enter your username and password."}, status_code=422)
    if not auth.check_credentials(username, password):
        n = auth.record_failure(client)
        await asyncio.sleep(0.6)                     # slow down guessing a little more
        left = auth.MAX_FAILURES - n
        msg = "Incorrect username or password."
        if 0 < left <= 3:
            msg += f" {left} attempt{'s' if left != 1 else ''} left before a {auth.FAILURE_WINDOW_MIN}-minute pause."
        elif left <= 0:
            msg = f"Too many attempts. Try again in {auth.FAILURE_WINDOW_MIN} minutes."
        return JSONResponse({"detail": msg}, status_code=401 if left > 0 else 429)
    auth.clear_failures(client)
    resp = JSONResponse({"ok": True, "user": username})
    resp.set_cookie(auth.COOKIE, auth.make_token(username, remember), httponly=True, samesite="lax",
                    secure=_is_https(request), path="/", max_age=auth.REMEMBER_SECONDS if remember else None)
    return resp


@app.post("/api/auth/logout")
def auth_logout(request: Request):
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(auth.COOKIE, path="/", secure=_is_https(request), httponly=True, samesite="lax")
    return resp


# --------------------------------------------------------------------- meta
@app.get("/api/health")
def health(request: Request):
    return {"ok": True, "data_source": DATA_SOURCE_NAME, "benchmark": BENCHMARK_LABEL,
            "allowed_simulations": ALLOWED_SIMULATIONS, "allowed_horizons": ALLOWED_HORIZONS,
            "defaults": {"assumptions": DEFAULT_ASSUMPTIONS, "simulation": DEFAULT_SIMULATION},
            # SQLite on a serverless host lives in /tmp and is lost when the instance is recycled
            "auth": {"mode": auth.mode(), "user": auth.verify_token(request.cookies.get(auth.COOKIE))},
            "storage": {"backend": storage.BACKEND,
                        "persistent": storage.BACKEND == "postgres" or not ON_VERCEL}}


@app.get("/api/lookup/{ticker}")
def lookup(ticker: str, refresh: bool = False):
    t = md.normalize_ticker(ticker)
    try:
        meta = md.fetch_meta(t, force=refresh)
    except md.TickerNotFound:
        raise HTTPException(404, f"{t} was not found at {DATA_SOURCE_NAME}. You can add it as a manual asset.")
    frames, warns = md.get_price_history([t], {t: meta["currency"]}, force=refresh)
    px, d = md.last_close(frames.get(t))
    hist = frames.get(t)
    return {**{k: v for k, v in meta.items() if not k.startswith("_")},
            "price_usd": px, "price_date": d,
            "history_start": hist.index[0].strftime("%Y-%m-%d") if hist is not None and len(hist) else None,
            "warning": warns.get(t)}


@app.get("/api/market/risk-free")
def risk_free():
    return md.get_risk_free_rate()


# --------------------------------------------------------------- portfolios
@app.get("/api/portfolios")
def portfolios():
    return storage.list_portfolios()


@app.post("/api/portfolios")
def create_portfolio(body: Dict = Body(...)):
    return storage.save_portfolio(pfm.validate_portfolio_body(body))


@app.get("/api/portfolios/{pid}")
def get_portfolio(pid: str):
    pf = _portfolio(pid)
    pf["settings"] = {"assumptions": _assumptions(pf), "simulation": _sim_settings(pf)}
    return pf


@app.put("/api/portfolios/{pid}")
def update_portfolio(pid: str, body: Dict = Body(...)):
    pf = _portfolio(pid)
    merged = {**pf, **body}
    merged["settings"] = body.get("settings") or pf.get("settings") or {}
    return storage.save_portfolio(pfm.validate_portfolio_body(merged), pid)


@app.delete("/api/portfolios/{pid}")
def delete_portfolio(pid: str):
    _portfolio(pid)
    storage.delete_portfolio(pid)
    return {"deleted": pid}


@app.get("/api/portfolios/{pid}/valuation")
def valuation(pid: str, refresh: bool = False):
    pf = _portfolio(pid)
    return pfm.valuation_payload(_context(pf, force=refresh))


@app.post("/api/portfolios/{pid}/estimates")
def estimates(pid: str, body: Dict = Body(default={})):
    pf = _portfolio(pid)
    a = _assumptions(pf, body)
    pf = _persist_settings(pf, "assumptions", a)
    ctx = _context(pf)
    return _estimates(pf, ctx, a)


@app.post("/api/portfolios/{pid}/simulate")
def simulate(pid: str, body: Dict = Body(default={})):
    pf = _portfolio(pid)
    a = _assumptions(pf, body.get("assumptions"))
    s = _sim_settings(pf, body.get("simulation"))
    pf = _persist_settings(pf, "assumptions", a)
    pf = _persist_settings(pf, "simulation", s)
    ctx = _context(pf)
    est = _estimates(pf, ctx, a)
    t0 = time.time()
    res = pfm.run_simulation(ctx, est, s)
    res["elapsed_seconds"] = round(time.time() - t0, 3)
    res["assumptions"] = {
        "settings": a, "window": est["window"], "risk_free": est["risk_free"], "market": est["market"],
        "assets": [{k: x.get(k) for k in ("key", "label", "name", "weight", "expected_return", "volatility",
                                           "er_source", "vol_source", "beta", "flags")} for x in est["assets"]],
        "benchmark": est["benchmark"], "correlation_diagnostics": est["correlation_diagnostics"],
        "warnings": est["warnings"],
    }
    res["data"] = {"source": DATA_SOURCE_NAME, "as_of": ctx["as_of"], "provenance": ctx["provenance"]}
    res["portfolio_value"] = ctx["total"]
    rid = storage.save_run(pid, {"assumptions": a, "simulation": s}, clean(res))
    res["run_id"] = rid
    log.info("simulation %s: %d sims x %dy in %.2fs", rid, s["n_sims"], s["horizon_years"], res["elapsed_seconds"])
    return res


@app.get("/api/portfolios/{pid}/runs/latest")
def latest(pid: str):
    r = storage.latest_run(pid)
    if not r:
        raise HTTPException(404, "No simulation has been run for this portfolio yet")
    r["result"]["run_id"] = r["id"]
    return r


@app.get("/api/portfolios/{pid}/history")
def history(pid: str, years: Optional[int] = None):
    pf = _portfolio(pid)
    return pfm.performance_history(_context(pf), years)


@app.get("/api/stress/scenarios")
def scenarios():
    return {"historical": stress.HISTORICAL_EVENTS, "hypothetical": stress.HYPOTHETICAL_SCENARIOS,
            "buckets": stress.BUCKETS}


@app.post("/api/portfolios/{pid}/stress")
def run_stress(pid: str, body: Dict = Body(...)):
    pf = _portfolio(pid)
    ctx = _context(pf)
    est = _estimates(pf, ctx, _assumptions(pf))
    return pfm.run_stress(ctx, est, body)


@app.post("/api/portfolios/{pid}/stress/all")
def run_stress_all(pid: str):
    pf = _portfolio(pid)
    ctx = _context(pf)
    est = _estimates(pf, ctx, _assumptions(pf))
    return pfm.run_all_stress(ctx, est)


@app.post("/api/portfolios/{pid}/sensitivity")
def run_sensitivity(pid: str, body: Dict = Body(default={})):
    pf = _portfolio(pid)
    ctx = _context(pf)
    est = _estimates(pf, ctx, _assumptions(pf))
    return pfm.run_sensitivity(ctx, est, body.get("weights"))


@app.post("/api/portfolios/{pid}/rebalance")
def rebalance(pid: str, body: Dict = Body(...)):
    pf = _portfolio(pid)
    return pfm.rebalance_plan(_context(pf), body.get("targets") or {})


@app.get("/api/portfolios/{pid}/report", response_class=HTMLResponse)
def get_report(pid: str, run_id: Optional[str] = None):
    pf = _portfolio(pid)
    run = storage.get_run(run_id) if run_id else storage.latest_run(pid)
    if not run or run["portfolio_id"] != pid:
        raise HTTPException(404, "Run a simulation before exporting a report")
    ctx = _context(pf)
    a = run["config"]["assumptions"]
    est = _estimates(pf, ctx, a)
    html = report.render(pf, ctx, est, run, pfm.run_all_stress(ctx, est), pfm.run_sensitivity(ctx, est))
    return HTMLResponse(html)


# ----------------------------------------------------------------- frontend
app.mount("/vendor", StaticFiles(directory=FRONTEND_DIR / "vendor"), name="vendor")
app.mount("/static", StaticFiles(directory=FRONTEND_DIR), name="static")


@app.middleware("http")
async def _revalidate_static(request, call_next):
    """Frontend files have no build step or hashed names: make browsers revalidate them so edits show up."""
    resp = await call_next(request)
    if request.url.path.startswith("/static/"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.get("/")
def index():
    return FileResponse(FRONTEND_DIR / "index.html", headers={"Cache-Control": "no-cache"})
