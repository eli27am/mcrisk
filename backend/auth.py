"""Single-owner sign-in.

The username and password come from environment variables, so they are never stored in the
repository or the database:

    MCRISK_USERNAME, MCRISK_PASSWORD   - the credentials (set them in Vercel → Settings → Environment Variables)
    MCRISK_SESSION_SECRET              - optional; signs session cookies. Defaults to a key derived from the
                                         credentials, so changing the password signs everyone out.

* Credentials set            → every page and API call needs a signed-in session.
* None set, running locally  → sign-in is off (the app on your own machine stays as it was).
* None set, on Vercel        → the site is locked and the sign-in page explains what to configure
                               (fail closed: a public URL is never left open by accident).

Sessions are stateless signed cookies (HMAC-SHA256), so they work across serverless instances.
Failed attempts are counted per client address in the database to slow down password guessing.
"""
import base64
import hashlib
import hmac
import os
import time
from datetime import datetime, timedelta, timezone
from typing import Optional

from . import storage
from .config import ON_VERCEL

COOKIE = "mcrisk_session"
REMEMBER_SECONDS = 30 * 24 * 3600      # "Keep me signed in"
SESSION_SECONDS = 12 * 3600            # otherwise: a browser-session cookie, still expiring server-side
MAX_FAILURES = 8                       # per client address ...
FAILURE_WINDOW_MIN = 15                # ... within this many minutes


def _env(key: str) -> str:
    return (os.environ.get(key) or "").strip()


def credentials() -> Optional[tuple]:
    user, pw = _env("MCRISK_USERNAME"), os.environ.get("MCRISK_PASSWORD") or ""
    return (user, pw) if user and pw else None


def mode() -> str:
    """'on' (sign-in required), 'off' (local, no credentials) or 'locked' (hosted, no credentials)."""
    if credentials():
        return "on"
    return "locked" if ON_VERCEL else "off"


def _key() -> bytes:
    secret = _env("MCRISK_SESSION_SECRET")
    if secret:
        return hashlib.sha256(("mcrisk-session-secret:" + secret).encode()).digest()
    user, pw = credentials() or ("", "")
    return hashlib.sha256(f"mcrisk-session:{user}\x00{pw}".encode()).digest()


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def check_credentials(username: str, password: str) -> bool:
    creds = credentials()
    if not creds:
        return False
    # compare fixed-length digests so neither value's length or content leaks through timing
    u_ok = hmac.compare_digest(hashlib.sha256(username.encode()).digest(), hashlib.sha256(creds[0].encode()).digest())
    p_ok = hmac.compare_digest(hashlib.sha256(password.encode()).digest(), hashlib.sha256(creds[1].encode()).digest())
    return u_ok and p_ok


def make_token(username: str, remember: bool) -> str:
    exp = int(time.time()) + (REMEMBER_SECONDS if remember else SESSION_SECONDS)
    payload = _b64(f"{username}\x00{exp}".encode())
    sig = _b64(hmac.new(_key(), payload.encode(), hashlib.sha256).digest())
    return f"{payload}.{sig}"


def verify_token(token: Optional[str]) -> Optional[str]:
    """The signed-in username, or None for a missing, forged, expired or outdated cookie."""
    creds = credentials()
    if not token or not creds or "." not in token:
        return None
    payload, sig = token.rsplit(".", 1)
    good = _b64(hmac.new(_key(), payload.encode(), hashlib.sha256).digest())
    if not hmac.compare_digest(sig, good):
        return None
    try:
        user, exp = _unb64(payload).decode().split("\x00")
        if int(exp) < time.time() or user != creds[0]:
            return None
    except Exception:
        return None
    return user


# ------------------------------------------------------------ throttling
def _since() -> str:
    return (datetime.now(timezone.utc) - timedelta(minutes=FAILURE_WINDOW_MIN)).replace(microsecond=0).isoformat()


def failures(client: str) -> int:
    return storage.count_login_failures(client, _since())


def record_failure(client: str) -> int:
    storage.record_login_failure(client, storage.now_iso(), _since())
    return failures(client)


def clear_failures(client: str) -> None:
    storage.clear_login_failures(client)


def client_address(request) -> str:
    # Vercel's edge sets x-forwarded-for / x-real-ip itself; locally fall back to the socket address.
    fwd = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    return fwd or request.headers.get("x-real-ip", "") or (request.client.host if request.client else "unknown")
