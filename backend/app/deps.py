"""Dependency injection: settings, database, services, session auth."""
from __future__ import annotations

from functools import lru_cache

from fastapi import Request

from .config import Settings, get_settings
from .db import Database
from .errors import forbidden, unauthorized
from .services.access_service import AccessService
from .services.audit_service import AuditService
from .services.auth_service import AuthService
from .services.file_service import FileService
from .services.monitoring_service import overview as sys_overview  # noqa: F401
from .services.permission_service import PermissionService
from .services.samba_service import SambaService
from .services.storage_service import StorageService
from .services.thumbnail_service import ThumbnailService
from .services.user_service import LinuxUserService

__all__ = ["sys_overview"]


@lru_cache
def get_db() -> Database:
    return Database(get_settings().data_dir / "pinas.db")


@lru_cache
def get_audit() -> AuditService:
    return AuditService(get_db())


@lru_cache
def get_auth() -> AuthService:
    return AuthService(get_settings(), get_db())


@lru_cache
def get_files() -> FileService:
    return FileService(get_settings())


@lru_cache
def get_access() -> AccessService:
    return AccessService(get_settings())


def check_root_access(user: dict, root_name: str) -> None:
    """Raise 403 if this user may not browse the given storage root."""
    roots = get_files().list_roots()
    path = next((r["path"] for r in roots if r["name"] == root_name), "")
    get_access().check(user["username"], user["is_admin"], root_name, path)


@lru_cache
def get_storage() -> StorageService:
    return StorageService(get_settings(), get_db(), get_files())


@lru_cache
def get_samba() -> SambaService:
    return SambaService(get_settings(), get_db(), get_audit())


@lru_cache
def get_thumbs() -> ThumbnailService:
    return ThumbnailService(get_settings())


@lru_cache
def get_perms() -> PermissionService:
    return PermissionService(get_settings(), get_db(), get_files(), get_audit())


@lru_cache
def get_linux_users() -> LinuxUserService:
    return LinuxUserService(get_settings(), get_db(), get_audit())


def session_token(request: Request, settings: Settings | None = None) -> str | None:
    s = settings or get_settings()
    return request.cookies.get(s.session_cookie_name)


def current_user(request: Request) -> dict:
    auth = get_auth()
    user = auth.session_for_token(session_token(request))
    if not user:
        raise unauthorized()
    return user


def require_admin(request: Request) -> dict:
    user = current_user(request)
    if not user["is_admin"]:
        raise forbidden("Administrator privileges required", "admin_required")
    return user


def client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else ""
