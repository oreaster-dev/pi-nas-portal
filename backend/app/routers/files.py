"""File browsing and manipulation endpoints."""
from __future__ import annotations

import re
import time
import urllib.parse
import uuid
from pathlib import Path

from fastapi import APIRouter, Query, Request, UploadFile
from fastapi.responses import FileResponse, StreamingResponse

from .. import deps
from ..db import now
from ..errors import bad_request, not_found
from ..models import (DirListing, FavoriteIn, FileEntry, MessageResponse, MkdirRequest,
                      MoveCopyRequest, PathsRequest, RenameRequest, SearchResult,
                      UploadStartRequest, UploadStartResponse)

router = APIRouter(prefix="/api/files", tags=["files"])

RANGE_RE = re.compile(r"bytes=(\d*)-(\d*)")


def _stream_file(path: Path, request: Request, download_name: str | None = None,
                 content_type: str = "application/octet-stream"):
    """Range-aware streaming response; never buffers whole files."""
    size = path.stat().st_size
    range_header = request.headers.get("range", "")
    start, end = 0, size - 1
    status = 200
    m = RANGE_RE.match(range_header.strip()) if range_header else None
    if m and size > 0:
        s, e = m.group(1), m.group(2)
        if s == "" and e == "":
            raise bad_request("Invalid Range header")
        if s == "":  # suffix range: last N bytes
            n = int(e)
            start, end = max(0, size - n), size - 1
        else:
            start = int(s)
            end = min(int(e), size - 1) if e else size - 1
        if start > end or start >= size:
            raise bad_request("Range not satisfiable")
        status = 206
    length = end - start + 1 if size > 0 else 0
    files = deps.get_files()
    headers = {
        "Accept-Ranges": "bytes",
        "Content-Length": str(length),
    }
    if status == 206:
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    if download_name is not None:
        quoted = urllib.parse.quote(download_name)
        headers["Content-Disposition"] = (
            f"attachment; filename*=UTF-8''{quoted}")
    else:
        quoted = urllib.parse.quote(path.name)
        headers["Content-Disposition"] = f"inline; filename*=UTF-8''{quoted}"
    headers["X-Content-Type-Options"] = "nosniff"
    gen = files.iter_file(path, start, end if size > 0 else -1)
    return StreamingResponse(gen, status_code=status, headers=headers,
                             media_type=content_type)


def _remember_recent(username: str, root: str, rel: str, name: str, is_dir: bool) -> None:
    db = deps.get_db()
    db.execute(
        "INSERT INTO recent_files(username,root,path,name,is_dir,accessed_at)"
        " VALUES(?,?,?,?,?,?) ON CONFLICT(username,root,path) DO UPDATE SET accessed_at=?",
        (username, root, rel, name, int(is_dir), now(), now()))
    db.execute(
        "DELETE FROM recent_files WHERE username=? AND (username,root,path) NOT IN"
        " (SELECT username,root,path FROM recent_files WHERE username=?"
        "  ORDER BY accessed_at DESC LIMIT 100) AND username=?",
        (username, username, username))


def _guard_root(request: Request, root: str) -> dict:
    """Authenticate and enforce per-user share access. Returns the user."""
    user = deps.current_user(request)
    deps.check_root_access(user, root)
    return user


# ------------------------------------------------------------------ roots & listing
@router.get("/roots")
def list_roots(request: Request, all: bool = False):
    """Personal section: filtered by real share rights for everyone (incl.
    admins). `?all=1` returns the full unfiltered list — admins only; used by
    admin/management pages (share wizard, permissions, analyzer)."""
    user = deps.current_user(request)
    roots = deps.get_files().list_roots()
    if all and user["is_admin"]:
        return {"roots": roots}
    visible = deps.get_access().filter_roots(user["username"], user["is_admin"], roots)
    return {"roots": visible}


@router.get("/list", response_model=DirListing)
def list_dir(request: Request, root: str, path: str = "",
             offset: int = Query(0, ge=0), limit: int = Query(200, ge=1, le=1000),
             sort: str = "name", order: str = "asc", show_hidden: bool = False):
    _guard_root(request, root)
    storage = deps.get_storage()
    return deps.get_files().list_dir(
        root, path, offset, limit, sort, order, show_hidden,
        folder_size_lookup=storage.folder_size_cached)


