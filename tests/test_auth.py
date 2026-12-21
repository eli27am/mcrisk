"""Accounts and sign-in: password hashing, signed sessions, validation, and when sign-in applies."""
import time

import pytest

from backend import auth, storage


@pytest.fixture
def db(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "_ready", False)
    monkeypatch.setattr(storage, "BACKEND", "sqlite")
    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "t.sqlite3")
    monkeypatch.setattr(auth, "_KEY", None)
    monkeypatch.delenv("MCRISK_SESSION_SECRET", raising=False)
    yield storage
    monkeypatch.setattr(storage, "_ready", False)


def test_modes(monkeypatch):
    monkeypatch.delenv("MCRISK_REQUIRE_SIGNIN", raising=False)
    monkeypatch.setattr(auth, "ON_VERCEL", False)
    assert auth.mode() == "off"                        # local use: unchanged
    monkeypatch.setenv("MCRISK_REQUIRE_SIGNIN", "1")
    assert auth.mode() == "on"
    monkeypatch.delenv("MCRISK_REQUIRE_SIGNIN")
    monkeypatch.setattr(auth, "ON_VERCEL", True)
    assert auth.mode() == "on"                         # hosted: always required
    monkeypatch.delenv("MCRISK_ALLOW_SIGNUP", raising=False)
    assert auth.signup_open()
    monkeypatch.setenv("MCRISK_ALLOW_SIGNUP", "false")
    assert not auth.signup_open()


def test_password_hashing():
    h = auth.hash_password("correct horse battery")
    assert "correct horse" not in h and h.startswith("pbkdf2_sha256$600000$")
    assert auth.verify_password("correct horse battery", h)
    assert not auth.verify_password("correct horse batter", h)
    assert auth.hash_password("same") != auth.hash_password("same")       # salted
    assert not auth.verify_password("x", "garbage")


def test_new_account_rules():
    assert auth.validate_new_account("eli", "longenough") is None
    assert auth.validate_new_account("el", "longenough")                  # too short a name
    assert auth.validate_new_account("bad name", "longenough")            # space
    assert auth.validate_new_account("_eli", "longenough")                # must start alphanumeric
    assert auth.validate_new_account("eli", "short")                      # short password
    assert auth.validate_new_account("password1", "PASSWORD1")            # same as username


def test_register_authenticate_and_sessions(db):
    u = auth.register("Eli", "a fine password")
    assert auth.authenticate("eli", "a fine password")["id"] == u["id"]  # username is case-insensitive
    assert auth.authenticate("eli", "wrong password") is None
    assert auth.authenticate("nobody", "a fine password") is None
    with pytest.raises(storage.UsernameTaken):
        auth.register("ELI", "another password")
    user = storage.get_user(u["id"])
    tok = auth.make_token(user, remember=False)
    assert auth.verify_token(tok) == {"id": u["id"], "username": "Eli"}
    payload, sig = tok.rsplit(".", 1)
    assert auth.verify_token(payload + "." + ("A" if sig[0] != "A" else "B") + sig[1:]) is None
    assert auth.verify_token("garbage") is None and auth.verify_token(None) is None


def test_password_change_and_expiry_end_sessions(db, monkeypatch):
    u = auth.register("eli", "a fine password")
    tok = auth.make_token(storage.get_user(u["id"]), remember=True)
    with storage.connect() as c:
        c.run("UPDATE users SET pw_hash=? WHERE id=?", (auth.hash_password("a new password"), u["id"]))
    assert auth.verify_token(tok) is None
    tok2 = auth.make_token(storage.get_user(u["id"]), remember=False)
    monkeypatch.setattr(auth.time, "time", lambda: 10 ** 12)
    assert auth.verify_token(tok2) is None


def test_session_key_shared_through_database(db, monkeypatch):
    u = auth.register("eli", "a fine password")
    tok = auth.make_token(storage.get_user(u["id"]), remember=False)
    monkeypatch.setattr(auth, "_KEY", None)                               # a fresh serverless instance
    assert auth.verify_token(tok)["username"] == "eli"
