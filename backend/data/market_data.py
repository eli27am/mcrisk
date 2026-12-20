"""Market data retrieval (Yahoo Finance via yfinance) with a SQLite cache.

Everything returned here is either real data from the provider or explicitly marked as missing.
Nothing is interpolated, back-filled across gaps or synthesised.
"""
import logging
import re
import warnings
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional, Tuple

import pandas as pd

from .. import storage
from ..config import (BASE_CURRENCY, DATA_SOURCE_NAME, FUND_SECTOR_KEYS, HISTORY_START,
                      META_CACHE_TTL_HOURS, PRICE_CACHE_TTL_HOURS, RISK_FREE_TICKER)

warnings.filterwarnings("ignore")
log = logging.getLogger("mcrisk.data")

try:
    import yfinance as yf
    logging.getLogger("yfinance").setLevel(logging.CRITICAL)
    from ..config import DATA_DIR, ON_VERCEL
    if ON_VERCEL:   # the default cache folder (~/.cache) is not writable there
        yf.set_tz_cache_location(str(DATA_DIR / "yf-cache"))
except Exception:  # pragma: no cover - library missing
    yf = None

TICKER_RE = re.compile(r"^[A-Z0-9.\-\^=]{1,20}$")
# Yahoo quotes some markets in minor units
MINOR_UNITS = {"GBp": ("GBP", 0.01), "GBX": ("GBP", 0.01), "ILA": ("ILS", 0.01), "ZAc": ("ZAR", 0.01)}


class TickerNotFound(Exception):
    pass


class DataProviderError(Exception):
    pass


def normalize_ticker(t: str) -> str:
    t = (t or "").strip().upper()
    if not TICKER_RE.match(t):
        raise ValueError(f"Invalid ticker symbol: {t!r}")
    return t


def _age_hours(iso: str) -> float:
    try:
        ts = datetime.fromisoformat(iso)
    except Exception:
        return 1e9
    return (datetime.now(timezone.utc) - ts).total_seconds() / 3600


# ---------------------------------------------------------------- metadata
def _classify(info: Dict, look_through: Dict[str, float]) -> str:
    qt = (info.get("quoteType") or "").upper()
    cat = (info.get("category") or "").lower()
    if qt == "EQUITY":
        return "Equity"
    if qt == "CRYPTOCURRENCY":
        return "Crypto"
    if "commodit" in cat or "precious" in cat:
        return "Commodities"
    if look_through:
        fi = look_through.get("Fixed Income", 0.0)
        if fi >= 0.5:
            return "Fixed Income"
        return "Equity Fund" if fi < 0.2 else "Multi-Asset Fund"
    if any(k in cat for k in ("bond", "treasur", "income", "muni", "credit")):
        return "Fixed Income"
    if qt in ("ETF", "MUTUALFUND"):
        return "Fund"
    return qt.title() or "Other"


def _fund_look_through(tk) -> Dict[str, float]:
    """Sector exposure of a fund, scaled by its asset-class mix. Empty dict if unavailable."""
    try:
        fd = tk.funds_data
        sectors = fd.sector_weightings or {}
        classes = fd.asset_classes or {}
    except Exception:
        return {}
    if not sectors and not classes:
        return {}
    stock = float(classes.get("stockPosition", 1.0 if sectors else 0.0) or 0.0)
    bond = float(classes.get("bondPosition", 0.0) or 0.0)
    cash = float(classes.get("cashPosition", 0.0) or 0.0)
    other = float(classes.get("otherPosition", 0.0) or 0.0) + float(classes.get("preferredPosition", 0.0) or 0.0) \
        + float(classes.get("convertiblePosition", 0.0) or 0.0)
    out: Dict[str, float] = {}
    s_total = sum(float(v or 0.0) for v in sectors.values())
    if s_total > 0 and stock > 0:
        for k, v in sectors.items():
            name = FUND_SECTOR_KEYS.get(k)
            if name and v:
                out[name] = out.get(name, 0.0) + stock * float(v) / s_total
    elif stock > 0:
        out["Other"] = out.get("Other", 0.0) + stock
    if bond > 0:
        out["Fixed Income"] = bond
    if cash > 0:
        out["Cash"] = cash
    if other > 0:
        out["Other"] = out.get("Other", 0.0) + other
    total = sum(out.values())
    if total <= 0:
        return {}
    return {k: v / total for k, v in out.items()}


