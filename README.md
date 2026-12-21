# MCRISK — Monte Carlo Portfolio Risk & Simulation Platform

A working portfolio risk terminal: build a portfolio from live market data, estimate return/volatility/correlation
assumptions, run correlated Monte Carlo simulations (10k–100k paths), and analyse VaR/CVaR, drawdowns, stress tests,
risk contributions and alternative allocations. Exports a printable investment-committee report.

## Run

```bash
./run.sh            # creates .venv and installs dependencies on first run
```
Open http://localhost:8765. Data (portfolios, runs, price cache) is stored in `data/mcrisk.sqlite3` (or `$MCRISK_DATA_DIR`).

Tests (closed-form validation of the engine, no network needed):
```bash
.venv/bin/python -m pytest -q tests
```

## Deploying to Vercel

The repository is ready for Vercel's zero-config FastAPI support:

| File | Purpose |
|---|---|
| `app.py` | Entry point Vercel detects; re-exports `backend.main:app`. |
| `requirements.txt` | Runtime dependencies, pinned to the tested versions (dev tools are in `requirements-dev.txt`). |
| `.python-version` | Python 3.12. |
| `vercel.json` | `maxDuration` 300 s (the Hobby maximum) and keeps tests / local data out of the bundle. |
| `frontend/vendor/` | ECharts 5.6.0 (Apache-2.0), committed so no npm step is needed. |

Steps:
1. Push this folder to a GitHub repository → in Vercel, **Add New… → Project**, import the repository, keep the
   detected settings (no build command, no output directory) → **Deploy**.
2. **Add a database so portfolios persist.** In the project, open **Storage → Create Database**, pick **Neon**
   (serverless Postgres, from the Marketplace) and connect it to the project for all environments. Vercel then injects
   `DATABASE_URL` into the function. **Redeploy** (Deployments → ⋯ → Redeploy) so the running code picks it up.
3. Open the site: the bottom of the left sidebar should read **Storage: Postgres**. If it reads
   *Storage: temporary — add a database* (in red), the function cannot see `DATABASE_URL`.

**Accounts.** On Vercel every visitor signs in. Anyone can **create an account** from the sign-in page (username +
password, nothing to configure in Vercel), and each account sees only its own portfolios and runs. Signing out is the
arrow button at the top right. Locally, accounts are off unless you export `MCRISK_REQUIRE_SIGNIN=1`.

* Passwords are stored only as salted PBKDF2-HMAC-SHA256 hashes (600,000 rounds). There is no password reset.
* Sessions are HttpOnly, SameSite=Lax cookies signed with HMAC-SHA256; the key is generated once and kept in the
  database (or set `MCRISK_SESSION_SECRET`). *Keep me signed in* lasts 30 days, otherwise until the browser closes
  (12 hours at most). Changing an account's password ends its other sessions.
* Limits per network address: 8 wrong passwords → 15-minute pause; 5 new accounts per hour.
* Every portfolio request is checked against the signed-in account; another account's portfolio is simply "not found".
* The **first account created** takes over any portfolios saved before accounts existed.
* Optional: `MCRISK_ALLOW_SIGNUP=false` closes registration (existing accounts keep working).

**How storage works.** `backend/storage.py` has two backends with identical tables:

