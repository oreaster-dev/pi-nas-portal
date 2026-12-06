"""Storage analysis endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel

from .. import deps
from ..models import DiskInfo, ScanStartRequest, ScanStatus

router = APIRouter(prefix="/api/storage", tags=["storage"])


def _guard_root(request: Request, root: str) -> dict:
    """Storage section: admins manage everything; non-admins are limited to
    roots their Samba share rights grant."""
    user = deps.current_user(request)
    if not user["is_admin"]:
        deps.check_root_access(user, root)
    return user


@router.get("/disks", response_model=list[DiskInfo])
def disks(request: Request):
    deps.current_user(request)
    return deps.get_storage().disks()


@router.get("/overview")
def overview(request: Request):
    deps.current_user(request)
    return deps.get_storage().overview()


@router.post("/scan/start", response_model=ScanStatus)
def scan_start(body: ScanStartRequest, request: Request):
    user = _guard_root(request, body.root)
    scan = deps.get_storage().start_scan(body.root, body.path, body.depth, user["username"])
    deps.get_audit().log(user["username"], "storage.scan.start",
                         f"{body.root}:{body.path} depth={body.depth}",
                         deps.client_ip(request))
    return scan


@router.get("/scan/active")
def scan_active(request: Request):
    deps.current_user(request)
    return {"scan": deps.get_storage().active_scan()}


@router.get("/scan/{scan_id}", response_model=ScanStatus)
def scan_status(scan_id: str, request: Request):
    deps.current_user(request)
    return deps.get_storage().scan_status(scan_id)


@router.post("/scan/{scan_id}/cancel", response_model=ScanStatus)
def scan_cancel(scan_id: str, request: Request):
    user = deps.current_user(request)
    deps.get_audit().log(user["username"], "storage.scan.cancel", scan_id,
                         deps.client_ip(request))
    return deps.get_storage().cancel_scan(scan_id)


@router.get("/scans", response_model=list[ScanStatus])
def scans(request: Request, limit: int = Query(20, ge=1, le=100)):
    user = deps.current_user(request)
    rows = deps.get_storage().list_scans(limit)
    if user["is_admin"]:
        return rows
    access = deps.get_access()
    return [r for r in rows
            if access.allowed_root(user["username"], False, r["root"], "")]


@router.get("/breakdown")
def breakdown(request: Request, root: str, path: str = ""):
    _guard_root(request, root)
    storage = deps.get_storage()
    current = storage.folder_size_with_staleness(root, path)
    return {"current": current, "children": storage.folder_breakdown(root, path)}


@router.get("/folder-size")
def folder_size(request: Request, root: str, path: str = ""):
    _guard_root(request, root)
    return {"size": deps.get_storage().folder_size_with_staleness(root, path)}


class ComputeSizeRequest(BaseModel):
    root: str
    path: str = ""


@router.post("/folder-size/compute", response_model=ScanStatus)
def folder_size_compute(body: ComputeSizeRequest, request: Request):
    """Compute one folder's total size on demand (depth-0 scan)."""
    user = _guard_root(request, body.root)
    return deps.get_storage().start_scan(body.root, body.path, 0, user["username"])


@router.get("/largest-files")
def largest_files(request: Request, root: str, limit: int = Query(100, ge=1, le=500)):
    _guard_root(request, root)
    return deps.get_storage().largest_files(root, limit)


@router.get("/largest-folders")
def largest_folders(request: Request, root: str, limit: int = Query(100, ge=1, le=500)):
    _guard_root(request, root)
    return deps.get_storage().largest_folders(root, limit)


@router.post("/clear-cache")
def clear_cache(request: Request, root: str | None = None):
    user = deps.current_user(request)
    if not user["is_admin"]:
        from ..errors import forbidden

        raise forbidden("Administrator privileges required", "admin_required")
    removed = deps.get_storage().clear_cache(root)
    return {"removed": removed}


@router.post("/clear-scans")
def clear_scans(request: Request):
    """Delete scan history records (and their largest-files reports)."""
    user = deps.current_user(request)
    if not user["is_admin"]:
        from ..errors import forbidden

        raise forbidden("Administrator privileges required", "admin_required")
    db = deps.get_db()
    db.execute("DELETE FROM scans WHERE status != 'running'")
    db.execute("DELETE FROM largest_files")
    return {"message": "Scan history cleared"}
