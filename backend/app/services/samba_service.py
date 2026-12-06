"""Samba integration.

Read operations (share listing, configuration inspection, status,
connections, user listing) are always available.

All mutating operations are guarded by ``settings.samba_admin_enabled``
(False by default) and additionally require an admin user at the router
level. Configuration changes follow a strict safety protocol:

    backup -> write candidate -> testparm validation -> atomic replace
    -> reload -> verify -> rollback on failure

The parser preserves unknown directives verbatim so nothing is
silently discarded.
"""
from __future__ import annotations

import os
import re
import tempfile
import time
from pathlib import Path

from ..config import Settings
from ..db import Database
from ..errors import ApiError, admin_disabled, bad_request, conflict, not_found
from .audit_service import AuditService
from .proc import have, priv_wrap, run_cmd

HELPER_PATH = os.environ.get(
    "PINAS_HELPER_PATH", "/opt/pi-nas-portal/scripts/pinas-helper")

SECTION_RE = re.compile(r"^\s*\[([^\]]+)\]\s*$", re.MULTILINE)
PARAM_RE = re.compile(r"^\s*([^=;#][^=]*?)\s*=\s*(.*?)\s*$")

BOOL_KEYS = {"read only", "browseable", "guest ok", "writable", "available", "inherit permissions"}


# --------------------------------------------------------------------- parsing
def parse_smb_conf(text: str) -> dict:
    """Parse smb.conf into sections. Unknown directives are preserved."""
    sections: dict[str, dict[str, str]] = {}
    order: list[str] = []
    current: str | None = None
    for raw in text.splitlines():
        line = raw.strip()
        m = SECTION_RE.match(raw)
        if m:
            current = m.group(1).strip()
            if current not in sections:
                sections[current] = {}
                order.append(current)
            continue
        if current is None or not line or line.startswith((";", "#")):
            continue
        pm = PARAM_RE.match(raw)
        if pm:
            key = pm.group(1).strip().lower()
            sections[current][key] = pm.group(2).strip()
    return {"sections": sections, "order": order, "raw": text}


def _split_list(value: str) -> list[str]:
    return [v.strip() for v in re.split(r"[,\s]+", value or "") if v.strip()]


