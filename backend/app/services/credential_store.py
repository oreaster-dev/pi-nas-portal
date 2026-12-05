"""Ephemeral in-memory credential store for terminal auto-login.

Holds the just-verified login password in RAM only (Fernet-encrypted at
rest in memory, random key per process) keyed by the session token, so the
web Terminal can `su` into the matching Linux account. Guarantees:
  * never written to disk, the SQLite database, or logs
  * single-use for terminal spawn (popped on use)
  * short TTL (2 h) and dropped on logout / session expiry
  * destroyed when the process restarts (random key is regenerated)
"""
from __future__ import annotations

import threading
import time

from cryptography.fernet import Fernet

from ..security import hash_token

_KEY = Fernet.generate_key()
_F = Fernet(_KEY)
_LOCK = threading.Lock()
# token_hash -> (username, ciphertext, expires_at)
_STORE: dict[str, tuple[str, bytes, float]] = {}
_TTL = 2 * 3600
_MAX = 512


def store_login_password(token: str, username: str, password: str) -> None:
    if not token or not password:
        return
    blob = _F.encrypt(password.encode())
    with _LOCK:
        if len(_STORE) > _MAX:
            cutoff = time.time()
            for k in [k for k, v in _STORE.items() if v[2] < cutoff]:
                _STORE.pop(k, None)
        _STORE[hash_token(token)] = (username, blob, time.time() + _TTL)


def take_login_password(token: str, expected_username: str | None = None) -> str | None:
    """Pop and decrypt the stored password (single-use)."""
    if not token:
        return None
    with _LOCK:
        entry = _STORE.pop(hash_token(token), None)
    if not entry:
        return None
    username, blob, exp = entry
    if exp < time.time():
        return None
    if expected_username is not None and username != expected_username:
        return None
    try:
        return _F.decrypt(blob).decode()
    except Exception:
        return None


def drop_for_token(token: str) -> None:
    with _LOCK:
        _STORE.pop(hash_token(token), None)
