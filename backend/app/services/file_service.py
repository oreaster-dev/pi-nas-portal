"""Filesystem operations with strict path-safety guarantees.

Security invariants enforced here:
  * paths are always resolved against a configured storage root
  * canonical (symlink-resolved) paths must stay inside the root
  * no operation may escape its root via ``..`` or symlinks
  * all errors map to safe API errors (no internal paths leaked)
"""
from __future__ import annotations

import mimetypes
import os
import pwd
import grp
import shutil
import stat as statmod
import threading
import time
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator

from ..config import Settings, StorageRoot
from ..errors import ApiError, bad_request, conflict, forbidden, not_found
from . import roots as roots_mod

IMAGE_EXT = {"jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "tif", "tiff", "ico", "avif", "heic"}
VIDEO_EXT = {"mp4", "webm", "mov", "m4v", "mkv", "avi", "mpg", "mpeg", "3gp", "ts"}
AUDIO_EXT = {"mp3", "wav", "flac", "ogg", "oga", "m4a", "aac", "opus", "wma"}
DOC_EXT = {"pdf", "txt", "md", "csv", "json", "xml", "log", "yaml", "yml", "toml", "ini", "conf", "cfg"}
CODE_EXT = {"py", "js", "ts", "tsx", "jsx", "html", "css", "sh", "c", "cpp", "h", "hpp",
            "rs", "go", "java", "rb", "php", "sql", "service", "desktop"}
ARCHIVE_EXT = {"zip", "tar", "gz", "bz2", "xz", "7z", "rar", "tgz"}

_CHUNK = 1024 * 256

_WRITE_HINT = (
    "Permission denied writing here. The portal runs as the 'pinas' service "
    "account — grant it write access to your storage, e.g.: "
    "sudo usermod -aG <storage-group> pinas && sudo systemctl restart pi-nas-portal"
)


def kind_of(name: str, is_dir: bool) -> str:
    if is_dir:
        return "folder"
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext in IMAGE_EXT:
        return "image"
    if ext in VIDEO_EXT:
        return "video"
    if ext in AUDIO_EXT:
        return "audio"
    if ext in DOC_EXT:
        return "document"
    if ext in CODE_EXT:
        return "code"
    if ext in ARCHIVE_EXT:
        return "archive"
    return "other"


@dataclass
class Resolved:
    root: StorageRoot
    rel: str
    abs: Path


class FileService:
    def __init__(self, settings: Settings):
        self.settings = settings

    # ------------------------------------------------------------ path safety
    def get_root(self, root_name: str) -> StorageRoot:
        roots = roots_mod.all_roots(self.settings)
        root = roots.get(root_name)
        if root is None:
            raise not_found(f"Unknown storage root: {root_name!r}", "unknown_root")
        return root

    def list_roots(self) -> list[dict]:
        out = []
        for r in roots_mod.all_roots(self.settings).values():
            try:
                usage = shutil.disk_usage(r.path)
                exists = True
                total, used, free = usage.total, usage.used, usage.free
            except OSError:
                exists, total, used, free = False, 0, 0, 0
            out.append({
                "name": r.name, "label": r.label or r.name, "path": str(r.path),
                "read_only": r.read_only, "exists": exists,
                "total": total, "used": used, "free": free,
            })
        return out

    def resolve(self, root_name: str, rel_path: str, must_exist: bool = True) -> Resolved:
        root = self.get_root(root_name)
        rel_path = (rel_path or "").strip().lstrip("/")
        if "\x00" in rel_path:
            raise bad_request("Invalid path")
        try:
            root_real = Path(os.path.realpath(root.path))
            candidate = Path(os.path.realpath(root_real / rel_path))
        except OSError:
            raise bad_request("Invalid path")
        # Canonical path must remain inside the canonical root.
        if candidate != root_real and root_real not in candidate.parents:
            raise forbidden("Path escapes the configured storage root", "path_escape")
        if must_exist and not os.path.lexists(candidate):
            raise not_found(f"No such file or folder: {rel_path or '/'}")
        rel_clean = "" if candidate == root_real else str(candidate.relative_to(root_real))
        return Resolved(root=root, rel=rel_clean, abs=candidate)

    def _check_writable(self, root: StorageRoot) -> None:
        if root.read_only:
            raise forbidden(f"Storage root '{root.name}' is read-only", "root_read_only")

    # ------------------------------------------------------------ listing
    def entry_for(self, root: StorageRoot, abs_path: Path, rel: str) -> dict:
        try:
            st = os.lstat(abs_path)
        except OSError:
            raise not_found("Entry not found")
        is_dir = statmod.S_ISDIR(st.st_mode)
        is_link = statmod.S_ISLNK(st.st_mode)
        if is_link:
            try:
                st = os.stat(abs_path)
                is_dir = statmod.S_ISDIR(st.st_mode)
            except OSError:
                pass
        name = abs_path.name
        mime, _ = mimetypes.guess_type(name)
        try:
            owner = pwd.getpwuid(st.st_uid).pw_name
        except KeyError:
            owner = str(st.st_uid)
        try:
            group = grp.getgrgid(st.st_gid).gr_name
        except KeyError:
            group = str(st.st_gid)
        return {
            "name": name, "path": rel, "root": root.name, "is_dir": is_dir,
            "size": 0 if is_dir else st.st_size,
            "disk_usage": None if is_dir else getattr(st, "st_blocks", 0) * 512,
            "modified": st.st_mtime, "mime": mime or "",
            "kind": kind_of(name, is_dir),
            "owner": owner, "group": group,
            "permissions": statmod.filemode(os.lstat(abs_path).st_mode),
            "read_only": root.read_only,
        }

    def list_dir(self, root_name: str, rel_path: str, offset: int = 0, limit: int = 200,
                 sort: str = "name", order: str = "asc", show_hidden: bool = False,
                 folder_size_lookup=None) -> dict:
        res = self.resolve(root_name, rel_path)
        if not res.abs.is_dir():
            raise bad_request("Not a directory")
        entries: list[dict] = []
        try:
            with os.scandir(res.abs) as it:
                for de in it:
                    if not show_hidden and de.name.startswith("."):
                        continue
                    try:
                        rel = f"{res.rel}/{de.name}" if res.rel else de.name
                        entries.append(self.entry_for(res.root, Path(de.path), rel))
                    except ApiError:
                        continue
        except PermissionError:
            raise forbidden("Permission denied reading this folder")

        key_funcs = {
            "name": lambda e: e["name"].lower(),
            "size": lambda e: e["size"],
            "modified": lambda e: e["modified"],
            "kind": lambda e: (e["kind"], e["name"].lower()),
        }
        key = key_funcs.get(sort, key_funcs["name"])
        entries.sort(key=key, reverse=(order == "desc"))
        entries.sort(key=lambda e: not e["is_dir"])  # stable: folders always first
        total = len(entries)
        page = entries[offset:offset + limit]

        folder_size, stale = None, False
        if folder_size_lookup is not None:
            cached = folder_size_lookup(root_name, res.rel)
            if cached:
                folder_size = cached["size_bytes"]
                stale = (time.time() - cached["scanned_at"]) > 3600
        return {
            "root": root_name, "path": res.rel, "entries": page, "total": total,
            "offset": offset, "limit": limit, "folder_size": folder_size,
            "folder_size_stale": stale, "read_only": res.root.read_only,
        }

    def stat_entry(self, root_name: str, rel_path: str) -> dict:
        res = self.resolve(root_name, rel_path)
        return self.entry_for(res.root, res.abs, res.rel)

    # ------------------------------------------------------------ mutations
    def mkdir(self, root_name: str, rel_path: str, name: str) -> dict:
        self._validate_name(name)
        parent = self.resolve(root_name, rel_path)
        self._check_writable(parent.root)
        target = self.resolve(root_name, f"{parent.rel}/{name}" if parent.rel else name,
                              must_exist=False)
        if os.path.lexists(target.abs):
            raise conflict(f"'{name}' already exists")
        try:
            os.mkdir(target.abs)
        except PermissionError:
            raise forbidden("Permission denied creating folder")
        except OSError as e:
            raise bad_request(f"Could not create folder: {e.strerror or e}")
        self._chown_like_parent(target.abs)
        return self.entry_for(target.root, target.abs, target.rel)

    def rename(self, root_name: str, rel_path: str, new_name: str) -> dict:
        self._validate_name(new_name)
        src = self.resolve(root_name, rel_path)
        self._check_writable(src.root)
        if not src.rel:
            raise bad_request("Cannot rename a storage root")
        dst = self.resolve(root_name, str(Path(src.rel).parent / new_name).lstrip(".").lstrip("/"),
                           must_exist=False)
        if os.path.lexists(dst.abs):
            raise conflict(f"'{new_name}' already exists")
        try:
            os.rename(src.abs, dst.abs)
        except PermissionError:
            raise forbidden("Permission denied renaming")
        except OSError as e:
            raise bad_request(f"Rename failed: {e.strerror or e}")
        return self.entry_for(dst.root, dst.abs, dst.rel)

    def _resolve_many(self, root_name: str, rel_paths: list[str]) -> list[Resolved]:
        return [self.resolve(root_name, p) for p in rel_paths]

    def move(self, root_name: str, rel_paths: list[str], destination: str, overwrite: bool) -> list[dict]:
        dest = self.resolve(root_name, destination)
        if not dest.abs.is_dir():
            raise bad_request("Destination is not a folder")
        self._check_writable(dest.root)
        results = []
        for src in self._resolve_many(root_name, rel_paths):
            if not src.rel:
                raise bad_request("Cannot move a storage root")
            if src.abs == dest.abs or src.abs in dest.abs.parents:
                raise bad_request(f"Cannot move '{src.abs.name}' into itself")
            target = dest.abs / src.abs.name
            if os.path.lexists(target):
                if not overwrite:
                    raise conflict(f"'{src.abs.name}' already exists at destination")
                self._remove_path(target)
            try:
                shutil.move(str(src.abs), str(target))
            except PermissionError:
                raise forbidden(f"Permission denied moving '{src.abs.name}'")
            self._chown_like_parent(target)
            rel = f"{dest.rel}/{src.abs.name}" if dest.rel else src.abs.name
            results.append(self.entry_for(dest.root, target, rel))
        return results

    def copy(self, root_name: str, rel_paths: list[str], destination: str, overwrite: bool) -> list[dict]:
        dest = self.resolve(root_name, destination)
        if not dest.abs.is_dir():
            raise bad_request("Destination is not a folder")
        self._check_writable(dest.root)
        results = []
        for src in self._resolve_many(root_name, rel_paths):
            if src.abs == dest.abs or src.abs in dest.abs.parents:
                raise bad_request(f"Cannot copy '{src.abs.name}' into itself")
            target = dest.abs / src.abs.name
            if os.path.lexists(target):
                if not overwrite:
                    raise conflict(f"'{src.abs.name}' already exists at destination")
                self._remove_path(target)
            try:
                if src.abs.is_dir():
                    shutil.copytree(src.abs, target, symlinks=True)
                else:
                    shutil.copy2(src.abs, target, follow_symlinks=False)
            except PermissionError:
                raise forbidden(f"Permission denied copying '{src.abs.name}'")
            self._chown_like_parent(target)
            rel = f"{dest.rel}/{src.abs.name}" if dest.rel else src.abs.name
            results.append(self.entry_for(dest.root, target, rel))
        return results

    def delete(self, root_name: str, rel_paths: list[str]) -> int:
        items = self._resolve_many(root_name, rel_paths)
        for r in items:
            self._check_writable(r.root)
        count = 0
        for r in items:
            if not r.rel:
                raise bad_request("Cannot delete a storage root")
            self._remove_path(r.abs)
            count += 1
        return count

    def _remove_path(self, path: Path) -> None:
        try:
            if path.is_dir() and not path.is_symlink():
                shutil.rmtree(path)
            else:
                path.unlink()
        except PermissionError:
            raise forbidden(f"Permission denied deleting '{path.name}'")
        except FileNotFoundError:
            raise not_found(f"'{path.name}' no longer exists")

    # ------------------------------------------------------------- ownership
    def _chown_like_parent(self, target: Path) -> None:
        """Make a newly created file/dir owned by the destination folder's
        owner+group, so uploads/mkdir done via the (root) service don't end up
        root-owned and unmanageable by the share's owner over SMB. Dropping
        ownership to an existing owner is always safe; failures are ignored so
        a read-only or odd-ownership setup doesn't break the operation."""
        try:
            st = target.parent.stat()
            os.chown(target, st.st_uid, st.st_gid, follow_symlinks=False)
        except (OSError, PermissionError):
            pass

    # ------------------------------------------------------------ upload / download
    def prepare_upload(self, root_name: str, rel_dir: str, name: str,
                       size: int, overwrite: bool) -> Resolved:
        self._validate_name(name)
        dest_dir = self.resolve(root_name, rel_dir)
        if not dest_dir.abs.is_dir():
            raise bad_request("Destination is not a folder")
        self._check_writable(dest_dir.root)
        if size > self.settings.max_upload_mb * 1024 * 1024:
            raise bad_request(f"File exceeds the {self.settings.max_upload_mb} MB upload limit",
                              "file_too_large")
        target = self.resolve(
            root_name, f"{dest_dir.rel}/{name}" if dest_dir.rel else name, must_exist=False)
        if os.path.lexists(target.abs) and not overwrite:
            raise conflict(f"'{name}' already exists")
        return target

    def write_upload_stream(self, target: Resolved, fileobj, offset: int = 0) -> int:
        """Stream an uploaded file to disk in chunks (never fully in memory)."""
        try:
            target.abs.parent.mkdir(parents=True, exist_ok=True)
        except PermissionError:
            raise forbidden(_WRITE_HINT)
        except OSError as e:
            raise bad_request(f"Cannot create destination folder: {e.strerror or e}")
        written = 0
        mode = "r+b" if offset and target.abs.exists() else "wb"
        try:
            with open(target.abs, mode) as f:
                if offset:
                    f.seek(offset)
                while True:
                    chunk = fileobj.read(_CHUNK)
                    if not chunk:
                        break
                    f.write(chunk)
                    written += len(chunk)
        except PermissionError:
            raise forbidden(_WRITE_HINT)
        except OSError as e:
            raise bad_request(f"Write failed: {e.strerror or e}")
        self._chown_like_parent(target.abs)
        return written

    def iter_file(self, path: Path, start: int = 0, end: int | None = None) -> Iterator[bytes]:
        with open(path, "rb") as f:
            f.seek(start)
            remaining = None if end is None else (end - start + 1)
            while True:
                want = _CHUNK if remaining is None else min(_CHUNK, remaining)
                if want <= 0:
                    break
                chunk = f.read(want)
                if not chunk:
                    break
                yield chunk
                if remaining is not None:
                    remaining -= len(chunk)

    # ------------------------------------------------------------ search
    def search(self, root_name: str, rel_path: str, query: str, show_hidden: bool = False,
               kinds: set[str] | None = None, max_results: int | None = None) -> dict:
        res = self.resolve(root_name, rel_path)
        if not res.abs.is_dir():
            raise bad_request("Not a directory")
        q = query.lower().strip()
        if not q and not kinds:
            return {"entries": [], "truncated": False}
        # Media browsing (kinds filter) gets a generous cap; plain name search
        # stays at the lightweight default. Hard ceiling keeps memory bounded.
        if max_results is None:
            max_results = 2000 if kinds else self.settings.search_max_results
        max_results = max(1, min(max_results, 5000))
        max_depth = self.settings.search_max_depth
        base_depth = len(res.abs.parts)
        out: list[dict] = []
        truncated = False

        def walk(path: Path):
            nonlocal truncated
            if truncated:
                return
            if len(path.parts) - base_depth > max_depth:
                return
            try:
                with os.scandir(path) as it:
                    for de in it:
                        if not show_hidden and de.name.startswith("."):
                            continue
                        is_dir = False
                        try:
                            is_dir = de.is_dir(follow_symlinks=False)
                        except OSError:
                            pass
                        # Match check (files and matching dirs).
                        if not q or q in de.name.lower():
                            k = kind_of(de.name, is_dir)
                            if kinds is None or k in kinds:
                                rel = str(Path(de.path).relative_to(
                                    os.path.realpath(res.root.path)))
                                try:
                                    out.append(self.entry_for(res.root, Path(de.path), rel))
                                except ApiError:
                                    pass
                                if len(out) >= max_results:
                                    truncated = True
                                    return
                        # ALWAYS recurse into subdirectories, even when the
                        # directory itself doesn't match the filter.
                        if is_dir:
                            walk(Path(de.path))
            except (PermissionError, OSError):
                return

        walk(res.abs)
        out.sort(key=lambda e: e["name"].lower())
        return {"entries": out, "truncated": truncated}

    # ------------------------------------------------------------ zip streaming
    def zip_stream(self, root_name: str, rel_path: str) -> tuple[Iterator[bytes], str]:
        res = self.resolve(root_name, rel_path)
        arc_base = res.abs.name or root_name
        r_fd, w_fd = os.pipe()

        def writer() -> None:
            try:
                with os.fdopen(w_fd, "wb") as w:
                    with zipfile.ZipFile(w, "w", zipfile.ZIP_DEFLATED, allowZip64=True) as zf:
                        if res.abs.is_dir():
                            for dirpath, dirnames, filenames in os.walk(res.abs):
                                dirnames[:] = [d for d in dirnames
                                               if not os.path.islink(os.path.join(dirpath, d))]
                                for fn in filenames:
                                    full = Path(dirpath) / fn
                                    if full.is_symlink():
                                        continue
                                    try:
                                        zf.write(full, str(Path(arc_base) / full.relative_to(res.abs)))
                                    except OSError:
                                        continue
                        else:
                            zf.write(res.abs, arc_base)
            except (BrokenPipeError, OSError):
                pass

        threading.Thread(target=writer, daemon=True).start()

        def reader() -> Iterator[bytes]:
            with os.fdopen(r_fd, "rb") as r:
                while True:
                    chunk = r.read(_CHUNK)
                    if not chunk:
                        break
                    yield chunk

        return reader(), f"{arc_base}.zip"

    # ------------------------------------------------------------ misc
    def _validate_name(self, name: str) -> None:
        if not name or name in (".", "..") or "/" in name or "\\" in name or "\x00" in name:
            raise bad_request(f"Invalid name: {name!r}")
