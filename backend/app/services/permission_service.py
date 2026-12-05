"""POSIX permission / ownership / ACL inspection and guarded changes."""
from __future__ import annotations

import grp
import os
import pwd
import re
import stat as statmod
from pathlib import Path

from ..config import Settings
from ..db import Database
from ..errors import ApiError, bad_request, forbidden
from .audit_service import AuditService
from .file_service import FileService
from .proc import have, run_cmd

MODE_RE = re.compile(r"^0?[0-7]{3,4}$")


class PermissionService:
    def __init__(self, settings: Settings, db: Database, files: FileService,
                 audit: AuditService):
        self.settings = settings
        self.db = db
        self.files = files
        self.audit = audit

    def inspect(self, root: str, path: str) -> dict:
        res = self.files.resolve(root, path)
        st = os.lstat(res.abs)
        try:
            owner = pwd.getpwuid(st.st_uid).pw_name
        except KeyError:
            owner = str(st.st_uid)
        try:
            group = grp.getgrgid(st.st_gid).gr_name
        except KeyError:
            group = str(st.st_gid)
        return {
            "path": res.rel, "root": root,
            "owner": owner, "group": group, "uid": st.st_uid, "gid": st.st_gid,
            "mode": oct(st.st_mode & 0o7777)[2:].zfill(4),
            "filemode": statmod.filemode(st.st_mode),
            "is_dir": statmod.S_ISDIR(st.st_mode),
            "acl": self._get_acl(res.abs),
            "acl_available": have("getfacl"),
        }

    def _get_acl(self, abs_path: Path) -> list[dict]:
        if not have("getfacl"):
            return []
        res = run_cmd(["getfacl", "--absolute-names", "-p", "-E", str(abs_path)], timeout=10)
        if not res.ok:
            return []
        entries = []
        for line in res.out.splitlines():
            if not line or line.startswith("#"):
                continue
            parts = line.split(":")
            if len(parts) >= 3:
                entries.append({"scope": parts[0], "subject": parts[1],
                                "perms": parts[2]})
        return entries

    def set_permissions(self, root: str, path: str, *, owner: str | None, group: str | None,
                        mode: str | None, recursive: bool, confirm: bool,
                        actor: str, ip: str = "") -> dict:
        res = self.files.resolve(root, path)
        if recursive and not confirm:
            raise bad_request("Recursive changes require explicit confirmation",
                              "confirm_required")
        uid = -1
        gid = -1
        if owner:
            try:
                uid = pwd.getpwnam(owner).pw_uid
            except KeyError:
                raise bad_request(f"Unknown user: {owner}")
        if group:
            try:
                gid = grp.getgrnam(group).gr_gid
            except KeyError:
                raise bad_request(f"Unknown group: {group}")
        mode_int = None
        if mode:
            if not MODE_RE.match(mode):
                raise bad_request("Invalid mode; use octal like 0775")
            mode_int = int(mode, 8)

        targets = [res.abs]
        if recursive and res.abs.is_dir():
            for dirpath, dirnames, filenames in os.walk(res.abs):
                targets.extend(Path(dirpath) / d for d in dirnames)
                targets.extend(Path(dirpath) / f for f in filenames)
            if len(targets) > 20000:
                raise bad_request("Refusing to modify more than 20000 entries in one operation")

        errors: list[str] = []
        changed = 0
        for t in targets:
            try:
                if mode_int is not None:
                    os.chmod(t, mode_int, follow_symlinks=False)
                if uid != -1 or gid != -1:
                    os.chown(t, uid, gid, follow_symlinks=False)
                changed += 1
            except PermissionError:
                errors.append(f"{t}: permission denied (configure the privileged helper "
                              "or run the service with suitable group membership)")
            except OSError as e:
                errors.append(f"{t}: {e.strerror or e}")
            if len(errors) > 25:
                errors.append("... further errors truncated")
                break
        self.audit.log(actor, "fs.permissions.set",
                       f"{root}:{res.rel} owner={owner} group={group} mode={mode} "
                       f"recursive={recursive} changed={changed}", ip)
        return {"changed": changed, "errors": errors,
                "message": f"Updated {changed} entr{'y' if changed == 1 else 'ies'}"}

    def set_acl(self, root: str, path: str, entry: str, remove: bool,
                actor: str, ip: str = "") -> dict:
        """entry like 'u:alice:rwx' or 'g:photos:rx'."""
        if not have("setfacl"):
            raise ApiError(503, "setfacl is not available on this system", "tool_unavailable")
        res = self.files.resolve(root, path)
        if not re.fullmatch(r"[udgo]:[a-zA-Z0-9_.@-]{0,64}:[rwx-]{1,3}", entry or ""):
            raise bad_request("Invalid ACL entry format (expected e.g. u:alice:rwx)")
        args = ["setfacl", "-x" if remove else "-m", entry, str(res.abs)]
        out = run_cmd(args, timeout=15)
        if not out.ok:
            raise ApiError(500, f"setfacl failed: {out.err.strip() or out.out.strip()}")
        self.audit.log(actor, "fs.acl.remove" if remove else "fs.acl.set",
                       f"{root}:{res.rel} {entry}", ip)
        return {"message": "ACL updated", "acl": self._get_acl(res.abs)}
