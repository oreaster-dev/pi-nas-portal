"""System monitoring, logs, server information, and self-update."""
from __future__ import annotations

import os
import subprocess
import time
from pathlib import Path

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel

from .. import deps
from ..errors import ApiError, bad_request, conflict
from ..services import monitoring_service, settings_service
from ..services.proc import have, run_cmd  # noqa: F401

router = APIRouter(prefix="/api/system", tags=["system"])

_update_lock = Path("/tmp/pi-nas-portal-updating")


@router.get("/overview")
def overview(request: Request):
    user = deps.current_user(request)
    data = monitoring_service.overview()
    data["samba"] = deps.get_samba().status()
    data["storage"] = {"roots": deps.get_files().list_roots()}
    if user["is_admin"]:
        data["recent_audit"] = deps.get_audit().list(limit=8)
    rows = deps.get_db().query(
        "SELECT root,path,name,accessed_at FROM recent_files WHERE username=?"
        " ORDER BY accessed_at DESC LIMIT 8", (user["username"],))
    data["recent_files"] = [dict(r) for r in rows]
    return data


@router.get("/logs")
def logs(request: Request, source: str = "samba",
         lines: int = Query(200, ge=1, le=2000)):
    deps.require_admin(request)
    if source == "samba":
        entries: list[str] = []
        if have("journalctl"):
            res = run_cmd(["journalctl", "-u", deps.get_settings().smbd_service,
                           "-n", str(lines), "--no-pager", "-o", "short-iso"],
                          timeout=20)
            entries = res.out.splitlines() if res.ok else [res.err.strip()]
        else:
            for candidate in ("/var/log/samba/log.smbd",):
                try:
                    with open(candidate, errors="replace") as f:
                        entries = f.readlines()[-lines:]
                        entries = [e.rstrip("\n") for e in entries]
                except OSError:
                    continue
        failed = [e for e in entries if "failed" in e.lower() or "denied" in e.lower()
                  or "NT_STATUS_WRONG_PASSWORD" in e]
        return {"source": source, "entries": entries, "failed_auth": failed[-50:]}
    if source == "audit":
        return {"source": source, "entries": deps.get_audit().list(limit=lines)}
    if source == "app":
        return {"source": source, "entries": deps.get_audit().list(limit=lines)}
    return {"source": source, "entries": []}


@router.get("/info")
def info(request: Request):
    deps.current_user(request)
    from .. import __version__

    settings = deps.get_settings()
    return {
        "app": settings.app_name,
        "version": __version__,
        "auth_provider": settings.auth_provider,
        "samba_admin_enabled": settings.samba_admin_enabled,
        "thumbnails_enabled": settings.thumbnails_enabled,
        "environment": settings.environment,
        "port": settings.port,
        "max_upload_mb": settings.max_upload_mb,
        "session_ttl_minutes": settings.session_ttl_minutes,
        "scan_default_depth": settings.scan_default_depth,
        "features": {
            "ffmpeg": have("ffmpeg"),
            "testparm": have("testparm"),
            "getfacl": have("getfacl"),
            "setfacl": have("setfacl"),
            "systemctl": have("systemctl"),
            "journalctl": have("journalctl"),
            "smbstatus": have("smbstatus"),
            "pdbedit": have("pdbedit"),
        },
    }


@router.get("/thumbnails")
def thumbnail_stats(request: Request):
    deps.require_admin(request)
    return deps.get_thumbs().stats()


