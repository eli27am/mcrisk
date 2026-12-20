"""Storage layer: the same operations through the SQLite backend and through the Postgres code path.

The Postgres path is driven by a stand-in connection (SQLite underneath, psycopg-style '%s' params,
dict rows, explicit commit/rollback). It checks the wrapper, the ON CONFLICT upserts and the
transaction handling; it is not a substitute for running against a real Postgres server.
"""
import sqlite3

import pytest

from backend import storage


class _Res:
    def __init__(self, cur):
        self.cur = cur

    def fetchone(self):
        r = self.cur.fetchone()
        return dict(r) if r else None

    def fetchall(self):
        return [dict(r) for r in self.cur.fetchall()]


class _Cur:
    def __init__(self, db):
        self.db = db

    def __enter__(self):
        return self

    def __exit__(self, *a):
        pass

    def executemany(self, sql, seq):
        assert "?" not in sql
        self.db.executemany(sql.replace("%s", "?"), seq)


class _FakePg:
    closed = False
    broken = False

    def __init__(self, path):
        self.db = sqlite3.connect(path)
        self.db.row_factory = sqlite3.Row

    def execute(self, sql, params=()):
        assert "?" not in sql and "INSERT OR REPLACE" not in sql, sql
        return _Res(self.db.execute(sql.replace("DOUBLE PRECISION", "REAL").replace("%s", "?"), params))

    def cursor(self):
        return _Cur(self.db)

    def commit(self):
        self.db.commit()

    def rollback(self):
        self.db.rollback()


@pytest.fixture(params=["sqlite", "postgres"])
def store(request, tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "_ready", False)
    if request.param == "sqlite":
        monkeypatch.setattr(storage, "BACKEND", "sqlite")
        monkeypatch.setattr(storage, "DB_PATH", tmp_path / "t.sqlite3")
    else:
        fake = _FakePg(str(tmp_path / "pg.sqlite3"))
        monkeypatch.setattr(storage, "BACKEND", "postgres")
        monkeypatch.setattr(storage, "_pg_connection", lambda: fake)
    yield storage
    monkeypatch.setattr(storage, "_ready", False)


def test_portfolio_roundtrip(store):
    p = store.save_portfolio({"name": "A", "holdings": [{"ticker": "AAPL", "quantity": 2}]})
    assert store.get_portfolio(p["id"])["holdings"][0]["quantity"] == 2
    store.save_portfolio({"name": "B", "holdings": []}, p["id"])
    assert [r["name"] for r in store.list_portfolios()] == ["B"]
    assert store.get_portfolio(p["id"])["created_at"] == p["created_at"]
    store.delete_portfolio(p["id"])
    assert store.get_portfolio(p["id"]) is None


def test_prices_replace_and_order(store):
    store.store_prices("AAPL", [("2024-01-03", 2.0, 1.9), ("2024-01-02", 1.0, 0.9)])
    store.store_prices("AAPL", [("2024-01-02", 1.5, 1.4), ("2024-01-03", 2.5, 2.4), ("2024-01-04", 3.0, 2.9)])
    rows = [dict(r) for r in store.load_prices("AAPL")]
    assert [r["date"] for r in rows] == ["2024-01-02", "2024-01-03", "2024-01-04"]
    assert rows[0] == {"date": "2024-01-02", "close": 1.5, "adj_close": 1.4}
    assert store.get_fetch_record("AAPL")["status"] == "ok"
    store.store_prices("AAPL", [], status="error", message="timeout")      # a failed refresh keeps the cache
    assert len(store.load_prices("AAPL")) == 3
    assert store.get_fetch_record("AAPL")["status"] == "error"


def test_meta_upsert(store):
    store.store_meta("AAPL", {"currency": "USD"})
    store.store_meta("AAPL", {"currency": "EUR"})
    m = store.get_meta("AAPL")
    assert m["currency"] == "EUR" and "_fetched_at" in m


def test_runs_capped_at_20(store):
    p = store.save_portfolio({"name": "R", "holdings": []})
    for i in range(23):
        store.save_run(p["id"], {"i": i}, {"i": i})
    with store.connect() as c:
        n = c.one("SELECT COUNT(*) AS n FROM runs WHERE portfolio_id=?", (p["id"],))["n"]
    assert n == 20
    assert store.latest_run(p["id"]) is not None


def test_error_rolls_back(store):
    with pytest.raises(RuntimeError):
        with store.connect() as c:
            c.run("INSERT INTO meta (ticker, body, fetched_at) VALUES (?,?,?)", ("X", "{}", "t"))
            raise RuntimeError("boom")
    assert store.get_meta("X") is None
