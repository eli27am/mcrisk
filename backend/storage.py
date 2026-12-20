"""Persistence: portfolios, simulation runs and the market-data cache.

Two interchangeable backends with the same tables and the same function signatures:

* **Postgres** when ``DATABASE_URL`` (or ``POSTGRES_URL``) is set - this is what a Vercel
  deployment uses, because a serverless function's disk is wiped between instances.
  Vercel's Neon / Postgres integration injects that variable automatically.
* **SQLite** at ``config.DB_PATH`` otherwise - the zero-setup default for local use.

Callers receive plain dicts / mapping rows from either backend.
"""
import json
import os
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from .config import DB_PATH

_lock = threading.RLock()


def _database_url() -> str:
    for key in ("DATABASE_URL", "POSTGRES_URL"):
        url = (os.environ.get(key) or "").strip()
        if url:
            return url
    return ""


DATABASE_URL = _database_url()
BACKEND = "postgres" if DATABASE_URL else "sqlite"

_TABLES = """
CREATE TABLE IF NOT EXISTS portfolios (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    portfolio_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    config TEXT NOT NULL,
    result TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_portfolio ON runs(portfolio_id, created_at);
CREATE TABLE IF NOT EXISTS prices (
    ticker TEXT NOT NULL,
    date TEXT NOT NULL,
    close {real},
    adj_close {real},
    PRIMARY KEY (ticker, date)
);
CREATE TABLE IF NOT EXISTS price_fetches (
    ticker TEXT PRIMARY KEY,
    fetched_at TEXT NOT NULL,
    status TEXT NOT NULL,
    message TEXT
);
CREATE TABLE IF NOT EXISTS meta (
    ticker TEXT PRIMARY KEY,
    body TEXT NOT NULL,
    fetched_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS login_failures (
    client TEXT NOT NULL,
    at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS login_failures_client ON login_failures(client, at);
"""

# Kept for anything that imported the old constant.
SCHEMA = _TABLES.format(real="REAL")


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


# ------------------------------------------------------------------ backends
class _SqliteConn:
    """Wraps sqlite3 so both backends share one tiny API: run / many / one / all."""

    def __init__(self) -> None:
        self.c = sqlite3.connect(DB_PATH, timeout=30)
        self.c.row_factory = sqlite3.Row

    def run(self, sql: str, params: tuple = ()) -> None:
        self.c.execute(sql, params)

    def many(self, sql: str, seq: List[tuple]) -> None:
        self.c.executemany(sql, seq)

    def one(self, sql: str, params: tuple = ()):
        return self.c.execute(sql, params).fetchone()

    def all(self, sql: str, params: tuple = ()):
        return self.c.execute(sql, params).fetchall()

    def script(self, sql: str) -> None:
        self.c.executescript(sql)


class _PgConn:
    """Same API over a psycopg 3 connection; '?' placeholders become '%s'."""

    def __init__(self, conn) -> None:
        self.c = conn

    @staticmethod
    def _q(sql: str) -> str:
        return sql.replace("?", "%s")

    def run(self, sql: str, params: tuple = ()) -> None:
        self.c.execute(self._q(sql), params)

    def many(self, sql: str, seq: List[tuple]) -> None:
        with self.c.cursor() as cur:
            cur.executemany(self._q(sql), seq)

    def one(self, sql: str, params: tuple = ()):
        return self.c.execute(self._q(sql), params).fetchone()

    def all(self, sql: str, params: tuple = ()):
        return self.c.execute(self._q(sql), params).fetchall()

    def script(self, sql: str) -> None:
        for stmt in (s.strip() for s in sql.split(";")):
            if stmt:
                self.c.execute(stmt)


# One Postgres connection per function instance, reused across requests (opening a TLS
# connection to a hosted database on every request would add ~100 ms each time).
_pg = None
_pg_last_used = 0.0
_PG_IDLE_CHECK_S = 60.0