* **Postgres** whenever `DATABASE_URL` (or `POSTGRES_URL`) is set: portfolios, the last 20 runs per portfolio and the
  Yahoo price/metadata cache all live in the database, so they survive cold starts and redeploys and every
  instance sees the same data. Tables are created automatically on the first request. Any Postgres works (Neon,
  Supabase, RDS…); a pooled connection string (Neon's `-pooler` host) is fine. Each instance keeps one connection
  open and reconnects if the database closed it while idle. Expect roughly 0.5 MB per saved run and a few hundred KB of
  cached prices per ticker.
* **SQLite** otherwise — the local default (`data/mcrisk.sqlite3`, or `$MCRISK_DATA_DIR`). On Vercel *without* a
  database it falls back to `/tmp/mcrisk`, which belongs to one function instance and is wiped when it is recycled, so
  data can disappear; the sidebar warning above flags this.

To use Postgres locally too, export `DATABASE_URL=postgresql://user:pass@host/db` before `./run.sh`. Existing local
SQLite data is not copied across automatically.

Other things to know on Vercel:
* Yahoo Finance sometimes rate-limits or blocks requests from cloud-provider IP addresses; lookups and price
  downloads can then fail with an error message (the app never substitutes made-up data).
* Measured locally, the heaviest run (100,000 paths × 10 years, Student-t, 16 holdings) peaks at ~330 MB of memory and
  takes ~6 s; Vercel allows 2 GB and 300 s on Hobby, and a function vCPU may be 2–3× slower. Responses stay below 0.5 MB
  (limit 4.5 MB).

## Architecture

| Layer | File | Responsibility |
|---|---|---|
| Data retrieval | `backend/data/market_data.py` | Yahoo Finance via `yfinance`: metadata, ETF sector look-through, daily close & adjusted close, FX conversion to USD, ^IRX risk-free rate. Database cache (prices 12h, metadata 3 days). |
| Estimation | `backend/engine/estimation.py` | Historical / CAPM / blended expected returns, volatilities, betas, pairwise correlations, standard errors, safeguards. |
| Linear algebra | `backend/engine/linalg.py` | Correlation validation, Higham nearest-correlation repair, Cholesky (eigen fallback). |
| Simulation | `backend/engine/simulation.py` | Correlated multi-asset GBM / Student-t engine with rebalancing, cash flows, joint benchmark, risk metrics. |
| Sensitivity | `backend/engine/sensitivity.py` | Euler risk contributions, concentration, diversification, removal impact, optimised alternatives. |
| Stress | `backend/engine/stress.py` | Historical replays (actual prices) and hypothetical sector/asset-class shocks. |
| Portfolio | `backend/portfolio.py` | Validation, valuation (shares / value / weight inputs), allocation, pipeline glue. |
| API | `backend/main.py` | FastAPI endpoints, persistence of settings, caching. |
| Report | `backend/report.py` | Self-contained HTML report with inline SVG charts (print → PDF). |
| Frontend | `frontend/` | Vanilla ES modules + ECharts; no build step. Shell (top bar, sidebar, routing, theme) in `js/app.js`; one module per page in `js/views/` (Overview, Portfolio, Assumptions, Monte Carlo, Risk Analytics, Stress Testing, Sensitivity Analysis, Reports). |
| Design system | `frontend/css/app.css`, `frontend/js/charts.js` | Token-based dark (default) and light themes (toggle in the top bar, remembered per browser); card layout, sans-serif type; theme-aware chart wrappers with a colour-blind-checked 8-colour categorical order (a 9th category folds into “Other”). Responsive: full sidebar ≥ 1180 px, icon rail below, bottom navigation on phones. |
| Interaction layer | `frontend/js/motion.js` | Presentation-only micro-interactions: switch squash, hold-to-confirm for destructive actions, gliding tab/segment/nav indicator, magnetic run button, skeleton → content hand-off, button-to-progress (time-estimated; completes only when results arrive), origin-aware menus (portfolio switcher, right-click on a holding), expanding search (`/` or ⌘K), velocity tilt on metric cards, liquid-heart favourites. Respects `prefers-reduced-motion`. |

## Methodology (summary)

* **Conventions.** Expected return *m* is the arithmetic expected annual return E[V₁/V₀]−1; volatility σ is the annualised
  s.d. of log returns. Assets follow GBM with log drift ln(1+m) − σ²/2, so simulated expected growth equals *m*.
* **Expected returns — three methods, blended by default.** Every holding shows all three side by side:
  * *Historical*: from dividend-adjusted closes over a configurable window (default 5y weekly);
    m = exp(g + σ²/2) − 1 where g is the annualised mean log return; its standard error σ/√years is shown.
  * *Forward-looking*: CAPM equilibrium estimate rf + β × ERP, with rf the latest 13-week T-bill yield (^IRX), β the historical
    beta to the S&P 500, and ERP a user-set equity-risk-premium **assumption** (default 5%, or an explicit market return).
  * *Blended (default)*: 50% historical / 50% forward-looking, weight adjustable 0–100%.
  * *Reliability-weighted*: precision-weighted blend; weight on history = τ² / (τ² + s.e.²), where s.e. is the standard
    error of the historical mean and τ (default 5%) the assumed uncertainty of the forward estimate.
  The benchmark is built with the same method (β = 1). User overrides always win. These are labelled as assumptions, not forecasts.
* **Correlation.** Pairwise-complete sample correlations; pairs without enough overlap use the single-index implied
  ρᵢⱼ = ρᵢₘ·ρⱼₘ. Optional shrinkage toward the average correlation and user overrides; the matrix is then checked and,
  if not positive definite, replaced by the nearest valid correlation matrix (reported).
* **Simulation.** Monthly steps; shocks X = L·Z with LLᵀ = C (Cholesky). Optional multivariate Student-t (variance-matched,
  common χ² mixing per path gives tail dependence). Antithetic variates optional. The S&P 500 (SPY) is simulated jointly.
  Holdings drift between rebalancing dates; contributions are invested at target weights, withdrawals taken pro rata;
  depleted paths are tracked. Return statistics use a time-weighted index; dollar statistics include flows.
* **Historical back-test (Overview).** `GET /api/portfolios/{id}/history?years=1|3|5|10` replays *today's* holdings at today's
  weights, rebalanced at each month-end, on dividend-adjusted USD closes, against SPY. Cash accrues the 13-week T-bill rate;
  manual or unpriced holdings are excluded and the rest renormalised (reported); the window starts when every included
  holding has prices. It describes how the current mix would have behaved — not a track record.
* **Validation.** Each run reports the closed-form E[V_T] (no-withdrawal cases) against the simulated mean with a z-score,
  and the empirical vs target correlation error. `tests/test_engine.py` checks expectations, lognormal percentiles, VaR,
  loss probabilities, volatility, correlation recovery, seed reproducibility and matrix repair against closed forms.

## Data limitations

* Yahoo Finance is an unofficial, best-effort source. All prices shown carry their source, last-close date and retrieval time.
* Nothing is fabricated: holdings without enough history are flagged and must be given user assumptions; manual assets
  require explicit return, volatility and benchmark correlation (no defaults).
* Historical stress replays proxy holdings that did not trade during a window as β × S&P 500 return, and say so.
* Hypothetical scenario shocks are illustrative assumptions, labelled as such and fully editable.
* No fees, taxes, transaction costs or intra-month paths are modelled; month-end sampling understates drawdowns.
* Company logos are loaded in the browser from financialmodelingprep.com's public image CDN by ticker (a monogram is shown if
  none exists), so that site sees which tickers are displayed. No other data leaves the machine except the Yahoo Finance requests.
