"""Storage analysis: disk usage, background folder-size scans, reports.

Scans are explicit, cancellable background jobs. Nothing scans the NAS
automatically at startup; the file browser reads cached sizes only.
"""
from __future__ import annotations

import heapq
import os
import shutil
import threading
import time
import uuid
from pathlib import Path

from ..config import Settings
from ..db import Database, now
from ..errors import ApiError, bad_request, conflict, not_found
from .file_service import FileService
from .proc import have, run_cmd

PSEUDO_FS = {"proc", "sysfs", "devtmpfs", "devpts", "tmpfs", "cgroup", "cgroup2", "overlay",
             "squashfs", "autofs", "binfmt_misc", "debugfs", "tracefs", "securityfs", "pstore",
             "bpf", "configfs", "fusectl", "mqueue", "hugetlbfs", "ramfs", "rpc_pipefs",
             "nsfs", "efivarfs", "fuse.gvfsd-fuse", "fdescfs", "sockfs"}

STALE_AFTER_SEC = 3600
_TOP_FILES = 200


class _Cancelled(Exception):
    pass


class ScanJob:
    def __init__(self, scan_id: str):
        self.id = scan_id
        self.cancel = threading.Event()
        self.thread: threading.Thread | None = None


class StorageService:
    def __init__(self, settings: Settings, db: Database, files: FileService):
        self.settings = settings
        self.db = db
        self.files = files
        self._jobs: dict[str, ScanJob] = {}
        self._lock = threading.Lock()

    # ------------------------------------------------------------- disks
    def disks(self) -> list[dict]:
        out: list[dict] = []
        seen: set[str] = set()
        try:
            mounts = Path("/proc/mounts").read_text().splitlines()
        except OSError:
            mounts = []
        for line in mounts:
            parts = line.split()
            if len(parts) < 3:
                continue
            device, mount, fstype = parts[0], parts[1].replace("\\040", " "), parts[2]
            if fstype in PSEUDO_FS or mount in seen:
                continue
            if not (mount == "/" or mount.startswith(("/media", "/mnt", "/srv", "/home",
                                                      "/boot", "/var", "/data"))):
                continue
            seen.add(mount)
            try:
                usage = shutil.disk_usage(mount)
            except OSError:
                continue
            out.append({
                "device": device, "mount": mount, "fstype": fstype,
                "total": usage.total, "used": usage.used, "free": usage.free,
                "percent": round(usage.used / usage.total * 100, 1) if usage.total else 0.0,
            })
        out.sort(key=lambda d: d["mount"])
        return out

    def block_devices(self) -> list[dict]:
        if not have("lsblk"):
            return []
        res = run_cmd(["lsblk", "-J", "-b", "-o",
                       "NAME,MODEL,SIZE,TYPE,MOUNTPOINT,TRAN,FSTYPE"], timeout=10)
        if not res.ok:
            return []
        try:
            import json

            data = json.loads(res.out)
        except ValueError:
            return []

        def flat(nodes, out):
            for n in nodes or []:
                out.append({
                    "name": n.get("name"), "model": (n.get("model") or "").strip(),
                    "size": n.get("size") or 0, "type": n.get("type"),
                    "mount": n.get("mountpoint"), "transport": n.get("tran"),
                    "fstype": n.get("fstype"),
                })
                flat(n.get("children"), out)
            return out

        return flat(data.get("blockdevices"), [])

    def overview(self) -> dict:
        roots = self.files.list_roots()
        return {"roots": roots, "disks": self.disks(), "block_devices": self.block_devices()}

    # ------------------------------------------------------------- cached sizes
    def folder_size_cached(self, root: str, path: str) -> dict | None:
        row = self.db.query_one(
            "SELECT * FROM folder_sizes WHERE root=? AND path=?", (root, path))
        return dict(row) if row else None

    def folder_size_with_staleness(self, root: str, path: str) -> dict | None:
        row = self.folder_size_cached(root, path)
        if not row:
            return None
        row["stale"] = (time.time() - row["scanned_at"]) > STALE_AFTER_SEC
        return row

    def folder_breakdown(self, root: str, path: str) -> list[dict]:
        prefix = f"{path}/" if path else ""
        rows = self.db.query(
            "SELECT * FROM folder_sizes WHERE root=? AND path LIKE ? AND path != ?",
            (root, f"{prefix}%", path))
        out = []
        depth_base = prefix.count("/")
        for r in rows:
            rel = r["path"][len(prefix):]
            if "/" not in rel:  # direct children only
                d = dict(r)
                d["name"] = rel
                d["stale"] = (time.time() - r["scanned_at"]) > STALE_AFTER_SEC
                out.append(d)
        out.sort(key=lambda r: r["size_bytes"], reverse=True)
        return out

    # ------------------------------------------------------------- scans
    def start_scan(self, root: str, path: str, depth: int, username: str) -> dict:
        with self._lock:
            active = [j for j in self._jobs.values() if not j.cancel.is_set()
                      and j.thread and j.thread.is_alive()]
            if active:
                raise conflict("A storage scan is already running. Cancel it or wait "
                               "for it to finish.", "scan_running")
        res = self.files.resolve(root, path)
        if not res.abs.is_dir():
            raise bad_request("Scan target must be a folder")
        scan_id = uuid.uuid4().hex[:12]
        self.db.execute(
            "INSERT INTO scans(id,root,path,depth,status,started_at) VALUES(?,?,?,?,?,?)",
            (scan_id, root, res.rel, depth, "running", now()))
        job = ScanJob(scan_id)
        job.thread = threading.Thread(
            target=self._run_scan, args=(job, root, res, depth), daemon=True,
            name=f"scan-{scan_id}")
        with self._lock:
            self._jobs[scan_id] = job
        job.thread.start()
        return self.scan_status(scan_id)

    def scan_status(self, scan_id: str) -> dict:
        row = self.db.query_one("SELECT * FROM scans WHERE id=?", (scan_id,))
        if not row:
            raise not_found("Scan not found")
        return dict(row)

    def list_scans(self, limit: int = 20) -> list[dict]:
        rows = self.db.query("SELECT * FROM scans ORDER BY started_at DESC LIMIT ?", (limit,))
        return [dict(r) for r in rows]

    def cancel_scan(self, scan_id: str) -> dict:
        with self._lock:
            job = self._jobs.get(scan_id)
        if job:
            job.cancel.set()
        self.db.execute(
            "UPDATE scans SET status='cancelled', finished_at=? "
            "WHERE id=? AND status='running'", (now(), scan_id))
        return self.scan_status(scan_id)

    def active_scan(self) -> dict | None:
        rows = self.db.query(
            "SELECT * FROM scans WHERE status='running' ORDER BY started_at DESC LIMIT 1")
        return dict(rows[0]) if rows else None

    def _run_scan(self, job: ScanJob, root: str, res, depth: int) -> None:
        top_files: list[tuple[int, str, float]] = []  # min-heap
        progress = 0
        try:
            self.db.execute("DELETE FROM folder_sizes WHERE root=? AND (path=? OR path LIKE ?)",
                            (root, res.rel, f"{res.rel}/%" if res.rel else "__none__%"))
            root_real = Path(os.path.realpath(res.abs))

            def scan_dir(abs_p: Path, rel_p: str, lvl: int) -> tuple[int, int, int, int]:
                nonlocal progress
                if job.cancel.is_set():
                    raise _Cancelled()
                progress += 1
                if progress % 25 == 0:
                    self.db.execute("UPDATE scans SET progress=? WHERE id=?",
                                    (progress, job.id))
                total = apparent = files = dirs = 0
                try:
                    entries = list(os.scandir(abs_p))
                except (PermissionError, OSError):
                    entries = []
                subdirs: list[tuple[Path, str]] = []
                for de in entries:
                    try:
                        if de.is_symlink():
                            continue
                        if de.is_dir(follow_symlinks=False):
                            subdirs.append((Path(de.path),
                                            f"{rel_p}/{de.name}" if rel_p else de.name))
                        elif de.is_file(follow_symlinks=False):
                            st = de.stat(follow_symlinks=False)
                            blocks = getattr(st, "st_blocks", 0)
                            usage = blocks * 512 if blocks else st.st_size
                            total += usage
                            apparent += st.st_size
                            files += 1
                            item = (usage, f"{rel_p}/{de.name}" if rel_p else de.name,
                                    st.st_mtime)
                            if len(top_files) < _TOP_FILES:
                                heapq.heappush(top_files, item)
                            elif usage > top_files[0][0]:
                                heapq.heapreplace(top_files, item)
                    except (PermissionError, OSError):
                        continue
                if lvl < depth or depth == 0 and lvl == 0:
                    for sub_abs, sub_rel in subdirs:
                        # Never follow out of the root (paranoia; symlinks skipped above).
                        try:
                            real = Path(os.path.realpath(sub_abs))
                            if root_real != real and root_real not in real.parents:
                                continue
                        except OSError:
                            continue
                        s, a, f, d = scan_dir(sub_abs, sub_rel, lvl + 1)
                        total += s; apparent += a; files += f; dirs += d + 1
                if lvl <= depth:
                    self.db.execute(
                        "INSERT OR REPLACE INTO folder_sizes"
                        "(root,path,size_bytes,apparent_bytes,file_count,dir_count,scanned_at,scan_id)"
                        " VALUES(?,?,?,?,?,?,?,?)",
                        (root, rel_p, total, apparent, files, dirs, now(), job.id))
                return total, apparent, files, dirs

            scan_dir(res.abs, res.rel, 0)
            self.db.execute("DELETE FROM largest_files WHERE scan_id=?", (job.id,))
            self.db.executemany(
                "INSERT INTO largest_files(scan_id,root,path,size_bytes,modified) VALUES(?,?,?,?,?)",
                [(job.id, root, p, s, m) for s, p, m in top_files])
            self.db.execute(
                "UPDATE scans SET status='done', progress=?, finished_at=? WHERE id=?",
                (progress, now(), job.id))
            self.db.set_setting(f"last_scan:{root}:{res.rel}", job.id)
        except _Cancelled:
            self.db.execute(
                "UPDATE scans SET status='cancelled', progress=?, finished_at=? WHERE id=?",
                (progress, now(), job.id))
        except Exception as e:  # pragma: no cover - defensive
            self.db.execute(
                "UPDATE scans SET status='error', error=?, progress=?, finished_at=? WHERE id=?",
                (str(e)[:500], progress, now(), job.id))

    # ------------------------------------------------------------- reports
    def _latest_scan_id(self, root: str, path: str = "") -> str | None:
        exact = self.db.get_setting(f"last_scan:{root}:{path}")
        if exact:
            return exact
        row = self.db.query_one(
            "SELECT id FROM scans WHERE root=? AND status='done'"
            " ORDER BY finished_at DESC LIMIT 1", (root,))
        return row["id"] if row else None

    def largest_files(self, root: str, limit: int = 100) -> dict:
        scan_id = self._latest_scan_id(root)
        if not scan_id:
            return {"scan_id": None, "entries": []}
        rows = self.db.query(
            "SELECT path,size_bytes,modified FROM largest_files WHERE scan_id=?"
            " ORDER BY size_bytes DESC LIMIT ?", (scan_id, limit))
        return {"scan_id": scan_id,
                "entries": [dict(r) for r in rows]}

    def largest_folders(self, root: str, limit: int = 100) -> dict:
        scan_id = self._latest_scan_id(root)
        if not scan_id:
            return {"scan_id": None, "entries": []}
        rows = self.db.query(
            "SELECT path,size_bytes,apparent_bytes,file_count,scanned_at FROM folder_sizes"
            " WHERE root=? AND scan_id=? ORDER BY size_bytes DESC LIMIT ?",
            (root, scan_id, limit))
        return {"scan_id": scan_id, "entries": [dict(r) for r in rows]}

    def clear_cache(self, root: str | None = None) -> int:
        if root:
            cur = self.db.execute("DELETE FROM folder_sizes WHERE root=?", (root,))
        else:
            cur = self.db.execute("DELETE FROM folder_sizes")
        return cur.rowcount or 0
