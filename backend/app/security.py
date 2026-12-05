"""Security primitives: password hashing, session tokens, rate limiting."""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import threading
import time

_SCRYPT_N = 2**14
_SCRYPT_R = 8
_SCRYPT_P = 1

USERNAME_RE = re.compile(r"^[a-zA-Z0-9_.@-]{1,64}$")


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode(), salt=salt, n=_SCRYPT_N, r=_SCRYPT_R, p=_SCRYPT_P)
    return f"scrypt${_SCRYPT_N}${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored: str | None) -> bool:
    if not stored:
        # Keep timing roughly uniform for unknown/disabled accounts.
        hashlib.scrypt(b"dummy", salt=b"0" * 16, n=_SCRYPT_N, r=_SCRYPT_R, p=_SCRYPT_P)
        return False
    try:
        algo, n_str, salt_hex, hash_hex = stored.split("$")
        if algo != "scrypt":
            return False
        dk = hashlib.scrypt(
            password.encode(), salt=bytes.fromhex(salt_hex),
            n=int(n_str), r=_SCRYPT_R, p=_SCRYPT_P,
        )
        return hmac.compare_digest(dk.hex(), hash_hex)
    except (ValueError, OSError):
        return False


def validate_password_strength(password: str) -> list[str]:
    problems: list[str] = []
    if len(password) < 8:
        problems.append("Password must be at least 8 characters long")
    if len(password) > 256:
        problems.append("Password is too long")
    if password.lower() in {"password", "raspberry", "admin123", "changeme", "12345678"}:
        problems.append("Password is too common")
    return problems


def valid_username(username: str) -> bool:
    return bool(USERNAME_RE.match(username or ""))


def new_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class RateLimiter:
    """Simple in-memory sliding-window rate limiter."""

    def __init__(self) -> None:
        self._hits: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def allow(self, key: str, limit: int, window_sec: int) -> bool:
        now = time.monotonic()
        with self._lock:
            hits = [t for t in self._hits.get(key, []) if now - t < window_sec]
            if len(hits) >= limit:
                self._hits[key] = hits
                return False
            hits.append(now)
            self._hits[key] = hits
            # Occasional cleanup to keep memory bounded.
            if len(self._hits) > 4096:
                cutoff = now - window_sec
                self._hits = {k: v for k, v in self._hits.items() if v and v[-1] > cutoff}
            return True

    def remaining(self, key: str, limit: int, window_sec: int) -> int:
        now = time.monotonic()
        with self._lock:
            hits = [t for t in self._hits.get(key, []) if now - t < window_sec]
            return max(0, limit - len(hits))

    def retry_after(self, key: str, window_sec: int) -> int:
        """Seconds until the oldest hit in the window expires (0 if not limited)."""
        now = time.monotonic()
        with self._lock:
            hits = [t for t in self._hits.get(key, []) if now - t < window_sec]
            if not hits:
                return 0
            return max(0, int(window_sec - (now - hits[0])) + 1)