@router.get("/stat", response_model=FileEntry)
def stat_entry(request: Request, root: str, path: str):
    _guard_root(request, root)
    return deps.get_files().stat_entry(root, path)


@router.get("/search", response_model=SearchResult)
def search(request: Request, root: str, q: str = "", path: str = "",
           show_hidden: bool = False, kinds: str = "",
           limit: int = Query(0, ge=0, le=5000)):
    _guard_root(request, root)
    kind_set = {k.strip() for k in kinds.split(",") if k.strip()} or None
    return deps.get_files().search(root, path, q, show_hidden, kind_set,
                                   max_results=limit or None)


# ------------------------------------------------------------------ mutations
@router.post("/mkdir", response_model=FileEntry)
def mkdir(body: MkdirRequest, request: Request):
    user = deps.current_user(request)
    deps.check_root_access(user, body.root)
    entry = deps.get_files().mkdir(body.root, body.path, body.name)
    deps.get_audit().log(user["username"], "fs.mkdir", f"{body.root}:{entry['path']}",
                         deps.client_ip(request))
    return entry


@router.post("/rename", response_model=FileEntry)
def rename(body: RenameRequest, request: Request):
    user = deps.current_user(request)
    deps.check_root_access(user, body.root)
    entry = deps.get_files().rename(body.root, body.path, body.new_name)
    deps.get_audit().log(user["username"], "fs.rename",
                         f"{body.root}:{body.path} -> {body.new_name}",
                         deps.client_ip(request))
    return entry


@router.post("/move")
def move(body: MoveCopyRequest, request: Request):
    user = deps.current_user(request)
    deps.check_root_access(user, body.root)
    out = deps.get_files().move(body.root, body.paths, body.destination, body.overwrite)
    deps.get_audit().log(user["username"], "fs.move",
                         f"{body.root}: {len(body.paths)} item(s) -> {body.destination}",
                         deps.client_ip(request))
    return {"entries": out}


@router.post("/copy")
def copy(body: MoveCopyRequest, request: Request):
    user = deps.current_user(request)
    deps.check_root_access(user, body.root)
    out = deps.get_files().copy(body.root, body.paths, body.destination, body.overwrite)
    deps.get_audit().log(user["username"], "fs.copy",
                         f"{body.root}: {len(body.paths)} item(s) -> {body.destination}",
                         deps.client_ip(request))
    return {"entries": out}


@router.post("/delete")
def delete(body: PathsRequest, request: Request):
    user = deps.current_user(request)
    deps.check_root_access(user, body.root)
    count = deps.get_files().delete(body.root, body.paths)
    deps.get_audit().log(user["username"], "fs.delete",
                         f"{body.root}: {', '.join(body.paths)[:500]}",
                         deps.client_ip(request))
    return {"deleted": count}


