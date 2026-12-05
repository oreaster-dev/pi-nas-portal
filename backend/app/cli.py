"""Management CLI: create the first admin account without the web UI.

Usage:  python -m app.cli create-admin <username>
        python -m app.cli reset-password <username>
"""
from __future__ import annotations

import getpass
import sys

from .config import get_settings
from .db import Database
from .services.audit_service import AuditService
from .services.auth_service import AuthService


def _auth() -> AuthService:
    settings = get_settings()
    return AuthService(settings, Database(settings.data_dir / "pinas.db"))


def create_admin(username: str) -> None:
    password = getpass.getpass("Password: ")
    confirm = getpass.getpass("Confirm password: ")
    if password != confirm:
        print("Passwords do not match", file=sys.stderr)
        sys.exit(1)
    auth = _auth()
    existing = [u for u in auth.list_users() if u["username"] == username]
    if existing:
        auth.update_user(username, password=password, is_admin=True, disabled=False)
        print(f"Updated existing user '{username}' (admin, password reset)")
    else:
        auth.create_user(username, password, is_admin=True)
        print(f"Created administrator '{username}'")


def main() -> None:
    if len(sys.argv) < 3 or sys.argv[1] not in ("create-admin", "reset-password"):
        print(__doc__)
        sys.exit(2)
    create_admin(sys.argv[2])


if __name__ == "__main__":
    main()