def fetch_meta(ticker: str, force: bool = False) -> Dict:
    """Company / fund metadata. Raises TickerNotFound when the provider has no such symbol."""
    ticker = normalize_ticker(ticker)
    cached = storage.get_meta(ticker)
    if cached and not force and _age_hours(cached["_fetched_at"]) < META_CACHE_TTL_HOURS:
        return cached
    if yf is None:
        if cached:
            return cached
        raise DataProviderError("yfinance is not installed")
    try:
        tk = yf.Ticker(ticker)
        info = tk.info or {}
    except Exception as e:  # network or provider failure
        if cached:
            cached["stale"] = True
            return cached
        msg = str(e)
        if "404" in msg or "Not Found" in msg:
            raise TickerNotFound(ticker)
        raise DataProviderError(f"Provider error for {ticker}: {msg[:200]}")
    price = info.get("regularMarketPrice") or info.get("currentPrice") or info.get("previousClose")
    name = info.get("longName") or info.get("shortName")
    if not name or price is None:
        if cached:
            cached["stale"] = True
            return cached
        raise TickerNotFound(ticker)
    qt = (info.get("quoteType") or "").upper()
    look_through = _fund_look_through(tk) if qt in ("ETF", "MUTUALFUND") else {}
    asset_class = _classify(info, look_through)
    sector = info.get("sector")
    industry = info.get("industry")
    if qt in ("ETF", "MUTUALFUND"):
        industry = info.get("category") or "Fund"
        sector = None
    if asset_class == "Commodities" and not look_through:
        look_through = {"Commodities": 1.0}
    body = {
        "ticker": ticker,
        "name": name,
        "quote_type": qt,
        "asset_class": asset_class,
        "sector": sector,
        "industry": industry,
        "currency": info.get("currency") or BASE_CURRENCY,
        "exchange": info.get("exchange"),
        "look_through": look_through,
        "source": DATA_SOURCE_NAME,
        "retrieved_at": storage.now_iso(),
    }
    storage.store_meta(ticker, body)
    body["_fetched_at"] = body["retrieved_at"]
    return body


# ------------------------------------------------------------------ prices
def _download(tickers: List[str]) -> Dict[str, pd.DataFrame]:
    if yf is None:
        raise DataProviderError("yfinance is not installed")
    raw = yf.download(tickers, start=HISTORY_START, auto_adjust=False, actions=False,
                      progress=False, threads=True, group_by="column")
    out: Dict[str, pd.DataFrame] = {}
    if raw is None or raw.empty:
        return out
    for t in tickers:
        try:
            if isinstance(raw.columns, pd.MultiIndex):
                close = raw["Close"][t]
                adj = raw["Adj Close"][t] if "Adj Close" in raw.columns.get_level_values(0) else close
            else:
                close, adj = raw["Close"], raw.get("Adj Close", raw["Close"])
        except KeyError:
            continue
        df = pd.DataFrame({"close": close, "adj_close": adj}).dropna()
        df = df[(df["close"] > 0) & (df["adj_close"] > 0)]
        if not df.empty:
            df.index = pd.to_datetime(df.index).tz_localize(None).normalize()
            out[t] = df
    return out


