"""Accounts and sign-in.

Anyone opening the site can create an account (username + password) from the sign-in page; each
account only ever sees its own portfolios. Nothing has to be configured in Vercel.

* On Vercel, sign-in is always required. Locally it is off (the app on your own machine behaves as
  before) unless MCRISK_REQUIRE_SIGNIN=1 is set.
* Passwords are stored only as salted PBKDF2-HMAC-SHA256 hashes (600,000 rounds), never in plain text.
* Sessions are stateless signed cookies (HMAC-SHA256). The signing key is generated once and kept in
  the database (or taken from MCRISK_SESSION_SECRET), so sessions work across serverless instances.
* Failed sign-ins and new accounts are rate-limited per client address, counted in the database.
* MCRISK_ALLOW_SIGNUP=false closes registration (existing accounts keep working).
* The first account ever created takes over portfolios saved before accounts existed.
"""
import base64
import hashlib
import hmac
import os
import re
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Dict, Optional

from . import storage
from .config import ON_VERCEL

COOKIE = "mcrisk_session"
REMEMBER_SECONDS = 30 * 24 * 3600      # "Keep me signed in"
SESSION_SECONDS = 12 * 3600            # otherwise: a browser-session cookie, still expiring server-side

LOGIN_MAX, LOGIN_WINDOW_MIN = 8, 15            # wrong passwords per address before a pause
SIGNUP_MAX, SIGNUP_WINDOW_MIN = 5, 60          # new accounts per address per hour

USERNAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$")
PASSWORD_MIN, PASSWORD_MAX = 8, 200

PBKDF2_ROUNDS = 600_000                        # OWASP 2023 guidance for PBKDF2-HMAC-SHA256


def _flag(key: str, default: bool) -> bool:
    v = (os.environ.get(key) or "").strip().lower()
    if not v:
        return default
    return v not in ("0", "false", "no", "off")


def mode() -> str:
    """'on' (sign-in required) or 'off' (local use without accounts)."""
    return "on" if ON_VERCEL or _flag("MCRISK_REQUIRE_SIGNIN", False) else "off"


def signup_open() -> bool:
    return _flag("MCRISK_ALLOW_SIGNUP", True)


# ---------------------------------------------------------------- passwords
def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF2_ROUNDS)
    return f"pbkdf2_sha256${PBKDF2_ROUNDS}${_b64(salt)}${_b64(dk)}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, rounds, salt, want = stored.split("$")
        if algo != "pbkdf2_sha256":
            return False
        want_b = _unb64(want)
        dk = hashlib.pbkdf2_hmac("sha256", password.encode(), _unb64(salt), int(rounds), len(want_b))
        return hmac.compare_digest(dk, want_b)
    except Exception:
        return False


# A real hash of a random password: checking an unknown username costs the same time as a known one,
# so response timing doesn't reveal which usernames exist.
_DUMMY_HASH = None


def _dummy_hash() -> str:
    global _DUMMY_HASH
    if _DUMMY_HASH is None:
        _DUMMY_HASH = hash_password(secrets.token_urlsafe(16))
    return _DUMMY_HASH


def validate_new_account(username: str, password: str) -> Optional[str]:
    """An error message for the user, or None when the username and password are acceptable."""
    if not USERNAME_RE.match(username):
        return "Usernames are 3–32 characters: letters, numbers, dots, dashes or underscores, starting with a letter or number."
    if len(password) < PASSWORD_MIN:
        return f"Use at least {PASSWORD_MIN} characters for your password."
    if len(password) > PASSWORD_MAX:
        return f"Passwords can be at most {PASSWORD_MAX} characters."
    if password.lower() == username.lower():
        return "Your password can't be the same as your username."
    return None


def authenticate(username: str, password: str) -> Optional[Dict]:
    user = storage.get_user_by_name(username) if username else None
    ok = verify_password(password, user["pw_hash"] if user else _dummy_hash())
    return user if (user and ok) else None


def register(username: str, password: str) -> Dict:
    """Creates the account; raises storage.UsernameTaken if the name is in use."""
    return storage.create_user(username, hash_password(password))


# ----------------------------------------------------------------- sessions
_KEY = None


def _key() -> bytes:
    global _KEY
    if _KEY is None:
        secret = (os.environ.get("MCRISK_SESSION_SECRET") or "").strip()
        if not secret:
            secret = storage.get_or_create_secret("session", lambda: secrets.token_urlsafe(48))
        _KEY = hashlib.sha256(("mcrisk-session:" + secret).encode()).digest()
    return _KEY


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def _pw_tag(pw_hash: str) -> str:
    # ties a session to the current password: changing it ends every other session
    return _b64(hashlib.sha256(pw_hash.encode()).digest()[:9])


def make_token(user: Dict, remember: bool) -> str:
    exp = int(time.time()) + (REMEMBER_SECONDS if remember else SESSION_SECONDS)
    payload = _b64(f"{user['id']}\x00{exp}\x00{_pw_tag(user['pw_hash'])}".encode())
    sig = _b64(hmac.new(_key(), payload.encode(), hashlib.sha256).digest())
    return f"{payload}.{sig}"


def verify_token(token: Optional[str]) -> Optional[Dict]:
    """The signed-in account ({id, username}), or None for a missing, forged, expired or outdated cookie."""
    if not token or "." not in token:
        return None
    payload, sig = token.rsplit(".", 1)
    good = _b64(hmac.new(_key(), payload.encode(), hashlib.sha256).digest())
    if not hmac.compare_digest(sig, good):
        return None
    try:
        uid, exp, tag = _unb64(payload).decode().split("\x00")
        if int(exp) < time.time():
            return None
    except Exception:
        return None
    user = storage.get_user(uid)
    if not user or not hmac.compare_digest(tag, _pw_tag(user["pw_hash"])):
        return None
    return {"id": user["id"], "username": user["username"]}


# ------------------------------------------------------------ throttling
def _since(minutes: int) -> str:
    return (datetime.now(timezone.utc) - timedelta(minutes=minutes)).replace(microsecond=0).isoformat()


def recent(client: str, kind: str) -> int:
    window = LOGIN_WINDOW_MIN if kind == "login" else SIGNUP_WINDOW_MIN
    return storage.count_auth_events(client, kind, _since(window))


def record(client: str, kind: str) -> int:
    storage.record_auth_event(client, kind, storage.now_iso(), _since(max(LOGIN_WINDOW_MIN, SIGNUP_WINDOW_MIN)))
    return recent(client, kind)


def clear(client: str, kind: str) -> None:
    storage.clear_auth_events(client, kind)


def client_address(request) -> str:
    # Vercel's edge sets x-forwarded-for / x-real-ip itself; locally fall back to the socket address.
    fwd = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    return fwd or request.headers.get("x-real-ip", "") or (request.client.host if request.client else "unknown")
