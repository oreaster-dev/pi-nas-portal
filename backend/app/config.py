"""Application configuration.

All settings can be overridden with environment variables using the
``PINAS_`` prefix, or via a ``.env`` file in the backend directory.
The defaults are deliberately non-invasive: Samba administration is
disabled and no existing system configuration is touched.
"""
from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

from pydantic import BaseModel, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class StorageRoot(BaseModel):
    """A named filesystem location the application may expose."""

    name: str
    path: Path
    read_only: bool = False
    label: str | None = None


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="PINAS_", env_file=".env", env_file_encoding="utf-8", extra="ignore"
    )

    # --- Network -------------------------------------------------------------
    host: str = "0.0.0.0"
    port: int = 8080
    cors_origins: list[str] = []  # e.g. ["http://localhost:5173"] for dev

    # --- Storage ---------------------------------------------------------------
    # JSON string in env: PINAS_STORAGE_ROOTS='[{"name":"nas","path":"/srv/nas"}]'
    # Empty by default — real roots come from your config or existing Samba
    # shares. No phantom "/srv/nas" placeholder is invented.
    storage_roots: list[StorageRoot] = []
    # Expose paths of existing Samba shares as additional read/browse roots.
    # This *reads* smb.conf only; it never modifies it.
    include_samba_shares: bool = True

    # --- Samba (read-only by default) -----------------------------------------
    samba_conf_path: Path = Path("/etc/samba/smb.conf")
    samba_admin_enabled: bool = False  # master switch for ALL Samba mutations
    smbd_service: str = "smbd"
    nmbd_service: str = "nmbd"

    # --- Authentication ---------------------------------------------------------
    auth_provider: str = "app"  # "app" (built-in accounts) | "pam" (Linux/Samba accounts)
    admin_users: list[str] = []  # PAM usernames that receive the admin role
    session_ttl_minutes: int = 60 * 12
    session_cookie_name: str = "pinas_session"
    session_cookie_secure: bool = False  # set True behind HTTPS
    login_rate_limit: int = 5  # attempts
    login_rate_window_sec: int = 300  # per window

    # --- Data / cache -----------------------------------------------------------
    data_dir: Path = Path("data")  # sqlite db, thumbnails, backups, uploads-in-flight

    # --- Uploads ------------------------------------------------------------------
    max_upload_mb: int = 8192
    upload_chunk_mb: int = 64

    # --- Thumbnails -----------------------------------------------------------------
    thumbnails_enabled: bool = True
    thumbnail_size: int = 384
    thumbnail_cache_max_mb: int = 2048

    # --- Storage scans -----------------------------------------------------------------
    scan_default_depth: int = 2
    scan_max_results: int = 5000
    search_max_results: int = 200
    search_max_depth: int = 12

    # --- Misc ---------------------------------------------------------------------------
    log_level: str = "INFO"
    environment: str = "production"  # "development" enables extra docs/CORS
    app_name: str = "Pi NAS Portal"

    # --------------------------------------------------------------------------- helpers
    @field_validator("storage_roots", mode="before")
    @classmethod
    def _parse_roots(cls, v: Any) -> Any:
        if isinstance(v, str):
            v = v.strip()
            if v and not v.startswith("["):
                # Tolerate shell-stripped quotes from sourced env files, e.g.
                #   [{name:nas,path:/srv/nas}]  ->  [{"name":"nas","path":"/srv/nas"}]
                v = re.sub(r"([{,]\s*)([A-Za-z_]+)\s*:", r'\1"\2":', v)
                v = re.sub(r":\s*([^,}\]\"][^,}\]]*?)\s*([,}\]])", r':"\1"\2', v)
            v = json.loads(v)
        return v

    @field_validator("cors_origins", "admin_users", mode="before")
    @classmethod
    def _parse_list(cls, v: Any) -> Any:
        if isinstance(v, str):
            return [s.strip() for s in v.split(",") if s.strip()]
        return v

    def root_map(self) -> dict[str, StorageRoot]:
        return {r.name: r for r in self.storage_roots}

    def ensure_data_dirs(self) -> None:
        for sub in ("", "thumbnails", "backups", "uploads", "logs"):
            (self.data_dir / sub).mkdir(parents=True, exist_ok=True)


@lru_cache
def get_settings() -> Settings:
    s = Settings()
    s.ensure_data_dirs()
    return s