def _refresh(tickers: List[str], force: bool) -> Dict[str, str]:
    """Download stale tickers into the cache. Returns ticker -> warning text for failures."""
    stale = []
    for t in tickers:
        rec = storage.get_fetch_record(t)
        if force or rec is None or _age_hours(rec["fetched_at"]) >= PRICE_CACHE_TTL_HOURS:
            stale.append(t)
    warnings_: Dict[str, str] = {}
    if not stale:
        return warnings_
    try:
        frames = _download(stale)
    except Exception as e:
        for t in stale:
            warnings_[t] = f"Price download failed ({str(e)[:120]}); using cached data if any."
            storage.store_prices(t, [], status="error", message=str(e)[:300])
        return warnings_
    for t in stale:
        df = frames.get(t)
        if df is None or df.empty:
            storage.store_prices(t, [], status="empty", message="No price history returned")
            warnings_[t] = "Provider returned no price history."
            continue
        rows = [(d.strftime("%Y-%m-%d"), float(r.close), float(r.adj_close)) for d, r in df.iterrows()]
        storage.store_prices(t, rows)
    return warnings_


def _load(ticker: str) -> pd.DataFrame:
    rows = storage.load_prices(ticker)
    if not rows:
        return pd.DataFrame(columns=["close", "adj_close"])
    df = pd.DataFrame([dict(r) for r in rows])
    df.index = pd.to_datetime(df.pop("date"))
    return df


def _fx_ticker(currency: str) -> Tuple[Optional[str], float]:
    """Yahoo FX symbol converting `currency` to USD, and the minor-unit multiplier."""
    mult = 1.0
    if currency in MINOR_UNITS:
        currency, mult = MINOR_UNITS[currency]
    if currency == BASE_CURRENCY:
        return None, mult
    return f"{currency}{BASE_CURRENCY}=X", mult


def get_price_history(tickers: List[str], currencies: Optional[Dict[str, str]] = None,
                      force: bool = False) -> Tuple[Dict[str, pd.DataFrame], Dict[str, str]]:
    """Daily close and dividend/split-adjusted close in USD for each ticker.

    Returns (frames, warnings). Tickers without data are simply absent from `frames`.
    Non-USD prices are converted with same-day Yahoo FX closes; days without an FX quote are dropped.
    """
    currencies = currencies or {}
    tickers = sorted(set(tickers))
    fx_needed = {}
    for t in tickers:
        fx, mult = _fx_ticker(currencies.get(t, BASE_CURRENCY))
        fx_needed[t] = (fx, mult)
    fx_tickers = sorted({fx for fx, _ in fx_needed.values() if fx})
    warns = _refresh(tickers + fx_tickers, force)
    frames: Dict[str, pd.DataFrame] = {}
    fx_frames = {fx: _load(fx) for fx in fx_tickers}
    for t in tickers:
        df = _load(t)
        if df.empty:
            continue
        fx, mult = fx_needed[t]
        if mult != 1.0:
            df = df * mult
        if fx:
            fxdf = fx_frames.get(fx)
            if fxdf is None or fxdf.empty:
                warns[t] = f"No FX history for {fx}; prices left in local currency are not usable."
                continue
            rate = fxdf["close"].reindex(df.index)
            df = df.mul(rate, axis=0).dropna()
        frames[t] = df
    return frames, warns


def last_close(df: pd.DataFrame) -> Tuple[Optional[float], Optional[str]]:
    if df is None or df.empty:
        return None, None
    return float(df["close"].iloc[-1]), df.index[-1].strftime("%Y-%m-%d")


def get_risk_free_rate() -> Dict:
    """Latest 13-week T-bill yield from Yahoo (^IRX), as a decimal. None if unavailable."""
    frames, warns = get_price_history([RISK_FREE_TICKER])
    df = frames.get(RISK_FREE_TICKER)
    if df is None or df.empty:
        return {"value": None, "as_of": None, "source": None, "warning": warns.get(RISK_FREE_TICKER, "unavailable")}
    val, d = float(df["close"].iloc[-1]) / 100.0, df.index[-1].strftime("%Y-%m-%d")
    return {"value": val, "as_of": d, "source": f"{DATA_SOURCE_NAME}: {RISK_FREE_TICKER} (13-week T-bill yield)"}


def fetch_status(tickers: List[str]) -> Dict[str, Dict]:
    out = {}
    for t in tickers:
        rec = storage.get_fetch_record(t)
        out[t] = rec or {}
    return out
