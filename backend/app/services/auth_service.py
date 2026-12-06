"""Authentication: application accounts (default) or optional PAM adapter.

The PAM adapter authenticates against existing Linux/Samba accounts
*without modifying them*. If python-pam is unavailable it fails closed
with a clear message; the built-in application accounts remain the
recommended default.
"""
from __future__ import annotations

import secrets
import time
from typing import Any

from ..config import Settings
from ..db import Database, now
from ..errors import ApiError, bad_request, conflict, forbidden, unauthorized
from ..security import (hash_password, hash_token, new_token, valid_username,
                        validate_password_strength, verify_password)


class AuthService:
    def __init__(self, settings: Settings, db: Database):
        self.settings = settings
        self.db = db

    # ------------------------------------------------------------ accounts
    def setup_required(self) -> bool:
        """True until the first administrator exists.

        In PAM mode the first bootstrapping happens via /api/auth/setup/pam,
        so setup stays "required" until that call registers an account.
        """
        return self.db.query_one("SELECT id FROM users LIMIT 1") is None

    def create_user(self, username: str, password: str, display_name: str = "",
                    is_admin: bool = False) -> dict:
        username = username.strip()
        if not valid_username(username):
            raise bad_request("Invalid username (letters, digits, . _ - @ only)")
        problems = validate_password_strength(password)
        if problems:
            raise bad_request("; ".join(problems), "weak_password")
        if self.db.query_one("SELECT id FROM users WHERE username=?", (username,)):
            raise conflict(f"User '{username}' already exists")
        t = now()
        self.db.execute(
            "INSERT INTO users(username,display_name,password_hash,is_admin,created_at,updated_at)"
            " VALUES(?,?,?,?,?,?)",
            (username, display_name, hash_password(password), int(is_admin), t, t),
        )
        return self.get_user(username)

    def get_user(self, username: str) -> dict:
        row = self.db.query_one(
            "SELECT username,display_name,is_admin,disabled,auth_source,password_hash"
            " FROM users WHERE username=?", (username,))
        if not row:
            raise unauthorized("Invalid username or password")
        return dict(row)

    def list_users(self) -> list[dict]:
        rows = self.db.query(
            "SELECT username,display_name,is_admin,disabled,auth_source,created_at"
            " FROM users ORDER BY username")
        return [dict(r) for r in rows]

    def update_user(self, username: str, *, display_name=None, is_admin=None,
                    disabled=None, password=None) -> dict:
        row = self.db.query_one("SELECT * FROM users WHERE username=?", (username,))
        if not row:
            raise bad_request("Unknown user")
        if is_admin is False and row["is_admin"] and self._admin_count() <= 1:
            raise conflict("Cannot remove the last administrator")
        if disabled and row["is_admin"] and self._admin_count() <= 1:
            raise conflict("Cannot disable the last administrator")
        if password is not None:
            problems = validate_password_strength(password)
            if problems:
                raise bad_request("; ".join(problems), "weak_password")
        fields, params = [], []
        if display_name is not None:
            fields.append("display_name=?"); params.append(display_name)
        if is_admin is not None:
            fields.append("is_admin=?"); params.append(int(is_admin))
        if disabled is not None:
            fields.append("disabled=?"); params.append(int(disabled))
        if password is not None:
            fields.append("password_hash=?"); params.append(hash_password(password))
        if not fields:
            return self.get_user(username)
        fields.append("updated_at=?"); params.append(now())
        params.append(username)
        self.db.execute(f"UPDATE users SET {', '.join(fields)} WHERE username=?", params)
        if disabled:
            self.db.execute("DELETE FROM sessions WHERE username=?", (username,))
        return self.get_user(username)

    def delete_user(self, username: str, actor: str) -> None:
        row = self.db.query_one("SELECT * FROM users WHERE username=?", (username,))
        if not row:
            raise bad_request("Unknown user")
        if username == actor:
            raise conflict("You cannot delete your own account")
        if row["is_admin"] and self._admin_count() <= 1:
            raise conflict("Cannot delete the last administrator")
        self.db.execute("DELETE FROM users WHERE username=?", (username,))
        self.db.execute("DELETE FROM sessions WHERE username=?", (username,))

    def _admin_count(self) -> int:
        row = self.db.query_one(
            "SELECT COUNT(*) AS c FROM users WHERE is_admin=1 AND disabled=0")
        return row["c"] if row else 0

    # ------------------------------------------------------------ login
    def login(self, username: str, password: str, ip: str, user_agent: str) -> dict[str, Any]:
        """Robust sign-in: try the account's own stored method first, then the
        configured provider. This means:
          * a portal-created account (auth_source='app') always works, even in
            PAM mode — so admins never lock themselves out;
          * a Linux account (PAM) works when PAM is enabled;
          * a brand-new Linux user can log in via PAM without any portal setup.
        """
        username = username.strip()
        row = self.db.query_one("SELECT * FROM users WHERE username=?", (username,))
        pam_ok = self._pam_available()
        if row is not None and row["auth_source"] == "app" and row["password_hash"]:
            # Portal account: always honor its own password (recovery path).
            user = self._login_app(username, password)
        elif self.settings.auth_provider == "pam" and pam_ok:
            # PAM mode: any valid Linux account can sign in.
            user = self._login_pam(username, password)
        elif row is not None and row["auth_source"] == "app":
            user = self._login_app(username, password)
        elif pam_ok:
            # App mode but account is a Linux one (auth_source pam): allow PAM.
            user = self._login_pam(username, password)
        else:
            user = self._login_app(username, password)
        token = new_token()
        csrf = secrets.token_urlsafe(24)
        ttl = self.settings.session_ttl_minutes * 60
        self.db.execute(
            "INSERT INTO sessions(token_hash,username,csrf_token,created_at,expires_at,ip,user_agent)"
            " VALUES(?,?,?,?,?,?,?)",
            (hash_token(token), user["username"], csrf, now(), now() + ttl, ip, user_agent[:256]),
        )
        self._cleanup_sessions()
        return {"token": token, "csrf_token": csrf, "user": self._public(user)}

    def _login_app(self, username: str, password: str) -> dict:
        row = self.db.query_one("SELECT * FROM users WHERE username=?", (username,))
        if not row or not verify_password(password, row["password_hash"]):
            raise unauthorized("Invalid username or password")
        if row["disabled"]:
            raise forbidden("This account is disabled")
        return dict(row)

    def _pam_available(self) -> bool:
        try:
            import pam  # type: ignore  # noqa: F401
            return True
        except ImportError:
            return False

    def _login_pam(self, username: str, password: str) -> dict:
        if not valid_username(username):
            raise unauthorized("Invalid username or password")
        if not self._pam_available():
            raise ApiError(503, "PAM authentication is configured but python-pam is not "
                                "installed on the server", "pam_unavailable")
        import pam  # type: ignore
        p = pam.pam()
        if not p.authenticate(username, password):
            # If the service account can't read /etc/shadow, pam_unix fails even
            # for correct passwords. Detect that and surface a helpful message.
            import os

            hint = ""
            try:
                if not os.access("/etc/shadow", os.R_OK):
                    hint = (" The portal's service account cannot read /etc/shadow, so PAM "
                            "rejects even correct passwords. Fix on the server: "
                            "sudo usermod -aG shadow pinas && sudo systemctl restart pi-nas-portal")
            except OSError:
                pass
            raise unauthorized("Invalid username or password." + hint)
        # Upsert a local record (never stores the Linux password).
        existing = self.db.query_one("SELECT * FROM users WHERE username=?", (username,))
        is_admin = 1 if username in self.settings.admin_users else 0
        if existing is None:
            t = now()
            self.db.execute(
                "INSERT INTO users(username,password_hash,is_admin,auth_source,created_at,updated_at)"
                " VALUES(?,NULL,?,'pam',?,?)", (username, is_admin, t, t))
        else:
            if existing["disabled"]:
                raise forbidden("This account is disabled")
            self.db.execute("UPDATE users SET is_admin=?,updated_at=? WHERE username=?",
                            (max(is_admin, existing["is_admin"]), now(), username))
        return self.get_user(username)

    def change_password(self, username: str, current: str, new: str) -> None:
        row = self.db.query_one("SELECT * FROM users WHERE username=?", (username,))
        if not row:
            raise bad_request("Unknown user")
        if row["auth_source"] != "app":
            raise bad_request("This account authenticates via the system (PAM). "
                              "Change its password with your OS/Samba tools.")
        if not verify_password(current, row["password_hash"]):
            raise unauthorized("Current password is incorrect")
        problems = validate_password_strength(new)
        if problems:
            raise bad_request("; ".join(problems), "weak_password")
        self.db.execute("UPDATE users SET password_hash=?,updated_at=? WHERE username=?",
                        (hash_password(new), now(), username))
        # Invalidate other sessions for safety.
        self.db.execute("DELETE FROM sessions WHERE username=?", (username,))

    # ------------------------------------------------------------ sessions
    def session_for_token(self, token: str | None) -> dict | None:
        if not token:
            return None
        row = self.db.query_one(
            "SELECT * FROM sessions WHERE token_hash=?", (hash_token(token),))
        if not row or row["expires_at"] < now():
            return None
        user = self.db.query_one(
            "SELECT username,display_name,is_admin,disabled,auth_source"
            " FROM users WHERE username=?", (row["username"],))
        if not user or user["disabled"]:
            return None
        # Sliding renewal: extend when past half the TTL.
        ttl = self.settings.session_ttl_minutes * 60
        if row["expires_at"] - now() < ttl / 2:
            self.db.execute("UPDATE sessions SET expires_at=? WHERE token_hash=?",
                            (now() + ttl, row["token_hash"]))
        out = dict(user)
        out["csrf_token"] = row["csrf_token"]
        return out

    def logout(self, token: str | None) -> None:
        if token:
            self.db.execute("DELETE FROM sessions WHERE token_hash=?", (hash_token(token),))

    def _cleanup_sessions(self) -> None:
        self.db.execute("DELETE FROM sessions WHERE expires_at<?", (now(),))

    def _public(self, row: dict) -> dict:
        return {
            "username": row["username"], "display_name": row.get("display_name", ""),
            "is_admin": bool(row["is_admin"]), "auth_source": row.get("auth_source", "app"),
        }
