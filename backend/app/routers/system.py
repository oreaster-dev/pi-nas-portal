"""System monitoring, logs, and server information."""
from __future__ import annotations

from fastapi import APIRouter, Query, Request

from .. import deps
from ..services import monitoring_service
from ..services.proc import have, run_cmd  # noqa: F401

router = APIRouter(prefix="/api/system", tags=["system"])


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


@router.post("/thumbnails/clear")
def thumbnail_clear(request: Request):
    user = deps.require_admin(request)
    removed = deps.get_thumbs().clear()
    deps.get_audit().log(user["username"], "thumbnails.clear", f"{removed} files",
                         deps.client_ip(request))
    return {"removed": removed}
