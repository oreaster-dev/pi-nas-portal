"""On-demand thumbnail generation with a bounded disk cache.

Images: Pillow (with EXIF orientation handling).
Videos: ffmpeg, only when the binary is available.
Never pre-generates; everything is produced on first request and cached.
"""
from __future__ import annotations

import hashlib
import subprocess
import threading
import time
from pathlib import Path

from ..config import Settings
from .proc import have

# Only a couple of thumbnails generate at a time; the rest are served from
# cache or skipped. This keeps the Pi responsive when a page shows many files.
_GEN_SEM = threading.Semaphore(2)
_GEN_LOCK = threading.Lock()
_IN_FLIGHT: set[str] = set()


class ThumbnailService:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.cache_dir = settings.data_dir / "thumbnails"
        self.cache_dir.mkdir(parents=True, exist_ok=True)

    @property
    def enabled(self) -> bool:
        return self.settings.thumbnails_enabled

    def thumbnail_for(self, abs_path: Path, kind: str, size: int | None = None) -> Path | None:
        if not self.enabled:
            return None
        size = size or self.settings.thumbnail_size
        size = max(64, min(size, 1024))
        try:
            st = abs_path.stat()
        except OSError:
            return None
        key = hashlib.sha1(f"{abs_path}:{st.st_mtime}:{st.st_size}:{size}".encode()).hexdigest()
        target = self.cache_dir / f"{key}.jpg"
        if target.is_file():
            return target
        # Bound concurrent generation; if saturated, return None quickly so the
        # browser shows a placeholder instead of queueing hundreds of CPU jobs.
        with _GEN_LOCK:
            if key in _IN_FLIGHT:
                return None
            _IN_FLIGHT.add(key)
        if not _GEN_SEM.acquire(timeout=0.2):
            with _GEN_LOCK:
                _IN_FLIGHT.discard(key)
            return None
        try:
            ok = False
            if kind == "image":
                ok = self._from_image(abs_path, target, size)
            elif kind == "video" and have("ffmpeg"):
                ok = self._from_video(abs_path, target, size)
        finally:
            _GEN_SEM.release()
            with _GEN_LOCK:
                _IN_FLIGHT.discard(key)
        if ok:
            self._evict_if_needed()
            return target
        try:
            target.unlink(missing_ok=True)
        except OSError:
            pass
        return None

    def _from_image(self, src: Path, dst: Path, size: int) -> bool:
        try:
            from PIL import Image, ImageOps

            ext = src.suffix.lower()
            if ext == ".svg":
                return False  # SVGs are served directly to <img> (no script execution)
            if ext in (".heic", ".heif"):
                # iPhone photos: register the HEIF opener if available.
                try:
                    import pillow_heif

                    pillow_heif.register_heif_opener()
                except ImportError:
                    return False
            with Image.open(src) as im:
                im = ImageOps.exif_transpose(im)
                im = im.convert("RGB")
                im.thumbnail((size, size))
                im.save(dst, "JPEG", quality=80, optimize=True)
            return True
        except Exception:
            return False

    def _from_video(self, src: Path, dst: Path, size: int) -> bool:
        try:
            proc = subprocess.run(
                ["ffmpeg", "-hide_banner", "-loglevel", "error", "-ss", "1", "-i", str(src),
                 "-frames:v", "1", "-vf", f"scale='min({size},iw)':-2", "-y", str(dst)],
                capture_output=True, timeout=25)
            return proc.returncode == 0 and dst.is_file() and dst.stat().st_size > 0
        except (OSError, subprocess.TimeoutExpired):
            return False

    def _evict_if_needed(self) -> None:
        max_bytes = self.settings.thumbnail_cache_max_mb * 1024 * 1024
        try:
            files = sorted(self.cache_dir.glob("*.jpg"),
                           key=lambda p: p.stat().st_mtime)
            total = sum(p.stat().st_size for p in files)
            while total > max_bytes and files:
                victim = files.pop(0)
                sz = victim.stat().st_size
                victim.unlink(missing_ok=True)
                total -= sz
        except OSError:
            pass

    def stats(self) -> dict:
        count = 0
        total = 0
        for p in self.cache_dir.glob("*.jpg"):
            try:
                total += p.stat().st_size
                count += 1
            except OSError:
                continue
        return {"count": count, "bytes": total,
                "max_bytes": self.settings.thumbnail_cache_max_mb * 1024 * 1024,
                "enabled": self.enabled}

    def clear(self) -> int:
        count = 0
        for p in self.cache_dir.glob("*.jpg"):
            try:
                p.unlink()
                count += 1
            except OSError:
                continue
        return count