# ------------------------------------------------------------------ self-update
class SelfUpdate:
    """Update the running portal from the app itself.

    The trick: restarting the service from inside a request kills that request
    (and the updater). So we spawn a *detached* updater process that survives
    the restart, returns immediately, and the client polls status.
    """

    SCRIPT = """#!/usr/bin/env bash
set -uo pipefail
sleep 2                      # let the HTTP response return first
LOG=/var/lib/pi-nas-portal/self-update.log
{
  echo "=== self-update started $(date) ==="
  cd /opt/pi-nas-portal
  # refresh source from the installed copy's origin if it's a git checkout,
  # else download the tarball
  if [ -d /opt/pi-nas-portal/.git ] || git -C /opt/pi-nas-portal rev-parse >/dev/null 2>&1; then
    git -C /opt/pi-nas-portal pull --ff-only || true
    SRC=/opt/pi-nas-portal
  else
    TMP=$(mktemp -d)
    if curl -fsSL "https://codeload.github.com/oreaster-dev/pi-nas-portal/tar.gz/refs/heads/main" -o "$TMP/s.tgz"; then
      mkdir -p "$TMP/x" && tar -xzf "$TMP/s.tgz" -C "$TMP/x"
      SRC=$(find "$TMP/x" -mindepth 1 -maxdepth 1 -type d | head -1)
    else
      echo "download failed"; exit 1
    fi
  fi
  # refresh code + web UI
  rm -rf /opt/pi-nas-portal/backend/app
  cp -r "$SRC/backend/app" /opt/pi-nas-portal/backend/
  [ -f "$SRC/backend/requirements.txt" ] && cp "$SRC/backend/requirements.txt" /opt/pi-nas-portal/backend/
  rm -rf /opt/pi-nas-portal/frontend
  cp -r "$SRC/frontend" /opt/pi-nas-portal/
  rm -rf /opt/pi-nas-portal/frontend/node_modules
  if [ -f /opt/pi-nas-portal/frontend/dist.zip ]; then
    rm -rf /opt/pi-nas-portal/frontend/dist
    mkdir -p /opt/pi-nas-portal/frontend/dist
    (cd /opt/pi-nas-portal/frontend && python3 -c "import zipfile;zipfile.ZipFile('dist.zip').extractall('dist')")
  fi
  /opt/pi-nas-portal/backend/.venv/bin/pip install --quiet -r /opt/pi-nas-portal/backend/requirements.txt || true
  systemctl restart pi-nas-portal
  echo "=== self-update done $(date) ==="
} > "$LOG" 2>&1
rm -f /tmp/pi-nas-portal-updating
"""

    @staticmethod
    def start(request: Request) -> dict:
        user = deps.require_admin(request)
        if _update_lock.exists():
            raise conflict("An update is already in progress", "update_running")
        if not Path("/opt/pi-nas-portal").is_dir():
            raise bad_request("Self-update only works on a portal installed to /opt/pi-nas-portal")
        script = deps.get_settings().data_dir / "self-update.sh"
        script.write_text(SelfUpdate.SCRIPT)
        script.chmod(0o755)
        _update_lock.write_text(str(int(time.time())))
        subprocess.Popen(
            ["bash", str(script)],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            stdin=subprocess.DEVNULL, start_new_session=True,  # detach from this process
        )
        deps.get_audit().log(user["username"], "system.self_update", "", deps.client_ip(request))
        return {"message": "Update started. The portal will restart in a few seconds.",
                "started": True}

    @staticmethod
    def status() -> dict:
        running = _update_lock.exists()
        log = ""
        logf = Path("/var/lib/pi-nas-portal/self-update.log")
        if logf.is_file():
            try:
                log = logf.read_text(errors="replace")[-4000:]
            except OSError:
                pass
        return {"running": running, "log": log}


@router.get("/settings")
def get_settings_view(request: Request):
    deps.require_admin(request)
    return {"settings": settings_service.get_editable(deps.get_settings())}


class SettingsUpdate(BaseModel):
    changes: dict[str, str]
    restart: bool = False


@router.post("/settings")
def update_settings(body: SettingsUpdate, request: Request):
    user = deps.require_admin(request)
    result = settings_service.write_conf(body.changes)
    deps.get_audit().log(user["username"], "settings.update",
                         ",".join(body.changes.keys()), deps.client_ip(request))
    if body.restart:
        _restart_service(user, request)
        result["restarted"] = True
    return result


def _restart_service(user: dict, request: Request) -> None:
    """Restart the portal via a detached helper so the response returns first."""
    script = deps.get_settings().data_dir / "restart.sh"
    script.write_text("#!/usr/bin/env bash\nsleep 1\nsystemctl restart pi-nas-portal\n")
    script.chmod(0o755)
    subprocess.Popen(["bash", str(script)], stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                     start_new_session=True)
    deps.get_audit().log(user["username"], "system.restart", "", deps.client_ip(request))


@router.post("/self-update")
def self_update(request: Request):
    return SelfUpdate.start(request)


@router.get("/self-update")
def self_update_status(request: Request):
    deps.require_admin(request)
    return SelfUpdate.status()


@router.post("/thumbnails/clear")
def thumbnail_clear(request: Request):
    user = deps.require_admin(request)
    removed = deps.get_thumbs().clear()
    deps.get_audit().log(user["username"], "thumbnails.clear", f"{removed} files",
                         deps.client_ip(request))
    return {"removed": removed}
