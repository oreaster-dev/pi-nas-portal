"""Pydantic request/response models for the REST API."""
from __future__ import annotations

from pydantic import BaseModel, Field


# ------------------------------------------------------------------ auth
class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)


class PasswordChange(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=8, max_length=256)


class SetupRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=8, max_length=256)
    display_name: str = ""


class UserOut(BaseModel):
    username: str
    display_name: str = ""
    is_admin: bool = False
    auth_source: str = "app"


class MeResponse(BaseModel):
    user: UserOut
    csrf_token: str
    samba_admin_enabled: bool
    thumbnails_enabled: bool
    auth_provider: str
    setup_required: bool = False
    pam_available: bool = False


class AdminUserCreate(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=8, max_length=256)
    display_name: str = ""
    is_admin: bool = False


class AdminUserUpdate(BaseModel):
    display_name: str | None = None
    is_admin: bool | None = None
    disabled: bool | None = None
    password: str | None = Field(default=None, min_length=8, max_length=256)


# ------------------------------------------------------------------ files
class FileEntry(BaseModel):
    name: str
    path: str  # relative to root
    root: str
    is_dir: bool
    size: int = 0
    disk_usage: int | None = None
    modified: float = 0
    mime: str = ""
    kind: str = "other"  # image|video|audio|document|code|archive|folder|other
    owner: str = ""
    group: str = ""
    permissions: str = ""
    read_only: bool = False


class DirListing(BaseModel):
    root: str
    path: str
    entries: list[FileEntry]
    total: int
    offset: int
    limit: int
    folder_size: int | None = None
    folder_size_stale: bool = False
    read_only: bool = False


class MkdirRequest(BaseModel):
    root: str
    path: str  # parent path
    name: str = Field(min_length=1, max_length=255)


class RenameRequest(BaseModel):
    root: str
    path: str
    new_name: str = Field(min_length=1, max_length=255)


class PathsRequest(BaseModel):
    root: str
    paths: list[str] = Field(min_length=1, max_length=500)


class MoveCopyRequest(BaseModel):
    root: str
    paths: list[str] = Field(min_length=1, max_length=500)
    destination: str
    overwrite: bool = False


class UploadStartRequest(BaseModel):
    root: str
    path: str  # destination directory
    name: str = Field(min_length=1, max_length=255)
    size: int = Field(ge=0)
    overwrite: bool = False


class UploadStartResponse(BaseModel):
    upload_id: str
    received: int


class SearchResult(BaseModel):
    entries: list[FileEntry]
    truncated: bool


# ------------------------------------------------------------------ storage
class DiskInfo(BaseModel):
    device: str
    mount: str
    fstype: str
    total: int
    used: int
    free: int
    percent: float


class ScanStartRequest(BaseModel):
    root: str
    path: str = ""
    depth: int = Field(default=2, ge=0, le=8)


class ScanStatus(BaseModel):
    id: str
    root: str
    path: str
    depth: int
    status: str
    progress: int
    error: str = ""
    started_at: float
    finished_at: float | None = None


class FolderSize(BaseModel):
    root: str
    path: str
    name: str
    size_bytes: int
    apparent_bytes: int
    file_count: int
    dir_count: int
    scanned_at: float
    stale: bool = False


# ------------------------------------------------------------------ samba
class ShareIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    path: str = ""
    comment: str = ""
    read_only: bool = True
    browseable: bool = True
    guest_ok: bool = False
    valid_users: list[str] = []
    write_list: list[str] = []
    max_connections: int = 0
    create_mask: str = "0664"
    directory_mask: str = "0775"
    extra: dict[str, str] = {}


class SambaUserIn(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)


class SambaPasswordChange(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    new_password: str = Field(min_length=1, max_length=256)


class ConfigApplyRequest(BaseModel):
    content: str
    confirm: bool = False


class ServiceAction(BaseModel):
    action: str  # reload|restart|start|stop
    confirm: bool = False


# ------------------------------------------------------------------ permissions
class PermissionSet(BaseModel):
    root: str
    path: str
    owner: str | None = None
    group: str | None = None
    mode: str | None = None  # octal string e.g. "0775"
    recursive: bool = False
    confirm: bool = False


# ------------------------------------------------------------------ misc
class FavoriteIn(BaseModel):
    root: str
    path: str
    name: str = ""
    is_dir: bool = False


class MessageResponse(BaseModel):
    message: str
