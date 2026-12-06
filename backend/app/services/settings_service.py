"""Read/write the portal's config file (/etc/pi-nas-portal/config.env).

Only a curated, safe set of keys is editable through the UI. Writes are
atomic and the prior file is backed up. Changes that need a restart are
applied on next restart (the UI offers a restart via the self-update
mechanism's restart step).
"""
from __future__ import annotations

import os
import re
import tempfile
import time
from pathlib import Path

from ..config import Settings
from ..errors import bad_request

CONF_PATH = Path(os.environ.get("PINAS_CONF_FILE", "/etc/pi-nas-portal/config.env"))

# Keys that are editable via the UI, with a type for validation.
EDITABLE: dict[str, str] = {
    "PINAS_PORT": "int",
    "PINAS_SAMBA_ADMIN_ENABLED": "bool",
    "PINAS_INCLUDE_SAMBA_SHARES": "bool",
    "PINAS_THUMBNAILS_ENABLED": "bool",
    "PINAS_SESSION_COOKIE_SECURE": "bool",
    "PINAS_AUTH_PROVIDER": "choice:app,pam",
    "PINAS_SESSION_TTL_MINUTES": "int",
    "PINAS_LOGIN_RATE_LIMIT": "int",
    "PINAS_MAX_UPLOAD_MB": "int",
    "PINAS_THUMBNAIL_SIZE": "int",
    "PINAS_THUMBNAIL_CACHE_MAX_MB": "int",
    "PINAS_SCAN_DEFAULT_DEPTH": "int",
    "PINAS_LOG_LEVEL": "choice:DEBUG,INFO,WARNING,ERROR",
    "PINAS_STORAGE_ROOTS": "json",
    "PINAS_ADMIN_USERS": "str",
}

KEY_RE = re.compile(r"^([A-Z0-9_]+)\s*=\s*(.*)$")


def _validate(key: str, value: str) -> str:
    kind = EDITABLE[key]
    v = value.strip()
    if kind == "int":
        if not re.fullmatch(r"-?\d+", v):
            raise bad_request(f"{key} must be a number")
    elif kind == "bool":
        if v.lower() not in ("true", "false"):
            raise bad_request(f"{key} must be true or false")
        v = v.lower()
    elif kind.startswith("choice:"):
        allowed = kind.split(":", 1)[1].split(",")
        if v not in allowed:
            raise bad_request(f"{key} must be one of: {', '.join(allowed)}")
    elif kind == "json":
        import json

        if v in ("", "[]", "null"):  # allow clearing (empty list)
            return "[]"
        try:
            json.loads(v)
        except ValueError:
            raise bad_request(f"{key} must be valid JSON (use [] for none)")
    return v


def read_conf() -> dict[str, str]:
    out: dict[str, str] = {}
    try:
        text = CONF_PATH.read_text(errors="replace")
    except OSError:
        return out
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        m = KEY_RE.match(line)
        if m:
            out[m.group(1)] = m.group(2).strip().strip("'\"")
    return out


def get_editable(settings: Settings) -> list[dict]:
    current = read_conf()
    # Fall back to live settings for values not present in the file.
    live = {
        "PINAS_PORT": str(settings.port),
        "PINAS_SAMBA_ADMIN_ENABLED": str(settings.samba_admin_enabled).lower(),
        "PINAS_INCLUDE_SAMBA_SHARES": str(settings.include_samba_shares).lower(),
        "PINAS_THUMBNAILS_ENABLED": str(settings.thumbnails_enabled).lower(),
        "PINAS_SESSION_COOKIE_SECURE": str(settings.session_cookie_secure).lower(),
        "PINAS_AUTH_PROVIDER": settings.auth_provider,
        "PINAS_SESSION_TTL_MINUTES": str(settings.session_ttl_minutes),
        "PINAS_LOGIN_RATE_LIMIT": str(settings.login_rate_limit),
        "PINAS_MAX_UPLOAD_MB": str(settings.max_upload_mb),
        "PINAS_THUMBNAIL_SIZE": str(settings.thumbnail_size),
        "PINAS_THUMBNAIL_CACHE_MAX_MB": str(settings.thumbnail_cache_max_mb),
        "PINAS_SCAN_DEFAULT_DEPTH": str(settings.scan_default_depth),
        "PINAS_LOG_LEVEL": settings.log_level,
        "PINAS_STORAGE_ROOTS": "[" + ",".join(
            '{"name":"%s","path":"%s"}' % (r.name, r.path) for r in settings.storage_roots) + "]",
        "PINAS_ADMIN_USERS": ",".join(settings.admin_users),
    }
    out = []
    for key, kind in EDITABLE.items():
        out.append({
            "key": key,
            "label": key.replace("PINAS_", "").replace("_", " ").title(),
            "kind": kind,
            "value": current.get(key, live.get(key, "")),
            "in_file": key in current,
        })
    return out


def write_conf(changes: dict[str, str]) -> dict:
    if not CONF_PATH.parent.is_dir():
        raise bad_request(f"Config directory {CONF_PATH.parent} not found on this server")
    for key in changes:
        if key not in EDITABLE:
            raise bad_request(f"Setting not editable: {key}")
    text = CONF_PATH.read_text(errors="replace") if CONF_PATH.is_file() else ""
    lines = text.splitlines()
    applied: dict[str, str] = {}
    remaining = dict(changes)

    new_lines = []
    for line in lines:
        m = KEY_RE.match(line.strip())
        if m and m.group(1) in remaining:
            key = m.group(1)
            new_lines.append(f"{key}='{_validate(key, remaining.pop(key))}'")
            applied[key] = changes[key]
        else:
            new_lines.append(line)
    for key, value in remaining.items():
        new_lines.append(f"{key}='{_validate(key, value)}'")
        applied[key] = value

    new_text = "\n".join(new_lines) + "\n"
    # backup then atomic write
    if CONF_PATH.is_file():
        CONF_PATH.with_suffix(f".env.bak-{time.strftime('%Y%m%d-%H%M%S')}").write_text(text)
    fd, tmp = tempfile.mkstemp(dir=str(CONF_PATH.parent), prefix=".cfg.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as f:
            f.write(new_text)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, 0o640)
        os.replace(tmp, CONF_PATH)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    return {"applied": applied, "path": str(CONF_PATH),
            "note": "Restart the portal to apply: Settings → Application, or the Terminal Update/restart."}
