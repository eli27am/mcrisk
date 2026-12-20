"""Sign-in: signed session tokens and when sign-in is required."""
import time

import pytest

from backend import auth


@pytest.fixture
def creds(monkeypatch):
    monkeypatch.setenv("MCRISK_USERNAME", "owner")
    monkeypatch.setenv("MCRISK_PASSWORD", "correct horse battery staple")
    monkeypatch.delenv("MCRISK_SESSION_SECRET", raising=False)


def test_modes(monkeypatch):
    monkeypatch.delenv("MCRISK_USERNAME", raising=False)
    monkeypatch.delenv("MCRISK_PASSWORD", raising=False)
    monkeypatch.setattr(auth, "ON_VERCEL", False)
    assert auth.mode() == "off"                     # local, nothing configured: unchanged behaviour
    monkeypatch.setattr(auth, "ON_VERCEL", True)
    assert auth.mode() == "locked"                  # hosted, nothing configured: fail closed
    monkeypatch.setenv("MCRISK_USERNAME", "owner")
    monkeypatch.setenv("MCRISK_PASSWORD", "pw")
    assert auth.mode() == "on"


def test_credentials_checked_exactly(creds):
    assert auth.check_credentials("owner", "correct horse battery staple")
    assert not auth.check_credentials("owner", "correct horse battery stapl")
    assert not auth.check_credentials("Owner", "correct horse battery staple")
    assert not auth.check_credentials("", "")


def test_token_roundtrip_and_tampering(creds):
    tok = auth.make_token("owner", remember=False)
    assert auth.verify_token(tok) == "owner"
    payload, sig = tok.rsplit(".", 1)
    assert auth.verify_token(payload + "." + sig[:-2] + ("AA" if sig[-2:] != "AA" else "BB")) is None
    forged_payload = auth._b64(f"owner\x00{int(time.time()) + 10**9}".encode())
    assert auth.verify_token(forged_payload + "." + sig) is None
    assert auth.verify_token(None) is None and auth.verify_token("garbage") is None


def test_password_change_signs_everyone_out(creds, monkeypatch):
    tok = auth.make_token("owner", remember=True)
    monkeypatch.setenv("MCRISK_PASSWORD", "a new password")
    assert auth.verify_token(tok) is None


def test_expired_token_rejected(creds, monkeypatch):
    tok = auth.make_token("owner", remember=False)
    monkeypatch.setattr(auth.time, "time", lambda: time.monotonic() + 10**10)
    assert auth.verify_token(tok) is None