def _pg_connection():
    global _pg, _pg_last_used
    import psycopg
    from psycopg.rows import dict_row

    if _pg is not None and not _pg.closed and not _pg.broken:
        # Hosted Postgres drops idle connections (Neon scales to zero); probe after a quiet spell
        # so a stale socket is replaced here instead of failing the user's request.
        if time.monotonic() - _pg_last_used > _PG_IDLE_CHECK_S:
            try:
                _pg.execute("SELECT 1")
                _pg.rollback()
            except psycopg.Error:
                _close_pg()
    if _pg is None or _pg.closed or _pg.broken:
        # prepare_threshold=None: poolers in transaction mode (Neon's "-pooler" URL, PgBouncer)
        # don't support server-side prepared statements.
        _pg = psycopg.connect(DATABASE_URL, row_factory=dict_row, prepare_threshold=None,
                              connect_timeout=15, application_name="mcrisk")
    _pg_last_used = time.monotonic()
    return _pg


def _close_pg() -> None:
    global _pg
    try:
        if _pg is not None:
            _pg.close()
    except Exception:
        pass
    _pg = None


_ready = False


@contextmanager
def connect():
    """One transaction: commits on success, rolls back on error."""
    global _ready
    with _lock:
        if not _ready:          # serverless hosts may skip the ASGI startup event: create tables on first use
            init_db()
        if BACKEND == "postgres":
            raw = _pg_connection()
            try:
                yield _PgConn(raw)
                raw.commit()
            except BaseException:
                try:
                    raw.rollback()
                except Exception:
                    _close_pg()
                raise
        else:
            w = _SqliteConn()
            try:
                yield w
                w.c.commit()
            finally:
                w.c.close()


def init_db() -> None:
    global _ready
    _ready = True
    try:
        with connect() as c:
            c.script(_TABLES.format(real="DOUBLE PRECISION" if BACKEND == "postgres" else "REAL"))
    except Exception:
        _ready = False
        raise


def _upsert(c, table: str, cols: tuple, key: tuple, rows: List[tuple]) -> None:
    """Insert rows, replacing any existing row with the same primary key (both dialects)."""
    if not rows:
        return
    marks = ",".join("?" * len(cols))
    if BACKEND == "postgres":
        upd = ", ".join(f"{k}=EXCLUDED.{k}" for k in cols if k not in key)
        sql = (f"INSERT INTO {table} ({','.join(cols)}) VALUES ({marks}) "
               f"ON CONFLICT ({','.join(key)}) DO UPDATE SET {upd}")
    else:
        sql = f"INSERT OR REPLACE INTO {table} ({','.join(cols)}) VALUES ({marks})"
    if len(rows) == 1:
        c.run(sql, rows[0])
    else:
        c.many(sql, rows)


# ---------------------------------------------------------------- portfolios
def list_portfolios() -> List[Dict[str, Any]]:
    with connect() as c:
        rows = c.all("SELECT id, name, updated_at FROM portfolios ORDER BY updated_at DESC")
    return [dict(r) for r in rows]


def get_portfolio(pid: str) -> Optional[Dict[str, Any]]:
    with connect() as c:
        row = c.one("SELECT id, name, body, created_at, updated_at FROM portfolios WHERE id=?", (pid,))
    if not row:
        return None
    body = json.loads(row["body"])
    body.update(id=row["id"], name=row["name"], created_at=row["created_at"], updated_at=row["updated_at"])
    return body


def save_portfolio(body: Dict[str, Any], pid: Optional[str] = None) -> Dict[str, Any]:
    pid = pid or body.get("id") or uuid.uuid4().hex[:12]
    ts = now_iso()
    clean = {k: v for k, v in body.items() if k not in ("id", "created_at", "updated_at")}
    name = clean.get("name") or "Untitled portfolio"
    with connect() as c:
        existing = c.one("SELECT created_at FROM portfolios WHERE id=?", (pid,))
        if existing:
            c.run("UPDATE portfolios SET name=?, body=?, updated_at=? WHERE id=?",
                  (name, json.dumps(clean), ts, pid))
        else:
            c.run("INSERT INTO portfolios (id, name, body, created_at, updated_at) VALUES (?,?,?,?,?)",
                  (pid, name, json.dumps(clean), ts, ts))
    return get_portfolio(pid)