# ------------------------------------------------------------------ download / preview
@router.get("/download")
def download(request: Request, root: str, path: str):
    user = deps.current_user(request)
    deps.check_root_access(user, root)
    res = deps.get_files().resolve(root, path)
    if res.abs.is_dir():
        reader, fname = deps.get_files().zip_stream(root, res.rel)
        deps.get_audit().log(user["username"], "fs.download_zip", f"{root}:{res.rel}",
                             deps.client_ip(request))
        return StreamingResponse(reader, media_type="application/zip", headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{urllib.parse.quote(fname)}"})
    import mimetypes

    mime, _ = mimetypes.guess_type(res.abs.name)
    _remember_recent(user["username"], root, res.rel, res.abs.name, False)
    return _stream_file(res.abs, request, download_name=res.abs.name,
                        content_type=mime or "application/octet-stream")


@router.get("/zip")
def zip_folder(request: Request, root: str, path: str):
    user = deps.current_user(request)
    deps.check_root_access(user, root)
    reader, fname = deps.get_files().zip_stream(root, path)
    deps.get_audit().log(user["username"], "fs.download_zip", f"{root}:{path}",
                         deps.client_ip(request))
    return StreamingResponse(reader, media_type="application/zip", headers={
        "Content-Disposition": f"attachment; filename*=UTF-8''{urllib.parse.quote(fname)}"})


@router.get("/raw")
def raw(request: Request, root: str, path: str):
    """Inline streaming for browser preview (img/video/audio/pdf/text)."""
    user = deps.current_user(request)
    deps.check_root_access(user, root)
    res = deps.get_files().resolve(root, path)
    if res.abs.is_dir():
        raise bad_request("Cannot preview a folder")
    import mimetypes

    mime, _ = mimetypes.guess_type(res.abs.name)
    if res.abs.suffix.lower() == ".svg":
        mime = "image/svg+xml"
    entry = deps.get_files().entry_for(res.root, res.abs, res.rel)
    # Only coerce to text/plain when the file is text-like AND has no real
    # type (e.g. .log/.conf/.md). Never rewrite binary types like PDF — that
    # makes phones render raw bytes as text.
    if (mime is None or mime == "application/octet-stream") and \
            entry["kind"] in ("document", "code"):
        mime = "text/plain"
    _remember_recent(user["username"], root, res.rel, res.abs.name, False)
    return _stream_file(res.abs, request, download_name=None,
                        content_type=mime or "application/octet-stream")


@router.get("/thumbnail")
def thumbnail(request: Request, root: str, path: str, size: int = Query(384, ge=64, le=1024)):
    _guard_root(request, root)
    res = deps.get_files().resolve(root, path)
    entry = deps.get_files().entry_for(res.root, res.abs, res.rel)
    if entry["kind"] not in ("image", "video"):
        raise not_found("No thumbnail for this file type", "no_thumbnail")
    thumbs = deps.get_thumbs()
    if not thumbs.enabled:
        raise not_found("Thumbnails are disabled", "thumbs_disabled")
    path_out = thumbs.thumbnail_for(res.abs, entry["kind"], size)
    if not path_out:
        raise not_found("Thumbnail unavailable", "no_thumbnail")
    return FileResponse(path_out, media_type="image/jpeg",
                        headers={"Cache-Control": "private, max-age=3600"})


# ------------------------------------------------------------------ resumable upload
@router.post("/upload/start", response_model=UploadStartResponse)
def upload_start(body: UploadStartRequest, request: Request):
    user = deps.current_user(request)
    deps.check_root_access(user, body.root)
    files = deps.get_files()
    target = files.prepare_upload(body.root, body.path, body.name, body.size, body.overwrite)
    upload_id = uuid.uuid4().hex
    tmp = deps.get_settings().data_dir / "uploads" / f"{upload_id}.part"
    tmp.parent.mkdir(parents=True, exist_ok=True)
    tmp.touch()
    deps.get_db().execute(
        "INSERT INTO upload_sessions(id,username,root,path,size,received,created_at,expires_at)"
        " VALUES(?,?,?,?,?,0,?,?)",
        (upload_id, user["username"], body.root, target.rel, body.size,
         now(), now() + 3600 * 6))
    return {"upload_id": upload_id, "received": 0}


@router.get("/upload/{upload_id}/status", response_model=UploadStartResponse)
def upload_status(upload_id: str, request: Request):
    deps.current_user(request)
    row = deps.get_db().query_one(
        "SELECT received FROM upload_sessions WHERE id=?", (upload_id,))
    if not row:
        raise not_found("Upload session not found")
    return {"upload_id": upload_id, "received": row["received"]}


@router.put("/upload/{upload_id}/chunk")
async def upload_chunk(upload_id: str, request: Request, offset: int = Query(0, ge=0)):
    deps.current_user(request)
    db = deps.get_db()
    row = db.query_one("SELECT * FROM upload_sessions WHERE id=?", (upload_id,))
    if not row or row["expires_at"] < now():
        raise not_found("Upload session not found or expired")
    if offset != row["received"]:
        from ..errors import conflict as conflict_err

        raise conflict_err(f"Offset mismatch: server has {row['received']} bytes",
                           "offset_mismatch")
    tmp = deps.get_settings().data_dir / "uploads" / f"{upload_id}.part"
    written = 0
    with open(tmp, "ab") as f:
        async for chunk in request.stream():
            f.write(chunk)
            written += len(chunk)
    received = row["received"] + written
    if received > row["size"]:
        tmp.unlink(missing_ok=True)
        db.execute("DELETE FROM upload_sessions WHERE id=?", (upload_id,))
        raise bad_request("Uploaded more data than declared")
    db.execute("UPDATE upload_sessions SET received=? WHERE id=?", (received, upload_id))
    return {"received": received}


@router.post("/upload/{upload_id}/complete", response_model=FileEntry)
def upload_complete(upload_id: str, request: Request):
    user = deps.current_user(request)
    db = deps.get_db()
    row = db.query_one("SELECT * FROM upload_sessions WHERE id=?", (upload_id,))
    if not row:
        raise not_found("Upload session not found")
    if row["received"] != row["size"]:
        raise bad_request(f"Upload incomplete: {row['received']}/{row['size']} bytes")
    files = deps.get_files()
    target = files.resolve(row["root"], row["path"], must_exist=False)
    tmp = deps.get_settings().data_dir / "uploads" / f"{upload_id}.part"
    try:
        target.abs.parent.mkdir(parents=True, exist_ok=True)
        import shutil

        # shutil.move falls back to copy+unlink across filesystems (the staged
        # chunk file lives in the portal's data dir, which is often a different
        # device than the share — os.replace would fail with EXDEV).
        shutil.move(str(tmp), target.abs)
        files._chown_like_parent(target.abs)  # land as the folder's owner, not root
    except PermissionError:
        from ..errors import forbidden as forbidden_err
        from ..services.file_service import _WRITE_HINT

        raise forbidden_err(_WRITE_HINT)
    except OSError as e:
        raise bad_request(f"Could not save upload: {e.strerror or e}")
    db.execute("DELETE FROM upload_sessions WHERE id=?", (upload_id,))
    entry = files.entry_for(target.root, target.abs, target.rel)
    deps.get_audit().log(user["username"], "fs.upload",
                         f"{row['root']}:{row['path']} ({row['size']} bytes)",
                         deps.client_ip(request))
    return entry


@router.delete("/upload/{upload_id}", response_model=MessageResponse)
def upload_cancel(upload_id: str, request: Request):
    deps.current_user(request)
    deps.get_db().execute("DELETE FROM upload_sessions WHERE id=?", (upload_id,))
    (deps.get_settings().data_dir / "uploads" / f"{upload_id}.part").unlink(missing_ok=True)
    return {"message": "Upload cancelled"}


@router.post("/upload/simple", response_model=FileEntry)
async def upload_simple(request: Request, root: str, path: str, file: UploadFile,
                        overwrite: bool = False):
    """One-shot multipart upload for small files."""
    user = deps.current_user(request)
    deps.check_root_access(user, root)
    files = deps.get_files()
    size = file.size or 0
    target = files.prepare_upload(root, path, file.filename or "upload.bin", size, overwrite)
    written = files.write_upload_stream(target, file.file)
    deps.get_audit().log(user["username"], "fs.upload",
                         f"{root}:{target.rel} ({written} bytes)", deps.client_ip(request))
    return files.entry_for(target.root, target.abs, target.rel)


# ------------------------------------------------------------------ favorites & recent
@router.get("/favorites")
def favorites(request: Request):
    user = deps.current_user(request)
    rows = deps.get_db().query(
        "SELECT root,path,name,is_dir,added_at FROM favorites WHERE username=?"
        " ORDER BY added_at DESC", (user["username"],))
    return {"entries": [dict(r) for r in rows]}


@router.post("/favorites")
def add_favorite(body: FavoriteIn, request: Request):
    user = deps.current_user(request)
    res = deps.get_files().resolve(body.root, body.path)
    deps.get_db().execute(
        "INSERT OR REPLACE INTO favorites(username,root,path,name,is_dir,added_at)"
        " VALUES(?,?,?,?,?,?)",
        (user["username"], body.root, res.rel, body.name or Path(res.rel).name,
         int(body.is_dir), now()))
    return {"message": "Added to favorites"}


@router.post("/favorites/remove")
def remove_favorite(body: FavoriteIn, request: Request):
    user = deps.current_user(request)
    deps.get_db().execute(
        "DELETE FROM favorites WHERE username=? AND root=? AND path=?",
        (user["username"], body.root, body.path))
    return {"message": "Removed from favorites"}


@router.get("/recent")
def recent(request: Request):
    user = deps.current_user(request)
    rows = deps.get_db().query(
        "SELECT root,path,name,is_dir,accessed_at FROM recent_files WHERE username=?"
        " ORDER BY accessed_at DESC LIMIT 50", (user["username"],))
    return {"entries": [dict(r) for r in rows]}


@router.post("/recent/clear")
def clear_recent(request: Request):
    user = deps.current_user(request)
    deps.get_db().execute("DELETE FROM recent_files WHERE username=?",
                          (user["username"],))
    return {"message": "Recent history cleared"}
