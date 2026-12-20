"""Application-wide configuration and constants."""
import os
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
# Where the SQLite database (portfolios, runs, market-data cache) lives.
# MCRISK_DATA_DIR overrides it. On Vercel the deployment is read-only except /tmp, which is
# per-instance and wiped when the instance is recycled (see README › Deploying to Vercel).
ON_VERCEL = bool(os.environ.get("VERCEL") or os.environ.get("VERCEL_ENV"))
DATA_DIR = Path(os.environ.get("MCRISK_DATA_DIR") or ("/tmp/mcrisk" if ON_VERCEL else ROOT_DIR / "data"))
try:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
except OSError:                     # read-only deployment that didn't identify itself: use the temp dir
    DATA_DIR = Path("/tmp/mcrisk")
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    ON_VERCEL = True
DB_PATH = DATA_DIR / "mcrisk.sqlite3"
FRONTEND_DIR = ROOT_DIR / "frontend"

# Market data
DATA_SOURCE_NAME = "Yahoo Finance (via yfinance)"
HISTORY_START = "1999-01-01"          # long enough to replay the dot-com, GFC and COVID windows
PRICE_CACHE_TTL_HOURS = 12            # re-download prices after this many hours
META_CACHE_TTL_HOURS = 24 * 3         # company metadata changes rarely
BENCHMARK_TICKER = "SPY"              # S&P 500 total-return proxy (adjusted close incl. dividends)
BENCHMARK_LABEL = "S&P 500 (SPY, dividend-adjusted)"
RISK_FREE_TICKER = "^IRX"             # 13-week US T-bill discount yield, in percent
BASE_CURRENCY = "USD"

# Estimation safeguards
TRADING_DAYS = 252
PERIODS_PER_YEAR = {"daily": 252, "weekly": 52, "monthly": 12}
# below this many return observations, historical estimates are not used at all
MIN_OBS_FOR_ESTIMATES = {"daily": 120, "weekly": 26, "monthly": 24}
# minimum overlapping observations for a pairwise correlation estimate
MIN_PAIRWISE_OVERLAP = {"daily": 120, "weekly": 26, "monthly": 24}
MIN_YEARS_RELIABLE = 3.0              # shorter histories are flagged as unreliable

# Simulation limits
ALLOWED_SIMULATIONS = (10_000, 25_000, 50_000, 100_000)
ALLOWED_HORIZONS = (1, 3, 5, 10)
STEPS_PER_YEAR = 12                   # monthly time step

CANONICAL_SECTORS = [
    "Technology", "Communication Services", "Consumer Cyclical", "Consumer Defensive",
    "Financial Services", "Healthcare", "Industrials", "Energy", "Basic Materials",
    "Real Estate", "Utilities",
]
NON_EQUITY_BUCKETS = ["Fixed Income", "Cash", "Commodities", "Other"]

# yfinance funds_data sector keys -> canonical sector names
FUND_SECTOR_KEYS = {
    "technology": "Technology",
    "communication_services": "Communication Services",
    "consumer_cyclical": "Consumer Cyclical",
    "consumer_defensive": "Consumer Defensive",
    "financial_services": "Financial Services",
    "healthcare": "Healthcare",
    "industrials": "Industrials",
    "energy": "Energy",
    "basic_materials": "Basic Materials",
    "realestate": "Real Estate",
    "utilities": "Utilities",
}