def delete_portfolio(pid: str) -> None:
    with connect() as c:
        c.run("DELETE FROM portfolios WHERE id=?", (pid,))
        c.run("DELETE FROM runs WHERE portfolio_id=?", (pid,))


# ---------------------------------------------------------------------- runs
def save_run(portfolio_id: str, config: Dict[str, Any], result: Dict[str, Any]) -> str:
    rid = uuid.uuid4().hex[:12]
    with connect() as c:
        c.run("INSERT INTO runs (id, portfolio_id, created_at, config, result) VALUES (?,?,?,?,?)",
              (rid, portfolio_id, now_iso(), json.dumps(config), json.dumps(result)))
        # keep only the 20 most recent runs per portfolio
        c.run("""DELETE FROM runs WHERE portfolio_id=? AND id NOT IN (
                   SELECT id FROM runs WHERE portfolio_id=? ORDER BY created_at DESC LIMIT 20)""",
              (portfolio_id, portfolio_id))
    return rid


def get_run(rid: str) -> Optional[Dict[str, Any]]:
    with connect() as c:
        row = c.one("SELECT id, portfolio_id, created_at, config, result FROM runs WHERE id=?", (rid,))
    if not row:
        return None
    return {"id": row["id"], "portfolio_id": row["portfolio_id"], "created_at": row["created_at"],
            "config": json.loads(row["config"]), "result": json.loads(row["result"])}


def latest_run(portfolio_id: str) -> Optional[Dict[str, Any]]:
    with connect() as c:
        row = c.one("SELECT id FROM runs WHERE portfolio_id=? ORDER BY created_at DESC LIMIT 1",
                    (portfolio_id,))
    return get_run(row["id"]) if row else None


# --------------------------------------------------------------- price cache
def get_fetch_record(ticker: str) -> Optional[Dict[str, Any]]:
    with connect() as c:
        row = c.one("SELECT ticker, fetched_at, status, message FROM price_fetches WHERE ticker=?", (ticker,))
    return dict(row) if row else None


def store_prices(ticker: str, rows: List[tuple], status: str = "ok", message: str = "") -> None:
    with connect() as c:
        if rows:
            c.run("DELETE FROM prices WHERE ticker=?", (ticker,))
            _upsert(c, "prices", ("ticker", "date", "close", "adj_close"), ("ticker", "date"),
                    [(ticker, d, cl, ac) for d, cl, ac in rows])
        _upsert(c, "price_fetches", ("ticker", "fetched_at", "status", "message"), ("ticker",),
                [(ticker, now_iso(), status, message)])


def load_prices(ticker: str) -> List[Any]:
    """Rows with keys date, close, adj_close, oldest first (``dict(row)`` works for both backends)."""
    with connect() as c:
        return c.all("SELECT date, close, adj_close FROM prices WHERE ticker=? ORDER BY date", (ticker,))


def get_meta(ticker: str) -> Optional[Dict[str, Any]]:
    with connect() as c:
        row = c.one("SELECT body, fetched_at FROM meta WHERE ticker=?", (ticker,))
    if not row:
        return None
    body = json.loads(row["body"])
    body["_fetched_at"] = row["fetched_at"]
    return body


def store_meta(ticker: str, body: Dict[str, Any]) -> None:
    with connect() as c:
        _upsert(c, "meta", ("ticker", "body", "fetched_at"), ("ticker",), [(ticker, json.dumps(body), now_iso())])


# ------------------------------------------------------------ sign-in throttle
def record_login_failure(client: str, at: str, prune_before: str) -> None:
    with connect() as c:
        c.run("DELETE FROM login_failures WHERE at < ?", (prune_before,))
        c.run("INSERT INTO login_failures (client, at) VALUES (?,?)", (client, at))


def count_login_failures(client: str, since: str) -> int:
    with connect() as c:
        row = c.one("SELECT COUNT(*) AS n FROM login_failures WHERE client=? AND at >= ?", (client, since))
    return int(row["n"]) if row else 0


def clear_login_failures(client: str) -> None:
    with connect() as c:
        c.run("DELETE FROM login_failures WHERE client=?", (client,))
