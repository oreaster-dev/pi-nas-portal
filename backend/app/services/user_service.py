"""Linux account and group inspection, plus guarded administration.

Listing is always available. Creating/deleting accounts and changing
group membership requires Samba administration mode to be explicitly
enabled (same master switch), an admin session, and is fully audited.
"""
from __future__ import annotations

import grp
import pwd
import re

from ..config import Settings
from ..db import Database
from ..errors import ApiError, admin_disabled, bad_request, conflict, not_found
from .audit_service import AuditService
from .proc import priv_wrap, run_cmd

USERNAME_RE = re.compile(r"^[a-z_][a-z0-9_-]{0,31}$")


class LinuxUserService:
    def __init__(self, settings: Settings, db: Database, audit: AuditService):
        self.settings = settings
        self.db = db
        self.audit = audit

    # ------------------------------------------------------------- read
    def list_users(self) -> list[dict]:
        groups_by_user: dict[str, list[str]] = {}
        for g in grp.getgrall():
            for m in g.gr_mem:
                groups_by_user.setdefault(m, []).append(g.gr_name)
        out = []
        for u in pwd.getpwall():
            if u.pw_uid >= 1000 or u.pw_uid == 0:
                primary = grp.getgrgid(u.pw_gid).gr_name if _gid_exists(u.pw_gid) else str(u.pw_gid)
                groups = sorted(set(groups_by_user.get(u.pw_name, [])) - {primary})
                out.append({
                    "username": u.pw_name, "uid": u.pw_uid, "gid": u.pw_gid,
                    "full_name": u.pw_gecos.split(",")[0] if u.pw_gecos else "",
                    "home": u.pw_dir, "shell": u.pw_shell,
                    "primary_group": primary, "groups": groups,
                    "system": u.pw_uid < 1000,
                })
        out.sort(key=lambda u: (u["system"], u["username"]))
        return out

    def list_groups(self) -> list[dict]:
        out = [{"name": g.gr_name, "gid": g.gr_gid, "members": sorted(g.gr_mem)}
               for g in grp.getgrall()]
        out.sort(key=lambda g: (g["gid"] < 1000, g["name"]))
        return out

    # ------------------------------------------------------------- mutations
    def create_user(self, username: str, actor: str, ip: str = "") -> dict:
        self._guard()
        if not USERNAME_RE.match(username or ""):
            raise bad_request("Invalid Linux username (lowercase letters, digits, _ -)")
        if _user_exists(username):
            raise conflict(f"User '{username}' already exists")
        res = run_cmd(priv_wrap(["useradd", "-m", "-s", "/bin/bash", username]), timeout=20)
        if not res.ok:
            raise ApiError(500, f"useradd failed: {res.err.strip() or res.out.strip()}")
        self.audit.log(actor, "linux.user.create", username, ip)
        return {"message": f"Linux user '{username}' created (no password set). "
                           "Use Samba user management to set a Samba password."}

    def delete_user(self, username: str, remove_home: bool, actor: str, ip: str = "") -> dict:
        self._guard()
        if not _user_exists(username):
            raise not_found(f"User '{username}' not found")
        try:
            uid = pwd.getpwnam(username).pw_uid
        except KeyError:
            uid = 0
        if uid < 1000:
            raise bad_request("Refusing to delete a system account (uid < 1000)")
        args = ["userdel"]
        if remove_home:
            args.append("-r")
        args.append(username)
        res = run_cmd(priv_wrap(args), timeout=30)
        if not res.ok:
            raise ApiError(500, f"userdel failed: {res.err.strip() or res.out.strip()}")
        self.audit.log(actor, "linux.user.delete",
                       f"{username} remove_home={remove_home}", ip)
        return {"message": f"Linux user '{username}' deleted"
                           + (" (home removed)" if remove_home else " (home kept)")}

    def set_group_membership(self, username: str, group: str, member: bool,
                             actor: str, ip: str = "") -> dict:
        self._guard()
        if not _user_exists(username):
            raise not_found(f"User '{username}' not found")
        if not _group_exists(group):
            raise not_found(f"Group '{group}' not found")
        if member:
            res = run_cmd(priv_wrap(["gpasswd", "-a", username, group]), timeout=20)
        else:
            res = run_cmd(priv_wrap(["gpasswd", "-d", username, group]), timeout=20)
        if not res.ok and "is not a member" not in res.out + res.err:
            raise ApiError(500, f"gpasswd failed: {res.err.strip() or res.out.strip()}")
        self.audit.log(actor, "linux.group.add" if member else "linux.group.remove",
                       f"{username} -> {group}", ip)
        return {"message": f"{username} {'added to' if member else 'removed from'} {group}"}

    def create_group(self, name: str, actor: str, ip: str = "") -> dict:
        self._guard()
        if not USERNAME_RE.match(name or ""):
            raise bad_request("Invalid group name")
        if _group_exists(name):
            raise conflict(f"Group '{name}' already exists")
        res = run_cmd(priv_wrap(["groupadd", name]), timeout=20)
        if not res.ok:
            raise ApiError(500, f"groupadd failed: {res.err.strip() or res.out.strip()}")
        self.audit.log(actor, "linux.group.create", name, ip)
        return {"message": f"Group '{name}' created"}

    def _guard(self) -> None:
        if not self.settings.samba_admin_enabled:
            raise admin_disabled()


def _user_exists(username: str) -> bool:
    try:
        pwd.getpwnam(username)
        return True
    except KeyError:
        return False


def _group_exists(name: str) -> bool:
    try:
        grp.getgrnam(name)
        return True
    except KeyError:
        return False


def _gid_exists(gid: int) -> bool:
    try:
        grp.getgrgid(gid)
        return True
    except KeyError:
        return False