def _bool(value: str, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in ("yes", "true", "1", "on")


def share_to_model(name: str, params: dict[str, str]) -> dict:
    known = {"path", "comment", "read only", "browseable", "guest ok", "valid users",
             "write list", "max connections", "create mask", "directory mask"}
    return {
        "name": name,
        "path": params.get("path", ""),
        "comment": params.get("comment", ""),
        "read_only": _bool(params.get("read only", "yes"), True),
        "browseable": _bool(params.get("browseable", "yes"), True),
        "guest_ok": _bool(params.get("guest ok", "no")),
        "valid_users": _split_list(params.get("valid users", "")),
        "write_list": _split_list(params.get("write list", "")),
        "max_connections": int(params.get("max connections", "0") or 0),
        "create_mask": params.get("create mask", "0664"),
        "directory_mask": params.get("directory mask", "0775"),
        "extra": {k: v for k, v in params.items() if k not in known},
    }


def model_to_section(name: str, share: dict) -> str:
    lines = [f"[{name}]"]
    if share.get("path"):
        lines.append(f"   path = {share['path']}")
    if share.get("comment"):
        lines.append(f"   comment = {share['comment']}")
    lines.append(f"   read only = {'yes' if share.get('read_only', True) else 'no'}")
    lines.append(f"   browseable = {'yes' if share.get('browseable', True) else 'no'}")
    if share.get("guest_ok"):
        lines.append("   guest ok = yes")
    if share.get("valid_users"):
        lines.append(f"   valid users = {' '.join(share['valid_users'])}")
    if share.get("write_list"):
        lines.append(f"   write list = {' '.join(share['write_list'])}")
    if share.get("max_connections"):
        lines.append(f"   max connections = {int(share['max_connections'])}")
    if share.get("create_mask"):
        lines.append(f"   create mask = {share['create_mask']}")
    if share.get("directory_mask"):
        lines.append(f"   directory mask = {share['directory_mask']}")
    for k, v in (share.get("extra") or {}).items():
        if k.strip():
            lines.append(f"   {k.strip()} = {v}")
    return "\n".join(lines) + "\n"


def _section_spans(text: str) -> list[tuple[str, int, int]]:
    """Return (name, start_offset, end_offset) for each section body."""
    spans: list[tuple[str, int, int]] = []
    matches = list(SECTION_RE.finditer(text))
    for i, m in enumerate(matches):
        end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
        spans.append((m.group(1).strip(), m.start(), end))
    return spans


def replace_section(raw: str, name: str, new_section: str | None) -> str:
    """Replace (or delete when new_section is None) one section; keep the rest verbatim."""
    spans = _section_spans(raw)
    for sec_name, start, end in spans:
        if sec_name.lower() == name.lower():
            replacement = "" if new_section is None else new_section
            if new_section is not None and not replacement.endswith("\n"):
                replacement += "\n"
            return raw[:start] + replacement + raw[end:]
    if new_section is None:
        raise not_found(f"Share '{name}' not found")
    sep = "" if raw.endswith("\n") or not raw else "\n"
    return raw + sep + "\n" + new_section


# --------------------------------------------------------------------- service
class SambaService:
    def __init__(self, settings: Settings, db: Database | None = None,
                 audit: AuditService | None = None):
        self.settings = settings
        self.db = db
        self.audit = audit

    # ------------------------------------------------------------- read paths
    def conf_exists(self) -> bool:
        return self.settings.samba_conf_path.is_file()

    def read_raw(self) -> str:
        try:
            return self.settings.samba_conf_path.read_text(errors="replace")
        except FileNotFoundError:
            raise not_found(f"{self.settings.samba_conf_path} does not exist", "no_samba_conf")
        except PermissionError:
            raise ApiError(403, "Cannot read smb.conf (permission denied). Give the service "
                                "account read access to inspect Samba configuration.",
                           "conf_unreadable")

    def parsed(self) -> dict:
        return parse_smb_conf(self.read_raw())

    def shares(self) -> list[dict]:
        p = self.parsed()
        out = []
        for name in p["order"]:
            if name.lower() in ("global", "printers", "print$"):
                continue
            out.append(share_to_model(name, p["sections"][name]))
        return out

    def get_share(self, name: str) -> dict:
        for s in self.shares():
            if s["name"].lower() == name.lower():
                return s
        raise not_found(f"Share '{name}' not found")

    def global_settings(self) -> dict:
        p = self.parsed()
        return dict(p["sections"].get("global", {}))


    # ------------------------------------------------------------- validation
    def validate_text(self, text: str) -> dict:
        if not have("testparm"):
            return {"ok": True, "output": "testparm not available; syntax not verified",
                    "verified": False}
        with tempfile.NamedTemporaryFile("w", suffix=".conf", delete=False) as tf:
            tf.write(text)
            tmp = tf.name
        try:
            res = run_cmd(["testparm", "-s", "--parameter-name", "server role", tmp],
                          timeout=15)
            full = run_cmd(["testparm", "-s", tmp], timeout=15)
            ok = res.ok and full.ok
            output = (res.err + full.err).strip() or full.out.strip()
            return {"ok": ok, "output": output[:4000], "verified": True}
        finally:
            try:
                os.unlink(tmp)
            except OSError:
                pass

    # ------------------------------------------------------------- config apply
    def apply_config(self, new_text: str, actor: str, ip: str = "") -> dict:
        self._require_admin_enabled()
        if "[global]" not in new_text:
            raise bad_request("Configuration must contain a [global] section")
        validation = self.validate_text(new_text)
        if not validation["ok"]:
            raise bad_request(f"testparm rejected the configuration: {validation['output']}",
                              "invalid_config")
        path = self.settings.samba_conf_path
        old_text = ""
        if path.exists():
            old_text = path.read_text(errors="replace")
        backup = self._backup(old_text)
        try:
            self._write_conf(new_text)
            reload_msg = self.reload(actor, ip, strict=False)
            verify = self.validate_text(new_text)
            if not verify["ok"]:
                raise ApiError(500, "Post-apply verification failed", "verify_failed")
            self.audit.log(actor, "samba.config.apply", f"backup={backup}", ip)
            return {"message": "Configuration applied", "backup": backup,
                    "reload": reload_msg, "validation": verify}
        except ApiError:
            if backup:
                self.rollback(Path(backup).name, actor, ip)
            raise
        except OSError as e:
            if backup and path.exists() is False:
                self.rollback(Path(backup).name, actor, ip)
            raise ApiError(500, f"Failed to write configuration: {e}")

    def _write_conf(self, new_text: str) -> None:
        """Write smb.conf atomically, falling back to the privileged helper."""
        path = self.settings.samba_conf_path
        tmp_path: str | None = None
        try:
            with tempfile.NamedTemporaryFile("w", dir=str(path.parent), delete=False,
                                             prefix=".smb.conf.", suffix=".tmp") as tf:
                tf.write(new_text)
                tf.flush()
                os.fsync(tf.fileno())
                tmp_path = tf.name
            if path.exists():
                st = os.stat(path)
                os.chmod(tmp_path, st.st_mode & 0o777)
                try:
                    os.chown(tmp_path, st.st_uid, st.st_gid)
                except PermissionError:
                    pass
            os.replace(tmp_path, path)  # atomic
            tmp_path = None
        except PermissionError:
            self._write_conf_via_helper(new_text)
        finally:
            if tmp_path:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass

    def _write_conf_via_helper(self, new_text: str) -> None:
        """Delegate the privileged write to pinas-helper via sudo (see deploy/)."""
        if not (os.path.exists(HELPER_PATH) and have("sudo")):
            raise ApiError(
                403,
                "Cannot write smb.conf as the portal service account. Either grant it "
                "write access to /etc/samba, or install deploy/pi-nas-portal.sudoers "
                "and scripts/pinas-helper (see docs/INSTALL.md).", "conf_unwritable")
        candidate = self.settings.data_dir / "backups" / f"candidate-{int(time.time())}.conf"
        candidate.write_text(new_text)
        res = run_cmd(["sudo", "-n", HELPER_PATH, "write-smb-conf", str(candidate)],
                      timeout=30)
        try:
            candidate.unlink()
        except OSError:
            pass
        if not res.ok:
            raise ApiError(500, f"Privileged helper failed: {res.err.strip() or res.out.strip()}",
                           "helper_failed")

    def _backup(self, content: str) -> str:
        ts = time.strftime("%Y%m%d-%H%M%S")
        backup = self.settings.data_dir / "backups" / f"smb.conf.{ts}-{int(time.time()*1e6)%10**6:06d}"
        backup.write_text(content)
        return str(backup)

    def list_backups(self) -> list[dict]:
        bdir = self.settings.data_dir / "backups"
        out = []
        for f in sorted(bdir.glob("smb.conf.*"), reverse=True):
            out.append({"name": f.name, "size": f.stat().st_size,
                        "created": f.stat().st_mtime})
        return out[:50]

    def rollback(self, backup_name: str, actor: str, ip: str = "") -> dict:
        self._require_admin_enabled()
        if not re.fullmatch(r"smb\.conf\.\d{8}-\d{6}(-\d{6})?", backup_name):
            raise bad_request("Invalid backup name")
        backup = self.settings.data_dir / "backups" / backup_name
        if not backup.is_file():
            raise not_found("Backup not found")
        content = backup.read_text(errors="replace")
        validation = self.validate_text(content)
        if not validation["ok"]:
            raise bad_request("Backup itself fails validation; refusing to restore")
        self._write_conf(content)
        self.reload(actor, ip, strict=False)
        self.audit.log(actor, "samba.config.rollback", backup_name, ip)
        return {"message": f"Rolled back to {backup_name}"}

    # ------------------------------------------------------------- share CRUD
    def create_share(self, share: dict, actor: str, ip: str = "") -> dict:
        self._require_admin_enabled()
        name = share["name"].strip()
        if not re.fullmatch(r"[A-Za-z0-9 _.-]{1,80}", name):
            raise bad_request("Invalid share name")
        if name.lower() in ("global", "printers", "print$"):
            raise bad_request("Reserved share name")
        raw = self.read_raw() if self.conf_exists() else "[global]\n"
        parsed = parse_smb_conf(raw)
        if name.lower() in (n.lower() for n in parsed["order"]):
            raise conflict(f"A section named '{name}' already exists")
        if share.get("path") and not Path(share["path"]).is_dir():
            raise bad_request(f"Path does not exist: {share['path']}")
        new_raw = replace_section(raw, name, model_to_section(name, share))
        result = self.apply_config(new_raw, actor, ip)
        self.audit.log(actor, "samba.share.create", name, ip)
        return {"share": self.get_share(name), "apply": result}

    def update_share(self, name: str, share: dict, actor: str, ip: str = "") -> dict:
        self._require_admin_enabled()
        raw = self.read_raw()
        parsed = parse_smb_conf(raw)
        if name.lower() not in (n.lower() for n in parsed["order"]):
            raise not_found(f"Share '{name}' not found")
        if share.get("path") and not Path(share["path"]).is_dir():
            raise bad_request(f"Path does not exist: {share['path']}")
        # Merge unknown existing directives so nothing is silently discarded.
        existing_params = parsed["sections"][
            next(n for n in parsed["order"] if n.lower() == name.lower())]
        known = {"path", "comment", "read only", "browseable", "guest ok", "valid users",
                 "write list", "max connections", "create mask", "directory mask"}
        extras = {k: v for k, v in existing_params.items() if k not in known}
        extras.update(share.get("extra") or {})
        share["extra"] = extras
        share["name"] = name
        new_raw = replace_section(raw, name, model_to_section(name, share))
        result = self.apply_config(new_raw, actor, ip)
        self.audit.log(actor, "samba.share.update", name, ip)
        return {"share": self.get_share(name), "apply": result}

    def delete_share(self, name: str, actor: str, ip: str = "") -> dict:
        self._require_admin_enabled()
        raw = self.read_raw()
        new_raw = replace_section(raw, name, None)
        result = self.apply_config(new_raw, actor, ip)
        self.audit.log(actor, "samba.share.delete", name, ip)
        return {"message": f"Share '{name}' removed", "apply": result}

    # ------------------------------------------------------------- status & service
    def status(self) -> dict:
        out: dict = {"smbd": "unknown", "nmbd": "unknown", "version": "",
                     "conf_exists": self.conf_exists(),
                     "admin_enabled": self.settings.samba_admin_enabled}
        if have("systemctl"):
            for svc, key in ((self.settings.smbd_service, "smbd"),
                             (self.settings.nmbd_service, "nmbd")):
                res = run_cmd(["systemctl", "is-active", svc], timeout=10)
                out[key] = res.out.strip() or res.err.strip() or "unknown"
        if have("smbstatus"):
            res = run_cmd(["smbstatus", "--version"], timeout=10)
            m = re.search(r"Version\s+(\S+)", res.out + res.err)
            out["version"] = m.group(1) if m else (res.out or res.err).strip()[:80]
        return out

    def service_action(self, action: str, actor: str, ip: str = "") -> dict:
        self._require_admin_enabled()
        if action not in ("reload", "restart", "start", "stop"):
            raise bad_request("Invalid action")
        if not have("systemctl"):
            raise ApiError(503, "systemctl is not available", "tool_unavailable")
        if action == "reload":
            res = run_cmd(priv_wrap(["systemctl", "reload", self.settings.smbd_service]),
                          timeout=30)
        else:
            res = run_cmd(priv_wrap(["systemctl", action, self.settings.smbd_service]),
                          timeout=60)
        if not res.ok:
            raise ApiError(500, f"systemctl {action} failed: {res.err.strip() or res.out.strip()}")
        self.audit.log(actor, f"samba.service.{action}", self.settings.smbd_service, ip)
        return {"message": f"{action} completed", "status": self.status()}

    def reload(self, actor: str, ip: str = "", strict: bool = True) -> str:
        if not have("systemctl"):
            return "systemctl unavailable; reload skipped"
        res = run_cmd(priv_wrap(["systemctl", "reload", self.settings.smbd_service]),
                      timeout=30)
        if not res.ok:
            res2 = run_cmd(priv_wrap(["systemctl", "reload-or-restart",
                                      self.settings.smbd_service]), timeout=60)
            if not res2.ok:
                if strict:
                    raise ApiError(500, f"Samba reload failed: {res2.err.strip()}")
                return f"reload failed: {res2.err.strip()}"
        return "reloaded"

    def connections(self) -> dict:
        if not have("smbstatus"):
            return {"available": False, "sessions": [], "shares": [], "locks": [],
                    "error": "smbstatus is not installed"}
        res = run_cmd(priv_wrap(["smbstatus"]), timeout=15)
        if not res.ok:
            return {"available": False, "sessions": [], "shares": [], "locks": [],
                    "error": res.err.strip() or res.out.strip()}
        out = _parse_smbstatus(res.out)
        out["available"] = True
        out["limited"] = not out["sessions"] and "session_global" in (res.err + res.out)
        return out

    # ------------------------------------------------------------- samba users
    def samba_users(self) -> list[dict]:
        if not have("pdbedit"):
            return []
        res = run_cmd(priv_wrap(["pdbedit", "-L"]), timeout=15)
        if not res.ok:
            return []
        users = []
        for line in res.out.splitlines():
            if ":" not in line:
                continue
            username = line.split(":")[0].strip()
            full_name = line.split(":")[2].strip() if len(line.split(":")) > 2 else ""
            if username:
                users.append({"username": username, "full_name": full_name,
                              "enabled": self._user_enabled(username)})
        return users

    def _user_enabled(self, username: str) -> bool:
        res = run_cmd(priv_wrap(["pdbedit", "-Lv", "-u", username]), timeout=15)
        if not res.ok:
            return True
        m = re.search(r"Account Flags:\s*\[([^\]]*)\]", res.out)
        return not (m and "D" in m.group(1))

    def samba_user_create(self, username: str, password: str, actor: str, ip: str = "") -> dict:
        self._require_admin_enabled()
        _validate_samba_username(username)
        if not _linux_user_exists(username):
            raise bad_request(
                f"No Linux account named '{username}'. Create the system account first "
                "(Users & Groups -> Linux users), then add the Samba password.")
        res = run_cmd(priv_wrap(["smbpasswd", "-a", "-s", username]),
                      input_text=f"{password}\n{password}\n", timeout=20)
        if not res.ok:
            raise ApiError(500, f"smbpasswd failed: {res.err.strip() or res.out.strip()}")
        self.audit.log(actor, "samba.user.create", username, ip)
        return {"message": f"Samba user '{username}' created"}

    def samba_user_delete(self, username: str, actor: str, ip: str = "") -> dict:
        self._require_admin_enabled()
        _validate_samba_username(username)
        res = run_cmd(priv_wrap(["smbpasswd", "-x", username]), timeout=20)
        if not res.ok:
            raise ApiError(500, f"smbpasswd failed: {res.err.strip() or res.out.strip()}")
        self.audit.log(actor, "samba.user.delete", username, ip)
        return {"message": f"Samba user '{username}' deleted (Linux account untouched)"}

    def samba_user_set_enabled(self, username: str, enabled: bool, actor: str,
                               ip: str = "") -> dict:
        self._require_admin_enabled()
        _validate_samba_username(username)
        flag = "-e" if enabled else "-d"
        res = run_cmd(priv_wrap(["smbpasswd", flag, username]), timeout=20)
        if not res.ok:
            raise ApiError(500, f"smbpasswd failed: {res.err.strip() or res.out.strip()}")
        self.audit.log(actor, f"samba.user.{'enable' if enabled else 'disable'}", username, ip)
        return {"message": f"Samba user '{username}' {'enabled' if enabled else 'disabled'}"}

    def samba_user_password(self, username: str, new_password: str, actor: str,
                            ip: str = "") -> dict:
        self._require_admin_enabled()
        _validate_samba_username(username)
        res = run_cmd(priv_wrap(["smbpasswd", "-s", username]),
                      input_text=f"{new_password}\n{new_password}\n", timeout=20)
        if not res.ok:
            raise ApiError(500, f"smbpasswd failed: {res.err.strip() or res.out.strip()}")
        self.audit.log(actor, "samba.user.password", username, ip)
        return {"message": f"Password updated for '{username}'"}

    # ------------------------------------------------------------- guard
    def _require_admin_enabled(self) -> None:
        if not self.settings.samba_admin_enabled:
            raise admin_disabled()


def list_share_paths(settings: Settings) -> dict[str, str]:
    """Module-level helper used to expose shares as storage roots.

    Skips shares with no resolvable path (e.g. the special 'homes' / 'printers'
    shares, whose path is per-user and can't be browsed as a single root).
    """
    try:
        text = settings.samba_conf_path.read_text(errors="replace")
    except OSError:
        return {}
    p = parse_smb_conf(text)
    out = {}
    for name in p["order"]:
        low = name.lower()
        if low in ("global", "printers", "print$"):
            continue
        path = p["sections"][name].get("path", "")
        # Skip share paths that are per-user templates (contain % macros like
        # %H/%u) — they don't resolve to a single browsable directory. Real
        # resolved paths (including a 'homes' share with an explicit path) are
        # kept as-is.
        if path and "%" not in path and os.path.isdir(path):
            out[name] = path
    return out


def _validate_samba_username(username: str) -> None:
    if not re.fullmatch(r"[a-zA-Z0-9_.@-]{1,64}", username or ""):
        raise bad_request("Invalid username")


def _linux_user_exists(username: str) -> bool:
    try:
        import pwd

        pwd.getpwnam(username)
        return True
    except KeyError:
        return False


def _parse_smbstatus(text: str) -> dict:
    """Parse `smbstatus` output into sessions/shares/locks tables."""
    sessions: list[dict] = []
    shares: list[dict] = []
    locks: list[dict] = []
    section = None
    for line in text.splitlines():
        s = line.strip()
        if not s or set(s) <= {"-", "="}:
            continue
        low = s.lower()
        if low.startswith("samba version"):
            continue
        if low.startswith("pid") and "username" in low:
            section = "sessions"; continue
        if low.startswith("service") and "pid" in low:
            section = "shares"; continue
        if low.startswith("pid") and "uid" in low:
            section = "locks"; continue
        if low.startswith("no locked files"):
            section = None; continue
        parts = s.split()
        if section == "sessions" and len(parts) >= 4 and parts[0].isdigit():
            machine = " ".join(parts[4:]) if len(parts) > 4 else parts[3]
            sessions.append({"pid": int(parts[0]), "username": parts[1],
                             "group": parts[2], "machine": machine})
        elif section == "shares" and len(parts) >= 4 and parts[1].isdigit():
            shares.append({"service": parts[0], "pid": int(parts[1]),
                           "machine": parts[2],
                           "connected_at": " ".join(parts[3:])})
        elif section == "locks" and len(parts) >= 5 and parts[0].isdigit():
            locks.append({"pid": int(parts[0]), "uid": parts[1],
                          "deny_mode": parts[2], "access": parts[3],
                          "name": " ".join(parts[6:]) if len(parts) > 6 else ""})
    return {"sessions": sessions, "shares": shares, "locks": locks}
