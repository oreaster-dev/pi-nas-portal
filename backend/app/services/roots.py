"""Resolution of storage roots available to the application.

Roots come from explicit configuration, optionally augmented with the
paths of existing Samba shares (read-only inspection of smb.conf).
Results are cached briefly to avoid re-parsing on every request.
"""
from __future__ import annotations

import threading
import time
from pathlib import Path

from ..config import Settings, StorageRoot

_cache: dict[str, object] = {"roots": None, "expires": 0.0}
_lock = threading.Lock()
_TTL = 30.0


def all_roots(settings: Settings) -> dict[str, StorageRoot]:
    with _lock:
        if _cache["roots"] is not None and time.monotonic() < _cache["expires"]:
            return dict(_cache["roots"])  # type: ignore[arg-type]

        roots: dict[str, StorageRoot] = dict(settings.root_map())
        if settings.include_samba_shares:
            try:
                from . import samba_service

                for name, path in samba_service.list_share_paths(settings).items():
                    if name not in roots and name not in ("global", "printers", "print$"):
                        roots[name] = StorageRoot(name=name, path=Path(path))
            except Exception:
                pass  # Samba absent/unreadable -> configured roots only

        _cache["roots"] = dict(roots)
        _cache["expires"] = time.monotonic() + _TTL
        return roots


def invalidate() -> None:
    with _lock:
        _cache["roots"] = None
        _cache["expires"] = 0.0
