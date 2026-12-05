"""Management CLI: create the first admin account without the web UI.

Usage:  python -m app.cli create-admin <username>
        python -m app.cli reset-password <username>
        python -m app.cli check-auth <username>   # diagnose PAM login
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


def check_auth(username: str) -> None:
    """Diagnose PAM login for a given user without needing the web UI."""
    import os
    settings = get_settings()
    print(f"auth_provider      : {settings.auth_provider}")
    print(f"running as (euid)  : {os.geteuid()}")
    try:
        import pwd
        u = pwd.getpwnam(username)
        print(f"user '{username}'  : exists (uid {u.pw_uid}, shell {u.pw_shell})")
    except KeyError:
        print(f"user '{username}'  : DOES NOT EXIST on this system")
        return
    try:
        import pam
    except ImportError:
        print("python-pam         : NOT INSTALLED (pip install python-pam)")
        return
    print(f"/etc/shadow readable: {os.access('/etc/shadow', os.R_OK)}")
    pw = getpass.getpass(f"Password for {username}: ")
    ok = pam.pam().authenticate(username, pw)
    print(f"PAM authenticate   : {'OK ✓' if ok else 'FAILED ✗'}")
    if not ok and not os.access("/etc/shadow", os.R_OK):
        print("hint: run as the pinas user it can't read shadow. Fix:")
        print("      sudo usermod -aG shadow pinas && sudo systemctl restart pi-nas-portal")


def main() -> None:
    if len(sys.argv) >= 3 and sys.argv[1] == "check-auth":
        check_auth(sys.argv[2])
        return
    if len(sys.argv) < 3 or sys.argv[1] not in ("create-admin", "reset-password"):
        print(__doc__)
        sys.exit(2)
    create_admin(sys.argv[2])


if __name__ == "__main__":
    main()
