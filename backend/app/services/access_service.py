"""Per-user access control for the personal section.

Decides which storage roots a logged-in portal user may browse, using the
Samba share definitions as the source of truth (this is a Samba NAS portal —
the shares' `valid users` / groups define who may access what).

Rules:
  * Administrators bypass all restrictions (they manage the NAS: analyzer,
    disks, shares, etc. need full visibility).
  * A root is visible to a non-admin user if ANY of:
      - the root is NOT backed by a Samba share (a plain configured root —
        treated as shared/allowed for everyone), or
      - the matching Samba share has no `valid users` (open to all users), or
      - the user (or one of their Linux groups) is in the share's
        `valid users` list.
  * Read-only enforcement stays as before (root.read_only).

Nothing here changes Samba or the filesystem — it only filters what the
portal exposes to each signed-in user.
"""
from __future__ import annotations

import grp
import re
from functools import lru_cache

from ..config import Settings
from . import samba_service


@lru_cache(maxsize=256)
def _user_groups(username: str) -> frozenset[str]:
    try:
        return frozenset(g.gr_name for g in grp.getgrall() if username in g.gr_mem)
    except Exception:
        return frozenset()


def _norm_user(ref: str) -> str:
    return ref.strip().lstrip("@")


class AccessService:
    def __init__(self, settings: Settings):
        self.settings = settings

    # map share name -> parsed share (path + valid users)
    def _share_map(self) -> dict[str, dict]:
        try:
            shares = samba_service.SambaService(self.settings).shares()
        except Exception:
            try:
                text = self.settings.samba_conf_path.read_text(errors="replace")
                p = samba_service.parse_smb_conf(text)
                shares = [samba_service.share_to_model(n, p["sections"][n])
                          for n in p["order"] if n.lower() != "global"]
            except OSError:
                shares = []
        return {s["name"]: s for s in shares}

    def _root_access(self, root_name: str, root_path: str, share_map: dict[str, dict]) -> dict:
        """Return the share record governing this root (by name or path match)."""
        if root_name in share_map:
            return share_map[root_name]
        rp = root_path.rstrip("/")
        for s in share_map.values():
            if s.get("path", "").rstrip("/") == rp:
                return s
        return {}

    def allowed_root(self, username: str, is_admin: bool, root_name: str, root_path: str) -> bool:
        """Personal-section access: follows real Samba share rights for
        EVERYONE, including admins (admins use the admin/storage sections for
        full NAS management; their personal files view reflects their own
        share permissions just like any other user)."""
        share_map = self._share_map()
        share = self._root_access(root_name, root_path, share_map)
        if not share:
            return True  # configured-only root, not a Samba share -> shared
        valid = share.get("valid_users") or []
        if not valid:
            return True  # share open to all users
        user_groups = _user_groups(username)
        for ref in valid:
            if ref.startswith("@"):
                if _norm_user(ref) in user_groups:
                    return True
            elif ref == username:
                return True
        return False

    def filter_roots(self, username: str, is_admin: bool, roots: list[dict]) -> list[dict]:
        # is_admin is intentionally unused for personal-section filtering:
        # everyone (admins included) sees only the shares their own account is
        # granted by Samba. Admin management surfaces remain unrestricted.
        return [r for r in roots if self.allowed_root(username, is_admin, r["name"], r.get("path", ""))]

    def check(self, username: str, is_admin: bool, root_name: str, root_path: str) -> None:
        from ..errors import forbidden

        if not self.allowed_root(username, is_admin, root_name, root_path):
            raise forbidden("You don't have access to this share", "share_forbidden")


def invalidate_caches() -> None:
    _user_groups.cache_clear()
